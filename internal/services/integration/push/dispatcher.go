package push

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"
)

const (
	// DefaultPushDebounceWindow coalesces rapid pushes to the same device within 3 seconds.
	DefaultPushDebounceWindow = 3 * time.Second
	// MaxConsecutivePushFailures auto-disables a device's push_mode to 'off' after 20 failures.
	MaxConsecutivePushFailures = 20

	// PushModeOff disables outbound push notifications for a device or instance.
	PushModeOff = "off"
	// PushModeWake sends only zero-content wake signals.
	PushModeWake = "wake"
	// PushModeE2EE sends RFC 9180 HPKE encrypted notification previews.
	PushModeE2EE = "e2ee"
)

// Outbox event types handled by OutboxPushDispatcher.
const (
	EventClientMailChanged            = "client.mail_changed"
	EventCalendarReminderDue          = "calendar.reminder_due"
	EventWorkspaceNotificationCreated = "workspace.notification.created"
	EventAuthPushMFARequested         = "auth.push_mfa.requested"
)

// Generic alert fallback i18n keys (also referenced by i18ncheck).
const (
	I18nPushGenericMail      = "push.generic.mail"
	I18nPushGenericCalendar  = "push.generic.calendar"
	I18nPushGenericTask      = "push.generic.task"
	I18nPushGenericWorkspace = "push.generic.workspace"
)

// Event describes a normalized push trigger produced from an integration.outbox_events row.
type Event struct {
	TenantID         int64
	AccountProfileID int64
	MailboxID        int64
	Kind             string // mail | calendar_reminder | task | note_comment | admin_mfa
	Collection       string
	ResourceID       string
	Title            string // ONLY used inside HPKE E2EE plaintext; NEVER logged
	Body             string // ONLY used inside HPKE E2EE plaintext; NEVER logged
	Badge            int
	TS               int64
}

// RegisteredPushDevice describes a push-eligible row from identity.client_devices.
type RegisteredPushDevice struct {
	RowID            int64
	TenantID         int64
	AccountProfileID int64
	DeviceID         string
	Platform         string
	PushProvider     string
	PushMode         string // wake | e2ee
	RelayGrant       string // decrypted from relay_grant_encrypted; NEVER logged
	PushToken        string // decrypted from push_token_encrypted; NEVER logged
	DeviceHPKEPK     []byte // 32-byte X25519 public key (required for e2ee)
	EndpointURL      string
	Locale           string
	FailureCount     int
}

// RelaySettings holds instance-level push relay configuration from public.settings (0302).
type RelaySettings struct {
	RelayEnabled bool
	RelayURL     string
	ContentMode  string // off | wake | e2ee (default wake)
	InstanceID   string
	SigningKey   ed25519.PrivateKey
}

// RelayPushRequest is the wire JSON body sent to POST <relay_url>/v1/push (§3.2).
type RelayPushRequest struct {
	Grant            string       `json:"grant"`
	Mode             string       `json:"mode"`
	Priority         string       `json:"priority"`
	CollapseID       string       `json:"collapse_id"`
	TTL              int          `json:"ttl"`
	Category         string       `json:"category"`
	Ciphertext       string       `json:"ciphertext,omitempty"`
	Wake             *WakePayload `json:"wake,omitempty"`
	AlertFallbackKey string       `json:"alert_fallback_key"`
}

// DeliveryRecord captures non-PII status metadata for integration.push_deliveries (0301).
type DeliveryRecord struct {
	TenantID      int64
	DeviceRef     int64
	Kind          string
	Status        string // sent | failed | disabled
	Attempts      int
	LastErrorCode string
	SentAt        *time.Time
}

// DeviceStore abstracts DB lookups and status updates for OutboxPushDispatcher.
type DeviceStore interface {
	ListPushableDevices(ctx context.Context, tenantID, profileID int64) ([]RegisteredPushDevice, error)
	RecordDelivery(ctx context.Context, rec DeliveryRecord) error
	RecordFailure(ctx context.Context, tenantID, deviceRowID int64) (failureCount int, newPushMode string, err error)
	RecordSuccess(ctx context.Context, tenantID, deviceRowID int64) error
}

