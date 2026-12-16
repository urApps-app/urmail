package plugin

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
)

func hardeningHookArchive(t *testing.T, id, version, publisher, stage, urmailRange string) []byte {
	t.Helper()
	return packV3TestArchive(t, fmt.Sprintf("{\"schema_version\": 4, \"kind\": \"plugin\", \"id\": %q, \"name\": \"Hardening Hook\", \"version\": %q, \"publisher\": %q, \"compatibility\": {\"core_sdk\": \"^2.0.0\", \"host_abi\": \"^2.0.0\", \"host_api\": \"^1.0.0\", \"urmail_version\": %q}, \"scopes\": [\"ops:read\"], \"events\": [], \"hooks\": [{\"stage\": %q, \"priority\": 10, \"timeout_ms\": 500, \"fail_policy\": \"fail-closed\", \"security_critical\": true}], \"config_schema\": {\"type\": \"object\"}}", id, version, publisher, urmailRange, stage))
}

func hardeningRouteArchive(t *testing.T, kind string) []byte {
	t.Helper()
	version := "1.0.0"
	if kind == "static" {
		version = "1.1.0"
	}
	return packV3TestArchive(t, fmt.Sprintf("{\"schema_version\": 4, \"kind\": \"plugin\", \"id\": \"route-upgrade\", \"name\": \"Route Upgrade\", \"version\": %q, \"publisher\": \"partner-pub\", \"compatibility\": {\"core_sdk\": \"^2.0.0\", \"host_abi\": \"^2.0.0\", \"host_api\": \"^1.0.0\", \"urmail_version\": \">=1.0.0\"}, \"scopes\": [\"ops:read\"], \"routes\": [{\"path\": \"/hook\", \"kind\": %q, \"auth\": \"public\"}], \"config_schema\": {\"type\": \"object\"}}", version, kind))
}

// F-f67b945a45: a route kind change is a permission expansion and must wait for
// operator re-approval instead of upgrading live.
func TestLiveUpgradeRouteKindChangeRequiresReapproval(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	svc, err := NewService(store, &fakeBinder{})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := svc.InstallPackage(ctx, hardeningRouteArchive(t, "http"), true); err != nil {
		t.Fatalf("InstallPackage http: %v", err)
	}
	if _, err := svc.EnablePlugin(ctx, "route-upgrade", []string{"ops:read"}, nil); err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if _, err := svc.InstallPackage(ctx, hardeningRouteArchive(t, "static"), true); err != nil {
		t.Fatalf("InstallPackage static: %v", err)
	}
	p, err := svc.GetPlugin(ctx, "route-upgrade")
	if err != nil {
		t.Fatalf("GetPlugin: %v", err)
	}
	if p.Status != StatusPendingReapproval || !p.Enabled {
		t.Fatalf("kind-only route change must be staged for reapproval while the old version keeps running, got status=%s enabled=%v", p.Status, p.Enabled)
	}
	if len(p.Manifest.Routes) != 1 || p.Manifest.Routes[0].Kind != RouteKindHTTP {
		t.Fatalf("unapproved static route must not become the active manifest, got %+v", p.Manifest.Routes)
	}
}

// X-9cca68137d: disabling a plugin whose approved security_critical fail-closed
// hook was active must put the hook stage into safe mode.
func TestDisablePluginActivatesSafeModeForCriticalFailClosedHooks(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	svc, err := NewService(store, &revokingBinder{})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "disable-safe", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	if _, err := svc.EnablePlugin(ctx, "disable-safe", []string{"ops:read"}, nil); err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if modes, err := svc.ListHookStageSafeModes(ctx); err != nil || len(modes) != 0 {
		t.Fatalf("no safe mode before disable: modes=%+v err=%v", modes, err)
	}
	if _, err := svc.DisablePlugin(ctx, "disable-safe"); err != nil {
		t.Fatalf("DisablePlugin: %v", err)
	}
	modes, err := svc.ListHookStageSafeModes(ctx)
	if err != nil {
		t.Fatalf("ListHookStageSafeModes: %v", err)
	}
	if len(modes) != 1 || modes[0].Stage != "smtp.inbound@1" || modes[0].AckedAt != nil {
		t.Fatalf("disabling a plugin must put its approved critical hook stage into unacknowledged safe mode, got %+v", modes)
	}
}

