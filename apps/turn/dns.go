package main

import (
	"context"
	"net"
	"net/netip"
	"sync/atomic"
	"time"
)

// Follower keeps the public address of this server: the IPv4 address its name points to. The agent updates the
// name when the home address changes, so the server asks the name again every few minutes.
type Follower struct {
	Name   string
	Lookup func(ctx context.Context, name string) ([]netip.Addr, error)
	cur    atomic.Pointer[netip.Addr]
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
	for _, addr := range found {
		addr = addr.Unmap()
		if addr.Is4() && !isBlocked(addr) {
			old := f.cur.Swap(&addr)
			return old == nil || *old != addr
		}
	}
	return false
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
