package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"net/netip"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/pion/turn/v4"
)

var secret = []byte("0123456789abcdef0123")

// selfSigned makes a certificate for turn.example.com and the pool that trusts it.
func selfSigned(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "turn.example.com"}, DNSNames: []string{"turn.example.com"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, pool
}

// freeRange finds a block of relay ports nobody is using.
func freeRange(t *testing.T, size int) (uint16, uint16) {
	t.Helper()
	for base := 41000; base < 60000; base += 50 {
		var held []net.PacketConn
		ok := true
		for port := base; port < base+size; port++ {
			conn, err := net.ListenPacket("udp4", ":"+strconv.Itoa(port))
			if err != nil {
				ok = false
				break
			}
			held = append(held, conn)
		}
		for _, conn := range held {
			_ = conn.Close()
		}
		if ok {
			return uint16(base), uint16(base + size - 1)
		}
	}
	t.Fatal("no free ports")
	return 0, 0
}

type testServer struct {
	*Server
	log     *Log
	logPath string
	pool    *x509.CertPool
	min     uint16
	max     uint16
}

func startServer(t *testing.T, tune func(*Config)) *testServer {
	t.Helper()
	min, max := freeRange(t, 8)
	cert, pool := selfSigned(t)
	logPath := filepath.Join(t.TempDir(), "turn.log")
	log, err := OpenLog(logPath, 1<<20, 1)
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{
		Name: "turn.example.com", Secret: secret, MinPort: min, MaxPort: max,
		UDPAddr: "127.0.0.1:0", TCPAddr: "127.0.0.1:0", TLSAddr: "127.0.0.1:0",
		TLS:    &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12},
		Public: func() (net.IP, bool) { return net.IPv4(127, 0, 0, 1), true },
		Limits: &Limits{MaxAllocations: 3, UserBytesPerSecond: 1 << 20, TotalBytesPerSecond: 1 << 20},
		Log:    log,
	}
	if tune != nil {
		tune(&cfg)
	}
	server, err := Start(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close(); _ = log.Close() })
	return &testServer{Server: server, log: log, logPath: logPath, pool: pool, min: min, max: max}
}

func login(id string) credential {
	user := strconv.FormatInt(time.Now().Add(5*time.Minute).Unix(), 10) + ":" + id
	return credential{user: user, password: Password(secret, user), realm: "turn.example.com"}
}

