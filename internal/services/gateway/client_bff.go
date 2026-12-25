package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	"github.com/bushixiucai/urmail/internal/services/integration/push"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

const (
	// HeaderMinClientVersion is returned on all /api/client/v1 responses for version negotiation.
	HeaderMinClientVersion = "X-Min-Client-Version"
	// HeaderClientVersion is optionally sent by clients to advertise their semantic version.
	HeaderClientVersion = "X-Client-Version"
	// HeaderClientProtocol negotiates /api/client/v1 minor protocol version (default 1.0, max 1.1).
	HeaderClientProtocol = "X-Client-Protocol"
	// ClientProtocolVersion is the highest /api/client/v1 protocol minor version supported.
	ClientProtocolVersion = "1.1"
	// HeaderIdempotencyKey is required on POST /sync/batch.
	HeaderIdempotencyKey = "Idempotency-Key"
	// HeaderIdempotencyReplayed indicates whether a POST /sync/batch response came from cache.
	HeaderIdempotencyReplayed = "X-Idempotency-Replayed"

	defaultMinClientVersion = "1.0.0"
	defaultDeltaLimit       = 100
	maxDeltaLimit           = 500
	maxBatchOperations      = 200
)

var (
	// ErrDeviceNotFound is returned by ClientDeviceStore.DeleteDevice when a device
	// does not exist under the caller's profile.
	ErrDeviceNotFound = errors.New("client_bff: device not found")
)

// DeltaQuery describes a parsed GET /sync/delta request.
type DeltaQuery struct {
	ProfileID       int64
	ProtocolVersion string
	Collections     []string
	Cursor          *mailsync.CompositeCursor
	Limit           int
	AccountID       int64
	Folder          string
}

// SyncResetItem describes a per-collection or per-folder sync reset directive in v1.1.
type SyncResetItem struct {
	Collection      string `json:"collection"`
	LinkedAccountID int64  `json:"linked_account_id,omitempty"`
	Folder          string `json:"folder,omitempty"`
	Reason          string `json:"reason"`
}

// AccountSyncState describes per-account sync status in SyncDeltaResponse.
type AccountSyncState struct {
	LinkedAccountID int64  `json:"linked_account_id"`
	Provider        string `json:"provider"`
	DisplayAddress  string `json:"display_address,omitempty"`
	ResetRequired   bool   `json:"reset_required"`
	ResetReason     string `json:"reset_reason,omitempty"`
}

// SyncChangeItem represents a single delta entry (v1.0 mail metadata or v1.1 multi-collection entry).
type SyncChangeItem struct {
	// v1.1 multi-collection additive fields (omitted on v1.0 mail-only items).
	Collection string `json:"collection,omitempty"`
	Op         string `json:"op,omitempty"`
	ID         string `json:"id,omitempty"`
	Version    int64  `json:"version,omitempty"`
	Reason     string `json:"reason,omitempty"`
	Data       any    `json:"data,omitempty"`

	LinkedAccountID int64     `json:"linked_account_id,omitempty"`
	Provider        string    `json:"provider,omitempty"`
	MessageID       string    `json:"message_id,omitempty"`
	Folder          string    `json:"folder,omitempty"`
	UID             int64     `json:"uid,omitempty"`
	ModSeq          int64     `json:"modseq,omitempty"`
	Subject         string    `json:"subject,omitempty"`
	From            string    `json:"from,omitempty"`
	Snippet         string    `json:"snippet,omitempty"`
	Flags           []string  `json:"flags,omitempty"`
	Deleted         bool      `json:"deleted,omitempty"`
	ReceivedAt      time.Time `json:"received_at,omitempty"`
}

// DeltaResult is returned by ClientSyncBackend.Delta.
type DeltaResult struct {
	ResetRequired bool
	Resets        []SyncResetItem
	Accounts      []AccountSyncState
	Changes       []SyncChangeItem
	HasMore       bool
	NextCursor    mailsync.CompositeCursor
	ServerTime    time.Time
}

// SyncDeltaResponse is the wire JSON response for GET /sync/delta.
type SyncDeltaResponse struct {
	AccountProfileID int64              `json:"account_profile_id"`
	Cursor           string             `json:"cursor,omitempty"`
	NextCursor       string             `json:"next_cursor"`
	HasMore          bool               `json:"has_more"`
	ResetRequired    bool               `json:"reset_required"`
	Resets           []SyncResetItem    `json:"resets,omitempty"`
	Accounts         []AccountSyncState `json:"accounts"`
	Changes          []SyncChangeItem   `json:"changes"`
	ServerTime       time.Time          `json:"server_time"`
}

// SyncBatchOperation represents a single offline mutation in POST /sync/batch (v1.0 mail or v1.1 multi-collection).
type SyncBatchOperation struct {
	OpID              string         `json:"op_id"`
	Collection        string         `json:"collection,omitempty"`
	LinkedAccountID   int64          `json:"linked_account_id,omitempty"`
	MessageID         string         `json:"message_id,omitempty"`
	ResourceID        string         `json:"resource_id,omitempty"`
	Action            string         `json:"action"`
	TargetFolder      string         `json:"target_folder,omitempty"`
	ExpectedModSeq    int64          `json:"expected_modseq,omitempty"`
	ExpectedVersion   int64          `json:"expected_version,omitempty"`
	ExpectedUpdatedAt string         `json:"expected_updated_at,omitempty"`
	OnConflict        string         `json:"on_conflict,omitempty"`
	Payload           map[string]any `json:"payload,omitempty"`
	ClientTS          string         `json:"client_ts,omitempty"`
}

// SyncBatchRequest is the request payload for POST /sync/batch.
type SyncBatchRequest struct {
	AccountProfileID int64                `json:"account_profile_id,omitempty"`
	Operations       []SyncBatchOperation `json:"operations"`
}

// BatchServerSnapshot describes the authoritative server state on version conflict.
type BatchServerSnapshot struct {
	ID                 string `json:"id"`
	Version            int64  `json:"version,omitempty"`
	UpdatedAt          string `json:"updated_at,omitempty"`
	UpdatedByMailboxID int64  `json:"updated_by_mailbox_id,omitempty"`
}

// BatchConflictCopy describes the conflict copy created atomically under on_conflict="keep_both".
type BatchConflictCopy struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

// BatchConfirmHint instructs a native client to complete M5 scheduling confirmation online via sync-preview.
type BatchConfirmHint struct {
	PreviewEndpoint string `json:"preview_endpoint"`
	TotalRecipients int    `json:"total_recipients"`
}

