// Package mailboxschedule runs durable, fenced native-mailbox delivery tasks.
package mailboxschedule

import (
	"context"
	"encoding/hex"
	"errors"
	"math"
	"net/mail"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/timeutil"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/db/isolation"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/store"
)

// SecretBox decrypts the credential sealed at schedule creation.
type SecretBox interface{ DecryptString(string) (string, error) }

// Store uses claim-token CAS for every transition after claiming.
type Store interface {
	SentCopyStore
	PlatformAcceptMailboxScheduledSend(context.Context, store.PlatformAcceptMailboxScheduledSendParams) (store.MailboxScheduledSends, error)
	PlatformAuthorizeScheduledCopy(context.Context, store.PlatformAuthorizeScheduledCopyParams) (int64, error)
	PlatformClaimScheduledSentCopy(context.Context) (store.MailboxScheduledSends, error)

	PlatformHoldUnauthorizedScheduledCopies(context.Context) (int64, error)
	PlatformHoldExpiredScheduledCopies(context.Context) (int64, error)
	PlatformRecoverStaleMailboxScheduledSends(context.Context) (int64, error)
	PlatformClaimMailboxScheduledSend(context.Context) (store.MailboxScheduledSends, error)
	PlatformGetMailboxScheduledSendAddress(context.Context, store.PlatformGetMailboxScheduledSendAddressParams) (string, error)
	PlatformBeginMailboxScheduledSendSubmission(context.Context, store.PlatformBeginMailboxScheduledSendSubmissionParams) (store.MailboxScheduledSends, error)
	PlatformFinishMailboxScheduledSend(context.Context, store.PlatformFinishMailboxScheduledSendParams) (store.MailboxScheduledSends, error)
	PlatformRequeueMailboxScheduledSend(context.Context, store.PlatformRequeueMailboxScheduledSendParams) (store.MailboxScheduledSends, error)
	PlatformDrainScheduledAudit(context.Context) (int64, error)
}

// Options configures the process-local poller; durable state lives in PG.
type Options struct {
	Web       *WebTransport
	Pool      *db.Pool
	Store     Store
	Secrets   SecretBox
	Vault     mailbox.ScheduleSealer
	Dialer    mailbox.Dialer
	Submitter mailbox.Submitter
	MaySend   func(context.Context, int64, int64) (bool, error)
	// BeforeSend checks the live compose policy exactly once before freezing.
	BeforeSend       func(context.Context, mailbox.Session, *mailbox.Outgoing) (allowed, temporary bool)
	DelegatedAllowed func(context.Context, *db.Pool, string, int64, int64) (bool, error)
	Interval         time.Duration
	TaskTimeout      time.Duration
	Logger           *zap.Logger
	Now              func() time.Time
}

// Worker claims and submits due schedules without replaying ambiguous deliveries.
type Worker struct{ opts Options }

