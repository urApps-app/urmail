package agentd

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/config"
)

func newComposeApplyTestManager(t *testing.T, probeErr error) (*ApplyManager, *[]string, string) {
	t.Helper()
	tree := t.TempDir()
	renderDir := "/srv/urmail/config"
	cfg := &config.Config{
		MyHostname:         "box.example.com",
		PrimaryDomain:      "example.com",
		StorageRoot:        "/srv/urmail/data",
		DatabaseURLDovecot: "postgres://urmail_dovecot:secret@pg:5432/urmail?sslmode=disable",
		ListenAddr:         "127.0.0.1:8080",
		PublicIPv4:         "192.0.2.1",
		Nameservers:        []string{"ns1.example.com"},
		RenderedConfigDir:  renderDir,
		AgentStateRoot:     filepath.Join(tree, "state"),
	}
	m, err := NewTestApplyManager(tree, cfg)
	if err != nil {
		t.Fatal(err)
	}
	var ran []string
	m.run = func(_ context.Context, name string, args ...string) error {
		cmdLine := name + " " + strings.Join(args, " ")
		ran = append(ran, cmdLine)
		if filepath.Base(name) == "systemctl" {
			t.Fatalf("compose mode must never invoke systemctl: %s", cmdLine)
		}
		if filepath.Base(name) == "sievec" && len(args) > 0 {
			svbinPath := m.target(args[len(args)-1])
			if err := os.WriteFile(svbinPath, []byte("svbin"), 0o600); err != nil {
				return err
			}
		}
		if filepath.Base(name) == "postmap" && len(args) > 0 {
			dbPath := m.target(args[len(args)-1] + ".db")
			if err := os.WriteFile(dbPath, []byte("db"), 0o600); err != nil {
				return err
			}
		}
		return nil
	}
	m.readinessProbe = func(context.Context) error {
		return probeErr
	}
	return m, &ran, renderDir
}

func TestComposeApplyWritesReloadStampsWithoutSystemctl(t *testing.T) {
	m, ran, renderDir := newComposeApplyTestManager(t, nil)
	gen, _, err := m.Apply(json.RawMessage(`{}`))
	if err != nil {
		t.Fatalf("compose Apply failed: %v", err)
	}
	if gen == "" {
		t.Fatal("expected non-empty generation")
	}
	for _, svc := range []string{"postfix", "dovecot", "caddy"} {
		stampPath := m.target(filepath.Join(renderDir, svc, ".reload-stamp"))
		data, err := os.ReadFile(stampPath)
		if err != nil {
			t.Fatalf("missing reload stamp for %s (%s): %v", svc, stampPath, err)
		}
		if !strings.HasPrefix(string(data), gen+" ") {
			t.Fatalf("reload stamp for %s = %q, want prefix %q", svc, string(data), gen+" ")
		}
	}
	var sawDoveconf, sawPostfixCheck, sawPostmap bool
	for _, cmd := range *ran {
		if strings.Contains(cmd, "doveconf") {
			sawDoveconf = true
		}
		if strings.Contains(cmd, "postfix") && strings.Contains(cmd, "check") {
			sawPostfixCheck = true
		}
		if strings.Contains(cmd, "postmap") {
			sawPostmap = true
		}
	}
	if !sawDoveconf || !sawPostfixCheck || !sawPostmap {
		t.Fatalf("expected doveconf, postfix check, and postmap in compose apply; ran=%v", *ran)
	}
}

func TestComposeApplyRollbackWritesReloadStampsWithoutSystemctl(t *testing.T) {
	probeErr := errors.New("imaps probe failed")
	m, _, renderDir := newComposeApplyTestManager(t, probeErr)
	var probeCalled bool
	m.readinessProbe = func(context.Context) error {
		probeCalled = true
		return probeErr
	}
	_, _, err := m.Apply(json.RawMessage(`{}`))
	if err == nil {
		t.Fatal("expected Apply to fail when readinessProbe fails")
	}
	if !probeCalled {
		t.Fatal("expected readinessProbe to be called before rollback")
	}
	for _, svc := range []string{"postfix", "dovecot", "caddy"} {
		stampPath := m.target(filepath.Join(renderDir, svc, ".reload-stamp"))
		data, readErr := os.ReadFile(stampPath)
		if readErr != nil {
			t.Fatalf("missing rollback reload stamp for %s (%s): %v", svc, stampPath, readErr)
		}
		if !strings.HasPrefix(string(data), "rollback ") {
			t.Fatalf("rollback reload stamp for %s = %q, want prefix %q", svc, string(data), "rollback ")
		}
	}
}