// SyncBatchOperationResult reports the server-authoritative outcome of one operation.
type SyncBatchOperationResult struct {
	OpID         string               `json:"op_id"`
	Collection   string               `json:"collection,omitempty"`
	Status       string               `json:"status"`
	Code         string               `json:"code,omitempty"`
	ID           string               `json:"id,omitempty"`
	Version      int64                `json:"version,omitempty"`
	ServerModSeq int64                `json:"server_modseq,omitempty"`
	ServerFolder string               `json:"server_folder,omitempty"`
	ServerFlags  []string             `json:"server_flags,omitempty"`
	Server       *BatchServerSnapshot `json:"server,omitempty"`
	ConflictCopy *BatchConflictCopy   `json:"conflict_copy,omitempty"`
	Confirm      *BatchConfirmHint    `json:"confirm,omitempty"`
	ErrorCode    string               `json:"error_code,omitempty"`
	Detail       string               `json:"detail,omitempty"`
}

// BatchResult is returned by ClientSyncBackend.ApplyBatch.
type BatchResult struct {
	Applied    int
	Results    []SyncBatchOperationResult
	NextCursor mailsync.CompositeCursor
}

// SyncBatchResponse is the wire JSON response for POST /sync/batch.
type SyncBatchResponse struct {
	AccountProfileID int64                      `json:"account_profile_id"`
	Applied          int                        `json:"applied"`
	Results          []SyncBatchOperationResult `json:"results"`
	NextCursor       string                     `json:"next_cursor,omitempty"`
}

// EventsTicketRequest is the optional request body for POST /events/ticket.
type EventsTicketRequest struct {
	Transport        string `json:"transport,omitempty"`
	AccountProfileID int64  `json:"account_profile_id,omitempty"`
}

// EventsTicketResponse is returned by POST /events/ticket.
type EventsTicketResponse struct {
	Ticket    string    `json:"ticket"`
	ExpiresIn int64     `json:"expires_in"`
	ExpiresAt time.Time `json:"expires_at"`
	Transport string    `json:"transport"`
	Origin    string    `json:"origin"`
}

// RegisterDeviceRequest is the request payload for POST /devices.
type RegisterDeviceRequest struct {
	AccountProfileID int64          `json:"account_profile_id,omitempty"`
	DeviceID         string         `json:"device_id"`
	Platform         string         `json:"platform"`
	DeviceName       string         `json:"device_name,omitempty"`
	AppVersion       string         `json:"app_version,omitempty"`
	PushProvider     string         `json:"push_provider"`
	PushMode         string         `json:"push_mode,omitempty"`
	PushToken        string         `json:"push_token,omitempty"`
	DeviceHPKEPK     string         `json:"device_hpke_pk,omitempty"`
	RelayGrant       string         `json:"relay_grant,omitempty"`
	PushEnv          string         `json:"push_env,omitempty"`
	AppID            string         `json:"app_id,omitempty"`
	Locale           string         `json:"locale,omitempty"`
	Capabilities     map[string]any `json:"capabilities,omitempty"`
	TokenFamilyID    string         `json:"token_family_id,omitempty"`
	EndpointURL      string         `json:"endpoint_url,omitempty"`
}

// PatchDeviceRequest is the request payload for PATCH /devices/:device_id.
type PatchDeviceRequest struct {
	DeviceName   *string `json:"device_name,omitempty"`
	AppVersion   *string `json:"app_version,omitempty"`
	PushProvider *string `json:"push_provider,omitempty"`
	PushMode     *string `json:"push_mode,omitempty"`
	PushToken    *string `json:"push_token,omitempty"`
	DeviceHPKEPK *string `json:"device_hpke_pk,omitempty"`
	RelayGrant   *string `json:"relay_grant,omitempty"`
	PushEnv      *string `json:"push_env,omitempty"`
	Locale       *string `json:"locale,omitempty"`
	EndpointURL  *string `json:"endpoint_url,omitempty"`
}

// DeviceRegistration is returned by POST/GET/PATCH /devices.
type DeviceRegistration struct {
	AccountProfileID int64     `json:"account_profile_id"`
	DeviceID         string    `json:"device_id"`
	Platform         string    `json:"platform"`
	DeviceName       string    `json:"device_name,omitempty"`
	AppVersion       string    `json:"app_version,omitempty"`
	PushProvider     string    `json:"push_provider"`
	PushMode         string    `json:"push_mode,omitempty"`
	PushEnv          string    `json:"push_env,omitempty"`
	AppID            string    `json:"app_id,omitempty"`
	Locale           string    `json:"locale,omitempty"`
	RegisteredAt     time.Time `json:"registered_at"`
}

// ClientDeviceManager is optionally implemented by ClientDeviceStore to support
// GET /devices and PATCH /devices/:device_id.
type ClientDeviceManager interface {
	ListDevices(ctx context.Context, profileID int64) ([]DeviceRegistration, error)
	PatchDevice(ctx context.Context, profileID int64, deviceID string, req PatchDeviceRequest) (DeviceRegistration, error)
}

// BatchIdempotencyStore is optionally implemented by IdempotencyBackend to store op_ids in PG.
type BatchIdempotencyStore interface {
	GetBatch(ctx context.Context, tenantID, profileID int64, rawKey string) (int, []byte, bool)
	PutBatch(ctx context.Context, tenantID, profileID int64, rawKey string, opIDs []string, status int, body []byte)
}

// BatchIdempotencyOpLookup is optionally implemented by IdempotencyBackend to deduplicate
// individual op_ids across retries that present a new Idempotency-Key after partial failure.
type BatchIdempotencyOpLookup interface {
	LookupBatchOpResults(ctx context.Context, tenantID, profileID int64, opIDs []string) map[string]SyncBatchOperationResult
}

// ClientEvent represents a real-time SSE event pushed to a subscribed client.
type ClientEvent struct {
	Event string
	Data  any
}

// ClientSyncBackend executes delta queries and offline batch mutations for a profile.
type ClientSyncBackend interface {
	Delta(ctx context.Context, query DeltaQuery) (DeltaResult, error)
	ApplyBatch(ctx context.Context, profileID int64, ops []SyncBatchOperation) (BatchResult, error)
}

// ClientDeviceStore persists device registrations for wake push delivery.
type ClientDeviceStore interface {
	RegisterDevice(ctx context.Context, profileID int64, req RegisterDeviceRequest) (DeviceRegistration, error)
	DeleteDevice(ctx context.Context, profileID int64, deviceID string) error
}

// ClientEventBroker streams real-time profile events for GET /events.
type ClientEventBroker interface {
	Subscribe(ctx context.Context, profileID int64) (<-chan ClientEvent, func())
}

// ClientBFFDeps configures a ClientBFFHandler.
type ClientBFFDeps struct {
	CursorCodec      *mailsync.Codec
	TicketSigner     *resourcetoken.Signer
	SyncBackend      ClientSyncBackend
	DeviceStore      ClientDeviceStore
	EventBroker      ClientEventBroker
	IdempotencyStore IdempotencyBackend
	MinClientVersion string
	SSEPingInterval  time.Duration
	MaxStreamIdle    time.Duration
	Now              func() time.Time
}

