package plugin

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
)

var (
	// ErrCatalogTargetChanged requires a new operator review.
	ErrCatalogTargetChanged = errors.New("plugin: reviewed catalog target changed")
	// ErrUnsafeRestore rejects an incompatible reverse data migration.
	ErrUnsafeRestore = errors.New("plugin: data compatibility for restore not established")
)

// CatalogTarget binds a verified archive to the exact operator decision.
// The check is repeated inside the package transaction after locking the
// source and active plugin. No network or cross-service calls are made there.
type CatalogTarget struct {
	VisibilityVersion                                        string
	SourceID                                                 int64
	ID, Version, Publisher                                   string
	RawDigest, CurrentVersion, CurrentDigest, ApprovalDigest string
	Restore, Local, Automatic                                bool
	CheckSource                                              func(url, publisher, publicKey string, signed []byte, signature string) error `json:"-"`
}

// ApprovalDigest includes all state used to decide whether an update can
// replace the current package without exceeding its existing grants.
func ApprovalDigest(p PluginRecord) string {
	b, _ := json.Marshal([]any{ApprovedPermissionSnapshot(p), p.StagedVersion, p.ApprovedByOperator, p.Enabled, p.Status, p.DomainScope, p.WasEnabledBeforeIncompat, p.CatalogSourceID})
	return archiveSHA(b)
}

func archiveSHA(raw []byte) string {
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func (t *CatalogTarget) validate(prev PluginRecord, exists bool, m Manifest, raw []byte) error {
	if t.ID != m.ID || t.Version != m.Version || t.Publisher != m.Publisher || t.RawDigest != archiveSHA(raw) || exists != (t.CurrentVersion != "") {
		return ErrCatalogTargetChanged
	}
	if !exists {
		if t.Automatic || t.Restore {
			return ErrCatalogTargetChanged
		}
		return nil
	}
	version := prev.ActiveVersion
	if version == "" {
		version = prev.Version
	}
	if prev.Publisher != t.Publisher || version != t.CurrentVersion || prev.ImageDigest != t.CurrentDigest || t.ApprovalDigest != ApprovalDigest(prev) || (prev.CatalogSourceID != 0 && prev.CatalogSourceID != t.SourceID) {
		return ErrCatalogTargetChanged
	}
	before, e1 := contracts.ParseSemVer(version)
	after, e2 := contracts.ParseSemVer(m.Version)
	if e1 != nil || e2 != nil {
		return ErrCatalogTargetChanged
	}
	cmp := contracts.CompareSemVer(after, before)
	if t.Restore {
		if cmp >= 0 || prev.Status != StatusDisabledIncompatible || !RestoreDataCompatible(prev.Manifest, m) {
			return ErrUnsafeRestore
		}
	} else if cmp <= 0 {
		return ErrDowngradeNotAllowed
	}
	if t.Automatic {
		diff := contracts.ComputePermissionDiff(ApprovedPermissionSnapshot(prev), m.PermissionSnapshot())
		if !prev.AutoUpdate || prev.StagedVersion != "" || t.Restore || after.Pre != "" || before.Major != after.Major || diff.HasExpansion() || backendHooksExpanded(prev.ApprovedBackendHooks, m.BackendHooks) {
			return ErrCatalogTargetChanged
		}
	}
	return nil
}

// RestoreDataCompatible is deliberately conservative: a signed older release
// cannot infer a reverse migration for changed config or collection schemas.
func RestoreDataCompatible(active, target Manifest) bool {
	same := func(a, b any) bool {
		left, e1 := json.Marshal(a)
		right, e2 := json.Marshal(b)
		if e1 != nil || e2 != nil {
			return false
		}
		var x, y any
		if json.Unmarshal(left, &x) != nil || json.Unmarshal(right, &y) != nil {
			return false
		}
		left, _ = json.Marshal(x)
		right, _ = json.Marshal(y)
		return bytes.Equal(left, right)
	}
	return same(active.ConfigSchema, target.ConfigSchema) &&
		same(active.PlatformConfigSchema, target.PlatformConfigSchema) &&
		same(active.UserSettingsSchema, target.UserSettingsSchema) &&
		same(active.Collections, target.Collections)
}

func (t *CatalogTarget) lockSource(ctx context.Context, tx pgx.Tx) error {
	if t.SourceID == 0 {
		return nil
	}
	if t.CheckSource == nil {
		return ErrCatalogTargetChanged
	}
	var url, publisher, key, sig string
	var signed []byte
	err := tx.QueryRow(ctx, `SELECT index_url,publisher,public_key_b64,signed_index,COALESCE(index_signature,'') FROM integration.catalog_sources WHERE id=$1 AND enabled FOR SHARE`, t.SourceID).Scan(&url, &publisher, &key, &signed, &sig)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCatalogTargetChanged
	}
	if err != nil {
		return err
	}
	var trusted bool
	err = tx.QueryRow(ctx, `SELECT public_key_b64=$2 AND revoked_at IS NULL FROM integration.plugin_trusted_publishers WHERE publisher=$1 FOR SHARE`, publisher, key).Scan(&trusted)
	if errors.Is(err, pgx.ErrNoRows) && publisher == OfficialPublisher && key == OfficialPublicKeyB64 {
		trusted = true
		err = nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if !trusted {
		return ErrUntrustedPublisher
	}
	return t.CheckSource(url, publisher, key, signed, sig)
}

func checkApprovalPin(ctx context.Context, tx pgx.Tx, id, version, digest string, staged bool) error {
	if version == "" && digest == "" {
		return nil
	}
	var match bool
	err := tx.QueryRow(ctx, `SELECT CASE WHEN $4 THEN p.version=$2 AND EXISTS(
        SELECT 1 FROM integration.plugin_packages WHERE plugin_id=p.id AND version=$2 AND digest=$3 AND publisher=p.publisher)
        ELSE COALESCE(NULLIF(p.active_version,''),p.version)=$2 AND p.image_digest=$3 END
        FROM integration.plugins p WHERE p.id=$1 FOR UPDATE`, id, version, digest, staged).Scan(&match)
	if err != nil {
		return err
	}
	if !match {
		return ErrCatalogTargetChanged
	}
	return nil
}

// ApplyCatalogStatuses runs in the same transaction as the signed snapshot.
// A withdrawn or quarantined release remains running, but cannot be a rollback
// target. A security revocation is sticky and uses the ordinary disable path,
// including fail-closed hook protection and host reload notifications.
func ApplyCatalogStatuses(ctx context.Context, tx pgx.Tx, sourceID int64, raw []byte) error {
	rows, err := tx.Query(ctx, `SELECT id FROM integration.plugins WHERE catalog_source_id=$1 ORDER BY id FOR UPDATE`, sourceID)
	if err != nil {
		return err
	}
	bound, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(bound) == 0 {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE integration.plugin_packages AS pkg SET catalog_status=rel->>'status'
 FROM integration.plugins AS p,jsonb_array_elements($2::jsonb->'plugins') AS app,
 jsonb_array_elements(app->'releases') AS rel
 WHERE p.catalog_source_id=$1 AND p.id=app->>'id' AND p.publisher=app->>'publisher'
 AND pkg.plugin_id=p.id AND pkg.publisher=p.publisher AND pkg.version=rel->>'version'
 AND pkg.catalog_status IS DISTINCT FROM 'revoked'
 AND COALESCE(pkg.catalog_status,'available')<>rel->>'status'`, sourceID, string(raw))
	if err != nil {
		return err
	}
	rows, err = tx.Query(ctx, `SELECT p.id FROM integration.plugins p JOIN integration.plugin_packages pkg
 ON pkg.plugin_id=p.id AND pkg.version=COALESCE(NULLIF(p.active_version,''),p.version)
 WHERE p.catalog_source_id=$1 AND pkg.catalog_status='revoked' AND (p.enabled OR p.was_enabled_before_incompat)`, sourceID)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if _, err = setPluginEnabledTx(ctx, tx, id, false, nil, nil, nil, nil, nil, "", "", ""); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE integration.plugins SET last_error='catalog release revoked' WHERE id=$1`, id); err != nil {
			return err
		}
	}
	return nil
}

