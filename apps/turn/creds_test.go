package main

import (
	"strconv"
	"testing"
	"time"

	"github.com/pion/turn/v4"
)

var fixedNow = time.Unix(1_800_000_000, 0)

func newCreds() *Credentials {
	return &Credentials{Secret: []byte("0123456789abcdef0123"), Now: func() time.Time { return fixedNow }, MaxAhead: 48 * time.Hour}
}

func user(offset time.Duration, id string) string {
	return strconv.FormatInt(fixedNow.Add(offset).Unix(), 10) + ":" + id
}

func TestCredentialsAcceptTheRelaysLogin(t *testing.T) {
	creds := newCreds()
	name := user(10*time.Minute, "device-1_a.b")
	id, password, ok := creds.Check(name)
	if !ok || id != "device-1_a.b" {
		t.Fatalf("Check = %q %q %v", id, password, ok)
	}
	if password != Password(creds.Secret, name) {
		t.Errorf("password %q", password)
	}
}

func TestCredentialsMatchPionsGenerator(t *testing.T) {
	creds := &Credentials{Secret: []byte("0123456789abcdef0123"), Now: time.Now, MaxAhead: 48 * time.Hour}
	name, password, err := turn.GenerateLongTermTURNRESTCredentials("0123456789abcdef0123", "phone", 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	id, got, ok := creds.Check(name)
	if !ok || id != "phone" || got != password {
		t.Errorf("Check(%q) = %q %q %v, want phone and %q", name, id, got, ok, password)
	}
}

func TestCredentialsRefuseBadUserNames(t *testing.T) {
	creds := newCreds()
	cases := map[string]string{
		"expired":         user(-time.Second, "a"),
		"expires now":     user(0, "a"),
		"too far ahead":   user(49*time.Hour, "a"),
		"no colon":        strconv.FormatInt(fixedNow.Add(time.Hour).Unix(), 10),
		"empty id":        user(time.Hour, ""),
		"empty expiry":    ":device",
		"letters":         "12ab:device",
		"sign":            "+1800000999:device",
		"too many digits": "1800000000000000:device",
		"space in id":     user(time.Hour, "a b"),
		"control in id":   user(time.Hour, "a\x01b"),
		"non-ASCII id":    user(time.Hour, "caf\u00e9"),
		"id too long":     user(time.Hour, repeat('x', maxIDLength+1)),
		"empty":           "",
		"only colon":      ":",
	}
	for name, username := range cases {
		if _, _, ok := creds.Check(username); ok && name != "expiry with colon" {
			t.Errorf("%s: %q was accepted", name, username)
		}
	}
}

func repeat(char byte, count int) string {
	out := make([]byte, count)
	for i := range out {
		out[i] = char
	}
	return string(out)
}

func TestCredentialsWrongSecretGivesAnotherPassword(t *testing.T) {
	name := user(time.Hour, "a")
	one := Password([]byte("0123456789abcdef0123"), name)
	two := Password([]byte("0123456789abcdef0124"), name)
	if one == two || one == "" {
		t.Error("two secrets gave the same password")
	}
}

func TestCredentialIDKeepsOneLoginTogether(t *testing.T) {
	if userID(user(time.Hour, "phone")) != userID(user(2*time.Hour, "phone")) {
		t.Error("the id changed with the expiry")
	}
}

func TestPasswordKnownAnswer(t *testing.T) {
	// Computed with Python's hmac module, an implementation that shares no code with this one.
	if got := Password([]byte("0123456789abcdef0123"), "1800000600:phone"); got != "pCds8yoxxZ+JCxKKav+GvAZce28=" {
		t.Errorf("Password = %q", got)
	}
}
