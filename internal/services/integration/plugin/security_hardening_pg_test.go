package plugin

import (
	"context"
	"slices"
	"testing"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
)

// F-dcf3774c28 / F-c6a9c90e08: revoking a publisher on the real store must also
// cover a parked disabled_incompatible plugin with was_enabled_before_incompat,
// revoke its OAuth client, and keep boot reconcile from restoring it.
func TestPGRevokeTrustedPublisherCoversParkedPlugin(t *testing.T) {
	f := newPGPluginFixture(t)
	ctx := context.Background()
	binder := f.svc.binder.(*revokingBinder)
	if _, err := f.store.UpsertTrustedPublisher(ctx, TrustedPublisherRecord{Publisher: "partner-pub", PublicKeyB64: "AAAA", Builtin: false}); err != nil {
		t.Fatalf("UpsertTrustedPublisher: %v", err)
	}
	if _, err := f.svc.InstallPackage(ctx, hardeningHookArchive(t, "revoked-park", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0 <2.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	rec, err := f.svc.EnablePlugin(ctx, "revoked-park", []string{"ops:read"}, nil)
	if err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	if rec.OAuthClientID == "" {
		t.Fatal("expected an oauth client id")
	}
	if _, err := f.svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("2.0.0"), &spyReconcileHooks{}); err != nil {
		t.Fatalf("incompatible reconcile: %v", err)
	}
	var enabled, was bool
	var status string
	if err := f.pool.QueryRow(ctx, `SELECT enabled, status, COALESCE(was_enabled_before_incompat, false)
		FROM integration.plugins WHERE id = 'revoked-park'`).Scan(&enabled, &status, &was); err != nil {
		t.Fatal(err)
	}
	if enabled || status != StatusDisabledIncompatible || !was {
		t.Fatalf("precondition: parked plugin enabled=%v status=%s was=%v", enabled, status, was)
	}

	disabledIDs, err := f.svc.RevokeTrustedPublisher(ctx, "partner-pub")
	if err != nil {
		t.Fatalf("RevokeTrustedPublisher: %v", err)
	}
	if !slices.Contains(disabledIDs, "revoked-park") {
		t.Fatalf("revocation must include parked plugin, got %v", disabledIDs)
	}
	if !slices.Contains(binder.revoked, rec.OAuthClientID) {
		t.Fatalf("revocation must revoke the parked plugin oauth client %q, revoked=%v", rec.OAuthClientID, binder.revoked)
	}
	if err := f.pool.QueryRow(ctx, `SELECT enabled, status, COALESCE(was_enabled_before_incompat, false), COALESCE(last_error, '')
		FROM integration.plugins WHERE id = 'revoked-park'`).Scan(&enabled, &status, &was, new(string)); err != nil {
		t.Fatal(err)
	}
	if enabled || was || status != StatusDisabledIncompatible {
		t.Fatalf("revoked parked plugin must be disabled and have its auto-restore flag cleared, enabled=%v was=%v status=%s", enabled, was, status)
	}

	res, err := f.svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{})
	if err != nil {
		t.Fatalf("boot reconcile after revocation: %v", err)
	}
	if slices.Contains(res.RestoredIDs, "revoked-park") {
		t.Fatalf("boot reconcile must not restore a revoked publisher's plugin, got %v", res.RestoredIDs)
	}
	if err := f.pool.QueryRow(ctx, `SELECT enabled FROM integration.plugins WHERE id = 'revoked-park'`).Scan(&enabled); err != nil || enabled {
		t.Fatalf("revoked plugin must remain disabled, enabled=%v err=%v", enabled, err)
	}
}