// ClientBFFHandler implements /api/client/v1 routes.
type ClientBFFHandler struct {
	cursorCodec      *mailsync.Codec
	ticketSigner     *resourcetoken.Signer
	syncBackend      ClientSyncBackend
	deviceStore      ClientDeviceStore
	eventBroker      ClientEventBroker
	idempotency      IdempotencyBackend
	minClientVersion string
	ssePingInterval  time.Duration
	maxStreamIdle    time.Duration
	now              func() time.Time
}

// NewClientBFFHandler constructs a ClientBFFHandler.
func NewClientBFFHandler(deps ClientBFFDeps) (*ClientBFFHandler, error) {
	if deps.CursorCodec == nil {
		return nil, errors.New("client_bff: CursorCodec is required")
	}
	if deps.TicketSigner == nil {
		return nil, errors.New("client_bff: TicketSigner is required")
	}
	if deps.SyncBackend == nil {
		return nil, errors.New("client_bff: SyncBackend is required")
	}
	if deps.DeviceStore == nil {
		return nil, errors.New("client_bff: DeviceStore is required")
	}

	minVer := strings.TrimSpace(deps.MinClientVersion)
	if minVer == "" {
		minVer = defaultMinClientVersion
	}
	if _, err := parseSemver(minVer); err != nil {
		return nil, fmt.Errorf("client_bff: invalid MinClientVersion %q: %w", minVer, err)
	}

	idem := deps.IdempotencyStore
	if idem == nil {
		idem = newIdempotencyStore()
	}
	nowFn := deps.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	pingInterval := deps.SSEPingInterval
	if pingInterval <= 0 {
		pingInterval = DefaultSSEPingInterval
	}
	maxIdle := deps.MaxStreamIdle
	if maxIdle <= 0 {
		maxIdle = DefaultMaxStreamIdle
	}

	return &ClientBFFHandler{
		cursorCodec:      deps.CursorCodec,
		ticketSigner:     deps.TicketSigner,
		syncBackend:      deps.SyncBackend,
		deviceStore:      deps.DeviceStore,
		eventBroker:      deps.EventBroker,
		idempotency:      idem,
		minClientVersion: minVer,
		ssePingInterval:  pingInterval,
		maxStreamIdle:    maxIdle,
		now:              nowFn,
	}, nil
}

// RegisterRoutes mounts the /api/client/v1 endpoints onto rg.
func (h *ClientBFFHandler) RegisterRoutes(rg *gin.RouterGroup) {
	rg.Use(h.versionNegotiationMiddleware())
	rg.GET("/sync/delta", h.handleSyncDelta)
	rg.POST("/sync/batch", h.handleSyncBatch)
	rg.POST("/events/ticket", h.handleEventsTicket)
	rg.GET("/events", h.handleEventsStream)
	rg.GET("/events/ws", h.handleEventsWebSocket)
	rg.GET("/devices", h.handleListDevices)
	rg.POST("/devices", h.handleRegisterDevice)
	rg.PATCH("/devices/:device_id", h.handlePatchDevice)
	rg.DELETE("/devices/:device_id", h.handleDeleteDevice)
}

func (h *ClientBFFHandler) versionNegotiationMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header(HeaderMinClientVersion, h.minClientVersion)
		c.Header(HeaderClientProtocol, ClientProtocolVersion)
		raw := strings.TrimSpace(c.GetHeader(HeaderClientVersion))
		if raw != "" {
			clientVer, err := parseSemver(raw)
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_CLIENT_VERSION", "Bad Request", "invalid X-Client-Version header"))
				c.Abort()
				return
			}
			minVer, _ := parseSemver(h.minClientVersion)
			if compareSemver(clientVer, minVer) < 0 {
				problem.Write(c, problem.New(
					http.StatusUpgradeRequired,
					"CLIENT_UPGRADE_REQUIRED",
					"Upgrade Required",
					fmt.Sprintf("client version %s is below minimum supported version %s", raw, h.minClientVersion),
				))
				c.Abort()
				return
			}
		}
		c.Next()
	}
}

