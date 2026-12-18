package main

import (
	"context"
	"crypto/tls"
	"io"
	"net"
	"testing"
	"time"
)

func TestTLSListenerHandsOnTurnClientsAndClosesChallenges(t *testing.T) {
	cert, pool := selfSigned(t)
	config := &tls.Config{Certificates: []tls.Certificate{cert}, NextProtos: []string{acmeProtocol}, MinVersion: tls.VersionTLS12}
	inner, _ := net.Listen("tcp4", "127.0.0.1:0")
	listener := newTLSListener(limitListener(inner, 4), config, 2*time.Second)
	defer listener.Close()

	// The certificate authority's check: the handshake succeeds and the connection never reaches TURN.
	challenge, err := tls.Dial("tcp4", listener.Addr().String(), &tls.Config{RootCAs: pool, ServerName: "turn.example.com", NextProtos: []string{acmeProtocol}})
	if err != nil {
		t.Fatal(err)
	}
	if challenge.ConnectionState().NegotiatedProtocol != acmeProtocol {
		t.Errorf("negotiated %q", challenge.ConnectionState().NegotiatedProtocol)
	}
	// A TURN client offers no protocol and is handed on.
	client, err := tls.Dial("tcp4", listener.Addr().String(), &tls.Config{RootCAs: pool, ServerName: "turn.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	accepted := make(chan net.Conn, 1)
	go func() { conn, _ := listener.Accept(); accepted <- conn }()
	var served net.Conn
	select {
	case served = <-accepted:
	case <-time.After(3 * time.Second):
		t.Fatal("the TURN connection was not handed on")
	}
	_, _ = client.Write([]byte("hi"))
	buf := make([]byte, 2)
	if _, err := io.ReadFull(served, buf); err != nil || string(buf) != "hi" {
		t.Errorf("read %q: %v", buf, err)
	}
	_ = challenge.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := challenge.Read(buf); err == nil {
		t.Error("the challenge connection stayed open")
	}
	_ = served.Close()
	_ = client.Close()
}

func TestTLSListenerDropsAClientThatNeverShakesHands(t *testing.T) {
	cert, _ := selfSigned(t)
	inner, _ := net.Listen("tcp4", "127.0.0.1:0")
	listener := newTLSListener(inner, &tls.Config{Certificates: []tls.Certificate{cert}}, 100*time.Millisecond)
	slow, _ := net.Dial("tcp4", listener.Addr().String())
	defer slow.Close()
	_ = slow.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := slow.Read(make([]byte, 1)); err == nil {
		t.Error("no data should come from the server")
	} else if ne, ok := err.(net.Error); ok && ne.Timeout() {
		t.Error("the silent connection was not closed")
	}
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := listener.Accept(); err == nil {
		t.Error("Accept worked after Close")
	}
}

func TestTLSListenerClosesAHandshakeThatFinishesAfterClose(t *testing.T) {
	cert, pool := selfSigned(t)
	inner, _ := net.Listen("tcp4", "127.0.0.1:0")
	listener := newTLSListener(inner, &tls.Config{Certificates: []tls.Certificate{cert}}, 2*time.Second)
	go func() {
		time.Sleep(50 * time.Millisecond)
		_ = listener.Close()
	}()
	conn, err := tls.Dial("tcp4", listener.Addr().String(), &tls.Config{RootCAs: pool, ServerName: "turn.example.com"})
	if err == nil {
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _ = conn.Read(make([]byte, 1))
		_ = conn.Close()
	}
}

func TestLimitListenerFreesASlotWhenAConnectionCloses(t *testing.T) {
	inner, _ := net.Listen("tcp4", "127.0.0.1:0")
	listener := limitListener(inner, 1)
	defer listener.Close()
	go func() {
		for {
			conn, err := net.Dial("tcp4", listener.Addr().String())
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	first, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	second := make(chan struct{})
	go func() { conn, _ := listener.Accept(); _ = conn.Close(); close(second) }()
	select {
	case <-second:
		t.Fatal("a second connection was accepted past the limit")
	case <-time.After(150 * time.Millisecond):
	}
	_ = first.Close()
	_ = first.Close()
	select {
	case <-second:
	case <-time.After(3 * time.Second):
		t.Fatal("the slot was not freed")
	}
}

func TestACMEConfigOffersTheChallengeOnlyToThoseWhoAskForIt(t *testing.T) {
	config := newACME("turn.example.com", t.TempDir())
	plain, err := config.GetConfigForClient(&tls.ClientHelloInfo{SupportedProtos: []string{"h2"}})
	if err != nil || plain != nil {
		t.Errorf("a normal client got %v %v", plain, err)
	}
	none, err := config.GetConfigForClient(&tls.ClientHelloInfo{})
	if err != nil || none != nil {
		t.Errorf("a TURN client got %v %v", none, err)
	}
	challenge, err := config.GetConfigForClient(&tls.ClientHelloInfo{SupportedProtos: []string{acmeProtocol}})
	if err != nil || challenge == nil || len(challenge.NextProtos) != 1 || challenge.NextProtos[0] != acmeProtocol {
		t.Errorf("the certificate authority got %v %v", challenge, err)
	}
}

func TestWarmStopsWhenTold(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		warm(ctx, "turn.example.com", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 1}, nil)
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("warm did not stop")
	}
}

func TestLoopbackKeepsOnlyThePort(t *testing.T) {
	if got := loopback(&net.TCPAddr{IP: net.IPv4(192, 168, 1, 2), Port: 443}); got != "127.0.0.1:443" {
		t.Errorf("loopback = %q", got)
	}
	if got := loopback(&net.UDPAddr{IP: net.IPv4(1, 2, 3, 4), Port: 5}); got != "1.2.3.4:5" {
		t.Errorf("loopback = %q", got)
	}
}
