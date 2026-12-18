package main

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // the TURN REST scheme is defined with HMAC-SHA1
	"encoding/base64"
	"strconv"
	"strings"
	"time"
)

// Credentials follow the TURN REST API scheme that the relay mints: the user name is "<unix expiry>:<id>" and the
// password is base64(HMAC-SHA1(secret, user name)).
type Credentials struct {
	Secret []byte
	Now    func() time.Time
	// MaxAhead is how far in the future an expiry may lie, so that a leaked login cannot be made to last for years.
	MaxAhead time.Duration
}

const maxIDLength = 128

// Check returns the id part of a valid, unexpired user name and the password that goes with it.
func (c *Credentials) Check(username string) (id, password string, ok bool) {
	head, id, found := strings.Cut(username, ":")
	if !found || !validID(id) || head == "" || len(head) > 12 {
		return "", "", false
	}
	for _, digit := range head {
		if digit < '0' || digit > '9' {
			return "", "", false
		}
	}
	expiry, err := strconv.ParseInt(head, 10, 64)
	if err != nil {
		return "", "", false
	}
	now := c.Now()
	if expiry <= now.Unix() || expiry > now.Add(c.MaxAhead).Unix() {
		return "", "", false
	}
	return id, Password(c.Secret, username), true
}

// Password is the TURN REST password for a user name.
func Password(secret []byte, username string) string {
	mac := hmac.New(sha1.New, secret)
	mac.Write([]byte(username))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func validID(id string) bool {
	if id == "" || len(id) > maxIDLength {
		return false
	}
	for _, char := range id {
		if char <= ' ' || char >= 0x7f {
			return false
		}
	}
	return true
}
