package gateway

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"
)

const (
	// DefaultEventCoalesceWindow merges rapid per-profile change notifications into a single delta event.
	DefaultEventCoalesceWindow = 300 * time.Millisecond
	// DefaultSSEPingInterval sends SSE comment keepalive pings and WebSocket pings.
	DefaultSSEPingInterval = 25 * time.Second
	// DefaultMaxStreamIdle disconnects idle SSE/WS clients after 24 hours.
	DefaultMaxStreamIdle = 24 * time.Hour
	// MaxStreamsPerDevice limits concurrent event streams per (profile, device).
	MaxStreamsPerDevice = 2
	// MaxStreamsPerProfile limits concurrent event streams per account profile.
	MaxStreamsPerProfile = 10
	// EventWSSubprotocol is the negotiated WebSocket subprotocol for GET /api/client/v1/events/ws.
	EventWSSubprotocol = "urmail.events.v1"

	pgChannelClientEvents = "urmail_client_events"
	pgChannelOAuthRevoked = "urmail_oauth_revoked"
)

// ErrTooManyConnections is returned when a device or profile exceeds concurrent event stream limits.
var ErrTooManyConnections = errors.New("client_events: too many concurrent event connections")

// DeviceScopedEventBroker is an optional extension of ClientEventBroker that enforces
// per-device and per-profile connection limits.
type DeviceScopedEventBroker interface {
	ClientEventBroker
	SubscribeDevice(ctx context.Context, profileID int64, deviceID string) (<-chan ClientEvent, func(), error)
}

type eventSubscriber struct {
	id        uint64
	profileID int64
	deviceID  string
	ch        chan ClientEvent
}

type pendingCoalesce struct {
	collections map[string]struct{}
	timer       *time.Timer
}

// CoalescingClientEventBroker fans out real-time client events in-process with 300ms
// per-profile delta coalescing, per-device/per-profile connection caps, and optional
// PostgreSQL LISTEN urmail_client_events multi-process bridge.
type CoalescingClientEventBroker struct {
	mu             sync.Mutex
	nextSubID      uint64
	subsByProfile  map[int64]map[uint64]*eventSubscriber
	pendingDeltas  map[int64]*pendingCoalesce
	coalesceWindow time.Duration
	maxPerDevice   int
	maxPerProfile  int
	logger         *zap.Logger
}

// CoalescingBrokerOption configures CoalescingClientEventBroker.
type CoalescingBrokerOption func(*CoalescingClientEventBroker)

// WithCoalesceWindow overrides the default 300ms delta coalescing window (useful in tests).
func WithCoalesceWindow(d time.Duration) CoalescingBrokerOption {
	return func(b *CoalescingClientEventBroker) {
		if d > 0 {
			b.coalesceWindow = d
		}
	}
}

// WithBrokerLogger attaches a structured logger to the broker.
func WithBrokerLogger(logger *zap.Logger) CoalescingBrokerOption {
	return func(b *CoalescingClientEventBroker) {
		b.logger = logger
	}
}

// NewCoalescingClientEventBroker constructs a production-ready ClientEventBroker.
func NewCoalescingClientEventBroker(opts ...CoalescingBrokerOption) *CoalescingClientEventBroker {
	b := &CoalescingClientEventBroker{
		subsByProfile:  make(map[int64]map[uint64]*eventSubscriber),
		pendingDeltas:  make(map[int64]*pendingCoalesce),
		coalesceWindow: DefaultEventCoalesceWindow,
		maxPerDevice:   MaxStreamsPerDevice,
		maxPerProfile:  MaxStreamsPerProfile,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(b)
		}
	}
	return b
}

// Subscribe implements ClientEventBroker without device scoping.
func (b *CoalescingClientEventBroker) Subscribe(ctx context.Context, profileID int64) (<-chan ClientEvent, func()) {
	ch, unsub, err := b.SubscribeDevice(ctx, profileID, "")
	if err != nil {
		closed := make(chan ClientEvent)
		close(closed)
		return closed, func() {}
	}
	return ch, unsub
}

