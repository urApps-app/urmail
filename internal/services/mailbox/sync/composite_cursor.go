// Package sync implements opaque, HMAC-SHA256 signed composite cursors for
// /api/client/v1 incremental delta synchronization across local Dovecot and
// linked external mail accounts without mirroring local mail into PostgreSQL.
package sync

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

const (
	// CursorVersionV1 is the legacy /api/client/v1 mail-only CompositeCursor wire version.
	CursorVersionV1 = 1
	// CursorVersionV2 is the /api/client/v1 v1.1 multi-collection CompositeCursor wire version.
	CursorVersionV2 = 2
	// MaxCursorPayloadBytes caps encoded JSON cursor size at 8 KiB (M0-B2 §2.2).
	MaxCursorPayloadBytes = 8192
)

// Provider identifiers stored per linked_account_id inside CompositeCursor.
const (
	ProviderLocalDovecot    = "local_dovecot"
	ProviderGmail           = "gmail"
	ProviderMSGraph         = "msgraph"
	ProviderGenericIMAPSMTP = "generic_imap_smtp"
	ProviderExternalMail    = "plugin:external-mail"
)

// FolderCheckpoint stores per-folder IMAP UIDVALIDITY and HIGHESTMODSEQ in v2 cursors.
type FolderCheckpoint struct {
	UV uint32 `json:"uv"`
	MS uint64 `json:"ms"`
}

// MailAccountCursor holds per-account mail delta checkpoints in CompositeCursor v2.
type MailAccountCursor struct {
	Provider  string                      `json:"provider"`
	Folders   map[string]FolderCheckpoint `json:"folders,omitempty"`
	FolderSet string                      `json:"folder_set,omitempty"`
	ListToken string                      `json:"list_token,omitempty"`
}

// EncodeMailItemID produces the stable opaque v1.1 mail item ID:
// m:<linked_account_id>:<folder_b64url>:<uidvalidity>:<uid>.
func EncodeMailItemID(linkedAccountID int64, folder string, uidValidity, uid uint32) string {
	return fmt.Sprintf("m:%d:%s:%d:%d", linkedAccountID, base64.RawURLEncoding.EncodeToString([]byte(folder)), uidValidity, uid)
}

// Sentinel errors returned by CursorCodec.
var (
	ErrInvalidConfig      = errors.New("sync: invalid cursor codec configuration")
	ErrInvalidCursor      = errors.New("sync: invalid composite cursor")
	ErrInvalidSignature   = errors.New("sync: invalid composite cursor signature")
	ErrUnsupportedVersion = errors.New("sync: unsupported composite cursor version")
	ErrProfileMismatch    = errors.New("sync: composite cursor profile mismatch")
	ErrInvalidState       = errors.New("sync: invalid account cursor state")
)

// AccountCursorState holds the provider-native incremental sync checkpoint for
// a single linked account.
type AccountCursorState struct {
	LinkedAccountID int64  `json:"linked_account_id"`
	Provider        string `json:"provider"`
	UIDValidity     uint32 `json:"uid_validity,omitempty"`
	HighestModSeq   uint64 `json:"highest_modseq,omitempty"`
	ModSeq          uint64 `json:"modseq,omitempty"`
	HistoryID       string `json:"history_id,omitempty"`
	DeltaLink       string `json:"delta_link,omitempty"`
	UpdatedAt       int64  `json:"updated_at,omitempty"`
}

// LinkedAccountSpec describes an active linked account belonging to a profile
// for smooth cursor evolution when accounts are linked or unlinked.
type LinkedAccountSpec struct {
	LinkedAccountID int64
	Provider        string
}

