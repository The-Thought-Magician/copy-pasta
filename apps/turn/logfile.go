package main

import (
	"fmt"
	"os"
	"sync"
	"time"
)

// Log writes plain lines to a file that only the service account and administrators can open (the folder's access
// list sees to that) and rotates it by size. Lines hold counts and ports, never an address of a client or a peer.
type Log struct {
	path string
	max  int64
	keep int

	mu   sync.Mutex
	file *os.File
	size int64
}

func OpenLog(path string, max int64, keep int) (*Log, error) {
	log := &Log{path: path, max: max, keep: keep}
	if err := log.open(); err != nil {
		return nil, err
	}
	return log, nil
}

func (l *Log) open() error {
	file, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return err
	}
	l.file, l.size = file, info.Size()
	return nil
}

func (l *Log) rotate() error {
	_ = l.file.Close()
	for i := l.keep; i >= 1; i-- {
		from := l.path
		if i > 1 {
			from = fmt.Sprintf("%s.%d", l.path, i-1)
		}
		to := fmt.Sprintf("%s.%d", l.path, i)
		_ = os.Remove(to)
		_ = os.Rename(from, to)
	}
	return l.open()
}

// Printf writes one line. A log that cannot be written must never stop the server, so errors are dropped.
func (l *Log) Printf(format string, args ...any) {
	if l == nil {
		return
	}
	line := time.Now().UTC().Format(time.RFC3339) + " " + fmt.Sprintf(format, args...) + "\n"
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.size+int64(len(line)) > l.max && l.size > 0 {
		if err := l.rotate(); err != nil {
			return
		}
	}
	n, _ := l.file.WriteString(line)
	l.size += int64(n)
}

func (l *Log) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.file.Close()
}
