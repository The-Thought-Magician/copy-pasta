package main

import (
	"errors"
	"math/rand/v2"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

func now() time.Time { return time.Now() }

// Counters count what happened, never who did it.
type Counters struct {
	Allocations  atomic.Uint64
	AuthFailures atomic.Uint64
	QuotaRefused atomic.Uint64
	PeersDenied  atomic.Uint64
	Dropped      atomic.Uint64
	Bytes        atomic.Uint64
}

// Relay hands out the relay sockets. It implements pion's RelayAddressGenerator, but it does more than choose an
// address: every socket it makes checks each packet against the peer policy and the bandwidth bucket.
type Relay struct {
	Policy   *Policy
	Counters *Counters
	// Public is the address that clients are told to send to: the home address, which follows the dynamic DNS name.
	Public func() (net.IP, bool)

	mu    sync.Mutex
	conns map[int]*relayConn
}

var errNoPublicAddress = errors.New("the public address is not known yet")

func (r *Relay) Validate() error {
	if r.Policy.MinPort == 0 || r.Policy.MaxPort < r.Policy.MinPort {
		return errors.New("the relay port range is not valid")
	}
	return nil
}

func (r *Relay) AllocatePacketConn(network string, requestedPort int) (net.PacketConn, net.Addr, error) {
	if requestedPort != 0 {
		return nil, nil, errors.New("a requested relay port is not supported")
	}
	public, ok := r.Public()
	if !ok {
		return nil, nil, errNoPublicAddress
	}
	size := int(r.Policy.MaxPort-r.Policy.MinPort) + 1
	start := rand.IntN(size)
	for i := range size {
		port := int(r.Policy.MinPort) + (start+i)%size
		inner, err := net.ListenPacket("udp4", ":"+strconv.Itoa(port))
		if err != nil {
			continue
		}
		conn := &relayConn{PacketConn: inner, relay: r, port: port}
		r.mu.Lock()
		if r.conns == nil {
			r.conns = map[int]*relayConn{}
		}
		r.conns[port] = conn
		r.mu.Unlock()
		return conn, &net.UDPAddr{IP: public, Port: port}, nil
	}
	return nil, nil, errors.New("all relay ports are in use")
}

// AllocateConn is for TCP allocations (RFC 6062), which this server does not offer.
func (r *Relay) AllocateConn(string, int) (net.Conn, net.Addr, error) {
	return nil, nil, errors.New("TCP allocations are not supported")
}

// Attach gives the socket on a relay port the bucket of the login that owns it.
func (r *Relay) Attach(port int, bucket *Bucket) {
	r.mu.Lock()
	conn := r.conns[port]
	r.mu.Unlock()
	if conn != nil {
		conn.bucket.Store(bucket)
	}
}

func (r *Relay) live(port int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.conns[port] != nil
}

var loopback4 = net.IPv4(127, 0, 0, 1)

// A phone and the laptop may each have a relay on this server, and then one relay sends to the other's public
// address. Sent to the router and back that depends on the router's "NAT loopback", and a router that rewrites the
// source on the way back makes the packet look like a stranger's. Between two relays of this server the packet
// never needs to leave the machine: it goes over loopback, and is shown to the receiving relay with the public
// address it would have had. Only a live relay port is treated this way; every other loopback address stays refused.
func (r *Relay) toLocal(addr net.Addr) net.Addr {
	udp, ok := addr.(*net.UDPAddr)
	if !ok {
		return addr
	}
	ip, valid := netip.AddrFromSlice(udp.IP)
	if _, known := r.Public(); known && valid && r.Policy.own(ip.Unmap()) && r.live(udp.Port) {
		return &net.UDPAddr{IP: loopback4, Port: udp.Port}
	}
	return addr
}

func (r *Relay) fromLocal(addr net.Addr) net.Addr {
	udp, ok := addr.(*net.UDPAddr)
	if !ok || !udp.IP.Equal(loopback4) || !r.live(udp.Port) {
		return addr
	}
	if public, known := r.Public(); known {
		return &net.UDPAddr{IP: public, Port: udp.Port}
	}
	return addr
}

type relayConn struct {
	net.PacketConn
	relay  *Relay
	port   int
	bucket atomic.Pointer[Bucket]
}

func (c *relayConn) WriteTo(packet []byte, addr net.Addr) (int, error) {
	if !c.relay.Policy.AllowPeer(addr) {
		c.relay.Counters.PeersDenied.Add(1)
		return len(packet), nil
	}
	if !c.bucket.Load().Allow(len(packet)) {
		c.relay.Counters.Dropped.Add(1)
		return len(packet), nil
	}
	c.relay.Counters.Bytes.Add(uint64(len(packet)))
	return c.PacketConn.WriteTo(packet, c.relay.toLocal(addr))
}

func (c *relayConn) ReadFrom(packet []byte) (int, net.Addr, error) {
	for {
		size, addr, err := c.PacketConn.ReadFrom(packet)
		if err != nil {
			return size, addr, err
		}
		addr = c.relay.fromLocal(addr)
		if !c.relay.Policy.AllowPeer(addr) {
			c.relay.Counters.PeersDenied.Add(1)
			continue
		}
		if !c.bucket.Load().Allow(size) {
			c.relay.Counters.Dropped.Add(1)
			continue
		}
		c.relay.Counters.Bytes.Add(uint64(size))
		return size, addr, nil
	}
}

func (c *relayConn) Close() error {
	c.relay.mu.Lock()
	delete(c.relay.conns, c.port)
	c.relay.mu.Unlock()
	return c.PacketConn.Close()
}

func utoa(n uint64) string { return strconv.FormatUint(n, 10) }
