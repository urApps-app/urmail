package agentd

import (
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/config"
)

func TestHostCountersRejectMissingAndKeepFixedUnits(t *testing.T) {
	value, err := parseHostCounters("cpu 1 2 3 80 10 4 0 0 7 0\n", "MemTotal: 100 kB\nMemAvailable: 40 kB\n")
	if err != nil || value.CPUTotal != 100 || value.CPUIdle != 90 || value.MemoryTotal != 102400 || value.MemoryAvailable != 40960 {
		t.Fatalf("bad counters: %+v %v", value, err)
	}
	for _, cpu := range []string{"", "cpu nope 0 0 0", "notcpu 1 2 3 4"} {
		if _, err = parseHostCounters(cpu, "MemTotal: 100 kB"); err == nil {
			t.Fatal("invalid host data accepted")
		}
	}
}

func TestHostObservationRejectsCallerPathsBeforeAnyProbe(t *testing.T) {
	var manager *ApplyManager
	for _, raw := range []string{`{"path":"/etc/shadow"}`, `{"unit":"bad.service"}`, `{} {}`, `{"command":"id"}`} {
		if _, _, err := manager.ObserveHost([]byte(raw)); err == nil {
			t.Fatal("untrusted probe input accepted")
		}
	}
}

func TestComposeDaemonChecksDoNotRequireSystemctl(t *testing.T) {
	renderDir := t.TempDir()
	mgr := &ApplyManager{cfg: &config.Config{RenderedConfigDir: renderDir}}
	if !mgr.isComposeRendered() {
		t.Fatal("expected isComposeRendered() == true when RenderedConfigDir is set")
	}
	missing := filepath.Join(renderDir, "missing.pid")
	present := filepath.Join(renderDir, "present.pid")
	if err := os.WriteFile(present, []byte("123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if pathExistsAny(missing) {
		t.Fatal("missing file reported present")
	}
	if !pathExistsAny(missing, present) {
		t.Fatal("present file reported missing")
	}
}

func TestProbeCaddyAdminSocket(t *testing.T) {
	// Missing socket returns false.
	missingSock := filepath.Join(t.TempDir(), "missing.sock")
	if probeCaddyAdminSocket(missingSock) {
		t.Fatal("missing socket reported alive")
	}

	// Stale/regular file at socket path (simulating crashed daemon) returns false.
	staleSock := filepath.Join(t.TempDir(), "stale.sock")
	if err := os.WriteFile(staleSock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if probeCaddyAdminSocket(staleSock) {
		t.Fatal("stale socket file reported alive")
	}

	// Live Unix HTTP server returning 200 on /config/ returns true; after close returns false.
	// Use /tmp so the Unix socket path stays well below macOS's 104-byte sun_path limit.
	sockDir, err := os.MkdirTemp("/tmp", "urmail-caddy-probe-*")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	liveSock := filepath.Join(sockDir, "admin.sock")
	ln, err := (&net.ListenConfig{}).Listen(t.Context(), "unix", liveSock)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	defer func() { _ = ln.Close() }()
	srv := &http.Server{
		ReadHeaderTimeout: time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/config/" {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{}`))
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	if !probeCaddyAdminSocket(liveSock) {
		t.Fatal("live Caddy admin unix socket reported down")
	}
	_ = srv.Close()
	if probeCaddyAdminSocket(liveSock) {
		t.Fatal("closed Caddy admin unix socket reported alive")
	}
}