// X-9cca68137d negative: hooks the operator did not approve must not activate
// safe mode on disable.
func TestDisablePluginDoesNotActivateSafeModeForUnapprovedHooks(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	svc, err := NewService(store, &revokingBinder{})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "disable-unapproved", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	if _, err := svc.EnablePluginWithOptions(ctx, "disable-unapproved", EnablePluginOptions{
		ApprovedScopes: []string{"ops:read"},
		ApprovedHooks:  []HookManifest{},
	}); err != nil {
		t.Fatalf("EnablePluginWithOptions: %v", err)
	}
	if _, err := svc.DisablePlugin(ctx, "disable-unapproved"); err != nil {
		t.Fatalf("DisablePlugin: %v", err)
	}
	modes, err := svc.ListHookStageSafeModes(ctx)
	if err != nil {
		t.Fatalf("ListHookStageSafeModes: %v", err)
	}
	if len(modes) != 0 {
		t.Fatalf("unapproved hook must not activate safe mode on disable, got %+v", modes)
	}
}

// F-41529f1503: safe mode must stay active while the plugin with the approved
// critical fail-closed hook waits in pending_reapproval / ready_to_restore.
func TestBootReconcileKeepsSafeModeForParkedCriticalHooks(t *testing.T) {
	for _, status := range []string{StatusReadyToRestore, StatusPendingReapproval} {
		t.Run(status, func(t *testing.T) {
			ctx := context.Background()
			store := newMemoryStore()
			svc, err := NewService(store, &fakeBinder{})
			if err != nil {
				t.Fatalf("NewService: %v", err)
			}
			svc.SetCoreVersion("1.2.0")
			if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "park-safe", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0 <2.0.0"), true); err != nil {
				t.Fatalf("InstallPackage: %v", err)
			}
			if _, err := svc.EnablePlugin(ctx, "park-safe", []string{"ops:read"}, nil); err != nil {
				t.Fatalf("EnablePlugin: %v", err)
			}
			if _, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("2.0.0"), &spyReconcileHooks{}); err != nil {
				t.Fatalf("initial incompatible reconcile: %v", err)
			}
			if _, err := store.SetPluginCompatState(ctx, "park-safe", CompatStateUpdate{
				Status:                    status,
				Enabled:                   false,
				CheckedCoreVersion:        "2.0.0",
				WasEnabledBeforeIncompat:  true,
				SyncSubscriptionsAndHooks: true,
			}); err != nil {
				t.Fatalf("SetPluginCompatState %s: %v", status, err)
			}
			res, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{})
			if err != nil {
				t.Fatalf("boot reconcile: %v", err)
			}
			if slices.Contains(res.RestoredIDs, "park-safe") {
				t.Fatalf("%s plugin must await explicit operator restore, got RestoredIDs=%v", status, res.RestoredIDs)
			}
			modes, err := svc.ListHookStageSafeModes(ctx)
			if err != nil {
				t.Fatalf("ListHookStageSafeModes: %v", err)
			}
			if len(modes) != 1 || modes[0].Stage != "smtp.inbound@1" {
				t.Fatalf("safe mode must be kept while %s plugin is disabled, got %+v", status, modes)
			}

			// Once the plugin is actually active again the unused safe-mode row is cleared.
			if _, err := store.SetPluginCompatState(ctx, "park-safe", CompatStateUpdate{
				Status:                    StatusRunning,
				Enabled:                   true,
				CheckedCoreVersion:        "1.2.0",
				WasEnabledBeforeIncompat:  false,
				SyncSubscriptionsAndHooks: true,
			}); err != nil {
				t.Fatalf("activate plugin: %v", err)
			}
			if _, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{}); err != nil {
				t.Fatalf("reconcile after activation: %v", err)
			}
			modes, err = svc.ListHookStageSafeModes(ctx)
			if err != nil || len(modes) != 0 {
				t.Fatalf("active hook must clear safe mode, got %+v err=%v", modes, err)
			}
		})
	}
}

