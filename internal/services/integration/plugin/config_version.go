package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrConfigChanged indicates a stale editing baseline.
	ErrConfigChanged = errors.New("plugin: configuration changed")
	// ErrConfigIntentRequired protects clear and recovery operations.
	ErrConfigIntentRequired = errors.New("plugin: explicit configuration replacement required")
)

// ConfigSnapshot binds the schema and encrypted value to one installation revision.
type ConfigSnapshot struct {
	Revision  string
	Encrypted string
	Schema    json.RawMessage
}

type versionedConfigStore interface {
	ReadConfigSnapshot(context.Context, string) (ConfigSnapshot, error)
	CompareAndSetConfig(context.Context, string, string, string) (string, error)
}

// ReadConfigSnapshot reads all fields used for masking in one statement.
func (s *PGStore) ReadConfigSnapshot(ctx context.Context, id string) (ConfigSnapshot, error) {
	if err := s.checkPool(); err != nil {
		return ConfigSnapshot{}, err
	}
	var result ConfigSnapshot
	err := s.pool.QueryRow(ctx, `SELECT config_revision::text, config_encrypted, COALESCE(manifest->'config_schema', manifest->'platform_config_schema', '{}'::jsonb)
 FROM integration.plugins WHERE id = $1`, id).Scan(&result.Revision, &result.Encrypted, &result.Schema)
	if errors.Is(err, pgx.ErrNoRows) {
		return ConfigSnapshot{}, ErrPluginNotFound
	}
	return result, err
}

// CompareAndSetConfig publishes only a successful version-matched write.
func (s *PGStore) CompareAndSetConfig(ctx context.Context, id, rev, sealed string) (string, error) {
	if err := s.checkPool(); err != nil {
		return "", err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var next string
	err = tx.QueryRow(ctx, `UPDATE integration.plugins SET config_encrypted=$2, updated_at=now()
 WHERE id=$1 AND config_revision::text=$3 RETURNING config_revision::text`, id, sealed, rev).Scan(&next)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrConfigChanged
	}
	if err != nil {
		return "", err
	}
	if err = notifyPluginChanged(ctx, tx, id); err != nil {
		return "", err
	}
	return next, tx.Commit(ctx)
}

// ConfigView contains only masked values. Version is also the strong HTTP entity tag.
type ConfigView struct {
	ID         string          `json:"plugin_id"`
	Version    string          `json:"config_version"`
	Config     json.RawMessage `json:"config"`
	Configured map[string]bool `json:"configured_secrets"`
	Reset      bool            `json:"decryption_reset_required,omitempty"`
}

// ConfigEdit contains the replacement configuration and its write conditions.
type ConfigEdit struct {
	IfMatch string
	Intent  string
	Body    json.RawMessage
}

// VersionedConfig reads and optionally replaces a single snapshot. The CAS
// includes changes to its schema, preventing stale secret masks on upgrade.
func (s *Service) VersionedConfig(ctx context.Context, id, pepper string, legacy func(string) ([]byte, error), edit *ConfigEdit) (ConfigView, error) {
	var view ConfigView
	if IsLocalAppID(id) {
		return view, ErrDeclarativeManaged
	}
	st, ok := s.store.(versionedConfigStore)
	if !ok {
		return view, ErrV2StoreUnsupported
	}
	snap, err := st.ReadConfigSnapshot(ctx, id)
	if err != nil {
		return view, err
	}
	if snap.Revision == "" {
		return view, ErrInvalidConfig
	}
	view.ID = id
	view.Version = `"` + snap.Revision + `"`
	if edit != nil && edit.IfMatch != view.Version {
		return view, ErrConfigChanged
	}
	plain, err := DecryptPluginConfig(pepper, snap.Encrypted)
	if errors.Is(err, ErrDecryptConfigFailed) && legacy != nil {
		if old, legacyErr := legacy(snap.Encrypted); legacyErr == nil {
			plain, err = normalizeConfigObject(old)
		}
	}
	if errors.Is(err, ErrDecryptConfigFailed) {
		view.Reset = true
		plain = json.RawMessage(`{}`)
	} else if err != nil {
		return view, err
	}
	if edit != nil {
		if len(bytes.TrimSpace(edit.Body)) == 0 {
			return view, ErrInvalidConfig
		}
		var incoming map[string]any
		if json.Unmarshal(edit.Body, &incoming) != nil || incoming == nil {
			return view, ErrInvalidConfig
		}
		if view.Reset {
			if edit.Intent != "reset" || len(incoming) == 0 {
				return view, ErrConfigIntentRequired
			}
		} else if len(incoming) == 0 && edit.Intent != "clear" || edit.Intent == "reset" {
			return view, ErrConfigIntentRequired
		}
		plain, err = MergeConfigSecrets(snap.Schema, plain, edit.Body)
		if err != nil {
			return view, err
		}
	}
	view.Config, view.Configured, err = MaskConfigSecrets(snap.Schema, plain)
	if err != nil {
		return view, err
	}
	if edit == nil {
		return view, nil
	}
	sealed, err := EncryptPluginConfig(pepper, plain)
	if err != nil {
		return view, err
	}
	next, err := st.CompareAndSetConfig(ctx, id, snap.Revision, sealed)
	if err != nil {
		return view, err
	}
	view.Version = `"` + next + `"`
	view.Reset = false
	return view, nil
}