// F-c6a9c90e08: a parked plugin whose publisher is revoked must not be restored
// by boot reconcile even if the legacy row still has the auto-restore flag set.
func TestPGBootReconcileRefusesRevokedPublisherLegacyFlag(t *testing.T) {
	f := newPGPluginFixture(t)
	ctx := context.Background()
	if _, err := f.store.UpsertTrustedPublisher(ctx, TrustedPublisherRecord{Publisher: "partner-pub", PublicKeyB64: "AAAA", Builtin: false}); err != nil {
		t.Fatalf("UpsertTrustedPublisher: %v", err)
	}
	if _, err := f.svc.InstallPackage(ctx, hardeningHookArchive(t, "legacy-revoked", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0"), true); err != nil {
		t.Fatalf("InstallPackage: %v", err)
	}
	if _, err := f.svc.EnablePlugin(ctx, "legacy-revoked", []string{"ops:read"}, nil); err != nil {
		t.Fatalf("EnablePlugin: %v", err)
	}
	// Park and revoke directly in SQL, leaving was_enabled_before_incompat=true.
	f.exec(t, `UPDATE integration.plugins
		SET enabled = false, status = 'disabled_incompatible', was_enabled_before_incompat = true
		WHERE id = 'legacy-revoked'`)
	f.exec(t, `UPDATE integration.plugin_trusted_publishers SET revoked_at = now() WHERE publisher = 'partner-pub'`)

	res, err := f.svc.ReconcileBootCompatibility(ctx, contracts.CurrentCoreContracts("1.2.0"), &spyReconcileHooks{})
	if err != nil {
		t.Fatalf("boot reconcile: %v", err)
	}
	if slices.Contains(res.RestoredIDs, "legacy-revoked") {
		t.Fatalf("revoked publisher's plugin must not be restored, got RestoredIDs=%v", res.RestoredIDs)
	}
	var enabled, was bool
	var status string
	if err := f.pool.QueryRow(ctx, `SELECT enabled, status, COALESCE(was_enabled_before_incompat, false)
		FROM integration.plugins WHERE id = 'legacy-revoked'`).Scan(&enabled, &status, &was); err != nil {
		t.Fatal(err)
	}
	if enabled || was || status != StatusDisabledIncompatible {
		t.Fatalf("refused restore must leave plugin disabled with cleared flag, enabled=%v was=%v status=%s", enabled, was, status)
	}
}

// X-9cca68137d: disabling a plugin through the service or the store must place
// its approved security_critical fail-closed stages into safe mode atomically
// with disabling the hooks, and raise the critical alert.
func TestPGDisablePluginActivatesHookStageSafeMode(t *testing.T) {
	f := newPGPluginFixture(t)
	ctx := context.Background()

	unacked := func(stage string) int {
		t.Helper()
		var n int
		if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM integration.hook_stage_safe_mode WHERE stage = $1 AND acked_at IS NULL`, stage).Scan(&n); err != nil {
			t.Fatalf("count safe mode %s: %v", stage, err)
		}
		return n
	}
	alertFiring := func(stage string) bool {
		t.Helper()
		var state string
		err := f.pool.QueryRow(ctx, `SELECT state FROM public.operational_alerts WHERE alert_key = $1`, "hook_stage_safe_mode:"+stage).Scan(&state)
		return err == nil && state == "firing"
	}

	t.Run("service disable", func(t *testing.T) {
		if _, err := f.svc.InstallPackage(ctx, hardeningHookArchive(t, "disable-safe", "1.0.0", "partner-pub", "smtp.inbound@1", ">=1.0.0"), true); err != nil {
			t.Fatalf("InstallPackage: %v", err)
		}
		if _, err := f.svc.EnablePlugin(ctx, "disable-safe", []string{"ops:read"}, nil); err != nil {
			t.Fatalf("EnablePlugin: %v", err)
		}
		if _, err := f.svc.DisablePlugin(ctx, "disable-safe"); err != nil {
			t.Fatalf("DisablePlugin: %v", err)
		}
		if n := unacked("smtp.inbound@1"); n != 1 {
			t.Fatalf("service disable must activate safe mode for the critical hook stage, got %d rows", n)
		}
		if !alertFiring("smtp.inbound@1") {
			t.Fatal("service disable must raise the critical hook_stage_safe_mode alert")
		}
		if n := f.count(t, `SELECT count(*) FROM integration.plugin_hooks WHERE plugin_id = 'disable-safe' AND enabled`); n != 0 {
			t.Fatalf("hooks must be disabled, got %d active rows", n)
		}
	})

	t.Run("store disable", func(t *testing.T) {
		if _, err := f.svc.InstallPackage(ctx, hardeningHookArchive(t, "disable-store", "1.0.0", "partner-pub", "smtp.submission@1", ">=1.0.0"), true); err != nil {
			t.Fatalf("InstallPackage: %v", err)
		}
		if _, err := f.svc.EnablePlugin(ctx, "disable-store", []string{"ops:read"}, nil); err != nil {
			t.Fatalf("EnablePlugin: %v", err)
		}
		if _, err := f.store.SetPluginEnabledWithApprovals(ctx, "disable-store", false, nil, nil, nil, nil, nil, ""); err != nil {
			t.Fatalf("direct store disable: %v", err)
		}
		if n := unacked("smtp.submission@1"); n != 1 {
			t.Fatalf("direct store disable must activate safe mode atomically, got %d rows", n)
		}
		if !alertFiring("smtp.submission@1") {
			t.Fatal("direct store disable must raise the critical hook_stage_safe_mode alert")
		}
	})

	t.Run("unapproved hook", func(t *testing.T) {
		const stage = "auth.before_login@1"
		if _, err := f.svc.InstallPackage(ctx, hardeningHookArchive(t, "disable-unapproved", "1.0.0", "partner-pub", stage, ">=1.0.0"), true); err != nil {
			t.Fatalf("InstallPackage: %v", err)
		}
		if _, err := f.svc.EnablePluginWithOptions(ctx, "disable-unapproved", EnablePluginOptions{
			ApprovedScopes: []string{"ops:read"},
			ApprovedHooks:  []HookManifest{},
		}); err != nil {
			t.Fatalf("EnablePluginWithOptions: %v", err)
		}
		if _, err := f.svc.DisablePlugin(ctx, "disable-unapproved"); err != nil {
			t.Fatalf("DisablePlugin: %v", err)
		}
		if n := unacked(stage); n != 0 {
			t.Fatalf("unapproved hook must not activate safe mode, got %d rows", n)
		}
	})
}