// SubscribeDevice registers an SSE/WS subscriber while enforcing per-device (2) and
// per-profile (10) connection caps.
func (b *CoalescingClientEventBroker) SubscribeDevice(ctx context.Context, profileID int64, deviceID string) (<-chan ClientEvent, func(), error) {
	if b == nil || profileID <= 0 {
		return nil, func() {}, errors.New("client_events: invalid subscriber arguments")
	}
	deviceID = strings.TrimSpace(deviceID)

	b.mu.Lock()
	defer b.mu.Unlock()

	profileSubs := b.subsByProfile[profileID]
	if len(profileSubs) >= b.maxPerProfile {
		return nil, func() {}, ErrTooManyConnections
	}
	if deviceID != "" {
		devCount := 0
		for _, sub := range profileSubs {
			if sub.deviceID == deviceID {
				devCount++
			}
		}
		if devCount >= b.maxPerDevice {
			return nil, func() {}, ErrTooManyConnections
		}
	}

	b.nextSubID++
	sub := &eventSubscriber{
		id:        b.nextSubID,
		profileID: profileID,
		deviceID:  deviceID,
		ch:        make(chan ClientEvent, 32),
	}
	if profileSubs == nil {
		profileSubs = make(map[uint64]*eventSubscriber)
		b.subsByProfile[profileID] = profileSubs
	}
	profileSubs[sub.id] = sub

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if m, ok := b.subsByProfile[profileID]; ok {
				if existing, exists := m[sub.id]; exists {
					delete(m, sub.id)
					close(existing.ch)
				}
				if len(m) == 0 {
					delete(b.subsByProfile, profileID)
				}
			}
			b.mu.Unlock()
		})
	}

	if ctx != nil {
		go func() {
			<-ctx.Done()
			unsub()
		}()
	}

	return sub.ch, unsub, nil
}

