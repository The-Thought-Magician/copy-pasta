// Command copypasta-turn is the small TURN server that copy-pasta can use for its direct phone-to-laptop link when
// the laptop is on the home network. See docs/setup.md, "Optional: your own TURN server at home".
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	serviceName = "copypasta-turn"
	minSecret   = 16
)

var hostName = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "usage: copypasta-turn service|test|self-test")
		return 2
	}
	switch args[0] {
	case "service":
		return runService(args[1:], stderr)
	case "test":
		return runTest(args[1:], stdin, stdout, stderr)
	case "self-test":
		if err := selfTest(); err != nil {
			fmt.Fprintln(stderr, "self-test failed:", err)
			return 1
		}
		fmt.Fprintln(stdout, "self-test ok")
		return 0
	}
	fmt.Fprintln(stderr, "unknown command:", args[0])
	return 2
}

func parseRange(text string) (uint16, uint16, error) {
	low, high, found := strings.Cut(text, "-")
	min, err1 := strconv.ParseUint(low, 10, 16)
	max, err2 := strconv.ParseUint(high, 10, 16)
	if !found || err1 != nil || err2 != nil || min < 1024 || max < min || max-min > 999 {
		return 0, 0, errors.New("--relay-ports must look like 40000-40039 (ports from 1024, at most 1000 of them)")
	}
	return uint16(min), uint16(max), nil
}

type serviceOptions struct {
	data, name      string
	min, max        uint16
	noTLS           bool
	udp, tcp, tls   string
	maxAllocations  int
	userKB, totalKB int
}

func runService(args []string, stderr io.Writer) int {
	flags := flag.NewFlagSet("service", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var o serviceOptions
	ports := flags.String("relay-ports", "40000-40039", "UDP ports for relays")
	flags.StringVar(&o.data, "data", "", "folder for the secret, certificate cache and log")
	flags.StringVar(&o.name, "name", "", "public name of this server")
	flags.BoolVar(&o.noTLS, "no-tls", false, "do not offer TURN over TLS")
	flags.StringVar(&o.udp, "udp", ":3478", "UDP listen address")
	flags.StringVar(&o.tcp, "tcp", ":3478", "TCP listen address")
	flags.StringVar(&o.tls, "tls", ":443", "TLS listen address")
	flags.IntVar(&o.maxAllocations, "max-allocations", 8, "allocations one login may hold")
	flags.IntVar(&o.userKB, "user-kbyte-s", 2048, "KiB per second one login may relay")
	flags.IntVar(&o.totalKB, "total-kbyte-s", 6144, "KiB per second the server may relay")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	var err error
	if o.min, o.max, err = parseRange(*ports); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	if !hostName.MatchString(o.name) || o.data == "" {
		fmt.Fprintln(stderr, "--name must be a host name such as turn.example.com, and --data is needed")
		return 2
	}
	run := func(ctx context.Context) error { return serve(ctx, o) }
	if isWindowsService() {
		err = runAsService(serviceName, run)
	} else {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		err = run(ctx)
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

func readSecret(path string) ([]byte, error) {
	text, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("cannot read the secret file")
	}
	secret := []byte(strings.TrimSpace(string(text)))
	if len(secret) < minSecret {
		return nil, fmt.Errorf("the secret must have at least %d characters", minSecret)
	}
	return secret, nil
}

func serve(ctx context.Context, o serviceOptions) error {
	if err := os.MkdirAll(o.data, 0o700); err != nil {
		return err
	}
	log, err := OpenLog(filepath.Join(o.data, "turn.log"), 1<<20, 3)
	if err != nil {
		return err
	}
	defer log.Close()
	secret, err := readSecret(filepath.Join(o.data, "secret"))
	if err != nil {
		log.Printf("%v", err)
		return err
	}
	follower := &Follower{Name: o.name, Lookup: systemLookup}
	first, cancel := context.WithTimeout(ctx, 15*time.Second)
	follower.Refresh(first)
	cancel()
	go follower.Run(ctx, 2*time.Minute, func() { log.Printf("public address changed") })

	cfg := Config{
		Name: o.name, Secret: secret, MinPort: o.min, MaxPort: o.max,
		UDPAddr: o.udp, TCPAddr: o.tcp, TLSAddr: o.tls,
		Public: func() (net.IP, bool) {
			addr, ok := follower.Current()
			return net.IP(addr.AsSlice()), ok
		},
		Owns:   follower.Owns,
		Limits: &Limits{MaxAllocations: o.maxAllocations, UserBytesPerSecond: o.userKB * 1024, TotalBytesPerSecond: o.totalKB * 1024},
		Log:    log,
	}
	if !o.noTLS {
		cfg.TLS = newACME(o.name, filepath.Join(o.data, "certs"))
	}
	server, err := Start(cfg)
	if err != nil {
		log.Printf("%v", err)
		return err
	}
	<-ctx.Done()
	log.Printf("stopping")
	return server.Close()
}

func runTest(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("test", flag.ContinueOnError)
	flags.SetOutput(stderr)
	name := flags.String("name", "", "public name of the server")
	fromStdin := flags.Bool("secret-stdin", false, "read the secret from standard input")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if !hostName.MatchString(*name) || !*fromStdin {
		fmt.Fprintln(stderr, "test needs --name and --secret-stdin")
		return 2
	}
	text, _ := io.ReadAll(io.LimitReader(stdin, 1024))
	secret := []byte(strings.TrimSpace(string(text)))
	if len(secret) < minSecret {
		fmt.Fprintln(stderr, "the secret from standard input is too short")
		return 2
	}
	ok := RunTest(TestOptions{
		Name: *name, Secret: secret, Resolve: systemLookup, Out: stdout,
		UDP: net.JoinHostPort(*name, "3478"), TCP: net.JoinHostPort(*name, "3478"), TLS: net.JoinHostPort(*name, "443"),
	})
	if !ok {
		return 1
	}
	return 0
}

// selfTest checks that this build behaves: the filter refuses what it must and a login made the way the relay makes
// it is accepted. The installer runs it before it replaces a working server.
func selfTest() error {
	policy := &Policy{}
	for _, text := range []string{"10.1.2.3", "192.168.0.9", "127.0.0.1", "169.254.1.1", "100.64.0.1", "172.20.0.1", "::1", "fe80::1", "fd00::1"} {
		if policy.AllowIP(net.ParseIP(text)) {
			return fmt.Errorf("%s was allowed", text)
		}
	}
	if !policy.AllowIP(net.ParseIP("198.51.100.7")) {
		return errors.New("a public address was refused")
	}
	creds := &Credentials{Secret: []byte("0123456789abcdef"), Now: time.Now, MaxAhead: time.Hour}
	user := strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10) + ":device"
	if _, password, ok := creds.Check(user); !ok || password != Password(creds.Secret, user) {
		return errors.New("a login was refused")
	}
	if _, found := netip.AddrFromSlice(net.ParseIP("203.0.113.1")); !found {
		return errors.New("address parsing failed")
	}
	return nil
}
