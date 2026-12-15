package mailops

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/mail"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/bushixiucai/urmail/internal/mailbox"
)

const labelKeywordPrefix = "$urmail_l_"

// Config supplies the runtime dependencies of Service.
type Config struct {
	Dialer          IMAPDialer
	Submitter       mailbox.MasterSubmitter
	MasterUser      string
	MasterSecret    string
	Store           MailStore
	SendRateLimiter SendRateLimiter
	MaySend         MaySendFunc
	Purger          AITaskPurger
	Now             func() time.Time
}

// Service implements all core:mail@1 operations for an authenticated member mailbox.
type Service struct {
	cfg Config
}

// New constructs a core:mail@1 Service.
func New(cfg Config) *Service {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &Service{cfg: cfg}
}

// Dispatch executes one core:mail@1 operation for (tenantID, mailboxID, mailboxAddr).
// Callers (gateway) must resolve tenantID, mailboxID, and mailboxAddr from the
// authenticated principal and mailbox directory; payload fields are never trusted
// for mailbox identity.
func (s *Service) Dispatch(ctx context.Context, tenantID, mailboxID int64, mailboxAddr, op string, payload json.RawMessage) (any, error) {
	if s == nil {
		return nil, ErrUnavailable
	}
	if tenantID <= 0 || mailboxID <= 0 || strings.TrimSpace(mailboxAddr) == "" {
		return nil, ErrForbidden
	}

	switch op {
	case OpFoldersList:
		return s.ListFolders(ctx, tenantID, mailboxID, mailboxAddr)
	case OpMessagesSearch:
		var in MessagesSearchInput
		if err := decodePayload(payload, &in, true); err != nil {
			return nil, err
		}
		return s.SearchMessages(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpMessagesGet:
		var in MessagesGetInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.GetMessage(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpThreadsGet:
		var in ThreadsGetInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.GetThread(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpLabelsList:
		return s.ListLabels(ctx, tenantID, mailboxID)
	case OpLabelsApply:
		var in LabelsApplyInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.ApplyLabels(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpMessagesMove:
		var in MessagesMoveInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.MoveMessages(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpDraftsCreate:
		var in DraftsCreateInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.CreateDraft(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpRecipientsCheckKnown:
		var in RecipientsCheckKnownInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.CheckKnownRecipients(ctx, tenantID, mailboxID, in)
	case OpMessagesSend:
		var in MessagesSendInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.SendMessage(ctx, tenantID, mailboxID, mailboxAddr, in)
	case OpMessagesDelete:
		var in MessagesDeleteInput
		if err := decodePayload(payload, &in, false); err != nil {
			return nil, err
		}
		return s.DeleteMessages(ctx, tenantID, mailboxID, mailboxAddr, in)
	default:
		return nil, ErrUnknownOp
	}
}

func (s *Service) dial(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string) (mailbox.Client, error) {
	if s.cfg.Dialer == nil {
		return nil, ErrUnavailable
	}
	client, err := s.cfg.Dialer.DialMailbox(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		if errors.Is(err, mailbox.ErrMasterDialDenied) {
			return nil, ErrForbidden
		}
		var opErr *Error
		if errors.As(err, &opErr) {
			return nil, opErr
		}
		return nil, ErrMailBackend
	}
	return client, nil
}

// ListFolders returns selectable IMAP folders with optional message/unseen counts.
func (s *Service) ListFolders(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string) (*FoldersListOutput, error) {
	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	folders, err := client.ListFolders(ctx)
	if err != nil {
		return nil, ErrMailBackend
	}
	visible := make([]mailbox.Folder, 0, len(folders))
	for _, f := range folders {
		lower := strings.ToLower(strings.TrimSpace(f.Name))
		if hasIMAPFlag(f.Flags, `\Noselect`) || lower == "dovecot" || strings.HasPrefix(lower, "dovecot.") {
			continue
		}
		visible = append(visible, f)
	}
	if statusReader, ok := client.(mailbox.FolderStatusReader); ok {
		statusCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		for i := range visible {
			if i >= MaxFolderStatusQueries || statusCtx.Err() != nil {
				break
			}
			if visible[i].Messages != nil && visible[i].Unseen != nil {
				continue
			}
			msgs, unseen, cErr := statusReader.FolderCounts(statusCtx, visible[i].Name)
			if cErr == nil {
				mCount, uCount := msgs, unseen
				visible[i].Messages = &mCount
				visible[i].Unseen = &uCount
			}
		}
	}

	out := make([]FolderItem, 0, len(visible))
	for _, f := range visible {
		var total, unread int
		if f.Messages != nil {
			total = int(*f.Messages)
		}
		if f.Unseen != nil {
			unread = int(*f.Unseen)
		}
		out = append(out, FolderItem{
			Name:        f.Name,
			Delimiter:   f.Delimiter,
			Flags:       slices.Clone(f.Flags),
			TotalCount:  total,
			UnreadCount: unread,
		})
	}
	return &FoldersListOutput{Folders: out}, nil
}

// SearchMessages queries either a single folder (ListMessages) or fans out across
// folders (SearchAllSorted) and returns bounded, sanitized message summaries.
func (s *Service) SearchMessages(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in MessagesSearchInput) (*MessagesSearchOutput, error) {
	limit := in.Limit
	if limit <= 0 {
		limit = DefaultSearchLimit
	}
	if limit > MaxSearchLimit {
		limit = MaxSearchLimit
	}
	offset := in.Offset
	if offset < 0 {
		offset = 0
	}

	query := buildSearchQuery(in.Query, in.UnreadOnly, in.StarredOnly)
	if query != "" {
		if _, err := mailbox.BuildSearchCriteria(query); err != nil {
			return nil, ErrInvalidParams
		}
	}

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	folder := strings.TrimSpace(in.Folder)
	var cleanFolders []string
	for _, f := range in.Folders {
		f = strings.TrimSpace(f)
		if f != "" {
			if err := validateFolderName(f); err != nil {
				return nil, err
			}
			cleanFolders = append(cleanFolders, f)
		}
	}
	if folder != "" {
		if err := validateFolderName(folder); err != nil {
			return nil, err
		}
	}

	// Cross-folder search when multiple folders are specified, or when query is
	// non-empty and no single folder was requested.
	if len(cleanFolders) > 0 || (folder == "" && query != "") {
		merged, truncated, sErr := mailbox.SearchAllSorted(
			ctx, client, query, cleanFolders, limit, in.IncludeSubfolders, "date", true,
		)
		if sErr != nil {
			return nil, ErrMailBackend
		}
		total := len(merged)
		if offset >= len(merged) {
			return &MessagesSearchOutput{
				Messages:  []MessageSummaryItem{},
				Total:     total,
				Truncated: truncated,
				HasMore:   false,
			}, nil
		}
		end := min(offset+limit, len(merged))
		page := merged[offset:end]
		items := make([]MessageSummaryItem, 0, len(page))
		for _, m := range page {
			items = append(items, toMessageSummaryItem(m, m.Folder))
		}
		return &MessagesSearchOutput{
			Messages:  items,
			Total:     total,
			Truncated: truncated,
			HasMore:   end < total,
		}, nil
	}

	if folder == "" {
		folder = "INBOX"
	}
	res, err := client.ListMessages(ctx, folder, mailbox.ListOpts{
		Limit:    limit,
		Offset:   offset,
		SortDesc: true,
		Query:    query,
		Preview:  true,
	})
	if err != nil {
		return nil, ErrMailBackend
	}
	items := make([]MessageSummaryItem, 0, len(res.Messages))
	for _, m := range res.Messages {
		if m.UIDValidity == 0 {
			m.UIDValidity = res.UIDValidity
		}
		items = append(items, toMessageSummaryItem(m, folder))
	}
	return &MessagesSearchOutput{
		Messages: items,
		Total:    res.Total,
		HasMore:  offset+len(items) < res.Total,
	}, nil
}

// GetMessage fetches a single message by (folder, uid) with bounded body text
// and attachment metadata.
func (s *Service) GetMessage(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in MessagesGetInput) (*MessagesGetOutput, error) {
	if in.UID == 0 {
		return nil, ErrInvalidParams
	}
	folder := strings.TrimSpace(in.Folder)
	if folder == "" {
		folder = "INBOX"
	}
	if err := validateFolderName(folder); err != nil {
		return nil, err
	}
	bodyCap := clampBodyCap(in.MaxBodyBytes, DefaultMessageBodyCap, MaxMessageBodyBytes)

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	msg, err := client.GetMessage(ctx, folder, in.UID)
	if err != nil || msg == nil {
		return nil, ErrNotFound
	}
	body, truncated := extractSafeBody(msg, bodyCap)
	return &MessagesGetOutput{
		UID:           msg.UID,
		UIDValidity:   msg.UIDValidity,
		Folder:        folder,
		MessageID:     sanitizeHeaderLine(msg.MessageID),
		InReplyTo:     sanitizeHeaderLine(msg.InReplyTo),
		From:          toAddressItems(msg.From),
		To:            toAddressItems(msg.To),
		Cc:            toAddressItems(msg.Cc),
		ReplyTo:       toAddressItems(msg.ReplyTo),
		Subject:       sanitizeSingleLine(msg.Subject, MaxSubjectRunes),
		Date:          resolveMessageDate(msg),
		Flags:         slices.Clone(msg.Flags),
		Labels:        extractCustomLabels(msg.Flags),
		Seen:          hasIMAPFlag(msg.Flags, `\Seen`),
		Flagged:       hasIMAPFlag(msg.Flags, `\Flagged`),
		TextBody:      body,
		BodyTruncated: truncated,
		Attachments:   toAttachmentItems(msg.Attachments),
	}, nil
}

// GetThread resolves cross-folder thread members for (folder, uid) and fetches
// bounded text bodies for each member.
func (s *Service) GetThread(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in ThreadsGetInput) (*ThreadsGetOutput, error) {
	if in.UID == 0 {
		return nil, ErrInvalidParams
	}
	folder := strings.TrimSpace(in.Folder)
	if folder == "" {
		folder = "INBOX"
	}
	if err := validateFolderName(folder); err != nil {
		return nil, err
	}
	opts := mailbox.ClampThreadMembersOpts(mailbox.ThreadMembersOpts{
		Limit:  in.Limit,
		Before: strings.TrimSpace(in.Before),
	})
	bodyCap := clampBodyCap(in.MaxBodyBytes, DefaultThreadBodyCap, MaxThreadBodyBytes)

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	threadRes, err := client.GetThreadMembers(ctx, folder, in.UID, opts)
	if err != nil {
		switch {
		case errors.Is(err, mailbox.ErrThreadMemberNotFound):
			return nil, ErrNotFound
		case errors.Is(err, mailbox.ErrInvalidThreadCursor):
			return nil, ErrInvalidParams
		default:
			return nil, ErrMailBackend
		}
	}

	items := make([]ThreadMessageItem, 0, len(threadRes.Messages))
	for _, member := range threadRes.Messages {
		mFolder := strings.TrimSpace(member.Folder)
		if mFolder == "" {
			mFolder = folder
		}
		item := ThreadMessageItem{
			UID:         member.UID,
			UIDValidity: member.UIDValidity,
			Folder:      mFolder,
			MessageID:   sanitizeHeaderLine(member.MessageID),
			InReplyTo:   sanitizeHeaderLine(member.InReplyTo),
			From:        toAddressItems(member.From),
			To:          toAddressItems(member.To),
			Cc:          toAddressItems(member.Cc),
			Subject:     sanitizeSingleLine(member.Subject, MaxSubjectRunes),
			Date:        resolveSummaryDate(member),
			Flags:       slices.Clone(member.Flags),
			Labels:      extractCustomLabels(member.Flags),
			Seen:        hasIMAPFlag(member.Flags, `\Seen`),
			Flagged:     hasIMAPFlag(member.Flags, `\Flagged`),
			Attachments: []AttachmentItem{},
		}
		if full, gErr := client.GetMessage(ctx, mFolder, member.UID); gErr == nil && full != nil {
			body, trunc := extractSafeBody(full, bodyCap)
			item.TextBody = body
			item.BodyTruncated = trunc
			if len(full.To) > 0 {
				item.To = toAddressItems(full.To)
			}
			if len(full.Cc) > 0 {
				item.Cc = toAddressItems(full.Cc)
			}
			item.Attachments = toAttachmentItems(full.Attachments)
		} else if member.Preview != "" {
			item.TextBody = sanitizeSingleLine(member.Preview, MaxSnippetBytes)
		}
		items = append(items, item)
	}

	return &ThreadsGetOutput{
		ThreadID:     threadRes.ThreadID,
		Total:        threadRes.Total,
		UnreadCount:  threadRes.UnreadCount,
		Scope:        threadRes.Scope,
		HasMoreOlder: threadRes.HasMoreOlder,
		Oldest:       threadRes.Oldest,
		Messages:     items,
	}, nil
}

// ListLabels returns custom mailbox labels stored in PG for (tenantID, mailboxID).
func (s *Service) ListLabels(ctx context.Context, tenantID, mailboxID int64) (*LabelsListOutput, error) {
	if s.cfg.Store == nil {
		return nil, ErrUnavailable
	}
	rows, err := s.cfg.Store.ListLabels(ctx, tenantID, mailboxID)
	if err != nil {
		return nil, ErrUnavailable
	}
	out := make([]LabelItem, 0, len(rows))
	for _, r := range rows {
		out = append(out, LabelItem{
			ID:       r.ID,
			Name:     r.Name,
			ColorIdx: r.ColorIdx,
			Sort:     r.Sort,
			Keyword:  fmt.Sprintf("%s%d", labelKeywordPrefix, r.ID),
		})
	}
	return &LabelsListOutput{Labels: out}, nil
}

// ApplyLabels validates custom labels against the mailbox's label table and
// standard safe IMAP flags, then applies them via IMAP SetFlags.
func (s *Service) ApplyLabels(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in LabelsApplyInput) (*LabelsApplyOutput, error) {
	folder := strings.TrimSpace(in.Folder)
	if folder == "" {
		folder = "INBOX"
	}
	if err := validateFolderName(folder); err != nil {
		return nil, err
	}
	uids, err := normalizeUIDs(in.UIDs)
	if err != nil {
		return nil, err
	}
	if len(in.AddLabels) == 0 && len(in.RemoveLabels) == 0 && len(in.AddFlags) == 0 && len(in.RemoveFlags) == 0 {
		return nil, ErrInvalidParams
	}

	var allowedLabels map[string]struct{}
	if len(in.AddLabels) > 0 || len(in.RemoveLabels) > 0 {
		if s.cfg.Store == nil {
			return nil, ErrUnavailable
		}
		rows, lErr := s.cfg.Store.ListLabels(ctx, tenantID, mailboxID)
		if lErr != nil {
			return nil, ErrUnavailable
		}
		allowedLabels = make(map[string]struct{}, len(rows))
		for _, r := range rows {
			allowedLabels[fmt.Sprintf("%s%d", labelKeywordPrefix, r.ID)] = struct{}{}
		}
	}

	var addFlags, removeFlags []string
	for _, raw := range in.AddLabels {
		kw, ok := resolveOwnedLabelKeyword(raw, allowedLabels)
		if !ok {
			return nil, ErrInvalidLabel
		}
		if !slices.Contains(addFlags, kw) {
			addFlags = append(addFlags, kw)
		}
	}
	for _, raw := range in.RemoveLabels {
		kw, ok := resolveOwnedLabelKeyword(raw, allowedLabels)
		if !ok {
			return nil, ErrInvalidLabel
		}
		if !slices.Contains(removeFlags, kw) {
			removeFlags = append(removeFlags, kw)
		}
	}
	for _, raw := range in.AddFlags {
		flag, ok := normalizeSafeIMAPFlag(raw)
		if !ok {
			return nil, ErrInvalidParams
		}
		if !slices.Contains(addFlags, flag) {
			addFlags = append(addFlags, flag)
		}
	}
	for _, raw := range in.RemoveFlags {
		flag, ok := normalizeSafeIMAPFlag(raw)
		if !ok {
			return nil, ErrInvalidParams
		}
		if !slices.Contains(removeFlags, flag) {
			removeFlags = append(removeFlags, flag)
		}
	}

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	if err := client.SetFlags(ctx, folder, uids, addFlags, removeFlags); err != nil {
		return nil, ErrMailBackend
	}
	return &LabelsApplyOutput{
		Folder:       folder,
		Updated:      len(uids),
		AddedFlags:   addFlags,
		RemovedFlags: removeFlags,
	}, nil
}

// MoveMessages moves one or more UIDs from source folder to target folder.
func (s *Service) MoveMessages(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in MessagesMoveInput) (*MessagesMoveOutput, error) {
	folder := strings.TrimSpace(in.Folder)
	if folder == "" {
		folder = "INBOX"
	}
	target := strings.TrimSpace(in.TargetFolder)
	if target == "" {
		return nil, ErrInvalidParams
	}
	if err := validateFolderName(folder); err != nil {
		return nil, err
	}
	if err := validateFolderName(target); err != nil {
		return nil, err
	}
	uids, err := normalizeUIDs(in.UIDs)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(folder, target) {
		return &MessagesMoveOutput{
			Folder:       folder,
			TargetFolder: target,
			Moved:        0,
		}, nil
	}

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	res, err := client.MoveMessages(ctx, folder, uids, target)
	if err != nil {
		return nil, ErrMailBackend
	}
	return &MessagesMoveOutput{
		Folder:                 folder,
		TargetFolder:           target,
		Moved:                  len(uids),
		DestinationUIDs:        res.DestinationUIDs,
		DestinationUIDValidity: res.DestinationUIDValidity,
	}, nil
}

// CreateDraft saves a MIME draft message into the mailbox's Drafts folder.
func (s *Service) CreateDraft(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in DraftsCreateInput) (*DraftsCreateOutput, error) {
	to, err := validateAddressList(in.To, false)
	if err != nil {
		return nil, err
	}
	cc, err := validateAddressList(in.Cc, false)
	if err != nil {
		return nil, err
	}
	bcc, err := validateAddressList(in.Bcc, false)
	if err != nil {
		return nil, err
	}
	if len(to)+len(cc)+len(bcc) > MaxSendRecipients {
		return nil, ErrInvalidParams
	}
	if err := validateSubject(in.Subject); err != nil {
		return nil, err
	}
	if !validReplyHeader(in.InReplyTo) || !validReplyHeader(in.References) {
		return nil, ErrInvalidParams
	}
	if len(in.TextBody)+len(in.HTMLBody) > MaxDraftBodyBytes {
		return nil, ErrPayloadTooLarge
	}

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	refs := strings.TrimSpace(in.References)
	if refs == "" {
		refs = strings.TrimSpace(in.InReplyTo)
	}
	res, err := client.SaveDraft(ctx, mailboxAddr, mailbox.Outgoing{
		From:       mailboxAddr,
		To:         to,
		Cc:         cc,
		Bcc:        bcc,
		Subject:    in.Subject,
		Text:       in.TextBody,
		HTML:       in.HTMLBody,
		InReplyTo:  strings.TrimSpace(in.InReplyTo),
		References: refs,
		Date:       s.cfg.Now().UTC(),
	}, in.ReplaceUID, in.ReplaceUIDValidity)
	if err != nil {
		return nil, ErrMailBackend
	}
	return &DraftsCreateOutput{
		Folder:         res.Folder,
		UID:            res.UID,
		UIDValidity:    res.UIDValidity,
		CleanupPending: res.CleanupPending,
	}, nil
}

// CheckKnownRecipients checks whether each address appears in the mailbox's
// recent recipients, contacts, or active tenant directory.
func (s *Service) CheckKnownRecipients(ctx context.Context, tenantID, mailboxID int64, in RecipientsCheckKnownInput) (*RecipientsCheckKnownOutput, error) {
	if len(in.Addresses) == 0 || len(in.Addresses) > MaxCheckRecipients {
		return nil, ErrInvalidParams
	}
	if s.cfg.Store == nil {
		return nil, ErrUnavailable
	}

	normalized := make([]string, 0, len(in.Addresses))
	unique := make([]string, 0, len(in.Addresses))
	seen := make(map[string]struct{}, len(in.Addresses))
	for _, raw := range in.Addresses {
		addr, ok := normalizeSingleEmail(raw)
		if !ok {
			return nil, ErrInvalidParams
		}
		normalized = append(normalized, addr)
		if _, dup := seen[addr]; !dup {
			seen[addr] = struct{}{}
			unique = append(unique, addr)
		}
	}

	knownMap, err := s.cfg.Store.CheckKnownRecipients(ctx, tenantID, mailboxID, unique)
	if err != nil {
		return nil, ErrUnavailable
	}
	results := make([]KnownRecipientItem, 0, len(normalized))
	for _, addr := range normalized {
		src := knownMap[addr]
		results = append(results, KnownRecipientItem{
			Address: addr,
			Known:   src != "",
			Source:  src,
		})
	}
	return &RecipientsCheckKnownOutput{Results: results}, nil
}

// SendMessage validates policy/rate limits, submits mail via master-auth SMTP,
// appends a Sent copy (best-effort), and records recent recipients (best-effort).
func (s *Service) SendMessage(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in MessagesSendInput) (*MessagesSendOutput, error) {
	if s.cfg.Submitter == nil {
		return nil, ErrUnavailable
	}
	to, err := validateAddressList(in.To, true)
	if err != nil {
		return nil, err
	}
	cc, err := validateAddressList(in.Cc, false)
	if err != nil {
		return nil, err
	}
	bcc, err := validateAddressList(in.Bcc, false)
	if err != nil {
		return nil, err
	}
	if len(to)+len(cc)+len(bcc) > MaxSendRecipients {
		return nil, ErrInvalidParams
	}
	if err := validateSubject(in.Subject); err != nil {
		return nil, err
	}
	if !validReplyHeader(in.InReplyTo) || !validReplyHeader(in.References) {
		return nil, ErrInvalidParams
	}
	replyTo := strings.TrimSpace(in.ReplyTo)
	if replyTo != "" {
		if _, ok := normalizeSingleEmail(replyTo); !ok {
			return nil, ErrInvalidParams
		}
	}
	if len(in.TextBody)+len(in.HTMLBody) > MaxSendBodyBytes {
		return nil, ErrPayloadTooLarge
	}

	if s.cfg.MaySend != nil {
		allowed, mErr := s.cfg.MaySend(ctx, tenantID, mailboxID)
		if mErr != nil {
			return nil, ErrUnavailable
		}
		if !allowed {
			return nil, ErrSendDenied
		}
	}
	if s.cfg.SendRateLimiter != nil {
		if allowed, retryAfter := s.cfg.SendRateLimiter.Allow(ctx, tenantID, mailboxID); !allowed {
			return nil, rateLimitedError(retryAfter)
		}
	}

	refs := strings.TrimSpace(in.References)
	if refs == "" {
		refs = strings.TrimSpace(in.InReplyTo)
	}
	out := mailbox.FreezeOutgoing(mailbox.Outgoing{
		From:       mailboxAddr,
		ReplyTo:    replyTo,
		To:         to,
		Cc:         cc,
		Bcc:        bcc,
		Subject:    in.Subject,
		Text:       in.TextBody,
		HTML:       in.HTMLBody,
		InReplyTo:  strings.TrimSpace(in.InReplyTo),
		References: refs,
		Date:       s.cfg.Now().UTC(),
	})

	sub, err := s.cfg.Submitter.SendAsMaster(ctx, mailboxAddr, s.cfg.MasterUser, s.cfg.MasterSecret, out)
	if err != nil {
		if errors.Is(err, mailbox.ErrMasterSubmitDenied) {
			return nil, ErrForbidden
		}
		return nil, ErrMailBackend
	}

	sentSaved := false
	if len(sub.Raw) > 0 && s.cfg.Dialer != nil {
		if client, dErr := s.dial(ctx, tenantID, mailboxID, mailboxAddr); dErr == nil {
			if _, saveErr := client.SaveSentCopy(ctx, sub.Raw); saveErr == nil {
				sentSaved = true
			}
			_ = client.Close()
		}
	}

	if s.cfg.Store != nil {
		entries := extractRecipientEntries(in.To, in.Cc, in.Bcc)
		recCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		_ = s.cfg.Store.RecordRecentRecipients(recCtx, tenantID, mailboxID, entries)
		cancel()
	}

	return &MessagesSendOutput{
		MessageID:     out.MessageID,
		Status:        "sent",
		SentCopySaved: sentSaved,
	}, nil
}

// DeleteMessages moves messages to Trash (permanent=false) or permanently
// expunges them and purges AI task results (permanent=true).
func (s *Service) DeleteMessages(ctx context.Context, tenantID, mailboxID int64, mailboxAddr string, in MessagesDeleteInput) (*MessagesDeleteOutput, error) {
	folder := strings.TrimSpace(in.Folder)
	if folder == "" {
		folder = "INBOX"
	}
	if err := validateFolderName(folder); err != nil {
		return nil, err
	}
	uids, err := normalizeUIDs(in.UIDs)
	if err != nil {
		return nil, err
	}

	client, err := s.dial(ctx, tenantID, mailboxID, mailboxAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = client.Close() }()

	if !in.Permanent {
		trashFolder := findTrashFolder(ctx, client)
		if strings.EqualFold(folder, trashFolder) {
			// Soft delete on messages already in Trash never escalates to expunge.
			return &MessagesDeleteOutput{
				Folder:      folder,
				Deleted:     0,
				Permanent:   false,
				TrashFolder: trashFolder,
			}, nil
		}
		dest, moveErr := client.MoveToTrash(ctx, folder, uids)
		if moveErr != nil {
			return nil, ErrMailBackend
		}
		if dest == "" {
			dest = trashFolder
		}
		return &MessagesDeleteOutput{
			Folder:      folder,
			Deleted:     len(uids),
			Permanent:   false,
			TrashFolder: dest,
		}, nil
	}

	uidValidity, vErr := client.FolderUIDValidity(ctx, folder)
	if err := client.DeleteMessages(ctx, folder, uids, true); err != nil {
		return nil, ErrMailBackend
	}
	if s.cfg.Purger != nil && vErr == nil && uidValidity > 0 {
		for _, uid := range uids {
			if pErr := s.cfg.Purger.PurgeMessage(ctx, tenantID, mailboxID, folder, uid, uidValidity); pErr != nil {
				return nil, ErrAICleanupPending
			}
		}
	}
	return &MessagesDeleteOutput{
		Folder:    folder,
		Deleted:   len(uids),
		Permanent: true,
	}, nil
}

// --- helpers ---

func decodePayload(raw json.RawMessage, dst any, allowEmpty bool) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		if allowEmpty {
			return nil
		}
		return ErrInvalidParams
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	if err := dec.Decode(dst); err != nil {
		return ErrInvalidParams
	}
	if dec.More() {
		return ErrInvalidParams
	}
	return nil
}

func validateFolderName(name string) error {
	if name == "" || len(name) > 255 || strings.ContainsAny(name, "\r\n\x00") || !utf8.ValidString(name) {
		return ErrInvalidParams
	}
	return nil
}

func normalizeUIDs(raw []uint32) ([]uint32, error) {
	if len(raw) == 0 || len(raw) > MaxUIDsPerCall {
		return nil, ErrInvalidParams
	}
	out := make([]uint32, 0, len(raw))
	seen := make(map[uint32]struct{}, len(raw))
	for _, u := range raw {
		if u == 0 {
			return nil, ErrInvalidParams
		}
		if _, dup := seen[u]; dup {
			continue
		}
		seen[u] = struct{}{}
		out = append(out, u)
	}
	if len(out) == 0 {
		return nil, ErrInvalidParams
	}
	return out, nil
}

func validateSubject(subject string) error {
	if !utf8.ValidString(subject) || strings.ContainsAny(subject, "\r\n\x00") || utf8.RuneCountInString(subject) > MaxSubjectRunes {
		return ErrInvalidParams
	}
	return nil
}

func validReplyHeader(v string) bool {
	s := strings.TrimSpace(v)
	if s == "" {
		return true
	}
	return len(s) <= 2048 && utf8.ValidString(s) && !strings.ContainsAny(s, "\r\n\x00")
}

func normalizeSingleEmail(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 320 || strings.ContainsAny(s, "\r\n\x00") || !utf8.ValidString(s) {
		return "", false
	}
	parsed, err := mail.ParseAddress(s)
	if err != nil || parsed == nil || strings.TrimSpace(parsed.Address) == "" {
		return "", false
	}
	addr := strings.ToLower(strings.TrimSpace(parsed.Address))
	if len(addr) < 3 || len(addr) > 254 || strings.ContainsAny(addr, " \t\r\n\x00<>") {
		return "", false
	}
	return addr, true
}

func validateAddressList(list []string, required bool) ([]string, error) {
	if len(list) == 0 {
		if required {
			return nil, ErrInvalidParams
		}
		return nil, nil
	}
	if len(list) > MaxSendRecipients {
		return nil, ErrInvalidParams
	}
	out := make([]string, 0, len(list))
	seen := make(map[string]struct{}, len(list))
	for _, raw := range list {
		addr, ok := normalizeSingleEmail(raw)
		if !ok {
			return nil, ErrInvalidParams
		}
		if _, dup := seen[addr]; dup {
			continue
		}
		seen[addr] = struct{}{}
		out = append(out, addr)
	}
	if required && len(out) == 0 {
		return nil, ErrInvalidParams
	}
	return out, nil
}

func extractRecipientEntries(lists ...[]string) []RecipientEntry {
	seen := make(map[string]int)
	var out []RecipientEntry
	for _, list := range lists {
		for _, raw := range list {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" || strings.ContainsAny(trimmed, "\r\n\x00") {
				continue
			}
			parsed, err := mail.ParseAddress(trimmed)
			if err != nil || parsed == nil || strings.TrimSpace(parsed.Address) == "" {
				continue
			}
			addr := strings.ToLower(strings.TrimSpace(parsed.Address))
			name := strings.TrimSpace(parsed.Name)
			if utf8.RuneCountInString(name) > 200 {
				name = string([]rune(name)[:200])
			}
			if idx, ok := seen[addr]; ok {
				if out[idx].DisplayName == "" && name != "" {
					out[idx].DisplayName = name
				}
				continue
			}
			seen[addr] = len(out)
			out = append(out, RecipientEntry{Email: addr, DisplayName: name})
		}
	}
	return out
}

func hasIMAPFlag(flags []string, target string) bool {
	for _, f := range flags {
		if strings.EqualFold(strings.TrimSpace(f), target) {
			return true
		}
	}
	return false
}

func extractCustomLabels(flags []string) []string {
	var out []string
	for _, f := range flags {
		f = strings.TrimSpace(f)
		if strings.HasPrefix(f, labelKeywordPrefix) {
			out = append(out, f)
		}
	}
	return out
}

func resolveOwnedLabelKeyword(raw string, owned map[string]struct{}) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}
	var kw string
	if strings.HasPrefix(s, labelKeywordPrefix) {
		kw = s
	} else if id, err := strconv.ParseInt(s, 10, 64); err == nil && id > 0 {
		kw = fmt.Sprintf("%s%d", labelKeywordPrefix, id)
	} else {
		return "", false
	}
	_, ok := owned[kw]
	return kw, ok
}

func normalizeSafeIMAPFlag(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case `\seen`, "seen":
		return `\Seen`, true
	case `\flagged`, "flagged", "starred":
		return `\Flagged`, true
	case `\answered`, "answered":
		return `\Answered`, true
	case "$forwarded", "forwarded":
		return "$Forwarded", true
	default:
		return "", false
	}
}

func findTrashFolder(ctx context.Context, client mailbox.Client) string {
	folders, err := client.ListFolders(ctx)
	if err != nil {
		return "Trash"
	}
	for _, f := range folders {
		if hasIMAPFlag(f.Flags, `\Trash`) {
			return f.Name
		}
	}
	for _, f := range folders {
		if strings.EqualFold(strings.TrimSpace(f.Name), "Trash") {
			return f.Name
		}
	}
	return "Trash"
}

func buildSearchQuery(query string, unreadOnly, starredOnly bool) string {
	q := strings.TrimSpace(query)
	fields := strings.Fields(strings.ToLower(q))
	var prefixes []string
	if unreadOnly &&
		!slices.Contains(fields, "is:unread") && !slices.Contains(fields, "is:unseen") &&
		!slices.Contains(fields, "unread") && !slices.Contains(fields, "unseen") {
		prefixes = append(prefixes, "is:unread")
	}
	if starredOnly &&
		!slices.Contains(fields, "is:starred") && !slices.Contains(fields, "is:flagged") &&
		!slices.Contains(fields, "starred") && !slices.Contains(fields, "flagged") {
		prefixes = append(prefixes, "is:starred")
	}
	if len(prefixes) == 0 {
		return q
	}
	if q == "" {
		return strings.Join(prefixes, " ")
	}
	return strings.Join(prefixes, " ") + " " + q
}

func toAddressItems(addrs []mailbox.Address) []AddressItem {
	if len(addrs) == 0 {
		return nil
	}
	out := make([]AddressItem, 0, len(addrs))
	for _, a := range addrs {
		out = append(out, AddressItem{
			Name:  sanitizeSingleLine(a.Name, 200),
			Email: strings.TrimSpace(a.Email),
		})
	}
	return out
}

func toAttachmentItems(atts []mailbox.AttachmentMeta) []AttachmentItem {
	out := make([]AttachmentItem, 0, len(atts))
	for _, a := range atts {
		out = append(out, AttachmentItem{
			PartID:      a.PartID,
			Filename:    sanitizeSingleLine(a.Filename, 255),
			ContentType: sanitizeHeaderLine(a.ContentType),
			SizeBytes:   a.Size,
			Inline:      a.Inline,
		})
	}
	return out
}

func toMessageSummaryItem(m mailbox.MessageSummary, fallbackFolder string) MessageSummaryItem {
	folder := strings.TrimSpace(m.Folder)
	if folder == "" {
		folder = fallbackFolder
	}
	return MessageSummaryItem{
		UID:            m.UID,
		UIDValidity:    m.UIDValidity,
		Folder:         folder,
		MessageID:      sanitizeHeaderLine(m.MessageID),
		InReplyTo:      sanitizeHeaderLine(m.InReplyTo),
		From:           toAddressItems(m.From),
		To:             toAddressItems(m.To),
		Subject:        sanitizeSingleLine(m.Subject, MaxSubjectRunes),
		Snippet:        sanitizeSingleLine(m.Preview, MaxSnippetBytes),
		Date:           resolveSummaryDate(m),
		Flags:          slices.Clone(m.Flags),
		Labels:         extractCustomLabels(m.Flags),
		Seen:           hasIMAPFlag(m.Flags, `\Seen`),
		Flagged:        hasIMAPFlag(m.Flags, `\Flagged`),
		HasAttachments: m.HasAttachments,
		Size:           m.Size,
	}
}

func resolveSummaryDate(m mailbox.MessageSummary) *time.Time {
	if m.Date != nil {
		return m.Date
	}
	return m.InternalDate
}

func resolveMessageDate(m *mailbox.Message) *time.Time {
	if m == nil {
		return nil
	}
	if m.Date != nil {
		return m.Date
	}
	if m.ReceivedDate != nil {
		return m.ReceivedDate
	}
	return m.InternalDate
}

func clampBodyCap(requested, defCap, maxCap int) int {
	if requested <= 0 {
		return defCap
	}
	if requested > maxCap {
		return maxCap
	}
	return requested
}

func extractSafeBody(msg *mailbox.Message, maxBytes int) (string, bool) {
	raw := msg.Text
	if strings.TrimSpace(raw) == "" && strings.TrimSpace(msg.HTML) != "" {
		raw = stripHTMLToText(msg.HTML)
	}
	cleaned := sanitizeBodyText(raw)
	if len(cleaned) <= maxBytes {
		return cleaned, false
	}
	return truncateUTF8(cleaned, maxBytes), true
}

func stripHTMLToText(src string) string {
	var b strings.Builder
	inTag := false
	for _, r := range src {
		switch {
		case r == '<':
			inTag = true
			b.WriteByte(' ')
		case r == '>':
			inTag = false
		case !inTag:
			b.WriteRune(r)
		}
	}
	return html.UnescapeString(b.String())
}

func sanitizeHeaderLine(s string) string {
	return sanitizeSingleLine(s, 512)
}

func sanitizeSingleLine(s string, maxBytes int) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "\uFFFD")
	}
	var b strings.Builder
	lastSpace := false
	for _, r := range s {
		switch {
		case r == '\n' || r == '\r' || r == '\t' || unicode.IsSpace(r):
			if !lastSpace {
				b.WriteByte(' ')
			}
			lastSpace = true
			continue
		case unicode.IsControl(r) || isInvisibleRune(r):
			continue
		}
		lastSpace = false
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if maxBytes > 0 && len(out) > maxBytes {
		return truncateUTF8(out, maxBytes)
	}
	return out
}

func sanitizeBodyText(s string) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "\uFFFD")
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\n' || r == '\t':
			b.WriteRune(r)
		case r == '\r':
			continue
		case unicode.IsControl(r) || isInvisibleRune(r):
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func truncateUTF8(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

func isInvisibleRune(r rune) bool {
	switch {
	case r >= 0x200B && r <= 0x200F, r >= 0x202A && r <= 0x202E, r >= 0x2060 && r <= 0x2064,
		r >= 0x2066 && r <= 0x2069, r == 0xFEFF, r == 0x00AD, r == 0x061C, r == 0x180E,
		r >= 0xE0000 && r <= 0xE007F:
		return true
	}
	return false
}