func (h *ClientBFFHandler) handleSyncDelta(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}

	if rawProfileID := strings.TrimSpace(c.Query("account_profile_id")); rawProfileID != "" {
		pid, err := strconv.ParseInt(rawProfileID, 10, 64)
		if err != nil || pid <= 0 {
			problem.Write(c, problem.BadRequest("INVALID_PROFILE_ID", "Bad Request", "invalid account_profile_id"))
			return
		}
		if pid != p.AccountProfileID {
			problem.Write(c, problem.Forbidden("PROFILE_MISMATCH", "Forbidden", "cross-profile access is forbidden"))
			return
		}
	}

	var decodedCursor *mailsync.CompositeCursor
	rawCursor := strings.TrimSpace(c.Query("cursor"))
	if rawCursor != "" {
		cur, err := h.cursorCodec.DecodeForProfile(rawCursor, p.AccountProfileID)
		if err != nil {
			if errors.Is(err, mailsync.ErrProfileMismatch) {
				problem.Write(c, problem.Forbidden("PROFILE_MISMATCH", "Forbidden", "cursor belongs to a different account profile"))
				return
			}
			problem.Write(c, problem.BadRequest("INVALID_CURSOR", "Bad Request", "invalid or tampered composite cursor"))
			return
		}
		decodedCursor = &cur
	}

	limit := defaultDeltaLimit
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed < 1 || parsed > maxDeltaLimit {
			problem.Write(c, problem.BadRequest("INVALID_LIMIT", "Bad Request", "limit must be between 1 and 500"))
			return
		}
		limit = parsed
	}

	var accountID int64
	if rawAccountID := strings.TrimSpace(c.Query("account_id")); rawAccountID != "" {
		parsed, err := strconv.ParseInt(rawAccountID, 10, 64)
		if err != nil || parsed <= 0 {
			problem.Write(c, problem.BadRequest("INVALID_ACCOUNT_ID", "Bad Request", "invalid account_id"))
			return
		}
		accountID = parsed
	}

	protocolVer := normalizeClientProtocol(c.GetHeader(HeaderClientProtocol))
	collections, err := parseSyncCollections(c.Query("collections"), protocolVer)
	if err != nil {
		problem.Write(c, problem.BadRequest("INVALID_COLLECTIONS", "Bad Request", err.Error()))
		return
	}
	if p.AuthType == principal.AuthTypeOAuth {
		for _, col := range collections {
			reqScope := requiredDeltaScope(col)
			if reqScope == "" || !slices.Contains(p.Scopes, reqScope) {
				problem.Write(c, problem.Forbidden("INSUFFICIENT_SCOPE", "Forbidden", "missing required scope "+reqScope))
				return
			}
		}
	}

	// Only the source can produce a valid composite checkpoint. Re-read
	// from the same input with a smaller limit if the encoded page (including
	// both cursors, account states, resets and JSON escaping) exceeds the cap.
	const maxDeltaResponseBytes = 2 << 20
	for {
		var input *mailsync.CompositeCursor
		if decodedCursor != nil {
			clone := decodedCursor.Clone()
			input = &clone
		}
		res, err := h.syncBackend.Delta(c.Request.Context(), DeltaQuery{
			ProfileID:       p.AccountProfileID,
			ProtocolVersion: protocolVer,
			Collections:     collections,
			Cursor:          input,
			Limit:           limit,
			AccountID:       accountID,
			Folder:          strings.TrimSpace(c.Query("folder")),
		})
		if err != nil {
			problem.Write(c, problem.InternalError("SYNC_DELTA_FAILED", "Internal Server Error", err.Error()))
			return
		}

		nextCur := res.NextCursor
		if nextCur.AccountProfileID == 0 {
			nextCur.AccountProfileID = p.AccountProfileID
		}
		if nextCur.Version == 0 {
			if protocolVer == ClientProtocolVersion {
				nextCur.Version = mailsync.CursorVersionV2
			} else {
				nextCur.Version = mailsync.CursorVersionV1
			}
		}
		encodedNext, err := h.cursorCodec.Encode(nextCur)
		if err != nil {
			problem.Write(c, problem.InternalError("CURSOR_ENCODE_FAILED", "Internal Server Error", err.Error()))
			return
		}

		accounts := res.Accounts
		if accounts == nil {
			accounts = []AccountSyncState{}
		}
		changes := res.Changes
		if changes == nil {
			changes = []SyncChangeItem{}
		}
		serverTime := res.ServerTime
		if serverTime.IsZero() {
			serverTime = h.now().UTC()
		}

		response := SyncDeltaResponse{
			AccountProfileID: p.AccountProfileID,
			Cursor:           rawCursor,
			NextCursor:       encodedNext,
			HasMore:          res.HasMore,
			ResetRequired:    res.ResetRequired,
			Resets:           res.Resets,
			Accounts:         accounts,
			Changes:          []SyncChangeItem{},
			ServerTime:       serverTime,
		}
		// Reserve the exact envelope before measuring individual entries.
		// Do not marshal a batch of hundreds of potentially large changes.
		envelope, mErr := json.Marshal(response)
		if mErr != nil {
			problem.Write(c, problem.InternalError("SYNC_DELTA_FAILED", "Internal Server Error", "failed to encode delta"))
			return
		}
		remaining := maxDeltaResponseBytes - len(envelope)
		fit := 0
		for i := range changes {
			item, encodeErr := json.Marshal(changes[i])
			if encodeErr != nil {
				problem.Write(c, problem.InternalError("SYNC_DELTA_FAILED", "Internal Server Error", "failed to encode change"))
				return
			}
			if i > 0 {
				remaining--
			}
			remaining -= len(item)
			if remaining < 0 {
				break
			}
			fit++
		}
		if fit == len(changes) && remaining >= 0 {
			response.Changes = changes
			encoded, encodeErr := json.Marshal(response)
			if encodeErr != nil || len(encoded) > maxDeltaResponseBytes {
				problem.Write(c, problem.InternalError("SYNC_DELTA_FAILED", "Internal Server Error", "unstable delta encoding"))
				return
			}
			c.Data(http.StatusOK, "application/json; charset=utf-8", encoded)
			return
		}
		if limit == 1 || len(changes) <= 1 {
			problem.Write(c, problem.New(http.StatusRequestEntityTooLarge, "SYNC_DELTA_TOO_LARGE", "Delta too large", "one change or the response envelope exceeds the delta limit"))
			return
		}
		limit = max(1, min(fit, limit/2))
	}
}