// CompositeCursor aggregates native sync states for all linked accounts in a
// single AccountProfileID (supports both v1 mail-only and v2 full-workspace cursors).
type CompositeCursor struct {
	Version          int                          `json:"v"`
	AccountProfileID int64                        `json:"profile_id"`
	Accounts         map[int64]AccountCursorState `json:"accounts,omitempty"`
	IssuedAt         int64                        `json:"iat,omitempty"`

	// v2 multi-collection fields (omitted on v1 cursors for byte-level compatibility).
	Epoch  int64                       `json:"epoch,omitempty"`
	Mail   map[int64]MailAccountCursor `json:"mail,omitempty"`
	Collab int64                       `json:"collab,omitempty"`
	WS     int64                       `json:"ws,omitempty"`
	Dir    int64                       `json:"dir,omitempty"`
	TS     int64                       `json:"ts,omitempty"`
}

// NewCompositeCursorV2 constructs an empty v2 multi-collection CompositeCursor for profileID.
func NewCompositeCursorV2(profileID int64, epoch int64, now time.Time) CompositeCursor {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	return CompositeCursor{
		Version:          CursorVersionV2,
		AccountProfileID: profileID,
		Epoch:            epoch,
		Mail:             make(map[int64]MailAccountCursor),
		TS:               now.UTC().Unix(),
	}
}

// NewCompositeCursor constructs an empty v1 CompositeCursor for profileID.
func NewCompositeCursor(profileID int64, now time.Time) CompositeCursor {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	return CompositeCursor{
		Version:          CursorVersionV1,
		AccountProfileID: profileID,
		Accounts:         make(map[int64]AccountCursorState),
		IssuedAt:         now.UTC().Unix(),
	}
}

// Clone returns a deep copy of the CompositeCursor.
func (c CompositeCursor) Clone() CompositeCursor {
	out := CompositeCursor{
		Version:          c.Version,
		AccountProfileID: c.AccountProfileID,
		Accounts:         make(map[int64]AccountCursorState, len(c.Accounts)),
		IssuedAt:         c.IssuedAt,
		Epoch:            c.Epoch,
		Collab:           c.Collab,
		WS:               c.WS,
		Dir:              c.Dir,
		TS:               c.TS,
	}
	maps.Copy(out.Accounts, c.Accounts)
	if len(c.Mail) > 0 {
		out.Mail = make(map[int64]MailAccountCursor, len(c.Mail))
		for k, v := range c.Mail {
			mc := MailAccountCursor{
				Provider:  v.Provider,
				FolderSet: v.FolderSet,
				ListToken: v.ListToken,
			}
			if len(v.Folders) > 0 {
				mc.Folders = make(map[string]FolderCheckpoint, len(v.Folders))
				maps.Copy(mc.Folders, v.Folders)
			}
			out.Mail[k] = mc
		}
	}
	return out
}

// WithAccountState returns a copy of the cursor with state inserted or updated.
func (c CompositeCursor) WithAccountState(state AccountCursorState) (CompositeCursor, error) {
	if err := ValidateState(state); err != nil {
		return CompositeCursor{}, err
	}
	out := c.Clone()
	if out.Version == 0 {
		out.Version = CursorVersionV1
	}
	if out.Accounts == nil {
		out.Accounts = make(map[int64]AccountCursorState)
	}
	out.Accounts[state.LinkedAccountID] = state
	return out, nil
}

// WithoutAccount returns a copy of the cursor with linkedAccountID removed.
func (c CompositeCursor) WithoutAccount(linkedAccountID int64) CompositeCursor {
	out := c.Clone()
	delete(out.Accounts, linkedAccountID)
	return out
}

