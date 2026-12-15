package mailops

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/workspace/aitask"
)

// IMAPDialer opens an authenticated IMAP session for the target member mailbox.
type IMAPDialer interface {
	DialMailbox(ctx context.Context, tenantID, mailboxID int64, address string) (mailbox.Client, error)
}

// MasterDialerAdapter adapts mailbox.MasterUserDialer to IMAPDialer.
// It constructs a strictly mailbox-scoped Principal and enforces that the
// dialed address matches the caller-supplied address.
type MasterDialerAdapter struct {
	Dialer mailbox.MasterUserDialer
}

// DialMailbox opens a loopback Dovecot master-user IMAP session for address.
func (a MasterDialerAdapter) DialMailbox(ctx context.Context, tenantID, mailboxID int64, address string) (mailbox.Client, error) {
	if tenantID <= 0 || mailboxID <= 0 || strings.TrimSpace(address) == "" {
		return nil, ErrInvalidParams
	}
	d := a.Dialer
	expected := strings.ToLower(strings.TrimSpace(address))
	if d.AllowedAddressCheck == nil {
		d.AllowedAddressCheck = func(_ context.Context, p principal.Principal, target string) bool {
			return p.TenantID == tenantID && p.MailboxID == mailboxID && strings.EqualFold(strings.TrimSpace(target), expected)
		}
	}
	p := principal.Principal{
		TenantID:  tenantID,
		MailboxID: mailboxID,
		SubType:   principal.SubTypeMailbox,
	}
	return d.DialForPrincipal(ctx, p, expected)
}

// LabelRecord is a custom mailbox label row from PG.
type LabelRecord struct {
	ID       int64
	Name     string
	ColorIdx int32
	Sort     int32
}

// RecipientEntry is one recipient recorded after a successful outbound send.
type RecipientEntry struct {
	Email       string
	DisplayName string
}

// MailStore abstracts PostgreSQL queries used by core:mail@1.
type MailStore interface {
	ListLabels(ctx context.Context, tenantID, mailboxID int64) ([]LabelRecord, error)
	// CheckKnownRecipients returns a map of lower(address) -> source
	// ("recent" | "contact" | "directory") for every address known to the mailbox.
	CheckKnownRecipients(ctx context.Context, tenantID, mailboxID int64, addresses []string) (map[string]string, error)
	RecordRecentRecipients(ctx context.Context, tenantID, mailboxID int64, recipients []RecipientEntry) error
}

// SendRateLimiter bounds outbound messages.send calls per mailbox.
type SendRateLimiter interface {
	Allow(ctx context.Context, tenantID, mailboxID int64) (allowed bool, retryAfter time.Duration)
}

// FixedWindowSendLimiter is an in-memory per-mailbox fixed-window rate limiter.
type FixedWindowSendLimiter struct {
	mu         sync.Mutex
	max        int
	window     time.Duration
	now        func() time.Time
	buckets    map[string]*sendBucket
	lastPruned time.Time
}

type sendBucket struct {
	count   int
	resetAt time.Time
}

// NewFixedWindowSendLimiter creates a per-mailbox fixed-window send rate limiter.
func NewFixedWindowSendLimiter(maxRequests int, window time.Duration) *FixedWindowSendLimiter {
	if maxRequests <= 0 {
		maxRequests = DefaultSendRatePerHour
	}
	if window <= 0 {
		window = time.Hour
	}
	return &FixedWindowSendLimiter{
		max:     maxRequests,
		window:  window,
		now:     time.Now,
		buckets: make(map[string]*sendBucket),
	}
}

// WithClock overrides the clock for deterministic tests.
func (l *FixedWindowSendLimiter) WithClock(now func() time.Time) *FixedWindowSendLimiter {
	if now != nil {
		l.now = now
	}
	return l
}

// Allow checks and consumes one send slot for (tenantID, mailboxID).
func (l *FixedWindowSendLimiter) Allow(_ context.Context, tenantID, mailboxID int64) (bool, time.Duration) {
	if l == nil {
		return true, 0
	}
	now := l.now().UTC()
	key := fmt.Sprintf("%d:%d", tenantID, mailboxID)

	l.mu.Lock()
	defer l.mu.Unlock()

	if l.lastPruned.IsZero() || !now.Before(l.lastPruned.Add(l.window)) {
		for k, b := range l.buckets {
			if !now.Before(b.resetAt) {
				delete(l.buckets, k)
			}
		}
		l.lastPruned = now
	}

	b, ok := l.buckets[key]
	if !ok || !now.Before(b.resetAt) {
		l.buckets[key] = &sendBucket{
			count:   1,
			resetAt: now.Add(l.window),
		}
		return true, 0
	}
	if b.count >= l.max {
		return false, b.resetAt.Sub(now)
	}
	b.count++
	return true, 0
}

// AITaskPurger purges AI summaries/tombstones on confirmed permanent deletion.
type AITaskPurger interface {
	PurgeMessage(ctx context.Context, tenantID, mailboxID int64, folder string, uid, uidValidity uint32) error
}

// AITaskServicePurger adapts *aitask.Service to AITaskPurger.
type AITaskServicePurger struct {
	Service *aitask.Service
}

// PurgeMessage records permanent message deletion in workspace AI task results.
func (p AITaskServicePurger) PurgeMessage(ctx context.Context, tenantID, mailboxID int64, folder string, uid, uidValidity uint32) error {
	if p.Service == nil {
		return nil
	}
	return p.Service.PurgeMessage(
		ctx,
		aitask.Owner{TenantID: tenantID, MailboxID: mailboxID},
		aitask.NativeMessage(folder, uid, uidValidity),
	)
}