// RelayV1Sender sends RFC 9421 signed push requests to POST <relay_url>/v1/push.
type RelayV1Sender interface {
	SendRelayPush(ctx context.Context, settings RelaySettings, req RelayPushRequest) error
}

// HTTPRelayV1Sender implements RelayV1Sender over net/http with RFC 9421 Ed25519 signing.
type HTTPRelayV1Sender struct {
	Client *http.Client
	Now    func() time.Time
}

// SendRelayPush validates RelayEnabled, marshals the payload, signs with RFC 9421 Ed25519,
// and POSTs to <RelayURL>/v1/push.
func (s *HTTPRelayV1Sender) SendRelayPush(ctx context.Context, settings RelaySettings, payload RelayPushRequest) error {
	if !settings.RelayEnabled {
		return ErrRelayDisabled
	}
	baseURL := strings.TrimRight(strings.TrimSpace(settings.RelayURL), "/")
	if err := validateHTTPURL(baseURL); err != nil {
		return fmt.Errorf("%w: invalid relay_url: %w", ErrInvalidConfig, err)
	}
	if strings.TrimSpace(payload.Grant) == "" {
		return fmt.Errorf("%w: relay grant is required", ErrInvalidTarget)
	}
	if payload.Mode == PushModeWake {
		if payload.Wake == nil {
			return fmt.Errorf("%w: wake payload is required in wake mode", ErrInvalidPayload)
		}
		if err := ValidateWakePayload(*payload.Wake); err != nil {
			return err
		}
		payload.Ciphertext = ""
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	endpoint := baseURL + "/v1/push"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%w: %w", ErrDeliveryFailed, err)
	}
	req.Header.Set("Content-Type", "application/json")

	nowFn := s.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	if err := SignRelayRequest(req, body, settings.InstanceID, settings.SigningKey, nowFn()); err != nil {
		return err
	}

	client := s.Client
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	return doWakeHTTP(client, req)
}

// HMSCategoryForKind maps a push kind to its HarmonyOS HMS Push Kit category (§3.4).
func HMSCategoryForKind(kind string) string {
	switch kind {
	case "mail":
		return "MAIL"
	case "admin_mfa":
		return "ACCOUNT"
	case "calendar_reminder", "task", "note_comment":
		return "WORK"
	default:
		return "WORK"
	}
}

// AlertFallbackKeyForKind maps a push kind to its generic localized fallback i18n key (§3.4).
func AlertFallbackKeyForKind(kind string) string {
	switch kind {
	case "mail":
		return I18nPushGenericMail
	case "calendar_reminder":
		return I18nPushGenericCalendar
	case "task":
		return I18nPushGenericTask
	default:
		return I18nPushGenericWorkspace
	}
}

// PriorityForKind maps a push kind to relay priority ("high" or "normal").
func PriorityForKind(kind string) string {
	switch kind {
	case "mail", "calendar_reminder", "admin_mfa":
		return "high"
	default:
		return "normal"
	}
}

// EffectivePushMode resolves the effective mode from instance policy and device preference.
// An administrator CANNOT force e2ee on a device: e2ee is only used when BOTH instance
// policy allows e2ee AND the device opted into e2ee with a valid 32-byte X25519 public key.
func EffectivePushMode(instanceMode, deviceMode string, deviceHPKEPK []byte) string {
	inst := strings.ToLower(strings.TrimSpace(instanceMode))
	dev := strings.ToLower(strings.TrimSpace(deviceMode))
	if inst == PushModeOff || dev == PushModeOff || dev == "" {
		return PushModeOff
	}
	if inst == "" {
		inst = PushModeWake
	}
	if inst == PushModeE2EE && dev == PushModeE2EE && len(deviceHPKEPK) == X25519KeyBytes {
		return PushModeE2EE
	}
	return PushModeWake
}

// OutboxPushDispatcher processes outbox events (client.mail_changed, calendar.reminder_due,
// workspace.notification.created, auth.push_mfa.requested) and dispatches pushes with
// 3-second per-device debouncing, 20-failure auto-disable, and zero-PII logging.
type OutboxPushDispatcher struct {
	Settings func(ctx context.Context) (RelaySettings, error)
	Store    DeviceStore
	Sender   RelayV1Sender
	Debounce time.Duration
	Now      func() time.Time
	Logger   *zap.Logger

	mu       sync.Mutex
	lastSent map[string]time.Time
}

