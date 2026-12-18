package main

import (
	"net"
	"strings"
	"sync"

	"golang.org/x/time/rate"
)

// Limits holds what each login (the id in the user name) may use: a number of allocations and a share of bandwidth.
// A login is one phone or one laptop; all its allocations share one bandwidth bucket, and one bucket caps the whole
// server so that a busy phone cannot fill the home uplink.
type Limits struct {
	MaxAllocations int
	// UserBytesPerSecond and TotalBytesPerSecond cap the relayed traffic in both directions together.
	UserBytesPerSecond  int
	TotalBytesPerSecond int

	mu    sync.Mutex
	users map[string]*account
	total *rate.Limiter
}

type account struct {
	allocations map[string]struct{}
	bucket      *rate.Limiter
}

// userID is the id part of "<expiry>:<id>"; the expiry changes with every login, the id does not.
func userID(username string) string {
	_, id, _ := strings.Cut(username, ":")
	return id
}

func allocationKey(src, dst net.Addr, protocol string) string {
	return protocol + "|" + src.String() + "|" + dst.String()
}

func burst(bytesPerSecond int) int { return max(bytesPerSecond/4, 64*1024) }

// Admit says whether a login may open one more allocation.
func (l *Limits) Admit(username string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	account, known := l.users[userID(username)]
	return !known || len(account.allocations) < l.MaxAllocations
}

// Add records an allocation and returns the bucket for its traffic.
func (l *Limits) Add(username string, src, dst net.Addr, protocol string) *Bucket {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.users == nil {
		l.users = map[string]*account{}
		l.total = rate.NewLimiter(rate.Limit(l.TotalBytesPerSecond), burst(l.TotalBytesPerSecond))
	}
	id := userID(username)
	entry, known := l.users[id]
	if !known {
		entry = &account{
			allocations: map[string]struct{}{},
			bucket:      rate.NewLimiter(rate.Limit(l.UserBytesPerSecond), burst(l.UserBytesPerSecond)),
		}
		l.users[id] = entry
	}
	entry.allocations[allocationKey(src, dst, protocol)] = struct{}{}
	return &Bucket{user: entry.bucket, total: l.total}
}

// Remove forgets an allocation, and the login with it when it has no more.
func (l *Limits) Remove(username string, src, dst net.Addr, protocol string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	id := userID(username)
	entry, known := l.users[id]
	if !known {
		return
	}
	delete(entry.allocations, allocationKey(src, dst, protocol))
	if len(entry.allocations) == 0 {
		delete(l.users, id)
	}
}

// Active is the number of allocations now open.
func (l *Limits) Active() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	count := 0
	for _, entry := range l.users {
		count += len(entry.allocations)
	}
	return count
}

// Bucket takes bytes from the login's share and the server's share. A packet that does not fit is dropped, which is
// what UDP does anyway when a link is full.
type Bucket struct {
	user, total *rate.Limiter
}

func (b *Bucket) Allow(size int) bool {
	if b == nil {
		return true
	}
	return b.user.AllowN(now(), size) && b.total.AllowN(now(), size)
}