// MaySendFunc checks outbound send authorization / suspension policy for a mailbox.
type MaySendFunc func(ctx context.Context, tenantID, mailboxID int64) (bool, error)

// PGStore implements MailStore against PostgreSQL using transaction-scoped RLS settings.
type PGStore struct {
	pool *pgxpool.Pool
}

// NewPGStore constructs a PGStore backed by pool.
func NewPGStore(pool *pgxpool.Pool) *PGStore {
	if pool == nil {
		return nil
	}
	return &PGStore{pool: pool}
}

func (s *PGStore) mailboxTx(ctx context.Context, tenantID, mailboxID int64, fn func(tx pgx.Tx) error) error {
	if s == nil || s.pool == nil {
		return ErrUnavailable
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true), set_config('urmail.mailbox_id', $2, true)`,
		strconv.FormatInt(tenantID, 10), strconv.FormatInt(mailboxID, 10)); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ListLabels returns the mailbox's custom labels sorted by sort ASC, id ASC.
func (s *PGStore) ListLabels(ctx context.Context, tenantID, mailboxID int64) ([]LabelRecord, error) {
	var out []LabelRecord
	err := s.mailboxTx(ctx, tenantID, mailboxID, func(tx pgx.Tx) error {
		rows, qErr := tx.Query(ctx, `
			SELECT id, name, color_idx, sort
			FROM labels
			WHERE tenant_id = $1 AND mailbox_id = $2
			ORDER BY sort ASC, id ASC
		`, tenantID, mailboxID)
		if qErr != nil {
			return qErr
		}
		defer rows.Close()
		for rows.Next() {
			var r LabelRecord
			if scanErr := rows.Scan(&r.ID, &r.Name, &r.ColorIdx, &r.Sort); scanErr != nil {
				return scanErr
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	return out, err
}

// CheckKnownRecipients checks all addresses in a single PostgreSQL query across
// mailbox_recent_recipients, mailbox_contacts, and active public.mailboxes.
func (s *PGStore) CheckKnownRecipients(ctx context.Context, tenantID, mailboxID int64, addresses []string) (map[string]string, error) {
	result := make(map[string]string, len(addresses))
	if len(addresses) == 0 {
		return result, nil
	}
	err := s.mailboxTx(ctx, tenantID, mailboxID, func(tx pgx.Tx) error {
		rows, qErr := tx.Query(ctx, `
			SELECT a.addr,
			       CASE
			         WHEN EXISTS (
			           SELECT 1 FROM mailbox_recent_recipients r
			           WHERE r.tenant_id = $1 AND r.mailbox_id = $2 AND lower(r.email) = a.addr
			         ) THEN 'recent'
			         WHEN EXISTS (
			           SELECT 1
			           FROM mailbox_contacts c,
			                LATERAL jsonb_array_elements(COALESCE(NULLIF(c.emails, 'null'::jsonb), '[]'::jsonb)) elem
			           WHERE c.tenant_id = $1 AND c.mailbox_id = $2 AND c.deleted_at IS NULL
			             AND (
			               lower(btrim(COALESCE(elem->>'address', ''))) = a.addr
			               OR (jsonb_typeof(elem) = 'string' AND lower(btrim(elem #>> '{}')) = a.addr)
			             )
			         ) THEN 'contact'
			         WHEN EXISTS (
			           SELECT 1 FROM public.mailboxes m
			           WHERE m.tenant_id = $1 AND m.status = 'active' AND lower(m.address) = a.addr
			         ) THEN 'directory'
			         ELSE ''
			       END AS source
			FROM unnest($3::text[]) AS a(addr)
		`, tenantID, mailboxID, addresses)
		if qErr != nil {
			return qErr
		}
		defer rows.Close()
		for rows.Next() {
			var addr, src string
			if scanErr := rows.Scan(&addr, &src); scanErr != nil {
				return scanErr
			}
			if src != "" {
				result[addr] = src
			}
		}
		return rows.Err()
	})
	return result, err
}

// RecordRecentRecipients upserts outbound recipients into mailbox_recent_recipients.
func (s *PGStore) RecordRecentRecipients(ctx context.Context, tenantID, mailboxID int64, recipients []RecipientEntry) error {
	if len(recipients) == 0 {
		return nil
	}
	return s.mailboxTx(ctx, tenantID, mailboxID, func(tx pgx.Tx) error {
		for _, rec := range recipients {
			addr := strings.ToLower(strings.TrimSpace(rec.Email))
			if len(addr) < 3 || len(addr) > 254 {
				continue
			}
			name := strings.TrimSpace(rec.DisplayName)
			if _, err := tx.Exec(ctx, `
				INSERT INTO mailbox_recent_recipients(tenant_id, mailbox_id, email, display_name, use_count, last_used_at)
				VALUES ($1, $2, lower(btrim($3::text)), $4, 1, now())
				ON CONFLICT (tenant_id, mailbox_id, lower(email))
				DO UPDATE SET
				  display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE mailbox_recent_recipients.display_name END,
				  use_count = mailbox_recent_recipients.use_count + 1,
				  last_used_at = now()
			`, tenantID, mailboxID, addr, name); err != nil {
				return err
			}
		}
		return nil
	})
}