func (h *ClientBFFHandler) handleSyncBatch(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}

	idemKey := strings.TrimSpace(c.GetHeader(HeaderIdempotencyKey))
	if idemKey == "" {
		problem.Write(c, problem.BadRequest("MISSING_IDEMPOTENCY_KEY", "Bad Request", "Idempotency-Key header is required"))
		return
	}
	if len(idemKey) > 128 {
		problem.Write(c, problem.BadRequest("INVALID_IDEMPOTENCY_KEY", "Bad Request", "Idempotency-Key must be at most 128 characters"))
		return
	}

	scopedKey := fmt.Sprintf("client_bff:batch:%d:%s", p.AccountProfileID, idemKey)
	if batchIdem, ok := h.idempotency.(BatchIdempotencyStore); ok {
		if status, cachedBody, hit := batchIdem.GetBatch(c.Request.Context(), effectiveTenantID(p), p.AccountProfileID, idemKey); hit {
			c.Header(HeaderIdempotencyReplayed, "true")
			c.Data(status, "application/json; charset=utf-8", cachedBody)
			return
		}
	} else if status, cachedBody, hit := h.idempotency.Get(c.Request.Context(), scopedKey); hit {
		c.Header(HeaderIdempotencyReplayed, "true")
		c.Data(status, "application/json; charset=utf-8", cachedBody)
		return
	}

	var req SyncBatchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
		return
	}
	if req.AccountProfileID > 0 && req.AccountProfileID != p.AccountProfileID {
		problem.Write(c, problem.Forbidden("PROFILE_MISMATCH", "Forbidden", "cross-profile batch mutation is forbidden"))
		return
	}
	if len(req.Operations) == 0 || len(req.Operations) > maxBatchOperations {
		problem.Write(c, problem.BadRequest("INVALID_BATCH", "Bad Request", "operations must contain between 1 and 200 items"))
		return
	}
	seenOpIDs := make(map[string]struct{}, len(req.Operations))
	allOpIDs := make([]string, 0, len(req.Operations))
	for i := range req.Operations {
		op := &req.Operations[i]
		op.OpID = strings.TrimSpace(op.OpID)
		op.Collection = strings.ToLower(strings.TrimSpace(op.Collection))
		if op.Collection == "" {
			op.Collection = "mail"
		}
		op.Action = strings.ToLower(strings.TrimSpace(op.Action))
		if op.OpID == "" {
			problem.Write(c, problem.BadRequest("INVALID_OPERATION", "Bad Request", "op_id is required"))
			return
		}
		if _, dup := seenOpIDs[op.OpID]; dup {
			problem.Write(c, problem.BadRequest("DUPLICATE_OP_ID", "Bad Request", "duplicate op_id in batch"))
			return
		}
		seenOpIDs[op.OpID] = struct{}{}
		allOpIDs = append(allOpIDs, op.OpID)

		if op.Action == "purge" {
			problem.Write(c, problem.BadRequest("PURGE_NOT_ALLOWED_IN_BATCH", "Bad Request", "permanent trash purge is not allowed in sync/batch"))
			return
		}
		if errMsg := validateBatchOperation(*op); errMsg != "" {
			problem.Write(c, problem.BadRequest("INVALID_OPERATION", "Bad Request", errMsg))
			return
		}
	}

	// Per-op_id deduplication across prior batches (handles retries with a new Idempotency-Key).
	var priorOpResults map[string]SyncBatchOperationResult
	if opLookup, ok := h.idempotency.(BatchIdempotencyOpLookup); ok {
		priorOpResults = opLookup.LookupBatchOpResults(c.Request.Context(), effectiveTenantID(p), p.AccountProfileID, allOpIDs)
	}

	// Partition operations into cached-by-op_id, scope-forbidden, and executable.
	finalResults := make([]SyncBatchOperationResult, len(req.Operations))
	execOps := make([]SyncBatchOperation, 0, len(req.Operations))
	execIndexes := make([]int, 0, len(req.Operations))
	appliedCount := 0

	for i, op := range req.Operations {
		if prev, hit := priorOpResults[op.OpID]; hit {
			finalResults[i] = prev
			if prev.Status == "applied" {
				appliedCount++
			}
			continue
		}
		if p.AuthType == principal.AuthTypeOAuth {
			reqScope := requiredBatchScope(op.Collection, op.Action)
			if reqScope == "" || !slices.Contains(p.Scopes, reqScope) {
				finalResults[i] = SyncBatchOperationResult{
					OpID:       op.OpID,
					Collection: op.Collection,
					Status:     "forbidden",
					Code:       "INSUFFICIENT_SCOPE",
					ErrorCode:  "INSUFFICIENT_SCOPE",
					Detail:     "missing required scope " + reqScope,
				}
				continue
			}
		}
		execOps = append(execOps, op)
		execIndexes = append(execIndexes, i)
	}

	var res BatchResult
	if len(execOps) > 0 {
		var err error
		res, err = h.syncBackend.ApplyBatch(c.Request.Context(), p.AccountProfileID, execOps)
		if err != nil {
			problem.Write(c, problem.InternalError("SYNC_BATCH_FAILED", "Internal Server Error", err.Error()))
			return
		}
		byOpID := make(map[string]SyncBatchOperationResult, len(res.Results))
		for _, r := range res.Results {
			byOpID[r.OpID] = r
		}
		for idxPos, origIdx := range execIndexes {
			op := execOps[idxPos]
			r, found := byOpID[op.OpID]
			if !found && idxPos < len(res.Results) {
				r = res.Results[idxPos]
			}
			finalResults[origIdx] = r
			if r.Status == "applied" {
				appliedCount++
			}
		}
	}

	var nextCursorToken string
	if res.NextCursor.AccountProfileID > 0 {
		var err error
		nextCursorToken, err = h.cursorCodec.Encode(res.NextCursor)
		if err != nil {
			problem.Write(c, problem.InternalError("CURSOR_ENCODE_FAILED", "Internal Server Error", err.Error()))
			return
		}
	}

	resp := SyncBatchResponse{
		AccountProfileID: p.AccountProfileID,
		Applied:          appliedCount,
		Results:          finalResults,
		NextCursor:       nextCursorToken,
	}
	body, err := json.Marshal(resp)
	if err != nil {
		problem.Write(c, problem.InternalError("RESPONSE_ENCODE_FAILED", "Internal Server Error", err.Error()))
		return
	}

	if batchIdem, ok := h.idempotency.(BatchIdempotencyStore); ok {
		opIDs := make([]string, 0, len(req.Operations))
		for _, op := range req.Operations {
			opIDs = append(opIDs, strings.TrimSpace(op.OpID))
		}
		batchIdem.PutBatch(c.Request.Context(), effectiveTenantID(p), p.AccountProfileID, idemKey, opIDs, http.StatusOK, body)
	} else {
		h.idempotency.Put(c.Request.Context(), scopedKey, p.TenantID, http.StatusOK, body)
	}
	c.Header(HeaderIdempotencyReplayed, "false")
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
}

func (h *ClientBFFHandler) handleEventsTicket(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}
	if !requireClientOAuthSyncScope(c, p) {
		return
	}

	origin := strings.TrimSpace(c.GetHeader("Origin"))
	if origin == "" {
		problem.Write(c, problem.BadRequest("MISSING_ORIGIN", "Bad Request", "Origin header is required"))
		return
	}

	var req EventsTicketRequest
	if c.Request.Body != nil {
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
			return
		}
	}
	if req.AccountProfileID > 0 && req.AccountProfileID != p.AccountProfileID {
		problem.Write(c, problem.Forbidden("PROFILE_MISMATCH", "Forbidden", "cross-profile event ticket is forbidden"))
		return
	}

	transport := strings.TrimSpace(req.Transport)
	if transport == "" {
		transport = "sse"
	}
	if transport != "sse" && transport != "ws" {
		problem.Write(c, problem.BadRequest("INVALID_TRANSPORT", "Bad Request", "transport must be sse or ws"))
		return
	}

	subType := p.SubType
	if subType == "" {
		subType = principal.SubTypeMailbox
	}
	now := h.now().UTC()
	exp := now.Add(resourcetoken.DefaultTicketTTL)
	ticket, err := h.ticketSigner.SignStreamTicket(resourcetoken.StreamTicket{
		SubType:          subType,
		UserID:           p.UserID,
		MailboxID:        p.MailboxID,
		AccountProfileID: p.AccountProfileID,
		ClientID:         p.ClientID,
		DeviceID:         p.DeviceID,
		Origin:           origin,
		IssuedAt:         now.Unix(),
		ExpiresAt:        exp.Unix(),
	})
	if err != nil {
		problem.Write(c, problem.InternalError("TICKET_SIGN_FAILED", "Internal Server Error", err.Error()))
		return
	}

	c.JSON(http.StatusCreated, EventsTicketResponse{
		Ticket:    ticket,
		ExpiresIn: int64(resourcetoken.DefaultTicketTTL.Seconds()),
		ExpiresAt: exp,
		Transport: transport,
		Origin:    origin,
	})
}

type streamAuthIdentity struct {
	accountProfileID int64
	subType          string
	deviceID         string
	origin           string
	usedTicket       bool
}

