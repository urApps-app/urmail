package gateway

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/integration/push"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
	"github.com/bushixiucai/urmail/internal/store"
)

// SecretSealBox encrypts sensitive client device material (push_token, relay_grant) at rest.
type SecretSealBox interface {
	EncryptString(plain string) (string, error)
	DecryptString(ciphertext string) (string, error)
}

// PGClientBFFConfig configures the production PostgreSQL-backed /api/client/v1 BFF.
type PGClientBFFConfig struct {
	PlatformPool     *pgxpool.Pool
	PrincipalSecret  string
	Secrets          SecretSealBox
	OAuth            *oauth.Service
	EventBroker      ClientEventBroker
	SyncBackend      ClientSyncBackend
	MinClientVersion string
	Logger           *zap.Logger
}

// NewPGClientBFFHandler constructs the production PostgreSQL-backed ClientBFFHandler.
// Unlike the unit-test stub, it fails loudly if required PG or signing dependencies are missing.
func NewPGClientBFFHandler(cfg PGClientBFFConfig) (*ClientBFFHandler, error) {
	if cfg.PlatformPool == nil {
		return nil, errors.New("client_bff: platform pg pool is required")
	}
	if strings.TrimSpace(cfg.PrincipalSecret) == "" {
		return nil, errors.New("client_bff: PrincipalSecret is required")
	}
	cursorKey := sha256.Sum256([]byte("urmail-client-cursor:" + cfg.PrincipalSecret))
	ticketKey := sha256.Sum256([]byte("urmail-client-ticket:" + cfg.PrincipalSecret))

	codec, err := mailsync.NewCodec(cursorKey[:])
	if err != nil {
		return nil, err
	}
	ticketSigner, err := resourcetoken.NewSigner(ticketKey[:])
	if err != nil {
		return nil, err
	}

	deviceStore := &PGClientDeviceStore{
		pool:    cfg.PlatformPool,
		secrets: cfg.Secrets,
		oauth:   cfg.OAuth,
		logger:  cfg.Logger,
	}
	idemStore := &PGClientBatchIdempotencyStore{
		pool: cfg.PlatformPool,
		ttl:  24 * time.Hour,
	}
	syncBackend := cfg.SyncBackend
	if syncBackend == nil {
		syncBackend = &PGClientSyncBackend{
			pool:   cfg.PlatformPool,
			logger: cfg.Logger,
		}
	}

	eventBroker := cfg.EventBroker
	if eventBroker == nil {
		eventBroker = NewCoalescingClientEventBroker(WithBrokerLogger(cfg.Logger))
	}

	return NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:      codec,
		TicketSigner:     ticketSigner,
		SyncBackend:      syncBackend,
		DeviceStore:      deviceStore,
		EventBroker:      eventBroker,
		IdempotencyStore: idemStore,
		MinClientVersion: cfg.MinClientVersion,
	})
}

// PGClientDeviceStore persists client device registrations in identity.client_devices
// using transaction-local SET LOCAL urmail.tenant_id / urmail.mailbox_id.
type PGClientDeviceStore struct {
	pool    *pgxpool.Pool
	secrets SecretSealBox
	oauth   *oauth.Service
	logger  *zap.Logger
}

func (s *PGClientDeviceStore) tenantAndMailbox(ctx context.Context, profileID int64) (tenantID, mailboxID, userID int64, err error) {
	if p, ok := principal.FromContext(ctx); ok && p.TenantID > 0 {
		tenantID = p.TenantID
		mailboxID = p.MailboxID
		userID = p.UserID
	}
	if tenantID <= 0 {
		tenantID = 1
	}
	if mailboxID <= 0 && profileID > 0 && s.pool != nil {
		if tx, txErr := s.pool.Begin(ctx); txErr == nil {
			defer func() { _ = tx.Rollback(ctx) }()
			_, _ = tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10))
			_, _ = tx.Exec(ctx, `SELECT set_config('urmail.profile_id', $1, true)`, strconv.FormatInt(profileID, 10))
			var mbID pgtype.Int8
			qErr := tx.QueryRow(ctx,
				`SELECT tenant_id, primary_mailbox_id FROM mailbox.account_profiles WHERE id = $1`,
				profileID,
			).Scan(&tenantID, &mbID)
			if qErr == nil && mbID.Valid {
				mailboxID = mbID.Int64
			}
		}
	}
	return tenantID, mailboxID, userID, nil
}

