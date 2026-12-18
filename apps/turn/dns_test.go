package main

import (
	"context"
	"errors"
	"net/netip"
	"testing"
	"time"
)

func TestFollowerKeepsAPublicAddress(t *testing.T) {
	answer := []netip.Addr{netip.MustParseAddr("192.168.1.2"), netip.MustParseAddr("203.0.113.5")}
	var failure error
	follower := &Follower{Name: "turn.example.com", Lookup: func(context.Context, string) ([]netip.Addr, error) { return answer, failure }}
	if _, ok := follower.Current(); ok {
		t.Fatal("an address before any lookup")
	}
	if !follower.Refresh(context.Background()) {
		t.Error("the first address did not count as a change")
	}
	if got, _ := follower.Current(); got.String() != "203.0.113.5" {
		t.Errorf("Current = %v", got)
	}
	if follower.Refresh(context.Background()) {
		t.Error("the same address counted as a change")
	}
	answer = []netip.Addr{netip.MustParseAddr("10.0.0.1")}
	if follower.Refresh(context.Background()) {
		t.Error("a private address was taken")
	}
	failure = errors.New("no network")
	if follower.Refresh(context.Background()) {
		t.Error("a failed lookup counted as a change")
	}
	if got, _ := follower.Current(); got.String() != "203.0.113.5" {
		t.Errorf("the last good address was lost: %v", got)
	}
	answer, failure = []netip.Addr{netip.MustParseAddr("198.51.100.9")}, nil
	if !follower.Refresh(context.Background()) {
		t.Error("a new address did not count as a change")
	}
}

func TestFollowerRunsUntilStopped(t *testing.T) {
	changes := make(chan struct{}, 4)
	follower := &Follower{Name: "turn.example.com", Lookup: func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("203.0.113.5")}, nil
	}}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { follower.Run(ctx, 5*time.Millisecond, func() { changes <- struct{}{} }); close(done) }()
	<-changes
	cancel()
	<-done
}

func TestSystemLookupGivesIPv4(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if found, err := systemLookup(ctx, "localhost"); err != nil || len(found) == 0 || !found[0].Unmap().Is4() {
		t.Errorf("localhost: %v %v", found, err)
	}
}

func TestFollowerKeepsOldAddressesAsOwnForADay(t *testing.T) {
	clock := time.Unix(1_800_000_000, 0)
	answer := []netip.Addr{netip.MustParseAddr("203.0.113.5"), netip.MustParseAddr("10.0.0.1"), netip.MustParseAddr("203.0.113.6")}
	follower := &Follower{Name: "turn.example.com", Now: func() time.Time { return clock }, Lookup: func(context.Context, string) ([]netip.Addr, error) { return answer, nil }}
	one, two, other := netip.MustParseAddr("203.0.113.5"), netip.MustParseAddr("203.0.113.6"), netip.MustParseAddr("203.0.113.9")
	if follower.Owns(one) {
		t.Error("an address was owned before any lookup")
	}
	follower.Refresh(context.Background())
	if got, _ := follower.Current(); got != one {
		t.Errorf("Current = %v", got)
	}
	if !follower.Owns(one) || !follower.Owns(two) || follower.Owns(other) || follower.Owns(netip.MustParseAddr("10.0.0.1")) {
		t.Error("every public address of the answer, and no other, should be owned")
	}
	clock = clock.Add(2 * time.Hour)
	answer = []netip.Addr{other}
	follower.Refresh(context.Background())
	if got, _ := follower.Current(); got != other {
		t.Errorf("Current = %v", got)
	}
	if !follower.Owns(one) || !follower.Owns(other) {
		t.Error("the old address stopped counting as own at once")
	}
	clock = clock.Add(21 * time.Hour)
	if !follower.Owns(one) {
		t.Error("the old address stopped counting before a day")
	}
	clock = clock.Add(2 * time.Hour)
	if follower.Owns(one) || !follower.Owns(other) {
		t.Error("ownership did not expire as it should")
	}
	if !(&Follower{}).now().After(time.Unix(1_700_000_000, 0)) {
		t.Error("the default clock is wrong")
	}
}
