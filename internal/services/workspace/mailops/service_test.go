package mailops

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/mailbox"
)

type fakeIMAPClient struct {
	folders       []mailbox.Folder
	folderCounts  map[string][2]uint32
	listByFolder  map[string]mailbox.ListResult
	messages      map[string]*mailbox.Message // key: folder + ":" + uid
	threadResult  mailbox.ThreadMembersResult
	threadErr     error
	uidValidity   map[string]uint32
	setFlagsCalls []setFlagsCall
	moveCalls     []moveCall
	deleteCalls   []deleteCall
	trashCalls    []trashCall
	draftResult   mailbox.DraftSaveResult
	lastDraft     mailbox.Outgoing
	sentCopies    [][]byte
	saveSentErr   error
}

type setFlagsCall struct {
	folder string
	uids   []uint32
	add    []string
	remove []string
}

type moveCall struct {
	folder string
	uids   []uint32
	dest   string
}

type deleteCall struct {
	folder  string
	uids    []uint32
	expunge bool
}

type trashCall struct {
	folder string
	uids   []uint32
}

func (f *fakeIMAPClient) ListFolders(context.Context) ([]mailbox.Folder, error) {
	return f.folders, nil
}

func (f *fakeIMAPClient) FolderCounts(_ context.Context, folder string) (uint32, uint32, error) {
	if c, ok := f.folderCounts[folder]; ok {
		return c[0], c[1], nil
	}
	return 0, 0, nil
}

func (f *fakeIMAPClient) ListMessages(_ context.Context, folder string, opts mailbox.ListOpts) (mailbox.ListResult, error) {
	if res, ok := f.listByFolder[folder]; ok {
		return res, nil
	}
	return mailbox.ListResult{UIDValidity: 1}, nil
}

func (f *fakeIMAPClient) GetMessage(_ context.Context, folder string, uid uint32) (*mailbox.Message, error) {
	key := folder + ":" + string(rune(uid+'0'))
	if m, ok := f.messages[key]; ok {
		return m, nil
	}
	return nil, errors.New("not found")
}

func (f *fakeIMAPClient) GetAttachment(context.Context, string, uint32, string) (string, string, []byte, error) {
	return "", "", nil, errors.New("not implemented")
}

func (f *fakeIMAPClient) SetFlags(_ context.Context, folder string, uids []uint32, add, remove []string) error {
	f.setFlagsCalls = append(f.setFlagsCalls, setFlagsCall{
		folder: folder,
		uids:   slices.Clone(uids),
		add:    slices.Clone(add),
		remove: slices.Clone(remove),
	})
	return nil
}

func (f *fakeIMAPClient) MoveMessages(_ context.Context, folder string, uids []uint32, dest string) (mailbox.MoveResult, error) {
	f.moveCalls = append(f.moveCalls, moveCall{folder: folder, uids: slices.Clone(uids), dest: dest})
	return mailbox.MoveResult{DestinationUIDs: uids, DestinationUIDValidity: 99}, nil
}

func (f *fakeIMAPClient) DeleteMessages(_ context.Context, folder string, uids []uint32, expunge bool) error {
	f.deleteCalls = append(f.deleteCalls, deleteCall{folder: folder, uids: slices.Clone(uids), expunge: expunge})
	return nil
}

func (f *fakeIMAPClient) EnsureDraftsFolder(context.Context) (string, error) { return "Drafts", nil }

func (f *fakeIMAPClient) SaveDraft(_ context.Context, _ string, msg mailbox.Outgoing, _, _ uint32) (mailbox.DraftSaveResult, error) {
	f.lastDraft = msg
	if f.draftResult.Folder == "" {
		return mailbox.DraftSaveResult{Folder: "Drafts", UID: 77, UIDValidity: 12}, nil
	}
	return f.draftResult, nil
}

func (f *fakeIMAPClient) FolderUIDValidity(_ context.Context, folder string) (uint32, error) {
	if v, ok := f.uidValidity[folder]; ok {
		return v, nil
	}
	return 100, nil
}

func (f *fakeIMAPClient) SaveSentCopy(_ context.Context, raw []byte) (mailbox.DraftSaveResult, error) {
	if f.saveSentErr != nil {
		return mailbox.DraftSaveResult{}, f.saveSentErr
	}
	f.sentCopies = append(f.sentCopies, slices.Clone(raw))
	return mailbox.DraftSaveResult{Folder: "Sent", UID: 88, UIDValidity: 5}, nil
}

