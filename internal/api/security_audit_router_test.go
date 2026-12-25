package api

import (
	"testing"

	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/db"
)

func TestCardDAVWellKnownSupportsWebDAVMethods(t *testing.T) {
	// A non-nil *db.Pool mounts the CardDAV routes so we can verify that
	// /.well-known/carddav explicitly registers WebDAV methods (PROPFIND,
	// REPORT) rather than gin's Engine.Any (which omits them).
	r := New(Options{
		Logger:       zap.NewNop(),
		PlatformPool: &db.Pool{},
	})

	routes := make(map[string]bool)
	for _, ri := range r.Routes() {
		routes[ri.Method+" "+ri.Path] = true
	}
	for _, method := range []string{"GET", "HEAD", "OPTIONS", "PROPFIND", "REPORT"} {
		if !routes[method+" /.well-known/carddav"] {
			t.Fatalf("missing route %s /.well-known/carddav", method)
		}
	}
}
