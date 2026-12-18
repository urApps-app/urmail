package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestCatalogTargetRechecksInstallation(t *testing.T) {
	cfg := json.RawMessage(`{"type":"object"}`)
	prev := PluginRecord{ID: "demo", Publisher: "studio", CatalogSourceID: 1, Version: "1.0.0", ActiveVersion: "1.0.0", ImageDigest: "sha256:active", AutoUpdate: true,
		Manifest: Manifest{ID: "demo", Version: "1.0.0", Publisher: "studio", ConfigSchema: cfg}}
	next := prev.Manifest
	next.Version = "1.1.0"
	raw := []byte("package")
	target := CatalogTarget{SourceID: 1, ID: "demo", Publisher: "studio", Version: next.Version, RawDigest: archiveSHA(raw), CurrentVersion: prev.ActiveVersion, CurrentDigest: prev.ImageDigest, ApprovalDigest: ApprovalDigest(prev), Automatic: true}
	if err := target.validate(prev, true, next, raw); err != nil {
		t.Fatal(err)
	}
	prev.AutoUpdate = false
	if !errors.Is(target.validate(prev, true, next, raw), ErrCatalogTargetChanged) {
		t.Fatal("updated after opt-out")
	}
	prev.AutoUpdate = true
	next.Scopes = []string{"ops:read"}
	if !errors.Is(target.validate(prev, true, next, raw), ErrCatalogTargetChanged) {
		t.Fatal("expanded permissions")
	}
	next.Scopes = nil
	prev.ApprovedHosts = []string{"other.example"}
	if !errors.Is(target.validate(prev, true, next, raw), ErrCatalogTargetChanged) {
		t.Fatal("stale approval")
	}
	prev.ApprovedHosts = nil
	target.Automatic = false
	target.Version = "0.9.0"
	next.Version = target.Version
	if !errors.Is(target.validate(prev, true, next, raw), ErrDowngradeNotAllowed) {
		t.Fatal("ordinary downgrade allowed")
	}
	target.Restore = true
	if !errors.Is(target.validate(prev, true, next, raw), ErrUnsafeRestore) {
		t.Fatal("running app restored")
	}
	prev.Status = StatusDisabledIncompatible
	target.ApprovalDigest = ApprovalDigest(prev)
	if err := target.validate(prev, true, next, raw); err != nil {
		t.Fatal(err)
	}
	next.UserSettingsSchema = json.RawMessage(`{"type":"integer"}`)
	if !errors.Is(target.validate(prev, true, next, raw), ErrUnsafeRestore) {
		t.Fatal("schema changed on restore")
	}
}

func TestPGCatalogRollbackAndPinnedEnable(t *testing.T) {
	f := newPGPluginFixture(t)
	ctx := context.Background()
	const id = "demo"
	for _, v := range []string{"1.0.0", "1.1.0"} {
		if _, err := f.svc.InstallPackage(ctx, pgPluginArchive(t, id, v, "studio"), true); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.store.SetPluginAutoUpdate(ctx, id, true); err != nil {
		t.Fatal(err)
	}
	current, err := f.store.GetPlugin(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.store.RollbackPlugin(ctx, id, "1.0.0"); err != nil {
		t.Fatal(err)
	}
	restored, err := f.store.GetPlugin(ctx, id)
	if err != nil || restored.AutoUpdate || restored.ActiveVersion != "1.0.0" {
		t.Fatalf("rollback: %+v %v", restored, err)
	}
	if _, err = f.store.setPluginEnabledPinned(ctx, id, true, nil, nil, nil, nil, nil, "", current.ActiveVersion, current.ImageDigest, ""); !errors.Is(err, ErrCatalogTargetChanged) {
		t.Fatalf("stale enable: %v", err)
	}
}
