package catalog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

// ErrSourceMismatch indicates an update attempted to change source or publisher.
var ErrSourceMismatch = errors.New("catalog: application is not associated with this publisher and source")

func sameJSON(a, b any) bool {
	x, e1 := json.Marshal(a)
	y, e2 := json.Marshal(b)
	return e1 == nil && e2 == nil && bytes.Equal(x, y)
}

// requireRelease compares only the reviewed app and release. Publishing another
// application or rotating the snapshot expiry does not invalidate this review.
func requireRelease(idx *Index, publisher, id string, rel ReleaseEntry) error {
	for _, item := range idx.Plugins {
		if item.ID != id {
			continue
		}
		if item.Publisher != publisher || (item.Kind != "" && item.Kind != KindPlugin) {
			return ErrSourceMismatch
		}
		for _, r := range item.Releases {
			if r.Version == rel.Version && r.Available() && sameJSON(r, rel) && rel.LocalPath == "" {
				return nil
			}
		}
	}
	return plugin.ErrCatalogTargetChanged
}

func validatePackage(pkg plugin.PackageArchive, src SourceRecord, id string, rel ReleaseEntry) error {
	m := pkg.Manifest
	if m.ID != id || m.Publisher != src.Publisher || m.Version != rel.Version ||
		(rel.ManifestSchema != 0 && m.SchemaVersion != rel.ManifestSchema) ||
		(rel.Signature != "" && pkg.Signature != rel.Signature) {
		return plugin.ErrCatalogTargetChanged
	}
	if err := plugin.VerifyArchiveSignature(pkg, src.PublicKeyB64); err != nil {
		return err
	}
	declared := m.PermissionSnapshot()
	if !sameJSON(declared, rel.PermissionSnapshot()) || !slices.Equal(m.Scopes, rel.Scopes) ||
		!slices.Equal(m.DelegatedScopes, rel.DelegatedScopes) || !slices.Equal(m.HostCapabilities, rel.HostCapabilities) ||
		!slices.Equal(m.AllowedHosts, rel.AllowedHosts) || !sameJSON(m.Providers, rel.Providers) ||
		!slices.Equal(m.DeclaredEvents(), rel.declaredEvents()) {
		return fmt.Errorf("%w: permissions do not match signed package", plugin.ErrCatalogTargetChanged)
	}
	eff := m.EffectiveCompatibility()
	want := CatalogCompatibility{HostABI: eff.HostABI, HostAPI: eff.HostAPI, CoreSDK: eff.CoreSDK, UrmailVersion: eff.UrmailVersion, TestedUpTo: eff.TestedUpTo, UIContract: eff.UIContract, DSL: eff.DSL}
	if rel.Compatibility == nil || want != *rel.Compatibility {
		return fmt.Errorf("%w: compatibility does not match signed package", plugin.ErrCatalogTargetChanged)
	}
	return nil
}

// VerifiedPackage returns the verified bytes and options as a pair. Re-read
// installed state after any network access, then pin it for the write lock.
func (s *Service) VerifiedPackage(ctx context.Context, plugins *plugin.Service, sourceID int64, id string, rel ReleaseEntry, currentVersion string, restore bool) ([]byte, plugin.InstallPackageOptions, error) {
	var opts plugin.InstallPackageOptions
	src, err := s.GetSource(ctx, sourceID)
	if err != nil {
		return nil, opts, err
	}
	idx, err := s.VerifiedIndex(ctx, src)
	if err != nil {
		return nil, opts, err
	}
	if err = requireRelease(idx, src.Publisher, id, rel); err != nil {
		return nil, opts, err
	}
	t := &plugin.CatalogTarget{SourceID: src.ID, ID: id, Version: rel.Version, Publisher: src.Publisher, RawDigest: rel.Digest, CurrentVersion: currentVersion, Restore: restore}
	var data []byte
	if restore {
		pkg, e := plugins.GetPackage(ctx, id, rel.Version)
		if e == nil {
			data = pkg.PackageBytes
			t.Local = true
		} else if !errors.Is(e, plugin.ErrPackageNotFound) {
			return nil, opts, e
		}
	}
	if !t.Local {
		data, err = s.DownloadRelease(ctx, rel)
		if err != nil {
			return nil, opts, err
		}
	}
	if canonicalIndexDigest(data) != rel.Digest {
		return nil, opts, ErrDigestMismatch
	}
	pkg, err := plugin.UnpackArchive(data)
	if err != nil {
		return nil, opts, err
	}
	if err := validatePackage(pkg, src, id, rel); err != nil {
		return nil, opts, err
	}
	if src.Publisher == plugin.OfficialPublisher && src.PublicKeyB64 != plugin.OfficialPublicKeyB64 {
		return nil, opts, ErrSourceMismatch
	}
	inspected, err := plugins.InspectPackage(ctx, data)
	if err != nil {
		return nil, opts, err
	}
	if !inspected.SignatureValid || !inspected.PublisherTrusted {
		return nil, opts, plugin.ErrPackageSignatureInvalid
	}
	if !inspected.Compatibility.Compatible {
		return nil, opts, &plugin.CompatibilityError{PluginID: id, Report: inspected.Compatibility}
	}
	prev, e := plugins.GetPlugin(ctx, id)
	if e != nil && !errors.Is(e, plugin.ErrPluginNotFound) {
		return nil, opts, e
	}
	if (e == nil) != (currentVersion != "") || (e == nil && SummaryFor(prev).Version != currentVersion) {
		return nil, opts, plugin.ErrCatalogTargetChanged
	}
	if e == nil {
		if prev.Publisher != src.Publisher || prev.CatalogSourceID != sourceID {
			return nil, opts, ErrSourceMismatch
		}
		t.CurrentDigest = prev.ImageDigest
		t.ApprovalDigest = plugin.ApprovalDigest(prev)
	}
	if restore && (prev.Status != plugin.StatusDisabledIncompatible || !plugin.RestoreDataCompatible(prev.Manifest, pkg.Manifest)) {
		return nil, opts, plugin.ErrUnsafeRestore
	}
	t.CheckSource = func(url, publisher, key string, signed []byte, signature string) error {
		if url != src.IndexURL || publisher != src.Publisher || key != src.PublicKeyB64 {
			return ErrSourceMismatch
		}
		if err := VerifyIndex(signed, signature, key); err != nil {
			return err
		}
		var next Index
		if err := json.Unmarshal(signed, &next); err != nil {
			return ErrInvalidIndex
		}
		if err := validateIdentity(src, &next); err != nil {
			return err
		}
		if _, err := checkIndexFreshness(&next, idx.Sequence, s.now()); err != nil {
			return err
		}
		if next.Sequence == idx.Sequence && next.Sequence != 0 && !bytes.Equal(signed, src.CachedIndex) {
			return ErrIndexSequenceReused
		}
		return requireRelease(&next, publisher, id, rel)
	}
	opts = plugin.InstallPackageOptions{InstallSource: "catalog", RejectDowngrade: !restore, CatalogTarget: t}
	return data, opts, nil
}