// F-41529f1503: a parked plugin's stored manifest may already carry an update
// whose hook no longer matches the old approval. The old approved critical hook
// is still the protection that was lost, so safe mode must stay until the
// plugin is active or the approval itself changes.
func TestBootReconcileKeepsSafeModeWhenParkedManifestAwaitsApproval(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	svc, err := NewService(store, &fakeBinder{})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "park-changed", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0 <2.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	if _, err := svc.EnablePlugin(ctx, "park-changed", []string{"ops:read"}, nil); err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if _, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("2.0.0"), &spyReconcileHooks{}); err != nil {
		t.Fatalf("incompatible reconcile: %v", err)
	}
	if _, err := store.SetPluginCompatState(ctx, "park-changed", CompatStateUpdate{
		Status:                    StatusPendingReapproval,
		Enabled:                   false,
		CheckedCoreVersion:        "2.0.0",
		WasEnabledBeforeIncompat:  true,
		SyncSubscriptionsAndHooks: true,
	}); err != nil {
		t.Fatalf("park plugin: %v", err)
	}
	store.mu.Lock()
	rec := store.plugins["park-changed"]
	rec.Manifest.Hooks[0].Priority = 20 // changed declaration: no longer inside the old hook approval
	store.plugins["park-changed"] = rec
	store.mu.Unlock()
	if _, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{}); err != nil {
		t.Fatalf("boot reconcile: %v", err)
	}
	modes, err := svc.ListHookStageSafeModes(ctx)
	if err != nil {
		t.Fatalf("ListHookStageSafeModes: %v", err)
	}
	if len(modes) != 1 || modes[0].Stage != "smtp.inbound@1" {
		t.Fatalf("safe mode must stay while the changed hook awaits re-approval, got %+v", modes)
	}
}

// F-dcf3774c28 / F-c6a9c90e08: revoking a publisher must cover parked plugins
// (clearing was_enabled_before_incompat and revoking their OAuth client), and
// boot reconcile must never restore a revoked publisher's plugin.
func TestPublisherRevocationCoversParkedPluginAndBlocksAutoRestore(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	binder := &revokingBinder{}
	svc, err := NewService(store, binder)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := store.UpsertTrustedPublisher(ctx, TrustedPublisherRecord{Publisher: "partner-pub", PublicKeyB64: "AAAA", Builtin: false}); err != nil {
		t.Fatalf("UpsertTrustedPublisher: %v", err)
	}
	if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "revoked-park", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0 <2.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	enabled, err := svc.EnablePlugin(ctx, "revoked-park", []string{"ops:read"}, nil)
	if err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if enabled.OAuthClientID == "" {
		t.Fatal("expected an oauth client to be minted on enable")
	}
	if _, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("2.0.0"), &spyReconcileHooks{}); err != nil {
		t.Fatalf("incompatible reconcile: %v", err)
	}
	p, err := svc.GetPlugin(ctx, "revoked-park")
	if err != nil || p.Status != StatusDisabledIncompatible || !p.WasEnabledBeforeIncompat {
		t.Fatalf("plugin must be parked disabled_incompatible with was flag before revocation, got %+v err=%v", p, err)
	}

	disabledIDs, err := svc.RevokeTrustedPublisher(ctx, "partner-pub")
	if err != nil {
		t.Fatalf("RevokeTrustedPublisher: %v", err)
	}
	if !slices.Contains(disabledIDs, "revoked-park") {
		t.Fatalf("revocation must include parked plugin, got %v", disabledIDs)
	}
	if !slices.Contains(binder.revoked, enabled.OAuthClientID) {
		t.Fatalf("revocation must revoke the parked plugin's oauth client %q, revoked=%v", enabled.OAuthClientID, binder.revoked)
	}
	p, err = svc.GetPlugin(ctx, "revoked-park")
	if err != nil {
		t.Fatalf("GetPlugin: %v", err)
	}
	if p.Enabled || p.WasEnabledBeforeIncompat {
		t.Fatalf("revoked parked plugin must stay disabled without auto-restore flag, got %+v", p)
	}

	res, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{})
	if err != nil {
		t.Fatalf("boot reconcile after revocation: %v", err)
	}
	if slices.Contains(res.RestoredIDs, "revoked-park") {
		t.Fatalf("boot reconcile must not restore a revoked publisher's plugin, got RestoredIDs=%v", res.RestoredIDs)
	}
	p, _ = svc.GetPlugin(ctx, "revoked-park")
	if p.Enabled {
		t.Fatalf("revoked publisher's plugin must remain disabled, got %+v", p)
	}
}