func (s *PGClientDeviceStore) sealBytes(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if s.secrets != nil {
		enc, err := s.secrets.EncryptString(raw)
		if err != nil {
			return nil, fmt.Errorf("seal device push secret: %w", err)
		}
		return []byte(enc), nil
	}
	return []byte(raw), nil
}

func decodeHPKEPublicKey(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var out []byte
	var err error
	if out, err = base64.RawURLEncoding.DecodeString(raw); err != nil {
		if out, err = base64.StdEncoding.DecodeString(raw); err != nil {
			return nil, errors.New("device_hpke_pk must be base64url or base64 encoded")
		}
	}
	if len(out) != 32 {
		return nil, errors.New("device_hpke_pk must be exactly 32 bytes (X25519)")
	}
	return out, nil
}

func deviceIDDigest(deviceID string) string {
	sum := sha256.Sum256([]byte(deviceID))
	return hex.EncodeToString(sum[:4])
}

// RegisterDevice upserts a device into identity.client_devices under tenant & mailbox RLS.
func (s *PGClientDeviceStore) RegisterDevice(ctx context.Context, profileID int64, req RegisterDeviceRequest) (DeviceRegistration, error) {
	if s == nil || s.pool == nil {
		return DeviceRegistration{}, errors.New("client_bff: device store pool unavailable")
	}
	tenantID, mailboxID, userID, err := s.tenantAndMailbox(ctx, profileID)
	if err != nil {
		return DeviceRegistration{}, err
	}
	hpkePK, err := decodeHPKEPublicKey(req.DeviceHPKEPK)
	if err != nil {
		return DeviceRegistration{}, err
	}
	pushTokenEnc, err := s.sealBytes(req.PushToken)
	if err != nil {
		return DeviceRegistration{}, err
	}
	relayGrantEnc, err := s.sealBytes(req.RelayGrant)
	if err != nil {
		return DeviceRegistration{}, err
	}

	pushMode := strings.TrimSpace(req.PushMode)
	if pushMode == "" {
		switch req.PushProvider {
		case push.ProviderNone, push.ProviderSSEOnly, "":
			pushMode = "off"
		default:
			if len(hpkePK) == 32 {
				pushMode = "e2ee"
			} else {
				pushMode = "wake"
			}
		}
	}
	pushEnv := strings.TrimSpace(req.PushEnv)
	if pushEnv == "" {
		pushEnv = "production"
	}
	capsJSON := []byte("{}")
	if len(req.Capabilities) > 0 {
		if encoded, mErr := json.Marshal(req.Capabilities); mErr == nil {
			capsJSON = encoded
		}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return DeviceRegistration{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return DeviceRegistration{}, err
	}
	if mailboxID > 0 {
		if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
			return DeviceRegistration{}, err
		}
	}

	row, err := store.New(tx).UpsertClientDevice(ctx, store.UpsertClientDeviceParams{
		TenantID:            tenantID,
		AccountProfileID:    pgtype.Int8{Int64: profileID, Valid: profileID > 0},
		MailboxID:           pgtype.Int8{Int64: mailboxID, Valid: mailboxID > 0},
		UserID:              pgtype.Int8{Int64: userID, Valid: userID > 0},
		DeviceID:            req.DeviceID,
		Platform:            req.Platform,
		DeviceName:          strings.TrimSpace(req.DeviceName),
		AppVersion:          strings.TrimSpace(req.AppVersion),
		PushProvider:        req.PushProvider,
		PushMode:            pushMode,
		PushTokenEncrypted:  pushTokenEnc,
		DeviceHpkePk:        hpkePK,
		RelayGrantEncrypted: relayGrantEnc,
		PushEnv:             pushEnv,
		AppID:               strings.TrimSpace(req.AppID),
		Locale:              strings.TrimSpace(req.Locale),
		Capabilities:        capsJSON,
		TokenFamilyID:       strings.TrimSpace(req.TokenFamilyID),
		EndpointUrl:         strings.TrimSpace(req.EndpointURL),
	})
	if err != nil {
		return DeviceRegistration{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DeviceRegistration{}, err
	}

	if s.logger != nil {
		s.logger.Info("client device registered",
			zap.Int64("tenant_id", tenantID),
			zap.Int64("account_profile_id", profileID),
			zap.String("device_hash", deviceIDDigest(req.DeviceID)),
			zap.String("platform", req.Platform),
			zap.String("push_provider", req.PushProvider),
			zap.String("push_mode", pushMode),
		)
	}
	return deviceRowToRegistration(row), nil
}

// ListDevices lists all active (non-revoked) devices belonging to profileID.
func (s *PGClientDeviceStore) ListDevices(ctx context.Context, profileID int64) ([]DeviceRegistration, error) {
	if s == nil || s.pool == nil {
		return nil, errors.New("client_bff: device store pool unavailable")
	}
	tenantID, mailboxID, _, err := s.tenantAndMailbox(ctx, profileID)
	if err != nil {
		return nil, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return nil, err
	}
	if mailboxID > 0 {
		if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
			return nil, err
		}
	}

	rows, err := store.New(tx).ListActiveClientDevicesByProfile(ctx, store.ListActiveClientDevicesByProfileParams{
		TenantID:         tenantID,
		AccountProfileID: pgtype.Int8{Int64: profileID, Valid: profileID > 0},
	})
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	out := make([]DeviceRegistration, 0, len(rows))
	for _, r := range rows {
		out = append(out, DeviceRegistration{
			AccountProfileID: r.AccountProfileID.Int64,
			DeviceID:         r.DeviceID,
			Platform:         r.Platform,
			DeviceName:       r.DeviceName,
			AppVersion:       r.AppVersion,
			PushProvider:     r.PushProvider,
			PushMode:         r.PushMode,
			PushEnv:          r.PushEnv,
			AppID:            r.AppID,
			Locale:           r.Locale,
			RegisteredAt:     time.UnixMicro(r.CreatedAt).UTC(),
		})
	}
	return out, nil
}