// Evolve reconciles the cursor against the profile's current active linked
// accounts. Existing accounts with matching providers preserve their native
// checkpoints; unlinked accounts are pruned; newly added or provider-changed
// accounts are returned in needsInitialSync (sorted ascending) without
// invalidating sibling accounts.
func (c CompositeCursor) Evolve(active []LinkedAccountSpec) (evolved CompositeCursor, needsInitialSync []int64, changed bool) {
	evolved = NewCompositeCursor(c.AccountProfileID, time.Unix(c.IssuedAt, 0).UTC())
	if c.Version != 0 {
		evolved.Version = c.Version
	}

	activeMap := make(map[int64]LinkedAccountSpec, len(active))
	for _, spec := range active {
		if spec.LinkedAccountID <= 0 {
			continue
		}
		activeMap[spec.LinkedAccountID] = spec
		prev, exists := c.Accounts[spec.LinkedAccountID]
		if !exists || prev.Provider != spec.Provider {
			needsInitialSync = append(needsInitialSync, spec.LinkedAccountID)
			if exists && prev.Provider != spec.Provider {
				changed = true
			}
			continue
		}
		evolved.Accounts[spec.LinkedAccountID] = prev
	}

	for id := range c.Accounts {
		if _, stillActive := activeMap[id]; !stillActive {
			changed = true
		}
	}
	if len(needsInitialSync) > 0 {
		slices.Sort(needsInitialSync)
	}
	return evolved, needsInitialSync, changed
}

// ValidateProvider checks whether provider is a supported mail sync provider.
func ValidateProvider(provider string) error {
	switch provider {
	case ProviderLocalDovecot, ProviderGmail, ProviderMSGraph, ProviderGenericIMAPSMTP:
		return nil
	default:
		return fmt.Errorf("%w: unsupported provider %q", ErrInvalidState, provider)
	}
}

// ValidateState verifies that an AccountCursorState contains valid native
// checkpoint fields for its provider.
func ValidateState(state AccountCursorState) error {
	if state.LinkedAccountID <= 0 {
		return fmt.Errorf("%w: linked_account_id must be positive", ErrInvalidState)
	}
	if err := ValidateProvider(state.Provider); err != nil {
		return err
	}
	switch state.Provider {
	case ProviderLocalDovecot:
		if state.UIDValidity == 0 {
			return fmt.Errorf("%w: local_dovecot requires uid_validity > 0", ErrInvalidState)
		}
	case ProviderGmail:
		if strings.TrimSpace(state.HistoryID) == "" {
			return fmt.Errorf("%w: gmail requires non-empty history_id", ErrInvalidState)
		}
	case ProviderMSGraph:
		if strings.TrimSpace(state.DeltaLink) == "" {
			return fmt.Errorf("%w: msgraph requires non-empty delta_link", ErrInvalidState)
		}
	case ProviderGenericIMAPSMTP:
		if state.UIDValidity == 0 {
			return fmt.Errorf("%w: generic_imap_smtp requires uid_validity > 0", ErrInvalidState)
		}
	}
	return nil
}

// Codec encodes and verifies opaque HMAC-SHA256 signed CompositeCursor tokens.
type Codec struct {
	secret []byte
	now    func() time.Time
}

// Option configures a Codec.
type Option func(*Codec)

// WithClock overrides the clock used when stamping IssuedAt during Encode.
func WithClock(now func() time.Time) Option {
	return func(c *Codec) {
		if now != nil {
			c.now = now
		}
	}
}

// NewCodec constructs a CompositeCursor Codec using secret for HMAC-SHA256.
func NewCodec(secret []byte, opts ...Option) (*Codec, error) {
	if len(secret) == 0 {
		return nil, fmt.Errorf("%w: empty secret", ErrInvalidConfig)
	}
	cp := make([]byte, len(secret))
	copy(cp, secret)

	c := &Codec{
		secret: cp,
		now:    time.Now,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}
	return c, nil
}