// F-c6a9c90e08 defense in depth: even if a revoked publisher's parked flag was
// not cleared, boot reconcile refuses to restore the plugin and clears the flag.
func TestBootReconcileRefusesRevokedPublisherEvenWithParkedFlag(t *testing.T) {
	ctx := context.Background()
	store := newMemoryStore()
	binder := &revokingBinder{}
	svc, err := NewService(store, binder)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.SetCoreVersion("1.2.0")
	if _, err := store.UpsertTrustedPublisher(ctx, TrustedPublisherRecord{Publisher: "partner-pub", PublicKeyB64: "AAAA", Builtin: false}); err != nil {
		t.Fatalf("UpsertTrustedPublisher: %v", err)
	}
	if _, err := svc.InstallPackage(ctx, hardeningHookArchive(t, "legacy-revoked", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	enabled, err := svc.EnablePlugin(ctx, "legacy-revoked", []string{"ops:read"}, nil)
	if err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if _, err := store.SetPluginCompatState(ctx, "legacy-revoked", CompatStateUpdate{
		Status:                    StatusDisabledIncompatible,
		Enabled:                   false,
		CheckedCoreVersion:        "1.2.0",
		WasEnabledBeforeIncompat:  true,
		SyncSubscriptionsAndHooks: true,
	}); err != nil {
		t.Fatalf("park plugin: %v", err)
	}
	// Revoke only the publisher row, leaving the parked flag set as a legacy row would.
	store.mu.Lock()
	tp := store.trustedPublishers["partner-pub"]
	tp.RevokedAt = ptrTime(time.Now().UTC())
	store.trustedPublishers["partner-pub"] = tp
	store.mu.Unlock()

	res, err := svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{})
	if err != nil {
		t.Fatalf("boot reconcile: %v", err)
	}
	if slices.Contains(res.RestoredIDs, "legacy-revoked") {
		t.Fatalf("revoked publisher's plugin must not be restored, got RestoredIDs=%v", res.RestoredIDs)
	}
	p, err := svc.GetPlugin(ctx, "legacy-revoked")
	if err != nil {
		t.Fatalf("GetPlugin: %v", err)
	}
	if p.Enabled || p.WasEnabledBeforeIncompat || p.Status != StatusDisabledIncompatible {
		t.Fatalf("refused restore must leave plugin disabled with cleared flag, got %+v", p)
	}
	if enabled.OAuthClientID == "" || !slices.Contains(binder.revoked, enabled.OAuthClientID) {
		t.Fatalf("refused restore must revoke the plugin oauth client %q, revoked=%v", enabled.OAuthClientID, binder.revoked)
	}
}
