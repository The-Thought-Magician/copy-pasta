package main

import (
	"net"
	"net/netip"
)

// Addresses a relayed packet may never go to: this machine, the home network, and anything that is not a normal
// public unicast address. The IPv6 list matters only if IPv6 relaying is ever added; today every IPv6 peer is refused.
var blocked = parsePrefixes(
	"0.0.0.0/8",      // "this network"
	"10.0.0.0/8",     // private
	"100.64.0.0/10",  // carrier-grade NAT
	"127.0.0.0/8",    // loopback
	"169.254.0.0/16", // link-local
	"172.16.0.0/12",  // private
	"192.0.0.0/24",   // IETF protocol assignments
	"192.168.0.0/16", // private
	"198.18.0.0/15",  // benchmarking
	"224.0.0.0/4",    // multicast
	"240.0.0.0/4",    // reserved, and the broadcast address
	"::/128",         // unspecified
	"::1/128",        // loopback
	"fc00::/7",       // unique local
	"fe80::/10",      // link-local
	"ff00::/8",       // multicast
	"64:ff9b::/96",   // NAT64: would reach IPv4 private hosts
	"2002::/16",      // 6to4: embeds an IPv4 address
	"2001::/32",      // Teredo: embeds an IPv4 address
)

func parsePrefixes(texts ...string) []netip.Prefix {
	out := make([]netip.Prefix, len(texts))
	for i, text := range texts {
		out[i] = netip.MustParsePrefix(text)
	}
	return out
}

// isBlocked reports whether the address is in a range that no peer may use. An IPv4 address written in IPv6 form
// (::ffff:10.0.0.1) is checked as the IPv4 address it stands for.
func isBlocked(addr netip.Addr) bool {
	addr = addr.Unmap().WithZone("")
	for _, prefix := range blocked {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// Policy decides which peers a relay may talk to.
//
// A peer is allowed when it is a public IPv4 address. The one exception is this server's own public address,
// and only on a port where a relay of this server is open at that moment: a phone and the laptop may each relay through this server, and then the phone's relay
// sends to the laptop's relay address, which is our own public address. Any other port of that address, even one in the relay range that no
// relay holds (another program's ephemeral port can land there), would be a
// service the router forwards to this machine, so it stays closed.
type Policy struct {
	// Own tells whether an address is this server's public address. Nil means no address is.
	Own func(netip.Addr) bool
	// Live tells whether a port is a relay of this server that exists now. Nil means none is.
	Live             func(port int) bool
	MinPort, MaxPort uint16
}

func (p *Policy) own(addr netip.Addr) bool { return p.Own != nil && p.Own(addr) }

// AllowIP is the check at permission time, where only the peer's address is known.
func (p *Policy) AllowIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	return addr.Is4() && (p.own(addr) || !isBlocked(addr))
}

// AllowPeer is the check on every packet, where the port is known too.
func (p *Policy) AllowPeer(addr net.Addr) bool {
	udp, ok := addr.(*net.UDPAddr)
	if !ok {
		return false
	}
	ip, ok := netip.AddrFromSlice(udp.IP)
	if !ok {
		return false
	}
	ip = ip.Unmap()
	if !ip.Is4() {
		return false
	}
	if p.own(ip) {
		return udp.Port >= int(p.MinPort) && udp.Port <= int(p.MaxPort) && p.Live != nil && p.Live(udp.Port)
	}
	return !isBlocked(ip)
}