// Encode validates cur and serializes it into an opaque Base64URL string
// signed with HMAC-SHA256.
func (c *Codec) Encode(cur CompositeCursor) (string, error) {
	if c == nil || len(c.secret) == 0 {
		return "", ErrInvalidConfig
	}
	if cur.AccountProfileID <= 0 {
		return "", fmt.Errorf("%w: account_profile_id must be positive", ErrInvalidCursor)
	}
	if cur.Version == 0 {
		cur.Version = CursorVersionV1
	}
	if cur.Version != CursorVersionV1 && cur.Version != CursorVersionV2 {
		return "", fmt.Errorf("%w: version %d", ErrUnsupportedVersion, cur.Version)
	}
	if cur.Version == CursorVersionV1 {
		if cur.IssuedAt == 0 {
			cur.IssuedAt = c.now().UTC().Unix()
		}
	} else {
		if cur.TS == 0 {
			cur.TS = c.now().UTC().Unix()
		}
	}

	normalized := cur.Clone()
	for id, st := range normalized.Accounts {
		if st.LinkedAccountID == 0 {
			st.LinkedAccountID = id
		}
		if st.LinkedAccountID != id {
			return "", fmt.Errorf("%w: map key %d != linked_account_id %d", ErrInvalidState, id, st.LinkedAccountID)
		}
		if err := ValidateState(st); err != nil {
			return "", err
		}
		normalized.Accounts[id] = st
	}

	payloadBytes, err := json.Marshal(normalized)
	if err != nil {
		return "", fmt.Errorf("sync: marshal cursor: %w", err)
	}
	if len(payloadBytes) > MaxCursorPayloadBytes {
		return "", fmt.Errorf("%w: cursor payload exceeds %d bytes", ErrInvalidCursor, MaxCursorPayloadBytes)
	}
	encodedPayload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	sig := computeHMAC(c.secret, encodedPayload)
	return encodedPayload + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// Decode verifies the HMAC-SHA256 signature and decodes an opaque cursor token.
func (c *Codec) Decode(token string) (CompositeCursor, error) {
	if c == nil || len(c.secret) == 0 {
		return CompositeCursor{}, ErrInvalidConfig
	}
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return CompositeCursor{}, ErrInvalidCursor
	}

	sigBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return CompositeCursor{}, ErrInvalidCursor
	}
	expected := computeHMAC(c.secret, parts[0])
	if !hmac.Equal(sigBytes, expected) {
		return CompositeCursor{}, ErrInvalidSignature
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return CompositeCursor{}, ErrInvalidCursor
	}
	if len(payloadBytes) > MaxCursorPayloadBytes {
		return CompositeCursor{}, fmt.Errorf("%w: cursor payload exceeds %d bytes", ErrInvalidCursor, MaxCursorPayloadBytes)
	}
	var cur CompositeCursor
	if err := json.Unmarshal(payloadBytes, &cur); err != nil {
		return CompositeCursor{}, ErrInvalidCursor
	}
	if cur.Version != CursorVersionV1 && cur.Version != CursorVersionV2 {
		return CompositeCursor{}, fmt.Errorf("%w: version %d", ErrUnsupportedVersion, cur.Version)
	}
	if cur.AccountProfileID <= 0 {
		return CompositeCursor{}, ErrInvalidCursor
	}
	if cur.Accounts == nil {
		cur.Accounts = make(map[int64]AccountCursorState)
	}
	for id, st := range cur.Accounts {
		if st.LinkedAccountID != id {
			return CompositeCursor{}, ErrInvalidCursor
		}
		if err := ValidateState(st); err != nil {
			return CompositeCursor{}, fmt.Errorf("%w: %w", ErrInvalidCursor, err)
		}
	}
	return cur, nil
}

// DecodeForProfile verifies the cursor and enforces that it belongs to
// expectedProfileID.
func (c *Codec) DecodeForProfile(token string, expectedProfileID int64) (CompositeCursor, error) {
	cur, err := c.Decode(token)
	if err != nil {
		return CompositeCursor{}, err
	}
	if expectedProfileID <= 0 || cur.AccountProfileID != expectedProfileID {
		return CompositeCursor{}, ErrProfileMismatch
	}
	return cur, nil
}

func computeHMAC(secret []byte, input string) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(input))
	return mac.Sum(nil)
}