func (f *fakeIMAPClient) MoveToTrash(_ context.Context, folder string, uids []uint32) (string, error) {
	f.trashCalls = append(f.trashCalls, trashCall{folder: folder, uids: slices.Clone(uids)})
	return "Trash", nil
}

func (f *fakeIMAPClient) GetThreadMembers(context.Context, string, uint32, mailbox.ThreadMembersOpts) (mailbox.ThreadMembersResult, error) {
	return f.threadResult, f.threadErr
}

func (f *fakeIMAPClient) Close() error { return nil }

type fakeDialer struct {
	client *fakeIMAPClient
	err    error
}

func (d fakeDialer) DialMailbox(context.Context, int64, int64, string) (mailbox.Client, error) {
	if d.err != nil {
		return nil, d.err
	}
	return d.client, nil
}

type fakeMasterSubmitter struct {
	calls []masterSendCall
	err   error
}

type masterSendCall struct {
	fromAddress  string
	masterUser   string
	masterSecret string
	msg          mailbox.Outgoing
}

func (s *fakeMasterSubmitter) SendAsMaster(_ context.Context, fromAddress, masterUser, masterSecret string, msg mailbox.Outgoing) (mailbox.Submission, error) {
	s.calls = append(s.calls, masterSendCall{
		fromAddress:  fromAddress,
		masterUser:   masterUser,
		masterSecret: masterSecret,
		msg:          msg,
	})
	if s.err != nil {
		return mailbox.Submission{}, s.err
	}
	return mailbox.Submission{Raw: []byte("From: " + fromAddress + "\r\n\r\n" + msg.Text)}, nil
}

type fakeStore struct {
	labels    []LabelRecord
	known     map[string]string
	recorded  []RecipientEntry
	labelsErr error
	knownErr  error
}

func (s *fakeStore) ListLabels(context.Context, int64, int64) ([]LabelRecord, error) {
	return s.labels, s.labelsErr
}

func (s *fakeStore) CheckKnownRecipients(_ context.Context, _, _ int64, addresses []string) (map[string]string, error) {
	if s.knownErr != nil {
		return nil, s.knownErr
	}
	out := make(map[string]string, len(addresses))
	for _, a := range addresses {
		if src, ok := s.known[a]; ok {
			out[a] = src
		}
	}
	return out, nil
}

func (s *fakeStore) RecordRecentRecipients(_ context.Context, _, _ int64, recipients []RecipientEntry) error {
	s.recorded = append(s.recorded, recipients...)
	return nil
}

type fakePurger struct {
	purged []string
	err    error
}

func (p *fakePurger) PurgeMessage(_ context.Context, _, _ int64, folder string, uid, uidValidity uint32) error {
	if p.err != nil {
		return p.err
	}
	p.purged = append(p.purged, folder+":"+string(rune(uid+'0'))+":"+string(rune(uidValidity+'0')))
	return nil
}

func TestOpSpecsInvariants(t *testing.T) {
	wantOps := []string{
		OpFoldersList, OpMessagesSearch, OpMessagesGet, OpThreadsGet,
		OpLabelsList, OpLabelsApply, OpMessagesMove, OpDraftsCreate,
		OpRecipientsCheckKnown, OpMessagesSend, OpMessagesDelete,
	}
	if len(OpSpecs) != len(wantOps) {
		t.Fatalf("OpSpecs count = %d, want %d", len(OpSpecs), len(wantOps))
	}
	for _, name := range wantOps {
		spec, ok := LookupOp(name)
		if !ok {
			t.Fatalf("missing OpSpec %q", name)
		}
		if len(spec.PluginScopes) == 0 || len(spec.CallerScopes) == 0 {
			t.Fatalf("OpSpec %q missing scopes: %+v", name, spec)
		}
	}
	delSpec, _ := LookupOp(OpMessagesDelete)
	if !delSpec.NoWildcardForCaller || !delSpec.HighRisk {
		t.Fatalf("messages.delete must enforce NoWildcardForCaller and HighRisk: %+v", delSpec)
	}
	ro := OpReadOnlyMap()
	if !ro[OpFoldersList] || ro[OpMessagesSend] || ro[OpMessagesDelete] {
		t.Fatalf("unexpected OpReadOnlyMap: %+v", ro)
	}
}

