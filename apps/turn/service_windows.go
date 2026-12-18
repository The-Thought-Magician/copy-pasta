//go:build windows

package main

import (
	"context"

	"golang.org/x/sys/windows/svc"
)

func isWindowsService() bool {
	yes, err := svc.IsWindowsService()
	return err == nil && yes
}

type handler struct{ run func(context.Context) error }

// Execute answers the Windows service manager: it runs the server and stops it when asked.
func (h handler) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- h.run(ctx) }()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case request := <-requests:
			switch request.Cmd {
			case svc.Interrogate:
				status <- request.CurrentStatus
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending}
				cancel()
				<-done
				return false, 0
			}
		case err := <-done:
			if err != nil {
				return true, 1
			}
			return false, 0
		}
	}
}

func runAsService(name string, run func(context.Context) error) error {
	return svc.Run(name, handler{run})
}
