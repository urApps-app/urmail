package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

const officialRoot = "https://raw.githubusercontent.com/urApps-app/urmail-catalog/main/"

func distributionURL(src SourceRecord) string {
	if src.IndexURL == officialRoot+"index.json" && src.Publisher == plugin.OfficialPublisher && src.PublicKeyB64 == plugin.OfficialPublicKeyB64 {
		return officialRoot + "v2/index.json"
	}
	return src.IndexURL
}

// Keep the existing source identity, but use one digest per distribution
// format. The old format's high-water mark is a lower bound for the new one.
func distributionSource(src SourceRecord) SourceRecord {
	src.IndexURL = distributionURL(src)
	return src
}

func validateIdentity(src SourceRecord, idx *Index) error {
	if idx.Publisher != "" && idx.Publisher != src.Publisher {
		return fmt.Errorf("%w: publisher mismatch", ErrInvalidIndex)
	}
	if distributionURL(src) != src.IndexURL && idx.SchemaVersion != 2 {
		return fmt.Errorf("%w: expected the official v2 distribution", ErrInvalidIndex)
	}
	if idx.SchemaVersion != 2 {
		return nil
	}
	if idx.Sequence <= 0 || idx.Publisher == "" || len(idx.Themes) > 0 {
		return fmt.Errorf("%w: invalid v2 header", ErrInvalidIndex)
	}
	ids := map[string]bool{}
	for _, item := range idx.Plugins {
		if item.ID == "" || ids[item.ID] || item.Kind != KindPlugin || item.Publisher != src.Publisher || item.SourceRepo == "" {
			return fmt.Errorf("%w: invalid or duplicate app %q", ErrInvalidIndex, item.ID)
		}
		ids[item.ID] = true
		versions := map[string]bool{}
		for _, rel := range item.Releases {
			if rel.Version == "" || versions[rel.Version] || rel.Status == "" || (rel.Available() && (rel.DownloadURL == "" || rel.Signature == "")) {
				return fmt.Errorf("%w: incomplete or duplicate release %s@%s", ErrInvalidIndex, item.ID, rel.Version)
			}
			versions[rel.Version] = true
		}
	}
	return nil
}

// VerifiedIndex is the common trust boundary for read-side update decisions.
// A pre-migration JSONB cache is useful for display but not for installation.
func (s *Service) VerifiedIndex(ctx context.Context, src SourceRecord) (*Index, error) {
	if !src.Enabled || len(src.CachedIndex) == 0 {
		return nil, ErrInvalidSource
	}
	if s.revocationChecker != nil {
		revoked, err := s.revocationChecker.IsPublisherRevoked(ctx, src.Publisher)
		if err != nil {
			return nil, err
		}
		if revoked {
			return nil, ErrPublisherRevoked
		}
	}
	_, durable := s.store.(*PGStore)
	if durable || src.IndexSignature != "" {
		if err := VerifyIndex(src.CachedIndex, src.IndexSignature, src.PublicKeyB64); err != nil {
			return nil, err
		}
	}
	var idx Index
	if err := json.Unmarshal(src.CachedIndex, &idx); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidIndex, err)
	}
	if err := validateIdentity(src, &idx); err != nil {
		return nil, err
	}
	if !s.cachedIndexUsable(src, &idx) {
		if idx.ExpiresAt != nil {
			return &idx, ErrIndexExpired
		}
		return nil, ErrLegacyIndexRejected
	}
	if err := s.validateSyncedIndex(ctx, distributionSource(src), &idx, src.CachedIndex); err != nil {
		return nil, err
	}
	return &idx, nil
}

func (s *Service) acceptSnapshot(ctx context.Context, src SourceRecord, idx *Index, raw []byte, signature string) error {
	if err := validateIdentity(src, idx); err != nil {
		return err
	}
	s.acceptMu.Lock()
	defer s.acceptMu.Unlock()
	dist := distributionSource(src)
	if err := s.validateSyncedIndex(ctx, dist, idx, raw); err != nil {
		return err
	}
	now := s.now()
	if pg, ok := s.store.(*PGStore); ok {
		return pg.acceptSnapshot(ctx, src, idx, raw, signature, now)
	}
	if err := s.recordAcceptedIndex(ctx, dist, idx, raw); err != nil {
		return err
	}
	return s.store.UpdateSourceSync(ctx, src.ID, raw, &now, "")
}