// PatchDevice updates mutable fields (relay_grant, device_hpke_pk, push_mode, locale, app_version) for a device.
func (s *PGClientDeviceStore) PatchDevice(ctx context.Context, profileID int64, deviceID string, req PatchDeviceRequest) (DeviceRegistration, error) {
	if s == nil || s.pool == nil {
		return DeviceRegistration{}, errors.New("client_bff: device store pool unavailable")
	}
	tenantID, mailboxID, _, err := s.tenantAndMailbox(ctx, profileID)
	if err != nil {
		return DeviceRegistration{}, err
	}
	var hpkePK []byte
	if req.DeviceHPKEPK != nil {
		hpkePK, err = decodeHPKEPublicKey(*req.DeviceHPKEPK)
		if err != nil {
			return DeviceRegistration{}, err
		}
	}
	var pushTokenEnc []byte
	if req.PushToken != nil {
		pushTokenEnc, err = s.sealBytes(*req.PushToken)
		if err != nil {
			return DeviceRegistration{}, err
		}
	}
	var relayGrantEnc []byte
	if req.RelayGrant != nil {
		relayGrantEnc, err = s.sealBytes(*req.RelayGrant)
		if err != nil {
			return DeviceRegistration{}, err
		}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return DeviceRegistration{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return DeviceRegistration{}, err
	}
	if mailboxID > 0 {
		if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
			return DeviceRegistration{}, err
		}
	}

	var out DeviceRegistration
	var createdAt time.Time
	err = tx.QueryRow(ctx, `
		UPDATE identity.client_devices
		SET device_name = COALESCE($4, device_name),
		    app_version = COALESCE($5, app_version),
		    push_provider = COALESCE($6, push_provider),
		    push_mode = COALESCE($7, push_mode),
		    push_token_encrypted = COALESCE($8, push_token_encrypted),
		    device_hpke_pk = COALESCE($9, device_hpke_pk),
		    relay_grant_encrypted = COALESCE($10, relay_grant_encrypted),
		    push_env = COALESCE($11, push_env),
		    locale = COALESCE($12, locale),
		    endpoint_url = COALESCE($13, endpoint_url),
		    failure_count = 0,
		    last_seen_at = now()
		WHERE tenant_id = $1
		  AND account_profile_id = $2
		  AND device_id = $3
		  AND revoked_at IS NULL
		RETURNING account_profile_id, device_id, platform, device_name, app_version,
		          push_provider, push_mode, push_env, app_id, locale, created_at
	`,
		tenantID, profileID, deviceID,
		req.DeviceName, req.AppVersion, req.PushProvider, req.PushMode,
		pushTokenEnc, hpkePK, relayGrantEnc, req.PushEnv, req.Locale, req.EndpointURL,
	).Scan(
		&out.AccountProfileID, &out.DeviceID, &out.Platform, &out.DeviceName, &out.AppVersion,
		&out.PushProvider, &out.PushMode, &out.PushEnv, &out.AppID, &out.Locale, &createdAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return DeviceRegistration{}, ErrDeviceNotFound
	}
	if err != nil {
		return DeviceRegistration{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DeviceRegistration{}, err
	}
	out.RegisteredAt = createdAt.UTC()
	return out, nil
}

// DeleteDevice revokes the device row and revokes its associated OAuth token family.
func (s *PGClientDeviceStore) DeleteDevice(ctx context.Context, profileID int64, deviceID string) error {
	if s == nil || s.pool == nil {
		return errors.New("client_bff: device store pool unavailable")
	}
	tenantID, mailboxID, _, err := s.tenantAndMailbox(ctx, profileID)
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return err
	}
	if mailboxID > 0 {
		if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
			return err
		}
	}

	affected, err := store.New(tx).RevokeClientDevice(ctx, store.RevokeClientDeviceParams{
		TenantID:         tenantID,
		AccountProfileID: pgtype.Int8{Int64: profileID, Valid: profileID > 0},
		DeviceID:         deviceID,
	})
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrDeviceNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if s.oauth != nil {
		_, _ = s.oauth.RevokeDeviceTokensForSubject(ctx, tenantID, oauth.SubTypeMailbox, 0, mailboxID, profileID, deviceID)
	}
	if s.logger != nil {
		s.logger.Info("client device revoked",
			zap.Int64("tenant_id", tenantID),
			zap.Int64("account_profile_id", profileID),
			zap.String("device_hash", deviceIDDigest(deviceID)),
		)
	}
	return nil
}