func TestListFoldersFiltersNoSelectAndEnrichesCounts(t *testing.T) {
	fc := &fakeIMAPClient{
		folders: []mailbox.Folder{
			{Name: "INBOX", Delimiter: "/", Flags: []string{`\HasNoChildren`}},
			{Name: "Dovecot.Internal", Delimiter: "/"},
			{Name: "Virtual", Flags: []string{`\Noselect`}},
			{Name: "Sent", Delimiter: "/", Flags: []string{`\Sent`}},
		},
		folderCounts: map[string][2]uint32{
			"INBOX": {42, 7},
			"Sent":  {10, 0},
		},
	}
	svc := New(Config{Dialer: fakeDialer{client: fc}})
	raw, err := svc.Dispatch(context.Background(), 1, 10, "alice@example.test", OpFoldersList, nil)
	if err != nil {
		t.Fatalf("Dispatch folders.list: %v", err)
	}
	out := raw.(*FoldersListOutput)
	if len(out.Folders) != 2 {
		t.Fatalf("folders = %+v, want 2", out.Folders)
	}
	if out.Folders[0].Name != "INBOX" || out.Folders[0].TotalCount != 42 || out.Folders[0].UnreadCount != 7 {
		t.Fatalf("unexpected INBOX folder: %+v", out.Folders[0])
	}
}

func TestSearchMessagesSingleAndCrossFolder(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	older := now.Add(-time.Hour)
	fc := &fakeIMAPClient{
		folders: []mailbox.Folder{{Name: "INBOX"}, {Name: "Archive"}},
		listByFolder: map[string]mailbox.ListResult{
			"INBOX": {
				UIDValidity: 11,
				Total:       1,
				Messages: []mailbox.MessageSummary{
					{
						UID:     1,
						Folder:  "INBOX",
						Subject: "Hello\u200b World",
						From:    []mailbox.Address{{Name: "Bob", Email: "bob@example.test"}},
						Date:    &now,
						Flags:   []string{`\Seen`, "$urmail_l_5"},
						Preview: "Snippet\x07 text",
					},
				},
			},
			"Archive": {
				UIDValidity: 22,
				Total:       1,
				Messages: []mailbox.MessageSummary{
					{
						UID:     2,
						Folder:  "Archive",
						Subject: "Old Invoice",
						From:    []mailbox.Address{{Email: "billing@example.test"}},
						Date:    &older,
					},
				},
			},
		},
	}
	svc := New(Config{Dialer: fakeDialer{client: fc}})

	// Single-folder list
	res1, err := svc.SearchMessages(context.Background(), 1, 10, "alice@example.test", MessagesSearchInput{Folder: "INBOX", Limit: 10})
	if err != nil {
		t.Fatalf("single-folder search: %v", err)
	}
	if len(res1.Messages) != 1 || res1.Messages[0].Subject != "Hello World" || res1.Messages[0].Snippet != "Snippet text" {
		t.Fatalf("unexpected sanitized summary: %+v", res1.Messages)
	}
	if !slices.Equal(res1.Messages[0].Labels, []string{"$urmail_l_5"}) {
		t.Fatalf("expected label $urmail_l_5, got %v", res1.Messages[0].Labels)
	}

	// Cross-folder search (query set, folder empty)
	res2, err := svc.SearchMessages(context.Background(), 1, 10, "alice@example.test", MessagesSearchInput{Query: "invoice", Limit: 10})
	if err != nil {
		t.Fatalf("cross-folder search: %v", err)
	}
	if len(res2.Messages) != 2 || res2.Messages[0].Folder != "INBOX" || res2.Messages[1].Folder != "Archive" {
		t.Fatalf("unexpected cross-folder merged order: %+v", res2.Messages)
	}
}

