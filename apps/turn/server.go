package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/netip"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v4"
)

const (
	maxTCPConnections = 256
	handshakeTimeout  = 10 * time.Second
	statsEvery        = 10 * time.Minute
)

// Config is everything the server needs. An empty address turns that transport off.
type Config struct {
	Name             string
	Secret           []byte
	MinPort, MaxPort uint16
	UDPAddr          string
	TCPAddr          string
	TLSAddr          string
	// TLS is the certificate source for TLSAddr; nil turns TURN over TLS off.
	TLS *tls.Config
	// Owns tells whether an address is one the server's name pointed to recently; nil means only Public counts.
	Owns func(netip.Addr) bool
	// Public is the address clients are told to send to.
	Public func() (net.IP, bool)
	Limits *Limits
	Log    *Log
	Now    func() time.Time
}

type Server struct {
	Counters *Counters
	Limits   *Limits
	UDP      net.Addr
	TCP      net.Addr
	TLS      net.Addr

	turn *turn.Server
	stop context.CancelFunc
}

type quietLogs struct{}

// Pion's own log lines carry addresses, so none of them are kept.
func (quietLogs) NewLogger(scope string) logging.LeveledLogger {
	return logging.NewDefaultLeveledLoggerForScope(scope, logging.LogLevelDisabled, io.Discard)
}

// Start opens the listeners. A transport that cannot open (a port already used, say) is logged and skipped; the
// server fails only when none opens.
func Start(cfg Config) (*Server, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	counters := &Counters{}
	ownIs := func(addr netip.Addr) bool {
		ip, ok := cfg.Public()
		own, valid := netip.AddrFromSlice(ip)
		return (ok && valid && own.Unmap() == addr) || (cfg.Owns != nil && cfg.Owns(addr))
	}
	policy := &Policy{Own: ownIs, MinPort: cfg.MinPort, MaxPort: cfg.MaxPort}
	relay := &Relay{Policy: policy, Counters: counters, Public: cfg.Public}
	policy.Live = relay.live
	credentials := &Credentials{Secret: cfg.Secret, Now: cfg.Now, MaxAhead: 48 * time.Hour}
	limits := cfg.Limits

	handlers := turn.ServerConfig{
		Realm:         cfg.Name,
		LoggerFactory: quietLogs{},
		AuthHandler: func(username, realm string, _ net.Addr) ([]byte, bool) {
			_, password, ok := credentials.Check(username)
			if !ok {
				return nil, false
			}
			return turn.GenerateAuthKey(username, realm, password), true
		},
		QuotaHandler: func(username, _ string, _ net.Addr) bool {
			if limits.Admit(username) {
				return true
			}
			counters.QuotaRefused.Add(1)
			return false
		},
		EventHandler: turn.EventHandler{
			OnAuth: func(_, _ net.Addr, _, _, _, _ string, verdict bool) {
				if !verdict {
					counters.AuthFailures.Add(1)
				}
			},
			OnAllocationCreated: func(src, dst net.Addr, protocol, username, _ string, relayAddr net.Addr, _ int) {
				counters.Allocations.Add(1)
				bucket := limits.Add(username, src, dst, protocol)
				if udp, ok := relayAddr.(*net.UDPAddr); ok {
					relay.Attach(udp.Port, bucket)
				}
			},
			OnAllocationDeleted: func(src, dst net.Addr, protocol, username, _ string) {
				limits.Remove(username, src, dst, protocol)
			},
		},
	}
	permission := func(_ net.Addr, peer net.IP) bool {
		if policy.AllowIP(peer) {
			return true
		}
		counters.PeersDenied.Add(1)
		return false
	}

	server := &Server{Counters: counters, Limits: limits}
	var tlsListen net.Listener
	if cfg.UDPAddr != "" {
		if conn, err := net.ListenPacket("udp4", cfg.UDPAddr); err != nil {
			cfg.Log.Printf("udp listener not started")
		} else {
			server.UDP = conn.LocalAddr()
			handlers.PacketConnConfigs = append(handlers.PacketConnConfigs,
				turn.PacketConnConfig{PacketConn: conn, RelayAddressGenerator: relay, PermissionHandler: permission})
		}
	}
	if cfg.TCPAddr != "" {
		if listener, err := net.Listen("tcp4", cfg.TCPAddr); err != nil {
			cfg.Log.Printf("tcp listener not started")
		} else {
			server.TCP = listener.Addr()
			handlers.ListenerConfigs = append(handlers.ListenerConfigs,
				turn.ListenerConfig{Listener: limitListener(listener, maxTCPConnections), RelayAddressGenerator: relay, PermissionHandler: permission})
		}
	}
	if cfg.TLSAddr != "" && cfg.TLS != nil {
		if listener, err := net.Listen("tcp4", cfg.TLSAddr); err != nil {
			cfg.Log.Printf("tls listener not started")
		} else {
			server.TLS = listener.Addr()
			tlsListen = newTLSListener(limitListener(listener, maxTCPConnections), cfg.TLS, handshakeTimeout)
			handlers.ListenerConfigs = append(handlers.ListenerConfigs,
				turn.ListenerConfig{Listener: tlsListen, RelayAddressGenerator: relay, PermissionHandler: permission})
		}
	}
	if len(handlers.PacketConnConfigs)+len(handlers.ListenerConfigs) == 0 {
		return nil, errors.New("no listener could start")
	}
	var err error
	if server.turn, err = turn.NewServer(handlers); err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(context.Background())
	server.stop = stop
	go server.report(ctx, cfg.Log)
	if tlsListen != nil {
		go warm(ctx, cfg.Name, server.TLS, cfg.Log)
	}
	cfg.Log.Printf("started udp=%t tcp=%t tls=%t", server.UDP != nil, server.TCP != nil, server.TLS != nil)
	return server, nil
}

// report writes one line of counts when anything happened since the last one.
func (s *Server) report(ctx context.Context, log *Log) {
	ticker := time.NewTicker(statsEvery)
	defer ticker.Stop()
	var last string
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			line := s.Summary()
			if line != last {
				log.Printf("%s", line)
				last = line
			}
		}
	}
}

func (s *Server) Summary() string {
	c := s.Counters
	return "stats" +
		" allocations=" + utoa(c.Allocations.Load()) +
		" active=" + utoa(uint64(s.Limits.Active())) +
		" auth_failed=" + utoa(c.AuthFailures.Load()) +
		" quota_refused=" + utoa(c.QuotaRefused.Load()) +
		" peers_denied=" + utoa(c.PeersDenied.Load()) +
		" dropped=" + utoa(c.Dropped.Load()) +
		" relayed_bytes=" + utoa(c.Bytes.Load())
}

func (s *Server) Close() error {
	s.stop()
	return s.turn.Close()
}
