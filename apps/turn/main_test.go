package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseRange(t *testing.T) {
	min, max, err := parseRange("49160-49199")
	if err != nil || min != 49160 || max != 49199 {
		t.Errorf("%d %d %v", min, max, err)
	}
	for _, bad := range []string{"", "49160", "a-b", "49199-49160", "80-90", "1024-3000", "49160-70000", "49160-"} {
		if _, _, err := parseRange(bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestHostName(t *testing.T) {
	for _, good := range []string{"turn.example.com", "a-b.example.co.uk", "t1.ex-ample.org"} {
		if !hostName.MatchString(good) {
			t.Errorf("%q refused", good)
		}
	}
	for _, bad := range []string{"", "localhost", "-a.example.com", "a..com", "a b.example.com", "turn.example.com'; calc", "turn.example.com\"", "1.2.3.4", "turn_.example.com"} {
		if hostName.MatchString(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestSelfTestPasses(t *testing.T) {
	var out, errs bytes.Buffer
	if code := run([]string{"self-test"}, nil, &out, &errs); code != 0 || !strings.HasPrefix(out.String(), "self-test ok") {
		t.Errorf("%d %q %q", code, out.String(), errs.String())
	}
	if err := selfTest(); err != nil {
		t.Error(err)
	}
}

func TestRunRejectsBadInput(t *testing.T) {
	cases := [][]string{
		nil, {"nonsense"}, {"service"}, {"service", "--bogus"}, {"service", "--name", "turn.example.com", "--data", "x", "--relay-ports", "5-6"},
		{"service", "--name", "bad name", "--data", "x"}, {"test"}, {"test", "--name", "turn.example.com"}, {"test", "--bogus"},
	}
	for _, args := range cases {
		var errs bytes.Buffer
		if code := run(args, strings.NewReader(""), &bytes.Buffer{}, &errs); code != 2 {
			t.Errorf("%v: code %d, %s", args, code, errs.String())
		}
	}
	var errs bytes.Buffer
	if code := run([]string{"test", "--name", "turn.example.com", "--secret-stdin"}, strings.NewReader("short"), &bytes.Buffer{}, &errs); code != 2 {
		t.Errorf("a short secret gave %d", code)
	}
}

func TestReadSecret(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secret")
	if _, err := readSecret(path); err == nil {
		t.Error("a missing file was read")
	}
	_ = os.WriteFile(path, []byte("short\n"), 0o600)
	if _, err := readSecret(path); err == nil {
		t.Error("a short secret was accepted")
	}
	_ = os.WriteFile(path, []byte("0123456789abcdef0123\r\n"), 0o600)
	if got, err := readSecret(path); err != nil || string(got) != "0123456789abcdef0123" {
		t.Errorf("%q %v", got, err)
	}
}

func TestServiceRunsAndStops(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "secret"), []byte("0123456789abcdef0123"), 0o600)
	min, max := freeRange(t, 4)
	o := serviceOptions{
		data: dir, name: "turn.invalid", min: min, max: max, noTLS: true,
		udp: "127.0.0.1:0", tcp: "127.0.0.1:0", tls: "",
		maxAllocations: 2, userKB: 100, totalKB: 200,
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- serve(ctx, o) }()
	time.Sleep(300 * time.Millisecond)
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	text, err := readLog(filepath.Join(dir, "turn.log"))
	if err != nil || !strings.Contains(text, "started udp=true tcp=true tls=false") || !strings.Contains(text, "stopping") {
		t.Errorf("log %q %v", text, err)
	}
}

func TestServiceFailsQuietlyWhenItCannotStart(t *testing.T) {
	dir := t.TempDir()
	o := serviceOptions{data: dir, name: "turn.invalid", min: 41000, max: 41003, noTLS: true, udp: ":0", tcp: ""}
	if err := serve(context.Background(), o); err == nil {
		t.Error("no secret, yet it started")
	}
	_ = os.WriteFile(filepath.Join(dir, "secret"), []byte("0123456789abcdef0123"), 0o600)
	o.udp = ""
	if err := serve(context.Background(), o); err == nil {
		t.Error("no listener, yet it started")
	}
	file := filepath.Join(dir, "file")
	_ = os.WriteFile(file, nil, 0o600)
	if err := serve(context.Background(), serviceOptions{data: filepath.Join(file, "sub")}); err == nil {
		t.Error("a data folder under a file was made")
	}
	if err := serve(context.Background(), serviceOptions{data: filepath.Join(dir, "turn.log")}); err == nil {
		t.Error("a log under a file was opened")
	}
	log, _ := readLog(filepath.Join(dir, "turn.log"))
	if strings.Contains(log, "127.0.0.1") {
		t.Errorf("log has an address: %s", log)
	}
}

func TestTestCommandSaysWhyTheNameFailed(t *testing.T) {
	var out, errs bytes.Buffer
	code := run([]string{"test", "--name", "turn.invalid", "--secret-stdin"}, strings.NewReader("0123456789abcdef0123\n"), &out, &errs)
	if code != 1 || !strings.Contains(out.String(), "FAILED dns") {
		t.Errorf("%d %q %q", code, out.String(), errs.String())
	}
}