func TestGetMessageAndThreadTruncation(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	fc := &fakeIMAPClient{
		messages: map[string]*mailbox.Message{
			"INBOX:1": {
				MessageSummary: mailbox.MessageSummary{
					UID:     1,
					Subject: "Thread Root",
					From:    []mailbox.Address{{Email: "bob@example.test"}},
					Date:    &now,
					Flags:   []string{`\Flagged`, "$urmail_l_2"},
				},
				UIDValidity: 55,
				To:          []mailbox.Address{{Email: "alice@example.test"}},
				Text:        strings.Repeat("你", 100), // 300 bytes UTF-8
				Attachments: []mailbox.AttachmentMeta{{PartID: "2", Filename: "doc.pdf", ContentType: "application/pdf", Size: 1024}},
			},
			"Sent:2": {
				MessageSummary: mailbox.MessageSummary{
					UID:     2,
					Subject: "Re: Thread Root",
					From:    []mailbox.Address{{Email: "alice@example.test"}},
					Date:    &now,
				},
				HTML: "<p>Hello &amp; <b>world</b></p>",
			},
		},
		threadResult: mailbox.ThreadMembersResult{
			ThreadID:    1,
			Total:       2,
			UnreadCount: 1,
			Messages: []mailbox.MessageSummary{
				{UID: 1, Folder: "INBOX", Subject: "Thread Root", Date: &now},
				{UID: 2, Folder: "Sent", Subject: "Re: Thread Root", Date: &now},
			},
		},
	}
	svc := New(Config{Dialer: fakeDialer{client: fc}})

	gotMsg, err := svc.GetMessage(context.Background(), 1, 10, "alice@example.test", MessagesGetInput{Folder: "INBOX", UID: 1, MaxBodyBytes: 10})
	if err != nil {
		t.Fatalf("GetMessage: %v", err)
	}
	if !gotMsg.BodyTruncated || gotMsg.TextBody != "你你你" {
		t.Fatalf("expected UTF-8 safe truncation to 3 runes (9 bytes), got truncated=%v body=%q", gotMsg.BodyTruncated, gotMsg.TextBody)
	}
	if len(gotMsg.Attachments) != 1 || gotMsg.Attachments[0].Filename != "doc.pdf" {
		t.Fatalf("unexpected attachments: %+v", gotMsg.Attachments)
	}

	gotThread, err := svc.GetThread(context.Background(), 1, 10, "alice@example.test", ThreadsGetInput{Folder: "INBOX", UID: 1})
	if err != nil {
		t.Fatalf("GetThread: %v", err)
	}
	if len(gotThread.Messages) != 2 || !strings.Contains(gotThread.Messages[1].TextBody, "Hello &") {
		t.Fatalf("unexpected thread messages: %+v", gotThread.Messages)
	}
}

func TestLabelsListAndApplyValidation(t *testing.T) {
	fc := &fakeIMAPClient{}
	st := &fakeStore{
		labels: []LabelRecord{
			{ID: 3, Name: "Urgent", ColorIdx: 1, Sort: 0},
			{ID: 7, Name: "Receipts", ColorIdx: 2, Sort: 1},
		},
	}
	svc := New(Config{Dialer: fakeDialer{client: fc}, Store: st})

	listed, err := svc.ListLabels(context.Background(), 1, 10)
	if err != nil || len(listed.Labels) != 2 || listed.Labels[0].Keyword != "$urmail_l_3" {
		t.Fatalf("ListLabels = %+v, err=%v", listed, err)
	}

	// Valid numeric ID + keyword + safe flag
	applied, err := svc.ApplyLabels(context.Background(), 1, 10, "alice@example.test", LabelsApplyInput{
		Folder:       "INBOX",
		UIDs:         []uint32{10, 10, 11},
		AddLabels:    []string{"3", "$urmail_l_7"},
		RemoveLabels: []string{"$urmail_l_3"},
		AddFlags:     []string{`\Seen`, "starred"},
	})
	if err != nil {
		t.Fatalf("ApplyLabels valid: %v", err)
	}
	if applied.Updated != 2 || len(fc.setFlagsCalls) != 1 {
		t.Fatalf("unexpected apply result: %+v calls=%+v", applied, fc.setFlagsCalls)
	}
	if !slices.Contains(fc.setFlagsCalls[0].add, "$urmail_l_3") || !slices.Contains(fc.setFlagsCalls[0].add, `\Flagged`) {
		t.Fatalf("unexpected add flags: %v", fc.setFlagsCalls[0].add)
	}

	// Reject foreign/unknown label ID
	_, err = svc.ApplyLabels(context.Background(), 1, 10, "alice@example.test", LabelsApplyInput{
		UIDs:      []uint32{10},
		AddLabels: []string{"$urmail_l_999"},
	})
	if !errors.Is(err, ErrInvalidLabel) {
		t.Fatalf("expected ErrInvalidLabel for unowned label, got %v", err)
	}

	// Reject \Deleted in labels.apply
	_, err = svc.ApplyLabels(context.Background(), 1, 10, "alice@example.test", LabelsApplyInput{
		UIDs:     []uint32{10},
		AddFlags: []string{`\Deleted`},
	})
	if !errors.Is(err, ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for \\Deleted flag, got %v", err)
	}
}

