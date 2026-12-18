package mailboxschedule

import (
	"context"
	"encoding/json"
	"errors"
	"net/mail"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/store"
)

const webMarker = "\x00urmail-web-schedule-v1\x00"

// WebGrant is a sealed, single-intention transport capability. A draft UID
// identifies immutable MIME within a specific generation of its folder.
type WebGrant struct {
	Tenant, Mailbox, UID, Validity int64
	Owner, Folder, Key             string
	Identity                       mailbox.DeliveryIdentity
}

func (g WebGrant) matches(row store.MailboxScheduledSends, address string) bool {
	return g.Tenant == row.TenantID && g.Mailbox == row.MailboxID && g.UID == row.DraftUid && g.Validity == row.DraftUidvalidity &&
		g.Owner == address && g.Folder == row.DraftFolder && g.Key == row.IdempotencyKey && !strings.HasPrefix(g.Key, "app.") && g.Key != "" &&
		g.Identity.Address != "" && g.Identity.Header != ""
}

// SealWebGrant binds a single immutable draft to the authorized delivery identity.
func SealWebGrant(box interface{ EncryptString(string) (string, error) }, owner mailbox.Session, folder string, uid, validity uint32, key string, identity mailbox.DeliveryIdentity) (string, error) {
	raw, err := json.Marshal(WebGrant{Tenant: owner.TenantID, Mailbox: owner.MailboxID, UID: int64(uid), Validity: int64(validity), Owner: owner.Address, Folder: folder, Key: key, Identity: identity})
	if err != nil {
		return "", err
	}
	return mailboxsend.Seal(box, webMarker+string(raw))
}

// ReviewIdentity never exposes the old transport credential.
func ReviewIdentity(box SecretBox, row store.MailboxScheduledSends, address string) (mailbox.DeliveryIdentity, error) {
	c, err := openCredential(box, row.SmtpSecret)
	if err != nil {
		return mailbox.DeliveryIdentity{}, err
	}
	if c.Grant != nil && !c.Grant.matches(row, address) {
		return mailbox.DeliveryIdentity{}, mailbox.ErrDraftChanged
	}
	return c.Identity, nil
}

// WebTransport obtains service secrets from daemon configuration only.
type WebTransport struct {
	IMAP mailbox.MasterUserDialer
	SMTP mailbox.NetSubmitter
}

func (w *Worker) dial(ctx context.Context, row store.MailboxScheduledSends, address string, c scheduledCredential) (mailbox.Client, error) {
	if c.Grant == nil {
		return w.opts.Dialer.Dial(ctx, address, c.Password)
	}
	if w.opts.Web == nil || !c.Grant.matches(row, address) {
		return nil, mailbox.ErrMasterDialDenied
	}
	d := w.opts.Web.IMAP
	d.AllowedAddressCheck = func(_ context.Context, p principal.Principal, target string) bool {
		return target == address && p.TenantID == row.TenantID && p.MailboxID == row.MailboxID
	}
	return d.DialForPrincipal(ctx, principal.Principal{TenantID: row.TenantID, MailboxID: row.MailboxID, SubType: principal.SubTypeMailbox}, address)
}

func (w *Worker) submit(ctx context.Context, row store.MailboxScheduledSends, address string, c scheduledCredential, out mailbox.Outgoing) error {
	if c.Grant == nil {
		_, err := w.opts.Submitter.Send(ctx, address, c.Password, out)
		return err
	}
	if w.opts.Web == nil || !c.Grant.matches(row, address) {
		return mailbox.ErrMasterSubmitDenied
	}
	t := w.opts.Web
	_, err := t.SMTP.SendApprovedIdentity(ctx, address, t.IMAP.MasterUser, t.IMAP.MasterSecret, c.Identity.Address, out)
	return err
}

// CurrentAutoBcc returns a revision for the final submission CAS.
func CurrentAutoBcc(ctx context.Context, q *store.Queries, tenant, id int64, from string) (string, int32, error) {
	settings, err := q.PlatformGetMailboxSettings(ctx, store.PlatformGetMailboxSettingsParams{TenantID: tenant, MailboxID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", 0, nil
	}
	if err != nil {
		return "", 0, err
	}
	var profiles map[string]struct {
		AutoBcc string `json:"auto_bcc"`
	}
	if err = json.Unmarshal(settings.IdentityProfiles, &profiles); err != nil {
		return "", 0, err
	}
	raw := profiles[from].AutoBcc
	if raw == "" {
		return "", settings.Version, nil
	}
	parsed, err := mail.ParseAddress(raw)
	if err != nil {
		return "", 0, err
	}
	return strings.ToLower(parsed.Address), settings.Version, nil
}

// EffectiveBcc returns the actual envelope copy list without mutating the draft.
func EffectiveBcc(identity mailbox.DeliveryIdentity, msg mailbox.Outgoing) []string {
	msg.Bcc = append([]string{}, msg.Bcc...)
	identity.Apply(&msg)
	return msg.Bcc
}

func (w *Worker) pause(ctx context.Context, row store.MailboxScheduledSends, reason string) error {
	_, err := db.Queries(w.opts.Pool).PlatformPauseWebSchedule(ctx, store.PlatformPauseWebScheduleParams{TenantID: row.TenantID, MailboxID: row.MailboxID, ID: row.ID, ClaimToken: row.ClaimToken, Reason: pgtype.Text{String: reason, Valid: true}})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}