func TestComposeRuntimeReadinessSkipsSystemctlAndRunsMailProbe(t *testing.T) {
	m, ran, _ := newComposeApplyTestManager(t, nil)
	var probeCalled bool
	m.readinessProbe = func(context.Context) error {
		probeCalled = true
		return nil
	}
	if err := m.CheckRuntimeReadiness(context.Background()); err != nil {
		t.Fatalf("CheckRuntimeReadiness failed: %v", err)
	}
	if !probeCalled {
		t.Fatal("expected readinessProbe to be called")
	}
	if len(*ran) != 0 {
		t.Fatalf("expected no external commands during compose runtime readiness, ran=%v", *ran)
	}

	wantErr := errors.New("smtp25 readiness failed")
	m.readinessProbe = func(context.Context) error {
		return wantErr
	}
	if err := m.CheckRuntimeReadiness(context.Background()); !errors.Is(err, wantErr) {
		t.Fatalf("expected %v when readinessProbe fails, got %v", wantErr, err)
	}
}

func TestComposeApplyRendersDKIMKeysWithPrivatePermissions(t *testing.T) {
	m, _, renderDir := newComposeApplyTestManager(t, nil)
	rsaKey, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	privPEM := string(pem.EncodeToMemory(&pem.Block{
		Type:  "RSA PRIVATE KEY",
		Bytes: x509.MarshalPKCS1PrivateKey(rsaKey),
	}))
	snapBytes, err := json.Marshal(map[string]any{
		"postfix": map[string]any{
			"Domains": []map[string]any{{"FQDN": "example.com", "Status": "active"}},
		},
		"dkim": map[string]any{
			"Domains": []map[string]any{
				{"Domain": "example.com", "Selector": "mail", "PrivateKey": privPEM},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Apply(snapBytes); err != nil {
		t.Fatalf("compose Apply with DKIM failed: %v", err)
	}
	keyPath := m.target(filepath.Join(renderDir, "dkim", "keys", "example.com", "mail.private"))
	info, err := os.Stat(keyPath)
	if err != nil {
		t.Fatalf("stat rendered DKIM key: %v", err)
	}
	if got := info.Mode().Perm(); got != 0o640 || got&0o007 != 0 {
		t.Fatalf("DKIM key mode = %04o, want 0640 with zero world bits", got)
	}
	for _, dir := range []string{
		filepath.Dir(keyPath),
		filepath.Dir(filepath.Dir(keyPath)),
		filepath.Dir(filepath.Dir(filepath.Dir(keyPath))),
	} {
		dinfo, err := os.Stat(dir)
		if err != nil {
			t.Fatalf("stat DKIM dir %s: %v", dir, err)
		}
		if got := dinfo.Mode().Perm(); got != 0o750 || got&0o007 != 0 {
			t.Fatalf("DKIM dir %s mode = %04o, want 0750 with zero world bits", dir, got)
		}
	}
	selPath := m.target(filepath.Join(renderDir, "dkim", "keys", "selectors.json"))
	selData, err := os.ReadFile(selPath)
	if err != nil {
		t.Fatalf("read selectors.json: %v", err)
	}
	if string(selData) != "{\"example.com\":\"mail\"}\n" {
		t.Fatalf("selectors.json = %q, want %q", string(selData), "{\"example.com\":\"mail\"}\n")
	}

	// Non-DKIM .private files in compose mode (e.g. DNSSEC keys) must remain 0600/0700
	// and receive 0600 pre-rename (never 0640 before chmod).
	observedModes := map[string]os.FileMode{}
	m.fileWriter = func(p string, raw []byte, mode os.FileMode, roots []string) (string, error) {
		observedModes[p] = mode
		return writeFileAtomic(p, raw, mode, roots)
	}
	defer func() { m.fileWriter = nil }()

	otherKeyLogical := filepath.Join(renderDir, "dnssec", "example.com", "Kexample.private")
	if err := m.write(otherKeyLogical, []byte("dnssec-key"), 0o640); err != nil {
		t.Fatalf("write non-DKIM private key: %v", err)
	}
	otherKeyPath := m.target(otherKeyLogical)
	if got := observedModes[otherKeyPath]; got != 0o600 {
		t.Fatalf("non-DKIM .private pre-rename mode = %04o, want 0600", got)
	}
	otherInfo, err := os.Stat(otherKeyPath)
	if err != nil {
		t.Fatalf("stat non-DKIM private key: %v", err)
	}
	if got := otherInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("non-DKIM .private mode = %04o, want 0600", got)
	}
	for _, dir := range []string{filepath.Dir(otherKeyPath), filepath.Dir(filepath.Dir(otherKeyPath))} {
		dinfo, err := os.Stat(dir)
		if err != nil {
			t.Fatalf("stat non-DKIM dir %s: %v", dir, err)
		}
		if got := dinfo.Mode().Perm(); got != 0o700 {
			t.Fatalf("non-DKIM dir %s mode = %04o, want 0700", dir, got)
		}
	}

	// Valid DKIM key must also receive 0640 pre-rename.
	dkimLogical := filepath.Join(renderDir, "dkim", "keys", "example.com", "mail.private")
	if err := m.write(dkimLogical, []byte(privPEM), 0o640); err != nil {
		t.Fatalf("rewrite DKIM key: %v", err)
	}
	if got := observedModes[m.target(dkimLogical)]; got != 0o640 {
		t.Fatalf("DKIM .private pre-rename mode = %04o, want 0640", got)
	}
}

func TestComposeDKIMPrivateKeyPathMatchingAndScoping(t *testing.T) {
	m, _, renderDir := newComposeApplyTestManager(t, nil)

	valid := filepath.Join(renderDir, "dkim", "keys", "example.com", "mail.private")
	if !m.isComposeDKIMPrivateKeyPath(valid) {
		t.Fatalf("expected %s to match compose DKIM key path", valid)
	}
	for _, bad := range []string{
		filepath.Join(renderDir, "dkim", "keys", "a", "b", "c.private"),
		filepath.Join(renderDir, "dkim", "keys", "orphan.private"),
		filepath.Join(renderDir, "dkim", "keys", "example.com", ".private"),
		filepath.Join(renderDir, "dkim", "keys", "example.com", "selectors.json"),
		filepath.Join(renderDir, "dkim", "keys", "..", "dnssec", "k.private"),
		filepath.Join(renderDir, "dnssec", "example.com", "Kexample.private"),
	} {
		if m.isComposeDKIMPrivateKeyPath(bad) {
			t.Fatalf("expected %s NOT to match compose DKIM key path", bad)
		}
	}

	// Nested /dkim/keys/a/b/c.private must stay 0600/0700 (not treated as a DKIM key).
	nestedLogical := filepath.Join(renderDir, "dkim", "keys", "a", "b", "c.private")
	if err := m.write(nestedLogical, []byte("nested-key"), 0o640); err != nil {
		t.Fatalf("write nested private key: %v", err)
	}
	nestedInfo, err := os.Stat(m.target(nestedLogical))
	if err != nil {
		t.Fatal(err)
	}
	if got := nestedInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("nested .private mode = %04o, want 0600", got)
	}

	// Sibling /dkim/keys/orphan.private must stay 0600.
	siblingLogical := filepath.Join(renderDir, "dkim", "keys", "orphan.private")
	if err := m.write(siblingLogical, []byte("orphan-key"), 0o640); err != nil {
		t.Fatalf("write sibling private key: %v", err)
	}
	siblingInfo, err := os.Stat(m.target(siblingLogical))
	if err != nil {
		t.Fatal(err)
	}
	if got := siblingInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("sibling .private mode = %04o, want 0600", got)
	}

	// Even when targetRoot itself has "/dkim/keys/" in an ancestor directory,
	// non-DKIM logical paths must NOT false-positive.
	ancestorDir := filepath.Join(t.TempDir(), "dkim", "keys", "root")
	if err := os.MkdirAll(ancestorDir, 0o755); err != nil {
		t.Fatal(err)
	}
	m2, err := NewTestApplyManager(ancestorDir, &config.Config{
		MyHostname:        "box.example.com",
		PrimaryDomain:     "example.com",
		StorageRoot:       "/srv/urmail/data",
		RenderedConfigDir: renderDir,
		AgentStateRoot:    filepath.Join(ancestorDir, "state"),
	})
	if err != nil {
		t.Fatal(err)
	}
	dnssecLogical := filepath.Join(renderDir, "dnssec", "example.com", "Kexample.private")
	if err := m2.write(dnssecLogical, []byte("dnssec-key"), 0o640); err != nil {
		t.Fatalf("write dnssec key under /dkim/keys/ ancestor targetRoot: %v", err)
	}
	dnssecInfo, err := os.Stat(m2.target(dnssecLogical))
	if err != nil {
		t.Fatal(err)
	}
	if got := dnssecInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("non-DKIM .private under /dkim/keys/ ancestor mode = %04o, want 0600", got)
	}
}