func allowCatalogActivation(ctx context.Context, tx pgx.Tx, id, version string, changing bool) error {
	var status string
	err := tx.QueryRow(ctx, `SELECT COALESCE(pkg.catalog_status,'available') FROM integration.plugins p
 LEFT JOIN integration.plugin_packages pkg ON pkg.plugin_id=p.id AND pkg.version=COALESCE(NULLIF($2,''),NULLIF(p.active_version,''),p.version)
 WHERE p.id=$1 FOR UPDATE OF p`, id, version).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if status == "revoked" || (changing && status != "available") {
		return ErrCatalogTargetChanged
	}
	return nil
}

// checkVisibility protects both approval steps. The default policy has no row
// to lock, so hold a short SHARE lock against concurrent first inserts.
func checkVisibility(ctx context.Context, tx pgx.Tx, id, version string) error {
	if version == "" {
		return nil
	}
	if version == "0" {
		if _, err := tx.Exec(ctx, `LOCK TABLE integration.app_access_policies IN SHARE MODE`); err != nil {
			return err
		}
	}
	var changed time.Time
	err := tx.QueryRow(ctx, `SELECT updated_at FROM integration.app_access_policies WHERE app_kind=$1 AND app_id=$2 FOR SHARE`, AppPlugin, id).Scan(&changed)
	if errors.Is(err, pgx.ErrNoRows) {
		if version == "0" {
			return nil
		}
		return ErrCatalogTargetChanged
	}
	if err != nil {
		return err
	}
	if changed.UTC().Format(time.RFC3339Nano) != version {
		return ErrCatalogTargetChanged
	}
	return nil
}