// resolveEventStreamIdentity authenticates GET /events and GET /events/ws via either:
//   - Browser ticket (?ticket=...): REQUIRES Origin header and consumes one-time ticket.
//   - Native OAuth Bearer (Authorization: Bearer -> principal in context): NO Origin or ticket required.
func (h *ClientBFFHandler) resolveEventStreamIdentity(c *gin.Context) (streamAuthIdentity, bool) {
	rawTicket := strings.TrimSpace(c.Query("ticket"))
	if rawTicket != "" {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin == "" {
			problem.Write(c, problem.Forbidden("MISSING_ORIGIN", "Forbidden", "Origin header is required when using a stream ticket"))
			return streamAuthIdentity{}, false
		}
		ticket, err := h.ticketSigner.ConsumeStreamTicket(rawTicket, origin, h.now().UTC())
		if err != nil {
			switch {
			case errors.Is(err, resourcetoken.ErrOriginMismatch):
				problem.Write(c, problem.Forbidden("ORIGIN_MISMATCH", "Forbidden", "Origin does not match stream ticket"))
			case errors.Is(err, resourcetoken.ErrTicketReplayed):
				problem.Write(c, problem.Unauthorized("TICKET_REPLAYED", "Unauthorized", "stream ticket has already been consumed"))
			case errors.Is(err, resourcetoken.ErrExpiredToken):
				problem.Write(c, problem.Unauthorized("TICKET_EXPIRED", "Unauthorized", "stream ticket expired"))
			default:
				problem.Write(c, problem.Unauthorized("INVALID_TICKET", "Unauthorized", "invalid stream ticket"))
			}
			return streamAuthIdentity{}, false
		}
		return streamAuthIdentity{
			accountProfileID: ticket.AccountProfileID,
			subType:          ticket.SubType,
			deviceID:         ticket.DeviceID,
			origin:           ticket.Origin,
			usedTicket:       true,
		}, true
	}

	// Native client direct OAuth Bearer connection: no Origin or ticket required.
	if p, ok := principal.FromContext(c.Request.Context()); ok {
		if !isAllowedClientBFFPrincipalType(p) {
			problem.Write(c, problem.Forbidden("UNSUPPORTED_AUTH_TYPE", "Forbidden", "client API requires a mailbox OAuth token or interactive mailbox session"))
			return streamAuthIdentity{}, false
		}
		if p.AccountProfileID <= 0 {
			problem.Write(c, problem.Forbidden("PROFILE_REQUIRED", "Forbidden", "account_profile_id is required"))
			return streamAuthIdentity{}, false
		}
		if !requireClientOAuthSyncScope(c, p) {
			return streamAuthIdentity{}, false
		}
		subType := p.SubType
		if subType == "" {
			subType = principal.SubTypeMailbox
		}
		return streamAuthIdentity{
			accountProfileID: p.AccountProfileID,
			subType:          subType,
			deviceID:         p.DeviceID,
			usedTicket:       false,
		}, true
	}

	problem.Write(c, problem.Unauthorized("MISSING_TICKET", "Unauthorized", "OAuth Bearer token or stream ticket is required"))
	return streamAuthIdentity{}, false
}

func (h *ClientBFFHandler) subscribeEvents(ctx context.Context, ident streamAuthIdentity) (<-chan ClientEvent, func(), error) {
	if h.eventBroker == nil {
		return nil, func() {}, nil
	}
	if devBroker, ok := h.eventBroker.(DeviceScopedEventBroker); ok {
		return devBroker.SubscribeDevice(ctx, ident.accountProfileID, ident.deviceID)
	}
	ch, unsub := h.eventBroker.Subscribe(ctx, ident.accountProfileID)
	return ch, unsub, nil
}

func (h *ClientBFFHandler) handleEventsStream(c *gin.Context) {
	ident, ok := h.resolveEventStreamIdentity(c)
	if !ok {
		return
	}

	ch, unsubscribe, subErr := h.subscribeEvents(c.Request.Context(), ident)
	if subErr != nil {
		if errors.Is(subErr, ErrTooManyConnections) {
			problem.Write(c, problem.New(http.StatusTooManyRequests, "TOO_MANY_CONNECTIONS", "Too Many Requests", "concurrent event stream limit reached"))
			return
		}
		problem.Write(c, problem.InternalError("EVENT_SUBSCRIBE_FAILED", "Internal Server Error", subErr.Error()))
		return
	}
	defer unsubscribe()

	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	c.Status(http.StatusOK)

	_, _ = fmt.Fprint(c.Writer, "retry: 5000\n\n")
	writeSSEEvent(c.Writer, "connected", map[string]any{
		"account_profile_id": ident.accountProfileID,
		"sub_type":           ident.subType,
	})
	c.Writer.Flush()

	if ch == nil {
		return
	}

	pingTicker := time.NewTicker(h.ssePingInterval)
	defer pingTicker.Stop()
	idleTimer := time.NewTimer(h.maxStreamIdle)
	defer idleTimer.Stop()

	for {
		select {
		case <-c.Request.Context().Done():
			return
		case <-idleTimer.C:
			return
		case <-pingTicker.C:
			_, _ = fmt.Fprint(c.Writer, ": ping\n\n")
			c.Writer.Flush()
		case ev, open := <-ch:
			if !open {
				return
			}
			if !idleTimer.Stop() {
				select {
				case <-idleTimer.C:
				default:
				}
			}
			idleTimer.Reset(h.maxStreamIdle)
			writeSSEEvent(c.Writer, ev.Event, ev.Data)
			c.Writer.Flush()
		}
	}
}

func (h *ClientBFFHandler) handleEventsWebSocket(c *gin.Context) {
	ident, ok := h.resolveEventStreamIdentity(c)
	if !ok {
		return
	}

	ch, unsubscribe, subErr := h.subscribeEvents(c.Request.Context(), ident)
	if subErr != nil {
		if errors.Is(subErr, ErrTooManyConnections) {
			problem.Write(c, problem.New(http.StatusTooManyRequests, "TOO_MANY_CONNECTIONS", "Too Many Requests", "concurrent event stream limit reached"))
			return
		}
		problem.Write(c, problem.InternalError("EVENT_SUBSCRIBE_FAILED", "Internal Server Error", subErr.Error()))
		return
	}
	defer unsubscribe()

	acceptOpts := &websocket.AcceptOptions{
		Subprotocols:       []string{EventWSSubprotocol},
		InsecureSkipVerify: !ident.usedTicket,
	}
	if ident.usedTicket && ident.origin != "" {
		// Origin already cryptographically verified against the one-time ticket above.
		acceptOpts.InsecureSkipVerify = true
	}

	conn, err := websocket.Accept(c.Writer, c.Request, acceptOpts)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close(websocket.StatusNormalClosure, "") }()

	ctx, cancel := context.WithCancel(c.Request.Context())
	defer cancel()

	// Drain client frames so close frames & pongs are processed by coder/websocket.
	go func() {
		defer cancel()
		for {
			if _, _, rErr := conn.Read(ctx); rErr != nil {
				return
			}
		}
	}()

	writeFrame := func(event string, data any) error {
		payload, mErr := json.Marshal(map[string]any{
			"event": event,
			"data":  data,
		})
		if mErr != nil {
			return mErr
		}
		wCtx, wCancel := context.WithTimeout(ctx, 10*time.Second)
		defer wCancel()
		return conn.Write(wCtx, websocket.MessageText, payload)
	}

	if err := writeFrame("connected", map[string]any{
		"account_profile_id": ident.accountProfileID,
		"sub_type":           ident.subType,
		"subprotocol":        conn.Subprotocol(),
	}); err != nil {
		return
	}

	if ch == nil {
		return
	}

	pingTicker := time.NewTicker(h.ssePingInterval)
	defer pingTicker.Stop()
	idleTimer := time.NewTimer(h.maxStreamIdle)
	defer idleTimer.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-idleTimer.C:
			_ = conn.Close(websocket.StatusNormalClosure, "idle timeout")
			return
		case <-pingTicker.C:
			pCtx, pCancel := context.WithTimeout(ctx, 5*time.Second)
			pErr := conn.Ping(pCtx)
			pCancel()
			if pErr != nil {
				return
			}
		case ev, open := <-ch:
			if !open {
				return
			}
			if !idleTimer.Stop() {
				select {
				case <-idleTimer.C:
				default:
				}
			}
			idleTimer.Reset(h.maxStreamIdle)
			if err := writeFrame(ev.Event, ev.Data); err != nil {
				return
			}
		}
	}
}