func TestNormalizeComposeDKIMKeyPermissions(t *testing.T) {
	t.Run("missing_dkim_dir_is_noop_for_fresh_install", func(t *testing.T) {
		m, _, _ := newComposeApplyTestManager(t, nil)
		var chowned []string
		if err := m.normalizeComposeDKIMKeyPermissions(func(_ int, p string) error {
			chowned = append(chowned, p)
			return nil
		}); err != nil {
			t.Fatalf("expected missing dir to be a no-op, got %v", err)
		}
		if len(chowned) != 0 {
			t.Fatalf("expected no chown calls when dkim dir is absent, got %v", chowned)
		}
		// Exported entrypoint is also a safe no-op on fresh install (and non-root).
		if err := m.NormalizeComposeDKIMKeyPermissions(); err != nil {
			t.Fatalf("NormalizeComposeDKIMKeyPermissions failed: %v", err)
		}
	})

	t.Run("legacy_0600_0700_normalized_to_0640_0750", func(t *testing.T) {
		m, _, renderDir := newComposeApplyTestManager(t, nil)
		dkimDir := m.target(filepath.Join(renderDir, "dkim"))
		keysDir := filepath.Join(dkimDir, "keys")
		domainDir := filepath.Join(keysDir, "example.com")
		keyPath := filepath.Join(domainDir, "mail.private")
		selPath := filepath.Join(keysDir, "selectors.json")

		if err := os.MkdirAll(domainDir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(keyPath, []byte("PRIVATE KEY"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(selPath, []byte("{\"example.com\":\"mail\"}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		for _, dir := range []string{dkimDir, keysDir, domainDir} {
			if err := os.Chmod(dir, 0o700); err != nil {
				t.Fatal(err)
			}
		}

		chowned := map[string]bool{}
		if err := m.normalizeComposeDKIMKeyPermissions(func(fd int, p string) error {
			if fd < 0 {
				t.Fatalf("expected valid open fd for %s, got %d", p, fd)
			}
			chowned[p] = true
			return nil
		}); err != nil {
			t.Fatalf("normalizeComposeDKIMKeyPermissions failed: %v", err)
		}

		for _, dir := range []string{dkimDir, keysDir, domainDir} {
			info, err := os.Stat(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := info.Mode().Perm(); got != 0o750 || got&0o007 != 0 {
				t.Fatalf("dir %s mode = %04o, want 0750 with zero world bits", dir, got)
			}
			if !chowned[dir] {
				t.Fatalf("expected chown on dir %s", dir)
			}
		}
		kinfo, err := os.Stat(keyPath)
		if err != nil {
			t.Fatal(err)
		}
		if got := kinfo.Mode().Perm(); got != 0o640 || got&0o007 != 0 {
			t.Fatalf("key %s mode = %04o, want 0640 with zero world bits", keyPath, got)
		}
		if !chowned[keyPath] {
			t.Fatalf("expected chown on key %s", keyPath)
		}
		if chowned[selPath] {
			t.Fatalf("selectors.json should not be chowned as a private key")
		}
	})

	t.Run("symlinks_rejected", func(t *testing.T) {
		outside := t.TempDir()
		outsideFile := filepath.Join(outside, "target.private")
		if err := os.WriteFile(outsideFile, []byte("secret"), 0o600); err != nil {
			t.Fatal(err)
		}

		cases := []struct {
			name  string
			setup func(t *testing.T, m *ApplyManager, renderDir string)
		}{
			{
				name: "config_root_symlink",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					cfgRoot := m.target(renderDir)
					if err := os.MkdirAll(filepath.Dir(cfgRoot), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(outside, cfgRoot); err != nil {
						t.Fatal(err)
					}
				},
			},
			{
				name: "dkim_dir_symlink",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					dkimDir := m.target(filepath.Join(renderDir, "dkim"))
					if err := os.MkdirAll(filepath.Dir(dkimDir), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(outside, dkimDir); err != nil {
						t.Fatal(err)
					}
				},
			},
			{
				name: "keys_dir_symlink",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					keysDir := m.target(filepath.Join(renderDir, "dkim", "keys"))
					if err := os.MkdirAll(filepath.Dir(keysDir), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(outside, keysDir); err != nil {
						t.Fatal(err)
					}
				},
			},
			{
				name: "domain_dir_symlink",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					domainDir := m.target(filepath.Join(renderDir, "dkim", "keys", "example.com"))
					if err := os.MkdirAll(filepath.Dir(domainDir), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(outside, domainDir); err != nil {
						t.Fatal(err)
					}
				},
			},
			{
				name: "private_key_symlink",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					domainDir := m.target(filepath.Join(renderDir, "dkim", "keys", "example.com"))
					if err := os.MkdirAll(domainDir, 0o750); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(outsideFile, filepath.Join(domainDir, "mail.private")); err != nil {
						t.Fatal(err)
					}
				},
			},
			{
				name: "private_key_is_directory",
				setup: func(t *testing.T, m *ApplyManager, renderDir string) {
					fakeKeyDir := m.target(filepath.Join(renderDir, "dkim", "keys", "example.com", "mail.private"))
					if err := os.MkdirAll(fakeKeyDir, 0o700); err != nil {
						t.Fatal(err)
					}
				},
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				m, _, renderDir := newComposeApplyTestManager(t, nil)
				tc.setup(t, m, renderDir)
				err := m.normalizeComposeDKIMKeyPermissions(func(int, string) error { return nil })
				if !errors.Is(err, ErrRejected) {
					t.Fatalf("expected ErrRejected for %s, got %v", tc.name, err)
				}
				info, statErr := os.Stat(outsideFile)
				if statErr != nil {
					t.Fatal(statErr)
				}
				if got := info.Mode().Perm(); got != 0o600 {
					t.Fatalf("symlink target mode mutated to %04o, want 0600", got)
				}
			})
		}
	})
}

func TestComposeDetectDiskDriftOnLegacyDKIMManifestMode(t *testing.T) {
	m, _, renderDir := newComposeApplyTestManager(t, nil)
	rsaKey, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	privPEM := string(pem.EncodeToMemory(&pem.Block{
		Type:  "RSA PRIVATE KEY",
		Bytes: x509.MarshalPKCS1PrivateKey(rsaKey),
	}))
	snapBytes, err := json.Marshal(map[string]any{
		"postfix": map[string]any{
			"Domains": []map[string]any{{"FQDN": "example.com", "Status": "active"}},
		},
		"dkim": map[string]any{
			"Domains": []map[string]any{
				{"Domain": "example.com", "Selector": "mail", "PrivateKey": privPEM},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Apply(snapBytes); err != nil {
		t.Fatalf("initial Apply failed: %v", err)
	}
	if drifted, reason := m.CheckDiskDrift(); drifted {
		t.Fatalf("fresh apply should not report drift, got: %s", reason)
	}

	// Simulate an upgraded host whose manifest.json still records legacy 0600
	// and whose on-disk key also matches 0600 (same content hash).
	logicalKeyPath := filepath.Join(renderDir, "dkim", "keys", "example.com", "mail.private")
	diskKeyPath := m.target(logicalKeyPath)
	if err := os.Chmod(diskKeyPath, 0o600); err != nil {
		t.Fatal(err)
	}
	rec, ok := m.manifestFiles[logicalKeyPath]
	if !ok {
		t.Fatalf("expected manifest record for %s", logicalKeyPath)
	}
	rec.Mode = 0o600
	m.manifestFiles[logicalKeyPath] = rec

	drifted, reason := m.CheckDiskDrift()
	if !drifted {
		t.Fatal("expected policy drift on legacy 0600 compose DKIM manifest record")
	}
	if !strings.Contains(reason, "0640") {
		t.Fatalf("expected drift reason to mention 0640, got %q", reason)
	}

	// Next Apply with the identical snapshot must self-heal disk and manifest.json.
	if _, _, err := m.Apply(snapBytes); err != nil {
		t.Fatalf("self-heal Apply failed: %v", err)
	}
	info, err := os.Stat(diskKeyPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o640 {
		t.Fatalf("self-healed DKIM key mode = %04o, want 0640", got)
	}
	if got := m.manifestFiles[logicalKeyPath].Mode; got != 0o640 {
		t.Fatalf("self-healed manifest mode = %04o, want 0640", got)
	}
	if drifted, reason := m.CheckDiskDrift(); drifted {
		t.Fatalf("expected zero drift after self-heal, got: %s", reason)
	}
}