// Persist the ratchet, exact signed bytes and JSON projection in one transaction.
// The conditional upsert also serializes separate daemon instances.
func (s *PGStore) acceptSnapshot(ctx context.Context, src SourceRecord, idx *Index, raw []byte, signature string, now time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	current, err := scanSourceRecord(tx.QueryRow(ctx, `SELECT `+sourceSelectColumns+` FROM integration.catalog_sources WHERE id=$1 FOR UPDATE`, src.ID))
	if err != nil {
		return err
	}
	if current.IndexURL != src.IndexURL || current.Publisher != src.Publisher || current.PublicKeyB64 != src.PublicKeyB64 || !current.Enabled {
		return ErrInvalidSource
	}
	if seq, e := IndexSequenceOf(current.CachedIndex); e == nil && seq > idx.Sequence {
		return ErrIndexRollback
	}
	key := ratchetKey(distributionURL(src))
	if key != ratchetKey(src.IndexURL) {
		if err := advanceChecked(ctx, tx, ratchetKey(src.IndexURL), idx.Sequence, ""); err != nil {
			return err
		}
	}
	digest := canonicalIndexDigest(raw)
	if idx.Sequence == 0 {
		digest = ""
	}
	if err := advanceChecked(ctx, tx, key, idx.Sequence, digest); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE integration.catalog_sources SET cached_index=$2::jsonb,signed_index=$3,index_signature=$4,last_synced_at=$5,last_error='' WHERE id=$1`, src.ID, string(raw), raw, signature, now); err != nil {
		return err
	}
	if src.Publisher == plugin.OfficialPublisher && src.PublicKeyB64 == plugin.OfficialPublicKeyB64 && key == officialRoot+"v2/index.json" {
		// Link existing official packages only when the archive, signature,
		// active package and the publisher all match the verified snapshot.
		_, err = tx.Exec(ctx, `UPDATE integration.plugins AS p SET catalog_source_id=$1
          FROM integration.plugin_packages AS pkg,
               jsonb_array_elements($2::jsonb->'plugins') AS app,
               jsonb_array_elements(app->'releases') AS rel
          WHERE p.catalog_source_id IS NULL AND p.publisher=$3 AND p.id=app->>'id'
            AND pkg.plugin_id=p.id AND pkg.publisher=p.publisher
            AND pkg.version=COALESCE(NULLIF(p.active_version,''),p.version)
            AND pkg.digest=p.image_digest AND pkg.version=rel->>'version'
            AND pkg.signature=rel->>'signature' AND pkg.signature<>''
            AND 'sha256:'||encode(sha256(pkg.package_bytes),'hex')=rel->>'digest'`, src.ID, string(raw), src.Publisher)
		if err != nil {
			return err
		}
	}
	if idx.SchemaVersion == 2 {
		if err := plugin.ApplyCatalogStatuses(ctx, tx, src.ID, raw); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func advanceChecked(ctx context.Context, tx pgx.Tx, key string, seq int64, digest string) error {
	var accepted int64
	err := tx.QueryRow(ctx, `INSERT INTO integration.catalog_index_ratchet AS r(index_url,max_sequence,content_digest)
      VALUES($1,$2,$3) ON CONFLICT(index_url) DO UPDATE SET max_sequence=EXCLUDED.max_sequence,
      content_digest=CASE WHEN r.max_sequence=EXCLUDED.max_sequence AND EXCLUDED.content_digest='' THEN r.content_digest ELSE EXCLUDED.content_digest END,updated_at=now()
      WHERE r.max_sequence<EXCLUDED.max_sequence OR (r.max_sequence=EXCLUDED.max_sequence AND (EXCLUDED.content_digest='' OR r.content_digest='' OR r.content_digest=EXCLUDED.content_digest))
      RETURNING max_sequence`, key, seq, digest).Scan(&accepted)
	if errors.Is(err, pgx.ErrNoRows) {
		if e := tx.QueryRow(ctx, `SELECT max_sequence FROM integration.catalog_index_ratchet WHERE index_url=$1`, key).Scan(&accepted); e != nil {
			return e
		}
		if accepted > seq {
			return ErrIndexRollback
		}
		return ErrIndexSequenceReused
	}
	return err
}
