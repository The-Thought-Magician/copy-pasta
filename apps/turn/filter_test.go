package main

import (
	"net"
	"net/netip"
	"testing"
)

func TestPolicyRefusesNonPublicPeers(t *testing.T) {
	policy := &Policy{}
	refused := []string{
		"0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255",
		"127.0.0.1", "127.1.2.3", "169.254.169.254", "172.16.0.1", "172.31.255.255",
		"192.168.0.1", "192.168.255.255", "224.0.0.1", "255.255.255.255", "198.18.0.1",
		"::", "::1", "fc00::1", "fdff::1", "fe80::1", "ff02::1", "64:ff9b::a00:1", "2002:a00:1::1", "2001:0:4136:e378::1",
		"::ffff:10.0.0.1", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "2606:4700::1111",
	}
	for _, text := range refused {
		if policy.AllowIP(net.ParseIP(text)) {
			t.Errorf("AllowIP(%s) = true, want false", text)
		}
	}
}

func TestPolicyAllowsPublicIPv4Peers(t *testing.T) {
	policy := &Policy{}
	for _, text := range []string{"8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "192.0.2.1", "198.17.255.255", "198.20.0.1", "203.0.113.9", "::ffff:8.8.8.8"} {
		if !policy.AllowIP(net.ParseIP(text)) {
			t.Errorf("AllowIP(%s) = false, want true", text)
		}
	}
}

func TestPolicyRejectsOddAddresses(t *testing.T) {
	policy := &Policy{}
	if policy.AllowIP(net.IP{1, 2, 3}) {
		t.Error("a malformed address was allowed")
	}
	if policy.AllowIP(nil) {
		t.Error("a missing address was allowed")
	}
	for _, addr := range []net.Addr{&net.TCPAddr{IP: net.ParseIP("8.8.8.8"), Port: 1}, &net.UDPAddr{IP: net.IP{1}, Port: 1}, &net.UDPAddr{IP: net.ParseIP("2606:4700::1111"), Port: 1}} {
		if policy.AllowPeer(addr) {
			t.Errorf("AllowPeer(%v) = true, want false", addr)
		}
	}
}

func TestPolicyOwnAddressOnlyOnRelayPorts(t *testing.T) {
	own := netip.MustParseAddr("203.0.113.5")
	policy := &Policy{Own: func(addr netip.Addr) bool { return addr == own }, MinPort: 49160, MaxPort: 49199}
	at := func(port int) net.Addr { return &net.UDPAddr{IP: net.ParseIP("203.0.113.5"), Port: port} }
	for _, port := range []int{49160, 49180, 49199} {
		if !policy.AllowPeer(at(port)) {
			t.Errorf("own address on relay port %d was refused", port)
		}
	}
	for _, port := range []int{22, 443, 3478, 49159, 49200, 65535} {
		if policy.AllowPeer(at(port)) {
			t.Errorf("own address on port %d was allowed", port)
		}
	}
	if !policy.AllowIP(net.ParseIP("203.0.113.5")) {
		t.Error("own address was refused at permission time")
	}
	if !policy.AllowPeer(&net.UDPAddr{IP: net.ParseIP("8.8.8.8"), Port: 53}) {
		t.Error("another public address was refused")
	}
	if policy.AllowPeer(&net.UDPAddr{IP: net.ParseIP("192.168.1.2"), Port: 49180}) {
		t.Error("the home network was allowed on a relay port")
	}
}