// connect returns a TURN client on UDP.
func connect(t *testing.T, server net.Addr, c credential) *turn.Client {
	t.Helper()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	client, err := turn.NewClient(&turn.ClientConfig{
		STUNServerAddr: server.String(), TURNServerAddr: server.String(), Conn: conn,
		Username: c.user, Password: c.password, Realm: c.realm, LoggerFactory: quietLogs{}, RTO: 500 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Listen(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

func TestServerRunsTheWholeCheckOnEveryTransport(t *testing.T) {
	server := startServer(t, nil)
	var out bytes.Buffer
	ok := RunTest(TestOptions{
		Name: "turn.example.com", Secret: secret, Out: &out, Timeout: 5 * time.Second,
		Resolve: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
		UDP: server.UDP.String(), TCP: server.TCP.String(), TLS: server.TLS.String(),
		TLSConfig: &tls.Config{RootCAs: server.pool, ServerName: "turn.example.com"},
	})
	if !ok {
		t.Fatalf("the check failed:\n%s", out.String())
	}
	for _, step := range []string{"dns", "udp", "tcp", "tls"} {
		if !strings.Contains(out.String(), "ok     "+step) {
			t.Errorf("no ok line for %s:\n%s", step, out.String())
		}
	}
}

func TestServerRefusesAWrongSecret(t *testing.T) {
	server := startServer(t, nil)
	var out bytes.Buffer
	ok := RunTest(TestOptions{
		Name: "turn.example.com", Secret: []byte("another-secret-0123456"), Out: &out, Timeout: 3 * time.Second,
		Resolve: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
		UDP: server.UDP.String(),
	})
	if ok || !strings.Contains(out.String(), "FAILED udp login") {
		t.Errorf("a wrong secret was accepted:\n%s", out.String())
	}
	if server.Counters.AuthFailures.Load() == 0 {
		t.Error("the failed login was not counted")
	}
}

func TestServerRefusesAnExpiredLogin(t *testing.T) {
	server := startServer(t, nil)
	user := strconv.FormatInt(time.Now().Add(-time.Minute).Unix(), 10) + ":late"
	conn, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	client, _ := turn.NewClient(&turn.ClientConfig{
		STUNServerAddr: server.UDP.String(), TURNServerAddr: server.UDP.String(), Conn: conn,
		Username: user, Password: Password(secret, user), Realm: "turn.example.com", LoggerFactory: quietLogs{}, RTO: 300 * time.Millisecond,
	})
	defer client.Close()
	_ = client.Listen()
	if relayed, err := client.Allocate(); err == nil {
		_ = relayed.Close()
		t.Error("an expired login got an allocation")
	}
}

func TestPhoneAndLaptopRelayToEachOtherAndNothingElse(t *testing.T) {
	server := startServer(t, nil)
	phone, laptop := connect(t, server.UDP, login("phone")), connect(t, server.UDP, login("laptop"))
	phoneRelay, err := phone.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	laptopRelay, err := laptop.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	// The relayed address is the public one (here 127.0.0.1) on a port of the relay range.
	port := laptopRelay.LocalAddr().(*net.UDPAddr).Port
	if port < int(server.min) || port > int(server.max) {
		t.Errorf("relay port %d is outside %d-%d", port, server.min, server.max)
	}

	// The laptop lets the phone's relay in, then the phone's relay sends to the laptop's.
	_, _ = laptopRelay.WriteTo([]byte("hello"), phoneRelay.LocalAddr())
	if _, err := phoneRelay.WriteTo([]byte("ping"), laptopRelay.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	_ = laptopRelay.SetReadDeadline(time.Now().Add(3 * time.Second))
	buffer := make([]byte, 100)
	size, from, err := laptopRelay.ReadFrom(buffer)
	if err != nil || string(buffer[:size]) != "ping" || from.(*net.UDPAddr).Port != phoneRelay.LocalAddr().(*net.UDPAddr).Port {
		t.Fatalf("read %q from %v: %v", buffer[:size], from, err)
	}

	// Another service on the same address, outside the relay range, must not hear anything.
	service, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	defer service.Close()
	before := server.Counters.PeersDenied.Load()
	_, _ = phoneRelay.WriteTo([]byte("probe"), service.LocalAddr())
	_ = service.SetReadDeadline(time.Now().Add(400 * time.Millisecond))
	if size, _, err := service.ReadFrom(buffer); err == nil {
		t.Errorf("a service outside the relay range received %q", buffer[:size])
	}
	if server.Counters.PeersDenied.Load() == before {
		t.Error("the refused packet was not counted")
	}

	// The home network and the machine itself are refused when the permission is asked for.
	for _, peer := range []string{"10.1.2.3:80", "192.168.1.1:80", "169.254.169.254:80", "100.64.0.1:80", "172.16.0.1:80"} {
		if _, err := phoneRelay.WriteTo([]byte("x"), mustUDP(peer)); err == nil {
			t.Errorf("a peer in %s was accepted", peer)
		}
	}
	if _, err := phoneRelay.WriteTo([]byte("x"), mustUDP("198.51.100.1:80")); err != nil {
		t.Errorf("a public peer was refused: %v", err)
	}
}

func TestServerStopsAnAllocationPastTheQuota(t *testing.T) {
	server := startServer(t, nil)
	var held []net.PacketConn
	for i := range 3 {
		relayed, err := connect(t, server.UDP, login("phone")).Allocate()
		if err != nil {
			t.Fatalf("allocation %d: %v", i, err)
		}
		held = append(held, relayed)
	}
	if relayed, err := connect(t, server.UDP, login("phone")).Allocate(); err == nil {
		_ = relayed.Close()
		t.Error("a fourth allocation was made")
	}
	if relayed, err := connect(t, server.UDP, login("laptop")).Allocate(); err != nil {
		t.Errorf("another login was refused: %v", err)
	} else {
		_ = relayed.Close()
	}
	if server.Counters.QuotaRefused.Load() == 0 {
		t.Error("the refusal was not counted")
	}
	_ = held[0].Close()
	deadline := time.Now().Add(3 * time.Second)
	for server.Limits.Admit(login("phone").user) == false && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if !server.Limits.Admit(login("phone").user) {
		t.Error("closing an allocation did not free its place")
	}
}

func TestServerCapsBandwidth(t *testing.T) {
	server := startServer(t, func(cfg *Config) {
		cfg.Limits = &Limits{MaxAllocations: 3, UserBytesPerSecond: 2000, TotalBytesPerSecond: 1 << 20}
	})
	sender, receiver := connect(t, server.UDP, login("a")), connect(t, server.UDP, login("b"))
	from, err := sender.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	to, err := receiver.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = to.WriteTo([]byte("open"), from.LocalAddr())
	chunk := make([]byte, 1000)
	for range 200 {
		_, _ = from.WriteTo(chunk, to.LocalAddr())
	}
	if server.Counters.Dropped.Load() == 0 {
		t.Error("nothing was dropped past the cap")
	}
}

func TestServerStartsWithTheTransportsThatOpen(t *testing.T) {
	taken, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	defer taken.Close()
	server := startServer(t, func(cfg *Config) { cfg.UDPAddr = taken.LocalAddr().String(); cfg.TLS = nil })
	if server.UDP != nil || server.TCP == nil || server.TLS != nil {
		t.Errorf("udp %v tcp %v tls %v", server.UDP, server.TCP, server.TLS)
	}
	logged, _ := readLog(server.logPath)
	if !strings.Contains(logged, "udp listener not started") || !strings.Contains(logged, "started udp=false tcp=true tls=false") {
		t.Errorf("log:\n%s", logged)
	}
	if _, err := Start(Config{Name: "x", Public: func() (net.IP, bool) { return nil, false }, Limits: &Limits{}}); err == nil {
		t.Error("a server with nothing to listen on started")
	}
}

func TestServerAllocatesNothingWithoutAPublicAddress(t *testing.T) {
	known := false
	server := startServer(t, func(cfg *Config) {
		cfg.Public = func() (net.IP, bool) { return net.IPv4(127, 0, 0, 1), known }
	})
	if relayed, err := connect(t, server.UDP, login("a")).Allocate(); err == nil {
		_ = relayed.Close()
		t.Error("an allocation was made with no public address")
	}
	known = true
	relayed, err := connect(t, server.UDP, login("a")).Allocate()
	if err != nil {
		t.Fatal(err)
	}
	_ = relayed.Close()
}

func TestServerSummaryHasCountsOnly(t *testing.T) {
	server := startServer(t, nil)
	relayed, err := connect(t, server.UDP, login("a")).Allocate()
	if err != nil {
		t.Fatal(err)
	}
	defer relayed.Close()
	summary := server.Summary()
	if !strings.Contains(summary, "allocations=1") || !strings.Contains(summary, "active=1") || strings.Contains(summary, "127.0.0.1") {
		t.Errorf("summary %q", summary)
	}
}

func TestRelayRefusesWhatItDoesNotOffer(t *testing.T) {
	min, max := freeRange(t, 2)
	relay := &Relay{Policy: &Policy{MinPort: min, MaxPort: max}, Counters: &Counters{}, Public: func() (net.IP, bool) { return net.IPv4(127, 0, 0, 1), true }}
	if err := relay.Validate(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := relay.AllocatePacketConn("udp4", 5000); err == nil {
		t.Error("a requested port was honoured")
	}
	if _, _, err := relay.AllocateConn("tcp4", 0); err == nil {
		t.Error("a TCP allocation was made")
	}
	var conns []net.PacketConn
	for range 2 {
		conn, addr, err := relay.AllocatePacketConn("udp4", 0)
		if err != nil {
			t.Fatal(err)
		}
		if port := addr.(*net.UDPAddr).Port; port < int(min) || port > int(max) {
			t.Errorf("port %d", port)
		}
		conns = append(conns, conn)
	}
	if _, _, err := relay.AllocatePacketConn("udp4", 0); err == nil {
		t.Error("an allocation was made with every port in use")
	}
	for _, conn := range conns {
		_ = conn.Close()
	}
	bad := &Relay{Policy: &Policy{MinPort: 0, MaxPort: 5}}
	if bad.Validate() == nil {
		t.Error("a bad range was valid")
	}
	relay.Attach(1, nil)
}

// With a real home address the relays' packets would go out to the router and back. They must arrive without the
// router: over loopback, shown to the receiver with the public address, and only between live relay ports.
func TestRelaysReachEachOtherWithoutTheRouter(t *testing.T) {
	server := startServer(t, func(cfg *Config) {
		cfg.Public = func() (net.IP, bool) { return net.IPv4(203, 0, 113, 5), true }
	})
	phone, laptop := connect(t, server.UDP, login("phone")), connect(t, server.UDP, login("laptop"))
	phoneRelay, err := phone.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	laptopRelay, err := laptop.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	if got := laptopRelay.LocalAddr().(*net.UDPAddr).IP.String(); got != "203.0.113.5" {
		t.Fatalf("the relayed address is %s, want the public one", got)
	}
	_, _ = laptopRelay.WriteTo([]byte("hello"), phoneRelay.LocalAddr())
	if _, err := phoneRelay.WriteTo([]byte("ping"), laptopRelay.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	_ = laptopRelay.SetReadDeadline(time.Now().Add(3 * time.Second))
	buffer := make([]byte, 100)
	size, from, err := laptopRelay.ReadFrom(buffer)
	if err != nil || string(buffer[:size]) != "ping" || from.String() != phoneRelay.LocalAddr().String() {
		t.Fatalf("read %q from %v: %v", buffer[:size], from, err)
	}

	// A service on the machine, outside the relay range, still hears nothing, by either address.
	service, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	defer service.Close()
	port := service.LocalAddr().(*net.UDPAddr).Port
	for _, target := range []net.Addr{&net.UDPAddr{IP: net.IPv4(203, 0, 113, 5), Port: port}, service.LocalAddr()} {
		_, _ = phoneRelay.WriteTo([]byte("probe"), target)
	}
	_ = service.SetReadDeadline(time.Now().Add(400 * time.Millisecond))
	if _, _, err := service.ReadFrom(buffer); err == nil {
		t.Error("a service outside the relay range heard a relay")
	}
	// And nothing on loopback can pose as a relay: a packet from a port that is not a live relay is dropped.
	outsider, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	defer outsider.Close()
	_, _ = outsider.WriteTo([]byte("spoof"), mustUDP("127.0.0.1:"+strconv.Itoa(laptopRelay.LocalAddr().(*net.UDPAddr).Port)))
	_ = laptopRelay.SetReadDeadline(time.Now().Add(400 * time.Millisecond))
	if size, _, err := laptopRelay.ReadFrom(buffer); err == nil {
		t.Errorf("a loopback packet from outside the relays was delivered: %q", buffer[:size])
	}
}

func TestRelayTranslatesOnlyLiveRelayPorts(t *testing.T) {
	min, max := freeRange(t, 2)
	own := net.IPv4(203, 0, 113, 5)
	known := true
	relay := &Relay{
		Policy:   &Policy{Own: func(a netip.Addr) bool { return a == netip.MustParseAddr("203.0.113.5") }, MinPort: min, MaxPort: max},
		Counters: &Counters{},
		Public:   func() (net.IP, bool) { return own, known },
	}
	conn, addr, err := relay.AllocatePacketConn("udp4", 0)
	if err != nil {
		t.Fatal(err)
	}
	port := addr.(*net.UDPAddr).Port
	live := &net.UDPAddr{IP: own, Port: port}
	if got := relay.toLocal(live).(*net.UDPAddr); !got.IP.Equal(loopback4) || got.Port != port {
		t.Errorf("toLocal = %v", got)
	}
	if got := relay.fromLocal(&net.UDPAddr{IP: loopback4, Port: port}).(*net.UDPAddr); !got.IP.Equal(own) {
		t.Errorf("fromLocal = %v", got)
	}
	for _, addr := range []net.Addr{
		&net.UDPAddr{IP: own, Port: int(max) + 100},
		&net.UDPAddr{IP: net.IPv4(8, 8, 8, 8), Port: port},
		&net.TCPAddr{IP: own, Port: port},
	} {
		if relay.toLocal(addr) != addr {
			t.Errorf("toLocal changed %v", addr)
		}
	}
	for _, addr := range []net.Addr{
		&net.UDPAddr{IP: loopback4, Port: int(max) + 100},
		&net.UDPAddr{IP: net.IPv4(8, 8, 8, 8), Port: port},
		&net.TCPAddr{IP: loopback4, Port: port},
	} {
		if relay.fromLocal(addr) != addr {
			t.Errorf("fromLocal changed %v", addr)
		}
	}
	known = false
	if relay.toLocal(live) != net.Addr(live) {
		t.Error("toLocal changed an address with no public address known")
	}
	local := &net.UDPAddr{IP: loopback4, Port: port}
	if relay.fromLocal(local) != net.Addr(local) {
		t.Error("fromLocal changed an address with no public address known")
	}
	_ = conn.Close()
	known = true
	if relay.toLocal(live) != net.Addr(live) {
		t.Error("a closed relay port was still translated")
	}
}

func TestServerCountsAnOldAddressAsOwn(t *testing.T) {
	old := netip.MustParseAddr("198.51.100.77")
	server := startServer(t, func(cfg *Config) {
		cfg.Public = func() (net.IP, bool) { return net.IPv4(203, 0, 113, 5), true }
		cfg.Owns = func(addr netip.Addr) bool { return addr == old }
	})
	relayed, err := connect(t, server.UDP, login("a")).Allocate()
	if err != nil {
		t.Fatal(err)
	}
	defer relayed.Close()
	// The old address is a peer only on a live relay port, so a service on another port is not reachable through it.
	service, _ := net.ListenPacket("udp4", "127.0.0.1:0")
	defer service.Close()
	// The server picks its relay port at random, so take one it did not pick.
	unused := int(server.min)
	if relayed.LocalAddr().(*net.UDPAddr).Port == unused {
		unused++
	}
	before := server.Counters.PeersDenied.Load()
	_, _ = relayed.WriteTo([]byte("probe"), &net.UDPAddr{IP: net.ParseIP("198.51.100.77"), Port: unused})
	_, _ = relayed.WriteTo([]byte("probe"), &net.UDPAddr{IP: net.ParseIP("198.51.100.77"), Port: service.LocalAddr().(*net.UDPAddr).Port})
	deadline := time.Now().Add(2 * time.Second)
	for server.Counters.PeersDenied.Load() < before+2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if server.Counters.PeersDenied.Load() < before+2 {
		t.Error("packets to the old address on ports that are not live relays were not refused")
	}
}