// NewWorker builds a poller using the configured platform store.
func NewWorker(opts Options) *Worker {
	if opts.Logger == nil {
		opts.Logger = zap.NewNop()
	}
	if opts.Interval <= 0 {
		opts.Interval = DefaultInterval
	}
	if opts.TaskTimeout <= 0 {
		opts.TaskTimeout = 90 * time.Second
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Store == nil && opts.Pool != nil {
		opts.Store = db.Queries(opts.Pool)
	}
	return &Worker{opts: opts}
}

func (w *Worker) enabled() bool {
	return w != nil && w.opts.Store != nil && w.opts.Secrets != nil && w.opts.Dialer != nil && w.opts.Submitter != nil
}

// drainAudit runs independently of submission and IMAP work. The database
// retains every unpublished receipt until the audit insert commits.
func (w *Worker) drainAudit(ctx context.Context) {
	ticker := time.NewTicker(w.opts.Interval)
	defer ticker.Stop()
	ctx = isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
	for ctx.Err() == nil {
		batch, cancel := context.WithTimeout(ctx, 5*time.Second)
		n, err := w.opts.Store.PlatformDrainScheduledAudit(batch)
		cancel()
		if err != nil && ctx.Err() == nil {
			w.opts.Logger.Warn("publish scheduled audit receipts", zap.Error(err))
		} else if n == 100 {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Run polls until the caller cancels its context.
func (w *Worker) Run(ctx context.Context) {
	if !w.enabled() {
		return
	}
	ticker := time.NewTicker(w.opts.Interval)
	defer ticker.Stop()
	auditDone := make(chan struct{})
	go func() {
		defer close(auditDone)
		w.drainAudit(ctx)
	}()
	defer func() { <-auditDone }()
	var nextCleanup time.Time
	for {
		if reaper, ok := w.opts.Store.(interface{ PlatformReapDeliveryUploads(context.Context) error }); ok && !time.Now().Before(nextCleanup) {
			nextCleanup = time.Now().Add(5 * time.Minute)
			if err := reaper.PlatformReapDeliveryUploads(isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})); err != nil && ctx.Err() == nil {
				w.opts.Logger.Warn("reap expired delivery uploads", zap.Error(err))
			}
		}
		for {
			worked, err := w.Step(ctx)
			if err != nil && !errors.Is(err, context.Canceled) {
				w.opts.Logger.Warn("scheduled send worker step", zap.Error(err))
			}
			if !worked || ctx.Err() != nil {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Step never retries a submission whose acceptance is unknown. Recovery of a
// crashed submitting worker produces uncertain, not pending.
func (w *Worker) Step(ctx context.Context) (bool, error) {
	if !w.enabled() {
		return false, nil
	}
	// This worker only runs platform-issued durable tasks (recovery, authority
	// re-check, claim and submit). It owns that scope; the caller never has to
	// provide one, and user-facing handlers still never reach these queries.
	ctx = isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
	if box, ok := w.opts.Secrets.(mailboxsend.SecretBox); ok && w.opts.Pool != nil {
		if err := SealLegacyCopies(ctx, w.opts.Pool, box); err != nil {
			return false, err
		}
		worked, err := (mailboxsend.Service{Pool: w.opts.Pool, Secrets: box, Dialer: w.opts.Dialer}).StepCopy(ctx)
		if worked || err != nil {
			return worked, err
		}
	}
	if _, err := w.opts.Store.PlatformHoldUnauthorizedScheduledCopies(ctx); err != nil {
		return false, err
	}
	if _, err := w.opts.Store.PlatformHoldExpiredScheduledCopies(ctx); err != nil {
		return false, err
	}
	if _, err := w.opts.Store.PlatformRecoverStaleMailboxScheduledSends(ctx); err != nil {
		return false, err
	}
	copyRow, copyErr := w.opts.Store.PlatformClaimScheduledSentCopy(ctx)
	if copyErr == nil {
		taskCtx, cancel := context.WithTimeout(ctx, w.opts.TaskTimeout)
		defer cancel()
		credential, err := openCredential(w.opts.Secrets, copyRow.SmtpSecret)
		if err != nil {
			return true, deferSentCopy(taskCtx, w.opts.Store, copyRow, err)
		}
		address, err := w.opts.Store.PlatformGetMailboxScheduledSendAddress(taskCtx, store.PlatformGetMailboxScheduledSendAddressParams{TenantID: copyRow.TenantID, MailboxID: copyRow.MailboxID})
		if err != nil {
			return true, deferSentCopy(taskCtx, w.opts.Store, copyRow, err)
		}
		client, err := w.dial(taskCtx, copyRow, address, credential)
		if err != nil {
			return true, deferSentCopy(taskCtx, w.opts.Store, copyRow, err)
		}
		defer func() { _ = client.Close() }()
		return true, RepairSentCopyWithAuthority(taskCtx, w.opts.Store, copyRow, client, w.opts.Secrets, w.copyAuthority(copyRow))
	}
	if !errors.Is(copyErr, pgx.ErrNoRows) {
		return false, copyErr
	}
	row, err := w.opts.Store.PlatformClaimMailboxScheduledSend(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	taskCtx, cancel := context.WithTimeout(ctx, w.opts.TaskTimeout)
	defer cancel()
	return true, w.fire(taskCtx, row)
}

func (w *Worker) fire(ctx context.Context, row store.MailboxScheduledSends) error {
	if row.DraftUid < 1 || row.DraftUid > math.MaxUint32 {
		return w.finish(ctx, row, "preparing", "failed", "DRAFT_CHANGED")
	}
	uid := uint32(row.DraftUid)
	plugin, link, delegated := delegatedBinding(row.IdempotencyKey)
	if strings.HasPrefix(row.IdempotencyKey, "app.") && (!delegated || w.opts.DelegatedAllowed == nil || row.TenantID != 1) {
		return w.finish(ctx, row, "preparing", "failed", "MAILBOX_AUTHORIZATION_DENIED")
	}
	checkBinding := func() (bool, error) {
		if !delegated {
			return true, nil
		}
		return w.opts.DelegatedAllowed(ctx, w.opts.Pool, plugin, link, row.MailboxID)
	}
	if ok, e := checkBinding(); e != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
	} else if !ok {
		return w.finish(ctx, row, "preparing", "failed", "MAILBOX_AUTHORIZATION_DENIED")
	}
	credential, err := openCredential(w.opts.Secrets, row.SmtpSecret)
	web := credential.Grant != nil
	if err != nil || (!web && !credential.UseMaster && strings.TrimSpace(credential.Password) == "") {
		return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
	}
	// An older worker may requeue a rejected SMTP transaction after the
	// migration ran. Never dial with a legacy web password on a grant worker.
	if !web && !delegated && !credential.UseMaster && w.opts.Web != nil {
		if w.opts.Pool == nil {
			return w.finish(ctx, row, "preparing", "failed", "MAILBOX_AUTHORIZATION_DENIED")
		}
		return w.pause(ctx, row, "SCHEDULE_ACCESS_REVIEW")
	}
	address, err := w.opts.Store.PlatformGetMailboxScheduledSendAddress(ctx, store.PlatformGetMailboxScheduledSendAddressParams{TenantID: row.TenantID, MailboxID: row.MailboxID})
	if err != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_MAILBOX_UNAVAILABLE")
	}
	if web && (w.opts.Pool == nil || w.opts.Web == nil || !credential.Grant.matches(row, address)) {
		return w.finish(ctx, row, "preparing", "failed", "MAILBOX_AUTHORIZATION_DENIED")
	}
	var client mailbox.Client
	var masterUser, masterSecret string
	if credential.UseMaster {
		masterUser, masterSecret = w.resolveMasterCredentials()
		if masterSecret == "" {
			return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		nd, ok := w.opts.Dialer.(mailbox.NetDialer)
		if !ok || strings.TrimSpace(nd.Addr) == "" {
			return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		md := mailbox.MasterUserDialer{
			Addr:                  nd.Addr,
			MasterUser:            masterUser,
			MasterSecret:          masterSecret,
			Timeout:               nd.Timeout,
			TLS:                   nd.TLS,
			DialContext:           nd.DialContext,
			LoopbackPolicy:        nd.LoopbackPolicy,
			DateIndex:             nd.DateIndex,
			AuthenticationSecrets: nd.AuthenticationSecrets,
			AllowedAddressCheck: func(_ context.Context, p principal.Principal, target string) bool {
				return p.TenantID == row.TenantID && p.MailboxID == row.MailboxID && strings.EqualFold(target, address)
			},
		}
		client, err = md.DialForPrincipal(ctx, principal.Principal{
			TenantID:  row.TenantID,
			MailboxID: row.MailboxID,
			SubType:   principal.SubTypeMailbox,
			AuthType:  principal.AuthTypeOAuth,
		}, address)
	} else {
		client, err = w.dial(ctx, row, address, credential)
	}
	if err != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_IMAP_UNAVAILABLE")
	}
	defer func() { _ = client.Close() }()
	if web {
		folders, e := client.ListFolders(ctx)
		if e != nil {
			return w.retry(ctx, row, "preparing", "SCHEDULE_IMAP_UNAVAILABLE")
		}
		if mailbox.ResolveDraftsFolder(folders) != row.DraftFolder {
			return w.finish(ctx, row, "preparing", "failed", "DRAFT_CHANGED")
		}
	}
	validity, err := client.FolderUIDValidity(ctx, row.DraftFolder)
	if err != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_IMAP_UNAVAILABLE")
	}
	if validity == 0 || int64(validity) != row.DraftUidvalidity {
		return w.finish(ctx, row, "preparing", "failed", "DRAFT_CHANGED")
	}
	outgoing, err := mailbox.OutgoingFromDraft(ctx, client, row.DraftFolder, uid)
	if err != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_DRAFT_UNAVAILABLE")
	}
	if outgoing.From == "" {
		outgoing.From = address
	}
	from, parseErr := mail.ParseAddress(outgoing.From)
	if parseErr != nil {
		return w.finish(ctx, row, "preparing", "failed", "MAILBOX_FROM_NOT_AUTHORIZED")
	}
	if from.Address != address {
		checker, ok := w.opts.Store.(interface {
			PlatformMailboxSenderIdentityAllowed(context.Context, store.PlatformMailboxSenderIdentityAllowedParams) (int64, error)
		})
		if !ok {
			return w.finish(ctx, row, "preparing", "failed", "MAILBOX_FROM_NOT_AUTHORIZED")
		}
		allowed, err := checker.PlatformMailboxSenderIdentityAllowed(ctx, store.PlatformMailboxSenderIdentityAllowedParams{TenantID: row.TenantID, Sender: address, FromAddress: from.Address})
		if err != nil {
			return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
		}
		if allowed != 1 {
			return w.finish(ctx, row, "preparing", "failed", "MAILBOX_FROM_NOT_AUTHORIZED")
		}
	}
	var settingsVersion int32
	if web {
		latest := credential.Identity
		latest.AutoBcc, settingsVersion, err = CurrentAutoBcc(ctx, db.Queries(w.opts.Pool), row.TenantID, row.MailboxID, latest.Address)
		if err != nil {
			return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
		}
		if !slices.Equal(EffectiveBcc(latest, outgoing), EffectiveBcc(credential.Identity, outgoing)) {
			return w.pause(ctx, row, "SCHEDULE_BCC_REVIEW")
		}
	}
	if credential.Identity.Address != "" {
		if !strings.EqualFold(from.Address, credential.Identity.Address) {
			return w.finish(ctx, row, "preparing", "failed", "DRAFT_CHANGED")
		}
		credential.Identity.Apply(&outgoing)
	}
	// A stable identifier supports reconciliation; SMTP recipients need not deduplicate it.
	// Message identity is random once, then retained with the frozen encrypted bytes.
	if w.opts.MaySend != nil {
		allowed, allowErr := w.opts.MaySend(ctx, row.TenantID, row.MailboxID)
		if allowErr != nil {
			return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
		}
		if !allowed {
			return w.finish(ctx, row, "preparing", "failed", "MAIL_SENDING_SUSPENDED")
		}
	}
	// Freeze exact bytes and their identity before entering SMTP, including retry paths.
	if row.SentRawSecret != "" {
		frozen, e := w.opts.Secrets.DecryptString(row.SentRawSecret)
		if e != nil {
			return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		outgoing.Raw = []byte(frozen)
	} else {
		if w.opts.BeforeSend != nil {
			owner := mailbox.Session{TenantID: row.TenantID, MailboxID: row.MailboxID, Address: address}
			if ok, temporary := w.opts.BeforeSend(ctx, owner, &outgoing); !ok {
				if temporary {
					return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
				}
				return w.finish(ctx, row, "preparing", "failed", "COMPOSE_HOOK_REJECTED")
			}
		}
		outgoing = mailbox.FreezeOutgoing(outgoing)
		outgoing.Raw = []byte(mailbox.BuildMIME(outgoing.From, outgoing))
		box, ok := w.opts.Secrets.(interface{ EncryptString(string) (string, error) })
		if !ok {
			return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		sealed, e := mailboxsend.Seal(box, string(outgoing.Raw))
		if e != nil {
			return w.finish(ctx, row, "preparing", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		row.SentRawSecret = sealed
	}
	// Recheck after the potentially slow IMAP and policy calls.
	if ok, e := checkBinding(); e != nil {
		return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
	} else if !ok {
		return w.finish(ctx, row, "preparing", "failed", "MAILBOX_AUTHORIZATION_DENIED")
	}
	// Freeze the bytes and claim the SMTP boundary in one CAS. A crash or
	// temporary authorization failure before this point must leave a first
	// submission eligible for the latest compose policy on the next attempt.
	if _, err = w.opts.Store.PlatformBeginMailboxScheduledSendSubmission(ctx, store.PlatformBeginMailboxScheduledSendSubmissionParams{ID: row.ID, ClaimToken: row.ClaimToken, RawSecret: row.SentRawSecret, WebGrant: web, WebSender: credential.Identity.Address, SettingsVersion: settingsVersion}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			if web {
				return w.retry(ctx, row, "preparing", "SCHEDULE_POLICY_UNAVAILABLE")
			}
			return nil
		}
		return err
	}
	if credential.UseMaster {
		ms, ok := w.opts.Submitter.(mailbox.MasterSubmitter)
		if !ok || masterSecret == "" {
			return w.finish(ctx, row, "submitting", "failed", "SCHEDULE_CREDENTIAL_UNAVAILABLE")
		}
		_, err = ms.SendAsMaster(ctx, address, masterUser, masterSecret, outgoing)
	} else {
		err = w.submit(ctx, row, address, credential, outgoing)
	}
	if err != nil {
		if errors.Is(err, mailbox.ErrSubmitUncertain) || (!errors.Is(err, mailbox.ErrSubmitFailed) && !errors.Is(err, mailbox.ErrMasterSubmitDenied)) {
			return w.finish(ctx, row, "submitting", "uncertain", "SCHEDULE_DELIVERY_UNCERTAIN")
		}
		return w.retry(ctx, row, "submitting", "SCHEDULE_SMTP_REJECTED")
	}
	// Persist both acceptance and the exact SMTP bytes before any APPEND.
	// Failure leaves submitting for uncertain recovery, never SMTP retry.
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	accepted, err := w.opts.Store.PlatformAcceptMailboxScheduledSend(finalCtx, store.PlatformAcceptMailboxScheduledSendParams{
		TenantID: row.TenantID, MailboxID: row.MailboxID, ID: row.ID, ClaimToken: row.ClaimToken, SentRaw: []byte(row.SentRawSecret)})
	if err != nil {
		return err
	}
	if w.opts.Vault != nil {
		w.opts.Vault.DeleteSchedule(row.ID)
	}
	return RepairSentCopyWithAuthority(ctx, w.opts.Store, accepted, client, w.opts.Secrets, w.copyAuthority(accepted))
}

func (w *Worker) finish(ctx context.Context, row store.MailboxScheduledSends, expected, status, code string) error {
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	_, err := w.opts.Store.PlatformFinishMailboxScheduledSend(finalCtx, store.PlatformFinishMailboxScheduledSendParams{
		ID: row.ID, ClaimToken: row.ClaimToken, ExpectedStatus: expected, FinalStatus: status, LastError: pgtype.Text{String: code, Valid: code != ""},
	})
	if err != nil {
		return err
	}
	if w.opts.Vault != nil {
		w.opts.Vault.DeleteSchedule(row.ID)
	}
	return nil
}

func (w *Worker) retry(ctx context.Context, row store.MailboxScheduledSends, expected, code string) error {
	if ShouldGiveUp(int(row.Attempts)) {
		return w.finish(ctx, row, expected, "failed", code)
	}
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	_, err := w.opts.Store.PlatformRequeueMailboxScheduledSend(finalCtx, store.PlatformRequeueMailboxScheduledSendParams{
		ID: row.ID, ClaimToken: row.ClaimToken, ExpectedStatus: expected,
		NextAttemptAt: timeutil.Micro(NextAttempt(int(row.Attempts), w.opts.Now())), LastError: pgtype.Text{String: code, Valid: true},
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}

func (w *Worker) copyAuthority(row store.MailboxScheduledSends) func(context.Context) error {
	return func(ctx context.Context) error {
		_, err := w.opts.Store.PlatformAuthorizeScheduledCopy(ctx, store.PlatformAuthorizeScheduledCopyParams{TenantID: row.TenantID, MailboxID: row.MailboxID, ID: row.ID, ClaimToken: row.ClaimToken})
		if err != nil {
			_, _ = w.opts.Store.PlatformHoldUnauthorizedScheduledCopies(ctx)
		}
		return err
	}
}

func (w *Worker) resolveMasterCredentials() (masterUser, masterSecret string) {
	masterSecret = strings.TrimSpace(os.Getenv("URMAIL_DOVECOT_MASTER_SECRET"))
	if masterSecret == "" && w.opts.Secrets != nil {
		if deriver, ok := w.opts.Secrets.(interface{ DeriveKey(string) []byte }); ok {
			if derived := deriver.DeriveKey("urmail-dovecot-master-user-v1"); len(derived) > 0 {
				masterSecret = hex.EncodeToString(derived)
			}
		}
	}
	if masterSecret == "" {
		return "", ""
	}
	masterUser = strings.TrimSpace(os.Getenv("URMAIL_DOVECOT_MASTER_USER"))
	if masterUser == "" {
		masterUser = "urmail-master"
	}
	return masterUser, masterSecret
}