// VerifiedAutomaticUpdate selects and verifies the highest safe maintenance release.
func (s *Service) VerifiedAutomaticUpdate(ctx context.Context, plugins *plugin.Service, pl plugin.PluginRecord, core contracts.CoreContracts) ([]byte, plugin.InstallPackageOptions, bool, error) {
	var opts plugin.InstallPackageOptions
	if !pl.AutoUpdate || pl.StagedVersion != "" {
		return nil, opts, false, nil
	}
	inst := SummaryFor(pl)
	updates, err := s.AvailableUpdates(ctx, []InstalledSummary{inst}, core, "")
	if err != nil || len(updates) == 0 || updates[0].Automatic == nil {
		return nil, opts, false, err
	}
	u := updates[0]
	data, opts, err := s.VerifiedPackage(ctx, plugins, u.SourceID, u.ID, *u.Automatic, u.CurrentVersion, false)
	if err != nil {
		return nil, opts, false, err
	}
	opts.CatalogTarget.Automatic = true
	return data, opts, true, nil
}

// CheckCLIReleaseTx runs after CheckCLIUpgradeTx has locked the installed
// application. A concurrent refresh holds the source first, so use NOWAIT
// instead of acquiring the locks in reverse order and risking deadlock.
func CheckCLIReleaseTx(ctx context.Context, tx pgx.Tx, m plugin.Manifest, archive []byte) error {
	var sourceID int64
	if err := tx.QueryRow(ctx, `SELECT COALESCE(catalog_source_id,0) FROM integration.plugins WHERE id=$1`, m.ID).Scan(&sourceID); err != nil {
		return err
	}
	if sourceID == 0 {
		return nil
	}
	src, err := scanSourceRecord(tx.QueryRow(ctx, `SELECT `+sourceSelectColumns+` FROM integration.catalog_sources WHERE id=$1 AND enabled FOR SHARE NOWAIT`, sourceID))
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSourceMismatch
	}
	if err != nil {
		return err
	}
	if src.Publisher != m.Publisher {
		return ErrSourceMismatch
	}
	if err := VerifyIndex(src.CachedIndex, src.IndexSignature, src.PublicKeyB64); err != nil {
		return err
	}
	var idx Index
	if err := json.Unmarshal(src.CachedIndex, &idx); err != nil {
		return ErrInvalidIndex
	}
	if err := validateIdentity(src, &idx); err != nil {
		return err
	}
	var rat IndexRatchet
	err = tx.QueryRow(ctx, `SELECT max_sequence,content_digest FROM integration.catalog_index_ratchet WHERE index_url=$1`, ratchetKey(distributionURL(src))).Scan(&rat.MaxSequence, &rat.ContentDigest)
	if err != nil {
		return err
	}
	if _, err := checkIndexFreshness(&idx, rat.MaxSequence, time.Now().UTC()); err != nil {
		return err
	}
	if idx.Sequence != rat.MaxSequence || rat.ContentDigest != canonicalIndexDigest(src.CachedIndex) {
		return ErrIndexSequenceReused
	}
	for _, item := range idx.Plugins {
		if item.ID != m.ID || item.Publisher != m.Publisher {
			continue
		}
		for _, rel := range item.Releases {
			if rel.Version != m.Version || !rel.Available() {
				continue
			}
			if canonicalIndexDigest(archive) != rel.Digest {
				return ErrDigestMismatch
			}
			pkg, err := plugin.UnpackArchive(archive)
			if err != nil {
				return err
			}
			return validatePackage(pkg, src, m.ID, rel)
		}
	}
	return plugin.ErrCatalogTargetChanged
}