func deviceRowToRegistration(r store.UpsertClientDeviceRow) DeviceRegistration {
	return DeviceRegistration{
		AccountProfileID: r.AccountProfileID.Int64,
		DeviceID:         r.DeviceID,
		Platform:         r.Platform,
		DeviceName:       r.DeviceName,
		AppVersion:       r.AppVersion,
		PushProvider:     r.PushProvider,
		PushMode:         r.PushMode,
		PushEnv:          r.PushEnv,
		AppID:            r.AppID,
		Locale:           r.Locale,
		RegisteredAt:     time.UnixMicro(r.CreatedAt).UTC(),
	}
}

// PGClientBatchIdempotencyStore persists POST /api/client/v1/sync/batch responses
// in mailbox.client_batch_idempotency with 24h TTL and transaction-local tenant RLS.
type PGClientBatchIdempotencyStore struct {
	pool *pgxpool.Pool
	ttl  time.Duration
}

// GetBatch retrieves a cached batch response by (tenantID, profileID, rawKey).
func (s *PGClientBatchIdempotencyStore) GetBatch(ctx context.Context, tenantID, profileID int64, rawKey string) (int, []byte, bool) {
	if s == nil || s.pool == nil || tenantID <= 0 || profileID <= 0 || rawKey == "" {
		return 0, nil, false
	}
	sum := sha256.Sum256([]byte(rawKey))
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, nil, false
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return 0, nil, false
	}
	row, err := store.New(tx).GetClientBatchIdempotency(ctx, store.GetClientBatchIdempotencyParams{
		TenantID:         tenantID,
		AccountProfileID: profileID,
		KeySha256:        sum[:],
	})
	if err != nil {
		return 0, nil, false
	}
	_ = tx.Commit(ctx)
	return int(row.StatusCode), row.Response, true
}