func TestMoveMessagesAndCreateDraft(t *testing.T) {
	fc := &fakeIMAPClient{}
	svc := New(Config{Dialer: fakeDialer{client: fc}})

	mv, err := svc.MoveMessages(context.Background(), 1, 10, "alice@example.test", MessagesMoveInput{
		Folder:       "INBOX",
		UIDs:         []uint32{5, 6},
		TargetFolder: "Archive",
	})
	if err != nil || mv.Moved != 2 || len(fc.moveCalls) != 1 || fc.moveCalls[0].dest != "Archive" {
		t.Fatalf("MoveMessages = %+v, err=%v, calls=%+v", mv, err, fc.moveCalls)
	}

	draft, err := svc.CreateDraft(context.Background(), 1, 10, "alice@example.test", DraftsCreateInput{
		To:       []string{`"Bob" <BOB@example.test>`},
		Subject:  "Draft Subject",
		TextBody: "Draft body",
	})
	if err != nil || draft.UID != 77 || fc.lastDraft.From != "alice@example.test" || !slices.Equal(fc.lastDraft.To, []string{"bob@example.test"}) {
		t.Fatalf("CreateDraft = %+v, err=%v, lastDraft=%+v", draft, err, fc.lastDraft)
	}
}

func TestCheckKnownRecipients(t *testing.T) {
	st := &fakeStore{
		known: map[string]string{
			"recent@example.test":  RecipientSourceRecent,
			"contact@example.test": RecipientSourceContact,
			"colleague@corp.test":  RecipientSourceDirectory,
		},
	}
	svc := New(Config{Store: st})

	out, err := svc.CheckKnownRecipients(context.Background(), 1, 10, RecipientsCheckKnownInput{
		Addresses: []string{
			`"Recent User" <RECENT@example.test>`,
			"contact@example.test",
			"colleague@corp.test",
			"stranger@outside.org",
		},
	})
	if err != nil {
		t.Fatalf("CheckKnownRecipients: %v", err)
	}
	if len(out.Results) != 4 {
		t.Fatalf("results len = %d, want 4", len(out.Results))
	}
	if !out.Results[0].Known || out.Results[0].Source != RecipientSourceRecent || out.Results[0].Address != "recent@example.test" {
		t.Fatalf("unexpected result[0]: %+v", out.Results[0])
	}
	if !out.Results[1].Known || out.Results[1].Source != RecipientSourceContact {
		t.Fatalf("unexpected result[1]: %+v", out.Results[1])
	}
	if !out.Results[2].Known || out.Results[2].Source != RecipientSourceDirectory {
		t.Fatalf("unexpected result[2]: %+v", out.Results[2])
	}
	if out.Results[3].Known || out.Results[3].Source != "" {
		t.Fatalf("unexpected result[3]: %+v", out.Results[3])
	}
}

func TestSendMessagePolicyRateLimitSentCopyAndRecent(t *testing.T) {
	fc := &fakeIMAPClient{}
	sub := &fakeMasterSubmitter{}
	st := &fakeStore{}
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	limiter := NewFixedWindowSendLimiter(1, time.Hour).WithClock(func() time.Time { return now })
	allowSend := true

	svc := New(Config{
		Dialer:          fakeDialer{client: fc},
		Submitter:       sub,
		MasterUser:      "urmail-master",
		MasterSecret:    "top-secret",
		Store:           st,
		SendRateLimiter: limiter,
		MaySend: func(context.Context, int64, int64) (bool, error) {
			return allowSend, nil
		},
		Now: func() time.Time { return now },
	})

	// 1. MaySend denied -> ErrSendDenied
	allowSend = false
	_, err := svc.SendMessage(context.Background(), 1, 10, "alice@example.test", MessagesSendInput{
		To: []string{"bob@example.test"}, Subject: "Hi", TextBody: "Hello",
	})
	if !errors.Is(err, ErrSendDenied) || len(sub.calls) != 0 {
		t.Fatalf("expected ErrSendDenied, got %v (calls=%d)", err, len(sub.calls))
	}

	// 2. Allowed send -> submits via SendAsMaster, saves Sent copy, records recent recipients
	allowSend = true
	res, err := svc.SendMessage(context.Background(), 1, 10, "alice@example.test", MessagesSendInput{
		To:       []string{`"Bob Smith" <bob@example.test>`},
		Cc:       []string{"carol@example.test"},
		Subject:  "Project Update",
		TextBody: "All good.",
	})
	if err != nil {
		t.Fatalf("SendMessage: %v", err)
	}
	if !res.SentCopySaved || res.Status != "sent" || !strings.HasPrefix(res.MessageID, "<urmail-") {
		t.Fatalf("unexpected SendMessage output: %+v", res)
	}
	if len(sub.calls) != 1 || sub.calls[0].fromAddress != "alice@example.test" || sub.calls[0].masterUser != "urmail-master" {
		t.Fatalf("unexpected master submit call: %+v", sub.calls)
	}
	if len(fc.sentCopies) != 1 {
		t.Fatalf("expected 1 sent copy saved, got %d", len(fc.sentCopies))
	}
	if len(st.recorded) != 2 || st.recorded[0].Email != "bob@example.test" || st.recorded[0].DisplayName != "Bob Smith" {
		t.Fatalf("unexpected recorded recent recipients: %+v", st.recorded)
	}

	// 3. Second send in same window hits rate limit
	_, err = svc.SendMessage(context.Background(), 1, 10, "alice@example.test", MessagesSendInput{
		To: []string{"bob@example.test"}, Subject: "Again", TextBody: "Rate limited",
	})
	var opErr *Error
	if !errors.As(err, &opErr) || opErr.Code != ErrRateLimited.Code || opErr.RetryAfter <= 0 {
		t.Fatalf("expected RATE_LIMITED with RetryAfter, got %v", err)
	}
}

