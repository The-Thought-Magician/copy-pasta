package main

import (
	"crypto/tls"
	"net"
	"sync"
	"time"
)

// limitListener allows at most `max` connections at once, so that a flood of idle connections cannot use up memory.
func limitListener(inner net.Listener, max int) net.Listener {
	return &limited{Listener: inner, slots: make(chan struct{}, max)}
}

type limited struct {
	net.Listener
	slots chan struct{}
}

func (l *limited) Accept() (net.Conn, error) {
	l.slots <- struct{}{}
	conn, err := l.Listener.Accept()
	if err != nil {
		<-l.slots
		return nil, err
	}
	return &slotConn{Conn: conn, release: func() { <-l.slots }}, nil
}

type slotConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *slotConn) Close() error {
	c.once.Do(c.release)
	return c.Conn.Close()
}

const acmeProtocol = "acme-tls/1"

// tlsListener runs the TLS handshake of each connection on its own goroutine, so that one slow client cannot stall
// the accept loop. A connection that negotiated the ACME challenge protocol is the certificate authority checking
// that this server owns its name: the handshake alone proves it, so the connection is closed and TURN never sees it.
type tlsListener struct {
	inner   net.Listener
	config  *tls.Config
	timeout time.Duration
	ready   chan net.Conn
	done    chan struct{}
	once    sync.Once
}

func newTLSListener(inner net.Listener, config *tls.Config, timeout time.Duration) net.Listener {
	l := &tlsListener{inner: inner, config: config, timeout: timeout, ready: make(chan net.Conn), done: make(chan struct{})}
	go l.loop()
	return l
}

func (l *tlsListener) loop() {
	for {
		raw, err := l.inner.Accept()
		if err != nil {
			l.once.Do(func() { close(l.done) })
			return
		}
		go l.handshake(raw)
	}
}

func (l *tlsListener) handshake(raw net.Conn) {
	conn := tls.Server(raw, l.config)
	_ = conn.SetDeadline(time.Now().Add(l.timeout))
	if err := conn.Handshake(); err != nil || conn.ConnectionState().NegotiatedProtocol == acmeProtocol {
		_ = conn.Close()
		return
	}
	_ = conn.SetDeadline(time.Time{})
	select {
	case l.ready <- conn:
	case <-l.done:
		_ = conn.Close()
	}
}

func (l *tlsListener) Accept() (net.Conn, error) {
	select {
	case conn := <-l.ready:
		return conn, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}

func (l *tlsListener) Close() error {
	l.once.Do(func() { close(l.done) })
	return l.inner.Close()
}

func (l *tlsListener) Addr() net.Addr { return l.inner.Addr() }