func (h *ClientBFFHandler) handleListDevices(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}
	if !requireClientOAuthSyncScope(c, p) {
		return
	}
	mgr, ok := h.deviceStore.(ClientDeviceManager)
	if !ok {
		c.JSON(http.StatusOK, gin.H{"devices": []DeviceRegistration{}})
		return
	}
	devices, err := mgr.ListDevices(c.Request.Context(), p.AccountProfileID)
	if err != nil {
		problem.Write(c, problem.InternalError("DEVICE_LIST_FAILED", "Internal Server Error", err.Error()))
		return
	}
	if devices == nil {
		devices = []DeviceRegistration{}
	}
	c.JSON(http.StatusOK, gin.H{"devices": devices})
}

func (h *ClientBFFHandler) handleRegisterDevice(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}
	if !requireClientOAuthSyncScope(c, p) {
		return
	}

	var req RegisterDeviceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
		return
	}
	if req.AccountProfileID > 0 && req.AccountProfileID != p.AccountProfileID {
		problem.Write(c, problem.Forbidden("PROFILE_MISMATCH", "Forbidden", "cross-profile device registration is forbidden"))
		return
	}
	req.DeviceID = strings.TrimSpace(req.DeviceID)
	if req.DeviceID == "" || len(req.DeviceID) > 128 || !isValidOAuthDeviceID(req.DeviceID) {
		problem.Write(c, problem.BadRequest("INVALID_DEVICE_ID", "Bad Request", "device_id must be 1..128 characters from [A-Za-z0-9._-]"))
		return
	}
	if p.DeviceID != "" && req.DeviceID != p.DeviceID {
		problem.Write(c, problem.Forbidden("DEVICE_MISMATCH", "Forbidden", "device_id does not match OAuth token device"))
		return
	}
	if !isValidDevicePlatform(req.Platform) {
		problem.Write(c, problem.BadRequest("INVALID_PLATFORM", "Bad Request", "unsupported device platform"))
		return
	}
	if !isValidPushProvider(req.PushProvider) {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_PROVIDER", "Bad Request", "unsupported push_provider"))
		return
	}
	if req.PushMode != "" && !isValidPushMode(req.PushMode) {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_MODE", "Bad Request", "push_mode must be off, wake, or e2ee"))
		return
	}
	if req.PushEnv != "" && req.PushEnv != "production" && req.PushEnv != "sandbox" {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_ENV", "Bad Request", "push_env must be production or sandbox"))
		return
	}
	if strings.TrimSpace(req.DeviceHPKEPK) != "" {
		if _, err := decodeHPKEPublicKey(req.DeviceHPKEPK); err != nil {
			problem.Write(c, problem.BadRequest("INVALID_HPKE_PUBLIC_KEY", "Bad Request", err.Error()))
			return
		}
	}

	reg, err := h.deviceStore.RegisterDevice(c.Request.Context(), p.AccountProfileID, req)
	if err != nil {
		problem.Write(c, problem.InternalError("DEVICE_REGISTER_FAILED", "Internal Server Error", err.Error()))
		return
	}
	c.JSON(http.StatusCreated, reg)
}

func (h *ClientBFFHandler) handlePatchDevice(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}
	if !requireClientOAuthSyncScope(c, p) {
		return
	}
	deviceID := strings.TrimSpace(c.Param("device_id"))
	if deviceID == "" {
		problem.Write(c, problem.BadRequest("INVALID_DEVICE_ID", "Bad Request", "device_id is required"))
		return
	}
	if p.DeviceID != "" && deviceID != p.DeviceID {
		problem.Write(c, problem.Forbidden("DEVICE_MISMATCH", "Forbidden", "device_id does not match OAuth token device"))
		return
	}
	var req PatchDeviceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
		return
	}
	if req.PushProvider != nil && !isValidPushProvider(*req.PushProvider) {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_PROVIDER", "Bad Request", "unsupported push_provider"))
		return
	}
	if req.PushMode != nil && !isValidPushMode(*req.PushMode) {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_MODE", "Bad Request", "push_mode must be off, wake, or e2ee"))
		return
	}
	if req.PushEnv != nil && *req.PushEnv != "production" && *req.PushEnv != "sandbox" {
		problem.Write(c, problem.BadRequest("INVALID_PUSH_ENV", "Bad Request", "push_env must be production or sandbox"))
		return
	}
	if req.DeviceHPKEPK != nil && strings.TrimSpace(*req.DeviceHPKEPK) != "" {
		if _, err := decodeHPKEPublicKey(*req.DeviceHPKEPK); err != nil {
			problem.Write(c, problem.BadRequest("INVALID_HPKE_PUBLIC_KEY", "Bad Request", err.Error()))
			return
		}
	}
	mgr, ok := h.deviceStore.(ClientDeviceManager)
	if !ok {
		problem.Write(c, problem.New(http.StatusNotImplemented, "NOT_IMPLEMENTED", "Not Implemented", "device update unsupported"))
		return
	}
	reg, err := mgr.PatchDevice(c.Request.Context(), p.AccountProfileID, deviceID, req)
	if err != nil {
		if errors.Is(err, ErrDeviceNotFound) {
			problem.Write(c, problem.NotFound("DEVICE_NOT_FOUND", "Not Found", "device not found"))
			return
		}
		problem.Write(c, problem.InternalError("DEVICE_UPDATE_FAILED", "Internal Server Error", err.Error()))
		return
	}
	c.JSON(http.StatusOK, reg)
}

func (h *ClientBFFHandler) handleDeleteDevice(c *gin.Context) {
	p, ok := requireClientProfilePrincipal(c)
	if !ok {
		return
	}
	if !requireClientOAuthSyncScope(c, p) {
		return
	}

	deviceID := strings.TrimSpace(c.Param("device_id"))
	if deviceID == "" {
		problem.Write(c, problem.BadRequest("INVALID_DEVICE_ID", "Bad Request", "device_id is required"))
		return
	}
	if p.DeviceID != "" && deviceID != p.DeviceID {
		problem.Write(c, problem.Forbidden("DEVICE_MISMATCH", "Forbidden", "device_id does not match OAuth token device"))
		return
	}

	err := h.deviceStore.DeleteDevice(c.Request.Context(), p.AccountProfileID, deviceID)
	if err != nil {
		if errors.Is(err, ErrDeviceNotFound) {
			problem.Write(c, problem.NotFound("DEVICE_NOT_FOUND", "Not Found", "device not found"))
			return
		}
		problem.Write(c, problem.InternalError("DEVICE_DELETE_FAILED", "Internal Server Error", err.Error()))
		return
	}
	c.Status(http.StatusNoContent)
}

