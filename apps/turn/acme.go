package main

import (
	"context"
	"crypto/tls"
	"net"
	"slices"
	"strconv"
	"time"

	"golang.org/x/crypto/acme/autocert"
)

// newACME returns the TLS configuration for TURN over TLS. The certificate comes from Let's Encrypt through the
// TLS-ALPN-01 challenge, which is answered on the same port as TURN, and is kept in `cache`.
func newACME(name, cache string) *tls.Config {
	manager := &autocert.Manager{
		Prompt:     autocert.AcceptTOS,
		HostPolicy: autocert.HostWhitelist(name),
		Cache:      autocert.DirCache(cache),
	}
	challenge := manager.TLSConfig()
	challenge.NextProtos = []string{acmeProtocol}
	return &tls.Config{
		MinVersion:     tls.VersionTLS12,
		GetCertificate: manager.GetCertificate,
		// Only the certificate authority offers the challenge protocol; TURN clients offer none, or their own.
		GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			if slices.Contains(hello.SupportedProtos, acmeProtocol) {
				return challenge, nil
			}
			return nil, nil
		},
	}
}

// warm asks for the certificate through the server's own TLS port, so that it is issued (and later renewed) without
// waiting for the first client. Without a certificate TLS handshakes fail and the other transports are unaffected.
func warm(ctx context.Context, name string, addr net.Addr, log *Log) {
	delay := 10 * time.Second
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		dialer := tls.Dialer{Config: &tls.Config{ServerName: name, InsecureSkipVerify: true}} //nolint:gosec // only triggers issuing
		attempt, cancel := context.WithTimeout(ctx, 2*time.Minute)
		conn, err := dialer.DialContext(attempt, "tcp", loopback(addr))
		cancel()
		if err == nil {
			_ = conn.Close()
			log.Printf("tls certificate ready")
			delay = 12 * time.Hour
			continue
		}
		log.Printf("tls certificate not ready; trying again in an hour")
		delay = time.Hour
	}
}

func loopback(addr net.Addr) string {
	if tcp, ok := addr.(*net.TCPAddr); ok {
		return net.JoinHostPort("127.0.0.1", strconv.Itoa(tcp.Port))
	}
	return addr.String()
}
