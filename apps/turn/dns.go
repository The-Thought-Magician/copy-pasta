package main

import (
	"context"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"
)

// Follower keeps the public address of this server: the IPv4 address its name points to. The agent updates the
// name when the home address changes, so the server asks the name again every few minutes.
type Follower struct {
	Name   string
	Lookup func(ctx context.Context, name string) ([]netip.Addr, error)
	cur    atomic.Pointer[netip.Addr]
	// Now is the clock; nil means time.Now.
	Now  func() time.Time
	mu   sync.Mutex
	seen map[netip.Addr]time.Time
}

// ownFor is how long an address the name once pointed to still counts as this server's own. After the home address
// changes, the old one may be given to someone else, but until then, and for a day after, it must not be reachable
// as an ordinary public peer, which would let a relay hairpin to services the router forwards.
const ownFor = 24 * time.Hour

func (f *Follower) now() time.Time {
	if f.Now != nil {
		return f.Now()
	}
	return time.Now()
}

// Owns tells whether the name pointed to this address within the last day.
func (f *Follower) Owns(addr netip.Addr) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	at, ok := f.seen[addr.Unmap()]
	return ok && f.now().Sub(at) < ownFor
}

func (f *Follower) remember(addr netip.Addr) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.seen == nil {
		f.seen = map[netip.Addr]time.Time{}
	}
	f.seen[addr] = f.now()
}

func systemLookup(ctx context.Context, name string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip4", name)
}

// Refresh looks the name up once. A failed or odd answer keeps the last good address; it reports whether the
// address changed.
func (f *Follower) Refresh(ctx context.Context) bool {
	found, err := f.Lookup(ctx, f.Name)
	if err != nil {
		return false
	}
	changed, chosen := false, false
	for _, addr := range found {
		addr = addr.Unmap()
		if !addr.Is4() || isBlocked(addr) {
			continue
		}
		f.remember(addr)
		if !chosen {
			chosen = true
			old := f.cur.Swap(&addr)
			changed = old == nil || *old != addr
		}
	}
	return changed
}

func (f *Follower) Current() (netip.Addr, bool) {
	if addr := f.cur.Load(); addr != nil {
		return *addr, true
	}
	return netip.Addr{}, false
}

// Run refreshes until the context ends.
func (f *Follower) Run(ctx context.Context, every time.Duration, changed func()) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			lookup, cancel := context.WithTimeout(ctx, 10*time.Second)
			if f.Refresh(lookup) && changed != nil {
				changed()
			}
			cancel()
		}
	}
}
