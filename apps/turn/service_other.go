//go:build !windows

package main

import (
	"context"
	"errors"
)

func isWindowsService() bool { return false }

func runAsService(string, func(context.Context) error) error {
	return errors.New("not a Windows service")
}