// HandleOutboxEvent parses an integration.outbox_events payload and dispatches push
// notifications when appropriate. Flag-only mail updates are ignored (SSE/WS only).
func (d *OutboxPushDispatcher) HandleOutboxEvent(ctx context.Context, eventType string, rawPayload []byte) error {
	ev, shouldPush, err := ParseOutboxPushEvent(eventType, rawPayload)
	if err != nil || !shouldPush {
		return err
	}
	return d.Dispatch(ctx, ev)
}

// ParseOutboxPushEvent maps supported integration.outbox_events types to an Event.
func ParseOutboxPushEvent(eventType string, rawPayload []byte) (Event, bool, error) {
	var m map[string]any
	if err := json.Unmarshal(rawPayload, &m); err != nil {
		return Event{}, false, err
	}
	int64Field := func(key string) int64 {
		if v, ok := m[key].(float64); ok {
			return int64(v)
		}
		return 0
	}
	strField := func(key string) string {
		if v, ok := m[key].(string); ok {
			return v
		}
		return ""
	}

	ev := Event{
		TenantID:         int64Field("tenant_id"),
		AccountProfileID: int64Field("account_profile_id"),
		MailboxID:        int64Field("mailbox_id"),
		ResourceID:       strField("resource_id"),
		Title:            strField("title"),
		Body:             strField("body"),
		TS:               time.Now().UTC().Unix(),
	}
	if ev.TenantID <= 0 {
		ev.TenantID = 1
	}

	switch eventType {
	case EventClientMailChanged:
		// Per §3.3: only MessageNew triggers mobile push; flag-only changes use SSE/WS only.
		if !strings.EqualFold(strField("event"), "MessageNew") {
			return Event{}, false, nil
		}
		ev.Kind = "mail"
		ev.Collection = "mail"
		return ev, ev.AccountProfileID > 0, nil
	case EventCalendarReminderDue:
		ev.Kind = "calendar_reminder"
		ev.Collection = "calendar"
		return ev, ev.AccountProfileID > 0, nil
	case EventWorkspaceNotificationCreated:
		kind := strField("kind")
		if kind == "" {
			kind = "task"
		}
		ev.Kind = kind
		ev.Collection = strField("collection")
		if ev.Collection == "" {
			ev.Collection = "notifications"
		}
		return ev, ev.AccountProfileID > 0, nil
	case EventAuthPushMFARequested:
		ev.Kind = "admin_mfa"
		ev.Collection = "auth"
		return ev, ev.AccountProfileID > 0, nil
	default:
		return Event{}, false, nil
	}
}