// PublishDelta schedules a coalesced delta event for profileID covering collection.
// Multiple events for the same profile within coalesceWindow (300ms) collapse into one delta frame.
func (b *CoalescingClientEventBroker) PublishDelta(profileID int64, collection string) {
	if b == nil || profileID <= 0 {
		return
	}
	collection = strings.ToLower(strings.TrimSpace(collection))
	if collection == "" {
		collection = "mail"
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	if len(b.subsByProfile[profileID]) == 0 {
		return
	}
	p, exists := b.pendingDeltas[profileID]
	if !exists {
		p = &pendingCoalesce{
			collections: make(map[string]struct{}),
		}
		b.pendingDeltas[profileID] = p
		p.timer = time.AfterFunc(b.coalesceWindow, func() {
			b.flushDelta(profileID)
		})
	}
	p.collections[collection] = struct{}{}
}

func (b *CoalescingClientEventBroker) flushDelta(profileID int64) {
	b.mu.Lock()
	p, ok := b.pendingDeltas[profileID]
	if !ok {
		b.mu.Unlock()
		return
	}
	delete(b.pendingDeltas, profileID)
	cols := make([]string, 0, len(p.collections))
	for c := range p.collections {
		cols = append(cols, c)
	}
	slices.Sort(cols)
	b.mu.Unlock()

	b.publishImmediate(profileID, ClientEvent{
		Event: "delta",
		Data: map[string]any{
			"collections": cols,
		},
	})
}

// PublishSyncReset notifies subscribers that a collection requires full resynchronization.
func (b *CoalescingClientEventBroker) PublishSyncReset(profileID int64, collection, reason string) {
	b.publishImmediate(profileID, ClientEvent{
		Event: "sync_reset",
		Data: map[string]any{
			"collection": collection,
			"reason":     reason,
		},
	})
}

// PublishSessionRevoked notifies subscribers that credentials or OAuth tokens were revoked.
func (b *CoalescingClientEventBroker) PublishSessionRevoked(profileID int64, reason string) {
	b.publishImmediate(profileID, ClientEvent{
		Event: "session_revoked",
		Data: map[string]any{
			"reason": reason,
		},
	})
}

// PublishNotificationHint emits an unread notification count hint (never carries content).
func (b *CoalescingClientEventBroker) PublishNotificationHint(profileID int64, count int) {
	b.publishImmediate(profileID, ClientEvent{
		Event: "notification_hint",
		Data: map[string]any{
			"count": count,
		},
	})
}

func (b *CoalescingClientEventBroker) publishImmediate(profileID int64, ev ClientEvent) {
	if b == nil || profileID <= 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, sub := range b.subsByProfile[profileID] {
		select {
		case sub.ch <- ev:
		default:
			// Slow consumer: drop non-blocking rather than stalling the broker.
		}
	}
}

// parseClientEventNotifyPayload parses "<tenant_id>:<mailbox_id>:<collection>" from PG NOTIFY.
func parseClientEventNotifyPayload(raw string) (tenantID, mailboxID int64, collection string, ok bool) {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 3 {
		return 0, 0, "", false
	}
	tid, err1 := strconv.ParseInt(parts[0], 10, 64)
	mid, err2 := strconv.ParseInt(parts[1], 10, 64)
	col := strings.ToLower(strings.TrimSpace(parts[2]))
	if err1 != nil || err2 != nil || tid <= 0 || col == "" {
		return 0, 0, "", false
	}
	return tid, mid, col, true
}

// StartPGListener subscribes to PostgreSQL LISTEN urmail_client_events and urmail_oauth_revoked
// until ctx is cancelled, fanning out delta and session_revoked events to connected clients.
func (b *CoalescingClientEventBroker) StartPGListener(ctx context.Context, pool *pgxpool.Pool) {
	if b == nil || pool == nil {
		return
	}
	go func() {
		backoff := time.Second
		for {
			if ctx.Err() != nil {
				return
			}
			err := b.runPGListenLoop(ctx, pool)
			if ctx.Err() != nil {
				return
			}
			if b.logger != nil && err != nil {
				b.logger.Warn("client event PG listener reconnecting", zap.Error(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
				if backoff < 15*time.Second {
					backoff *= 2
				}
			}
		}
	}()
}

func (b *CoalescingClientEventBroker) runPGListenLoop(ctx context.Context, pool *pgxpool.Pool) error {
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, "LISTEN "+pgChannelClientEvents); err != nil {
		return err
	}
	if _, err := conn.Exec(ctx, "LISTEN "+pgChannelOAuthRevoked); err != nil {
		return err
	}

	for {
		notif, err := conn.Conn().WaitForNotification(ctx)
		if err != nil {
			return err
		}
		switch notif.Channel {
		case pgChannelClientEvents:
			tid, mid, col, ok := parseClientEventNotifyPayload(notif.Payload)
			if !ok {
				continue
			}
			if mid == 0 && col == "directory" {
				// Tenant-wide directory version bump: notify all active subscribers.
				b.broadcastAllProfiles("directory")
				continue
			}
			if profileID := lookupProfileForMailbox(ctx, pool, tid, mid); profileID > 0 {
				b.PublishDelta(profileID, col)
			}
		case pgChannelOAuthRevoked:
			// Payload format from oauth/pgstore.go: "mailbox:<id>" or "device:<id>" or "token:<hash>".
			if rest, ok := strings.CutPrefix(strings.TrimSpace(notif.Payload), "mailbox:"); ok {
				if mid, err := strconv.ParseInt(rest, 10, 64); err == nil && mid > 0 {
					if profileID := lookupProfileForMailbox(ctx, pool, 1, mid); profileID > 0 {
						b.PublishSessionRevoked(profileID, "oauth_revoked")
					}
				}
			}
		}
	}
}

func (b *CoalescingClientEventBroker) broadcastAllProfiles(collection string) {
	b.mu.Lock()
	ids := make([]int64, 0, len(b.subsByProfile))
	for pid := range b.subsByProfile {
		ids = append(ids, pid)
	}
	b.mu.Unlock()
	for _, pid := range ids {
		b.PublishDelta(pid, collection)
	}
}

func lookupProfileForMailbox(ctx context.Context, pool *pgxpool.Pool, tenantID, mailboxID int64) int64 {
	if pool == nil || mailboxID <= 0 {
		return 0
	}
	var profileID int64
	err := pool.QueryRow(ctx, `
		SELECT id FROM mailbox.account_profiles
		WHERE tenant_id = $1 AND primary_mailbox_id = $2
		ORDER BY id ASC LIMIT 1
	`, tenantID, mailboxID).Scan(&profileID)
	if err != nil {
		return 0
	}
	return profileID
}
