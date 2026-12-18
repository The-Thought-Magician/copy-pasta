package main

import (
	"net"
	"testing"
)

func addr(text string) net.Addr {
	udp, _ := net.ResolveUDPAddr("udp", text)
	return udp
}

func TestLimitsCountAllocationsPerLogin(t *testing.T) {
	limits := &Limits{MaxAllocations: 2, UserBytesPerSecond: 1 << 20, TotalBytesPerSecond: 1 << 20}
	one, other := "100:phone", "999:phone" // the expiry changes with every login; the id does not
	if !limits.Admit(one) {
		t.Fatal("the first allocation was refused")
	}
	limits.Add(one, addr("1.1.1.1:1"), addr("2.2.2.2:3478"), "UDP")
	limits.Add(other, addr("1.1.1.1:2"), addr("2.2.2.2:3478"), "UDP")
	if limits.Admit(one) {
		t.Error("a third allocation was admitted")
	}
	if !limits.Admit("100:laptop") {
		t.Error("another login was refused")
	}
	if limits.Active() != 2 {
		t.Errorf("Active = %d", limits.Active())
	}
	limits.Remove(one, addr("1.1.1.1:1"), addr("2.2.2.2:3478"), "UDP")
	if !limits.Admit(one) {
		t.Error("an allocation was refused after another ended")
	}
	limits.Remove(other, addr("1.1.1.1:2"), addr("2.2.2.2:3478"), "UDP")
	limits.Remove(other, addr("1.1.1.1:2"), addr("2.2.2.2:3478"), "UDP")
	limits.Remove("1:nobody", addr("1.1.1.1:9"), addr("2.2.2.2:3478"), "UDP")
	if limits.Active() != 0 || len(limits.users) != 0 {
		t.Errorf("a login with no allocations stayed: %d", len(limits.users))
	}
}

func TestBucketDropsPastItsShare(t *testing.T) {
	limits := &Limits{MaxAllocations: 1, UserBytesPerSecond: 1000, TotalBytesPerSecond: 1 << 20}
	bucket := limits.Add("1:a", addr("1.1.1.1:1"), addr("2.2.2.2:1"), "UDP")
	allowed := 0
	for range 200 {
		if bucket.Allow(1000) {
			allowed++
		}
	}
	if allowed == 0 || allowed >= 200 {
		t.Errorf("allowed %d of 200", allowed)
	}
	total := &Limits{MaxAllocations: 1, UserBytesPerSecond: 1 << 20, TotalBytesPerSecond: 1000}
	capped := total.Add("1:a", addr("1.1.1.1:1"), addr("2.2.2.2:1"), "UDP")
	if capped.Allow(1 << 20) {
		t.Error("a packet past the server's share was allowed")
	}
	var none *Bucket
	if !none.Allow(10) {
		t.Error("no bucket should allow everything")
	}
}
