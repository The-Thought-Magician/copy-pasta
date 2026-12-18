package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestLogRotatesBySizeAndKeepsFew(t *testing.T) {
	path := filepath.Join(t.TempDir(), "turn.log")
	log, err := OpenLog(path, 200, 2)
	if err != nil {
		t.Fatal(err)
	}
	for range 40 {
		log.Printf("line %s", strings.Repeat("x", 30))
	}
	if err := log.Close(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"turn.log", "turn.log.1", "turn.log.2"} {
		if info, err := os.Stat(filepath.Join(filepath.Dir(path), name)); err != nil || info.Size() > 300 {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := os.Stat(path + ".3"); err == nil {
		t.Error("more files than asked were kept")
	}
	if runtime.GOOS != "windows" {
		if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
			t.Errorf("mode %v", info.Mode().Perm())
		}
	}
}

func TestLogNeverStopsTheServer(t *testing.T) {
	var none *Log
	none.Printf("no log at all")
	if _, err := OpenLog(filepath.Join(t.TempDir(), "missing", "turn.log"), 100, 1); err == nil {
		t.Error("opening a log in a missing folder worked")
	}
	path := filepath.Join(t.TempDir(), "turn.log")
	log, _ := OpenLog(path, 50, 1)
	log.Printf("first line that is long enough")
	_ = os.Remove(path)
	_ = os.RemoveAll(filepath.Dir(path))
	log.Printf("second line that is long enough to rotate, with the folder gone")
	_ = log.Close()
}

func readLog(path string) (string, error) {
	text, err := os.ReadFile(path)
	return string(text), err
}