// PutBatch persists a batch response with its op_ids under (tenantID, profileID, rawKey).
func (s *PGClientBatchIdempotencyStore) PutBatch(ctx context.Context, tenantID, profileID int64, rawKey string, opIDs []string, status int, body []byte) {
	if s == nil || s.pool == nil || tenantID <= 0 || profileID <= 0 || rawKey == "" {
		return
	}
	ttl := s.ttl
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	sum := sha256.Sum256([]byte(rawKey))
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return
	}
	if opIDs == nil {
		opIDs = []string{}
	}
	statusCode := int32(200)
	if status >= 100 && status <= 599 {
		statusCode = int32(status) //nolint:gosec // Bounded HTTP status code 100..599.
	}
	_ = store.New(tx).PutClientBatchIdempotency(ctx, store.PutClientBatchIdempotencyParams{
		TenantID:         tenantID,
		AccountProfileID: profileID,
		KeySha256:        sum[:],
		OpIds:            opIDs,
		StatusCode:       statusCode,
		Response:         body,
		ExpiresAt:        time.Now().UTC().Add(ttl).UnixMicro(),
	})
	_ = tx.Commit(ctx)
}

// LookupBatchOpResults inspects non-expired idempotency entries in PG for any op_id that
// was already committed under a previous Idempotency-Key (single-operation deduplication).
func (s *PGClientBatchIdempotencyStore) LookupBatchOpResults(ctx context.Context, tenantID, profileID int64, opIDs []string) map[string]SyncBatchOperationResult {
	out := make(map[string]SyncBatchOperationResult)
	if s == nil || s.pool == nil || tenantID <= 0 || profileID <= 0 || len(opIDs) == 0 {
		return out
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return out
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return out
	}
	rows, err := tx.Query(ctx, `
		SELECT response
		FROM mailbox.client_batch_idempotency
		WHERE tenant_id = $1
		  AND account_profile_id = $2
		  AND expires_at > now()
		  AND op_ids && $3::text[]
		ORDER BY created_at DESC
		LIMIT 50
	`, tenantID, profileID, opIDs)
	if err != nil {
		return out
	}
	defer rows.Close()

	wanted := make(map[string]struct{}, len(opIDs))
	for _, id := range opIDs {
		wanted[id] = struct{}{}
	}
	for rows.Next() {
		var raw []byte
		if scanErr := rows.Scan(&raw); scanErr != nil {
			continue
		}
		var prevResp SyncBatchResponse
		if uErr := json.Unmarshal(raw, &prevResp); uErr != nil {
			continue
		}
		for _, r := range prevResp.Results {
			if _, ok := wanted[r.OpID]; !ok {
				continue
			}
			if _, seen := out[r.OpID]; seen {
				continue
			}
			if isTerminalIdempotentOpStatus(r.Status) {
				out[r.OpID] = r
			}
		}
	}
	_ = tx.Commit(ctx)
	return out
}

func isTerminalIdempotentOpStatus(status string) bool {
	switch status {
	case "applied", "conflict":
		return true
	default:
		return false
	}
}

// Get implements IdempotencyBackend for compatibility with scopedKey format "client_bff:batch:<profileID>:<key>".
func (s *PGClientBatchIdempotencyStore) Get(ctx context.Context, scopedKey string) (int, []byte, bool) {
	tenantID := int64(1)
	if p, ok := principal.FromContext(ctx); ok && p.TenantID > 0 {
		tenantID = p.TenantID
	}
	profileID, rawKey := parseBatchScopedKey(scopedKey)
	return s.GetBatch(ctx, tenantID, profileID, rawKey)
}

