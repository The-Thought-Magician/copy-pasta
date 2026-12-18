package main

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/netip"
	"strconv"
	"time"

	"github.com/pion/turn/v4"
)

// TestOptions says where to try the server. A transport with an empty address is skipped.
type TestOptions struct {
	Name          string
	Secret        []byte
	Resolve       func(ctx context.Context, name string) ([]netip.Addr, error)
	UDP, TCP, TLS string
	TLSConfig     *tls.Config
	Out           io.Writer
	Timeout       time.Duration
}

const (
	publicPeer  = "192.0.2.1:9"
	privatePeer = "10.0.0.1:9"
)

// RunTest logs in the way the relay does and checks, step by step, what a phone or the laptop would need: the name
// resolves, each transport accepts a connection and a login, an allocation is made, a public peer is accepted and a
// private one refused. It prints one line per step and says whether all of them passed.
func RunTest(o TestOptions) bool {
	if o.Timeout == 0 {
		o.Timeout = 10 * time.Second
	}
	pass := true
	report := func(ok bool, step, detail string) {
		word := "ok    "
		if !ok {
			word, pass = "FAILED", false
		}
		fmt.Fprintf(o.Out, "%s %s %s\n", word, step, detail)
	}
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	found, err := o.Resolve(ctx, o.Name)
	cancel()
	if err != nil || len(found) == 0 {
		report(false, "dns", "the name does not resolve to an IPv4 address; check the dynamic DNS record")
		return false
	}
	report(true, "dns", "the name resolves to "+found[0].String())

	user := strconv.FormatInt(time.Now().Add(5*time.Minute).Unix(), 10) + ":test"
	login := credential{user: user, password: Password(o.Secret, user), realm: o.Name}
	for _, step := range []struct{ label, kind, addr string }{{"udp", "udp", o.UDP}, {"tcp", "tcp", o.TCP}, {"tls", "tls", o.TLS}} {
		if step.addr == "" {
			continue
		}
		stage, detail, err := login.try(step.kind, step.addr, o.TLSConfig, o.Timeout, found)
		if err != nil {
			report(false, step.label, stage+": "+err.Error())
			continue
		}
		report(true, step.label, detail)
	}
	return pass
}

type credential struct{ user, password, realm string }

// try returns the stage that failed (connect, login, allocate, relay, filter) with the error.
func (c credential) try(kind, addr string, config *tls.Config, timeout time.Duration, expected []netip.Addr) (string, string, error) {
	var packets net.PacketConn
	dialer := net.Dialer{Timeout: timeout}
	switch kind {
	case "udp":
		conn, err := net.ListenPacket("udp4", ":0")
		if err != nil {
			return "connect", "", err
		}
		packets = conn
	case "tcp":
		conn, err := dialer.Dial("tcp4", addr)
		if err != nil {
			return "connect", "", err
		}
		packets = turn.NewSTUNConn(conn)
	default:
		if config == nil {
			config = &tls.Config{ServerName: c.realm, MinVersion: tls.VersionTLS12}
		}
		conn, err := (&tls.Dialer{NetDialer: &dialer, Config: config}).DialContext(context.Background(), "tcp4", addr)
		if err != nil {
			return "connect", "", fmt.Errorf("TLS did not start (no certificate yet, or port 443 is not forwarded): %w", err)
		}
		packets = turn.NewSTUNConn(conn)
	}
	client, err := turn.NewClient(&turn.ClientConfig{
		STUNServerAddr: addr, TURNServerAddr: addr, Conn: packets,
		Username: c.user, Password: c.password, Realm: c.realm, LoggerFactory: quietLogs{}, RTO: timeout / 4,
	})
	if err != nil {
		_ = packets.Close()
		return "connect", "", err
	}
	defer client.Close()
	if err := client.Listen(); err != nil {
		return "connect", "", err
	}
	relayed, err := client.Allocate()
	if err != nil {
		return "login", "", fmt.Errorf("%w (the secret here and on the relay must be the same)", err)
	}
	defer relayed.Close()
	host, _, _ := net.SplitHostPort(relayed.LocalAddr().String())
	relayIP, _ := netip.ParseAddr(host)
	matches := false
	for _, one := range expected {
		matches = matches || one == relayIP
	}
	if !matches {
		return "allocate", "", fmt.Errorf("the server hands out %s, which is not the address of the name", host)
	}
	if _, err := relayed.WriteTo([]byte("x"), mustUDP(publicPeer)); err != nil {
		return "relay", "", fmt.Errorf("a public peer was refused: %w", err)
	}
	if _, err := relayed.WriteTo([]byte("x"), mustUDP(privatePeer)); err == nil {
		return "filter", "", fmt.Errorf("a private peer was accepted")
	}
	return "", "allocation made, a public peer is accepted and a private one is refused", nil
}

func mustUDP(text string) *net.UDPAddr {
	addr, _ := net.ResolveUDPAddr("udp4", text)
	return addr
}