// Dispatch fans out an Event to all push-eligible devices for ev.AccountProfileID.
func (d *OutboxPushDispatcher) Dispatch(ctx context.Context, ev Event) error {
	if d == nil || d.Settings == nil || d.Store == nil || d.Sender == nil {
		return ErrInvalidConfig
	}
	settings, err := d.Settings(ctx)
	if err != nil {
		return err
	}
	if !settings.RelayEnabled {
		return ErrRelayDisabled
	}
	if settings.ContentMode == PushModeOff {
		return nil
	}

	devices, err := d.Store.ListPushableDevices(ctx, ev.TenantID, ev.AccountProfileID)
	if err != nil {
		return err
	}
	nowFn := d.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().UTC()
	ts := ev.TS
	if ts <= 0 {
		ts = now.Unix()
	}

	var firstErr error
	for _, dev := range devices {
		if dev.PushProvider != ProviderRelay && dev.PushProvider != ProviderHMSPushKit && dev.PushProvider != ProviderAPNs {
			continue
		}
		mode := EffectivePushMode(settings.ContentMode, dev.PushMode, dev.DeviceHPKEPK)
		if mode == PushModeOff {
			continue
		}
		if d.isDebounced(dev.DeviceID, ev.Kind, now) {
			continue
		}

		req := RelayPushRequest{
			Grant:            dev.RelayGrant,
			Mode:             mode,
			Priority:         PriorityForKind(ev.Kind),
			CollapseID:       fmt.Sprintf("p%d-%s", ev.AccountProfileID, ev.Kind),
			TTL:              300,
			Category:         HMSCategoryForKind(ev.Kind),
			AlertFallbackKey: AlertFallbackKeyForKind(ev.Kind),
		}
		if mode == PushModeE2EE {
			pt, mErr := MarshalE2EEPayload(E2EEPayload{
				V:          1,
				Kind:       ev.Kind,
				ProfileID:  ev.AccountProfileID,
				Collection: ev.Collection,
				ID:         ev.ResourceID,
				Title:      ev.Title,
				Body:       ev.Body,
				Badge:      ev.Badge,
				TS:         ts,
			})
			if mErr != nil {
				if firstErr == nil {
					firstErr = mErr
				}
				continue
			}
			ct, sErr := SealE2EE(dev.DeviceHPKEPK, settings.InstanceID, dev.DeviceID, pt)
			if sErr != nil {
				if firstErr == nil {
					firstErr = sErr
				}
				continue
			}
			req.Ciphertext = ct
		} else {
			req.Wake = &WakePayload{
				Type:             WakeEventType,
				AccountProfileID: ev.AccountProfileID,
				TS:               ts,
			}
		}

		sendErr := d.Sender.SendRelayPush(ctx, settings, req)
		if sendErr != nil {
			failCount, newMode, _ := d.Store.RecordFailure(ctx, ev.TenantID, dev.RowID)
			status := "failed"
			if newMode == PushModeOff || failCount >= MaxConsecutivePushFailures {
				status = "disabled"
			}
			errCode := classifyPushErrorCode(sendErr)
			_ = d.Store.RecordDelivery(ctx, DeliveryRecord{
				TenantID:      ev.TenantID,
				DeviceRef:     dev.RowID,
				Kind:          ev.Kind,
				Status:        status,
				Attempts:      1,
				LastErrorCode: errCode,
			})
			if d.Logger != nil {
				// Zero-PII logging: NEVER log grant, token, ciphertext, title, body, or email address.
				d.Logger.Warn("push delivery failed",
					zap.Int64("tenant_id", ev.TenantID),
					zap.String("device_hash", pushDeviceHash(dev.DeviceID)),
					zap.String("kind", ev.Kind),
					zap.String("mode", mode),
					zap.String("status", status),
					zap.String("error_code", errCode),
				)
			}
			if firstErr == nil {
				firstErr = sendErr
			}
			continue
		}

		sentAt := now
		_ = d.Store.RecordSuccess(ctx, ev.TenantID, dev.RowID)
		_ = d.Store.RecordDelivery(ctx, DeliveryRecord{
			TenantID:  ev.TenantID,
			DeviceRef: dev.RowID,
			Kind:      ev.Kind,
			Status:    "sent",
			Attempts:  1,
			SentAt:    &sentAt,
		})
		if d.Logger != nil {
			d.Logger.Info("push delivered",
				zap.Int64("tenant_id", ev.TenantID),
				zap.String("device_hash", pushDeviceHash(dev.DeviceID)),
				zap.String("kind", ev.Kind),
				zap.String("mode", mode),
				zap.String("category", req.Category),
			)
		}
	}
	return firstErr
}

func (d *OutboxPushDispatcher) isDebounced(deviceID, kind string, now time.Time) bool {
	win := d.Debounce
	if win <= 0 {
		win = DefaultPushDebounceWindow
	}
	key := deviceID + ":" + kind
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.lastSent == nil {
		d.lastSent = make(map[string]time.Time)
	}
	if prev, ok := d.lastSent[key]; ok && now.Sub(prev) < win {
		return true
	}
	d.lastSent[key] = now
	return false
}

func pushDeviceHash(deviceID string) string {
	sum := sha256.Sum256([]byte(deviceID))
	return hex.EncodeToString(sum[:4])
}

func classifyPushErrorCode(err error) string {
	switch {
	case errors.Is(err, ErrRelayDisabled):
		return "RELAY_DISABLED"
	case errors.Is(err, ErrInvalidTarget):
		return "INVALID_TARGET"
	case errors.Is(err, ErrPlaintextTooLarge):
		return "PLAINTEXT_TOO_LARGE"
	case errors.Is(err, ErrInvalidHPKEKey):
		return "INVALID_HPKE_KEY"
	default:
		return "DELIVERY_FAILED"
	}
}