func isAllowedClientBFFPrincipalType(p principal.Principal) bool {
	if p.AuthType != principal.AuthTypeOAuth && p.AuthType != principal.AuthTypeSession {
		return false
	}
	if p.SubType == principal.SubTypeAdmin || isAdminRole(p) {
		return false
	}
	return p.SubType == "" || p.SubType == principal.SubTypeMailbox
}

func requireClientProfilePrincipal(c *gin.Context) (principal.Principal, bool) {
	p, ok := principal.FromContext(c.Request.Context())
	if !ok {
		problem.Write(c, problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "authentication required"))
		return principal.Principal{}, false
	}
	if !isAllowedClientBFFPrincipalType(p) {
		problem.Write(c, problem.Forbidden("UNSUPPORTED_AUTH_TYPE", "Forbidden", "client API requires a mailbox OAuth token or interactive mailbox session"))
		return principal.Principal{}, false
	}
	if p.AccountProfileID <= 0 {
		problem.Write(c, problem.Forbidden("PROFILE_REQUIRED", "Forbidden", "account_profile_id is required"))
		return principal.Principal{}, false
	}
	return p, true
}

func requiredDeltaScope(collection string) string {
	switch collection {
	case "mail", "folders":
		return "mail:read"
	case "calendar":
		return "calendar:read"
	case "contacts":
		return "contacts:read"
	case "tasks":
		return "tasks:read"
	case "notes":
		return "notes:read"
	case "notifications", "trash":
		return "workspace:read"
	case "directory":
		return "directory:read"
	default:
		return ""
	}
}

func hasAnyClientSyncScope(scopes []string) bool {
	for _, sc := range scopes {
		switch sc {
		case "mail:read", "mail:write",
			"calendar:read", "calendar:write",
			"contacts:read", "contacts:write",
			"tasks:read", "tasks:write",
			"notes:read", "notes:write",
			"workspace:read", "workspace:write",
			"directory:read":
			return true
		}
	}
	return false
}

func requireClientOAuthSyncScope(c *gin.Context, p principal.Principal) bool {
	if p.AuthType == principal.AuthTypeOAuth && !hasAnyClientSyncScope(p.Scopes) {
		problem.Write(c, problem.Forbidden("INSUFFICIENT_SCOPE", "Forbidden", "missing required client sync scope"))
		return false
	}
	return true
}

func isValidBatchActionForCollection(collection, action string) bool {
	switch collection {
	case "mail":
		switch action {
		case "mark_read", "mark_unread", "flag", "unflag", "move", "archive", "delete", "label_add", "label_remove", "snooze":
			return true
		}
	case "tasks":
		switch action {
		case "create", "update", "delete", "move_board":
			return true
		}
	case "notes":
		switch action {
		case "create", "update", "delete", "restore_revision":
			return true
		}
	case "contacts":
		switch action {
		case "create", "update", "delete":
			return true
		}
	case "calendar":
		switch action {
		case "create", "update", "delete", "rsvp":
			return true
		}
	case "notifications":
		if action == "mark_read" {
			return true
		}
	}
	return false
}

func validateBatchOperation(op SyncBatchOperation) string {
	if !isValidBatchActionForCollection(op.Collection, op.Action) {
		return fmt.Sprintf("unsupported action %q for collection %q", op.Action, op.Collection)
	}
	if op.OnConflict != "" && op.OnConflict != "keep_both" && op.OnConflict != "server_wins" {
		return "on_conflict must be keep_both or server_wins"
	}
	switch op.Collection {
	case "mail":
		if op.LinkedAccountID <= 0 {
			return "linked_account_id is required for mail operations"
		}
		if strings.TrimSpace(op.MessageID) == "" && strings.TrimSpace(op.ResourceID) == "" {
			return "message_id or resource_id is required for mail operations"
		}
	case "tasks", "notes", "contacts", "calendar":
		if op.Action != "create" && strings.TrimSpace(op.ResourceID) == "" {
			return "resource_id is required for non-create operations"
		}
	case "notifications":
		if strings.TrimSpace(op.ResourceID) == "" {
			return "resource_id is required for notification operations"
		}
	}
	return ""
}

func requiredBatchScope(collection, action string) string {
	switch collection {
	case "mail":
		if action == "delete" {
			return "mail:delete"
		}
		return "mail:write"
	case "tasks":
		if action == "delete" {
			return "tasks:delete"
		}
		return "tasks:write"
	case "notes":
		if action == "delete" {
			return "notes:delete"
		}
		return "notes:write"
	case "contacts":
		if action == "delete" {
			return "contacts:delete"
		}
		return "contacts:write"
	case "calendar":
		if action == "delete" {
			return "calendar:delete"
		}
		return "calendar:write"
	case "notifications":
		return "workspace:write"
	default:
		return ""
	}
}

func isValidDevicePlatform(platform string) bool {
	switch platform {
	case "ios", "ipados", "macos", "harmonyos", "android", "windows", "linux":
		return true
	default:
		return false
	}
}

func isValidPushProvider(provider string) bool {
	switch provider {
	case push.ProviderNone, push.ProviderSSEOnly, push.ProviderRelay, push.ProviderUnifiedPush, push.ProviderAPNs, push.ProviderHMSPushKit, push.ProviderFCM:
		return true
	default:
		return false
	}
}

func isValidPushMode(mode string) bool {
	switch mode {
	case "off", "wake", "e2ee":
		return true
	default:
		return false
	}
}

type semver [3]int

func parseSemver(raw string) (semver, error) {
	raw = strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if idx := strings.IndexAny(raw, "-+"); idx != -1 {
		raw = raw[:idx]
	}
	parts := strings.Split(raw, ".")
	if len(parts) < 2 || len(parts) > 3 {
		return semver{}, errors.New("expected major.minor[.patch]")
	}
	var out semver
	for i, part := range parts {
		v, err := strconv.Atoi(part)
		if err != nil || v < 0 {
			return semver{}, errors.New("invalid numeric component")
		}
		out[i] = v
	}
	return out, nil
}

func compareSemver(a, b semver) int {
	for i := range 3 {
		if a[i] < b[i] {
			return -1
		}
		if a[i] > b[i] {
			return 1
		}
	}
	return 0
}

func writeSSEEvent(w io.Writer, event string, data any) {
	if event == "" {
		event = "message"
	}
	b, err := json.Marshal(data)
	if err != nil {
		b = []byte("{}")
	}
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, string(b))
}