// Put implements IdempotencyBackend for compatibility.
func (s *PGClientBatchIdempotencyStore) Put(ctx context.Context, scopedKey string, tenantID int64, status int, body []byte) {
	if tenantID <= 0 {
		tenantID = 1
	}
	profileID, rawKey := parseBatchScopedKey(scopedKey)
	s.PutBatch(ctx, tenantID, profileID, rawKey, nil, status, body)
}

func parseBatchScopedKey(scopedKey string) (int64, string) {
	const prefix = "client_bff:batch:"
	rest, ok := strings.CutPrefix(scopedKey, prefix)
	if !ok {
		return 0, scopedKey
	}
	idx := strings.IndexByte(rest, ':')
	if idx <= 0 {
		return 0, scopedKey
	}
	pid, err := strconv.ParseInt(rest[:idx], 10, 64)
	if err != nil {
		return 0, scopedKey
	}
	return pid, rest[idx+1:]
}

// PGClientSyncBackend is the production PostgreSQL-backed ClientSyncBackend.
type PGClientSyncBackend struct {
	pool       *pgxpool.Pool
	mailDelta  MailDeltaSource
	mailBatch  MailBatchExecutor
	batchStore BatchWorkspaceStore
	logger     *zap.Logger
}

// Delta serves /api/client/v1/sync/delta for both v1.0 (mail-only) and v1.1 (full workspace).
func (b *PGClientSyncBackend) Delta(ctx context.Context, query DeltaQuery) (DeltaResult, error) {
	return b.deltaMultiCollection(ctx, query)
}

// ApplyBatch executes offline mutations for profileID (v1.1 multi-collection + M5 guards).
func (b *PGClientSyncBackend) ApplyBatch(ctx context.Context, profileID int64, ops []SyncBatchOperation) (BatchResult, error) {
	return b.applyBatchMultiCollection(ctx, profileID, ops)
}

func (b *PGClientSyncBackend) listLinkedAccounts(ctx context.Context, profileID int64) ([]AccountSyncState, error) {
	if b == nil || b.pool == nil || profileID <= 0 {
		return []AccountSyncState{}, nil
	}
	tenantID := int64(1)
	if p, ok := principal.FromContext(ctx); ok && p.TenantID > 0 {
		tenantID = p.TenantID
	}
	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.profile_id', $1, true)`, strconv.FormatInt(profileID, 10)); err != nil {
		return nil, err
	}

	// mailbox.linked_accounts was dropped in migration 0207 when external mail
	// accounts moved to the external-mail.urplug plugin. Report the primary local
	// mailbox from mailbox.account_profiles under tenant + profile RLS.
	rows, err := tx.Query(ctx, `
		SELECT COALESCE(primary_mailbox_id, id), COALESCE(email_identifier, '')
		FROM mailbox.account_profiles
		WHERE tenant_id = $1
		  AND id = $2
		  AND status = 'active'
		ORDER BY id ASC
	`, tenantID, profileID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []AccountSyncState{}
	for rows.Next() {
		var st AccountSyncState
		st.Provider = "local_dovecot"
		if err := rows.Scan(&st.LinkedAccountID, &st.DisplayAddress); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}

// newTestStubClientBFFHandler is ONLY used in DB-less unit tests (never in production with a PG pool).
func newTestStubClientBFFHandler(principalSecret string) (*ClientBFFHandler, error) {
	var cursorKey, ticketKey [32]byte
	if strings.TrimSpace(principalSecret) != "" {
		cursorKey = sha256.Sum256([]byte("urmail-client-cursor:" + principalSecret))
		ticketKey = sha256.Sum256([]byte("urmail-client-ticket:" + principalSecret))
	} else {
		_, _ = rand.Read(cursorKey[:])
		_, _ = rand.Read(ticketKey[:])
	}
	codec, err := mailsync.NewCodec(cursorKey[:])
	if err != nil {
		return nil, err
	}
	ticketSigner, err := resourcetoken.NewSigner(ticketKey[:])
	if err != nil {
		return nil, err
	}
	return NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:  codec,
		TicketSigner: ticketSigner,
		SyncBackend:  &defaultClientSyncBackend{},
		DeviceStore:  &defaultClientDeviceStore{devices: make(map[int64]map[string]DeviceRegistration)},
	})
}