func TestDeleteMessagesSoftAndPermanentPurge(t *testing.T) {
	fc := &fakeIMAPClient{
		folders:     []mailbox.Folder{{Name: "INBOX"}, {Name: "Trash", Flags: []string{`\Trash`}}},
		uidValidity: map[string]uint32{"INBOX": 4, "Trash": 5},
	}
	purger := &fakePurger{}
	svc := New(Config{Dialer: fakeDialer{client: fc}, Purger: purger})

	// 1. Soft delete from INBOX -> MoveToTrash
	soft, err := svc.DeleteMessages(context.Background(), 1, 10, "alice@example.test", MessagesDeleteInput{
		Folder:    "INBOX",
		UIDs:      []uint32{1, 2},
		Permanent: false,
	})
	if err != nil || soft.Permanent || soft.Deleted != 2 || soft.TrashFolder != "Trash" || len(fc.trashCalls) != 1 || len(fc.deleteCalls) != 0 {
		t.Fatalf("soft delete = %+v, err=%v", soft, err)
	}

	// 2. Soft delete already in Trash -> safe no-op, never expunges
	softTrash, err := svc.DeleteMessages(context.Background(), 1, 10, "alice@example.test", MessagesDeleteInput{
		Folder:    "Trash",
		UIDs:      []uint32{1},
		Permanent: false,
	})
	if err != nil || softTrash.Deleted != 0 || len(fc.deleteCalls) != 0 {
		t.Fatalf("soft delete in Trash should be no-op, got %+v err=%v deleteCalls=%d", softTrash, err, len(fc.deleteCalls))
	}

	// 3. Permanent delete -> DeleteMessages(expunge=true) + PurgeMessage for every UID
	perm, err := svc.DeleteMessages(context.Background(), 1, 10, "alice@example.test", MessagesDeleteInput{
		Folder:    "Trash",
		UIDs:      []uint32{1, 2},
		Permanent: true,
	})
	if err != nil || !perm.Permanent || perm.Deleted != 2 || len(fc.deleteCalls) != 1 || !fc.deleteCalls[0].expunge {
		t.Fatalf("permanent delete = %+v, err=%v", perm, err)
	}
	if len(purger.purged) != 2 {
		t.Fatalf("expected 2 AI purge calls, got %v", purger.purged)
	}

	// 4. Purge failure surfaces ErrAICleanupPending
	purger.err = errors.New("db down")
	_, err = svc.DeleteMessages(context.Background(), 1, 10, "alice@example.test", MessagesDeleteInput{
		Folder:    "INBOX",
		UIDs:      []uint32{3},
		Permanent: true,
	})
	if !errors.Is(err, ErrAICleanupPending) {
		t.Fatalf("expected ErrAICleanupPending, got %v", err)
	}
}

func TestDispatchValidation(t *testing.T) {
	svc := New(Config{})
	if _, err := svc.Dispatch(context.Background(), 0, 1, "a@b.test", OpFoldersList, nil); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for zero tenant, got %v", err)
	}
	if _, err := svc.Dispatch(context.Background(), 1, 1, "a@b.test", "unknown.op", nil); !errors.Is(err, ErrUnknownOp) {
		t.Fatalf("expected ErrUnknownOp, got %v", err)
	}
	if _, err := svc.Dispatch(context.Background(), 1, 1, "a@b.test", OpMessagesGet, json.RawMessage(`{bad`)); !errors.Is(err, ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for bad JSON, got %v", err)
	}
}
