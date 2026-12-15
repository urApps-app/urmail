package mailops

import "time"

// Input/output safety caps enforced by core:mail@1.
const (
	DefaultSearchLimit     = 20
	MaxSearchLimit         = 50
	DefaultMessageBodyCap  = 32 << 10 // 32 KiB
	MaxMessageBodyBytes    = 64 << 10 // 64 KiB
	DefaultThreadLimit     = 20
	MaxThreadMembers       = 50
	DefaultThreadBodyCap   = 8 << 10  // 8 KiB per thread message
	MaxThreadBodyBytes     = 16 << 10 // 16 KiB per thread message
	MaxUIDsPerCall         = 50
	MaxCheckRecipients     = 50
	MaxSendRecipients      = 50
	MaxSubjectRunes        = 998
	MaxSendBodyBytes       = 256 << 10 // 256 KiB
	MaxDraftBodyBytes      = 256 << 10 // 256 KiB
	MaxSnippetBytes        = 400
	MaxFolderStatusQueries = 20
	DefaultSendRatePerHour = 30
)

// Known recipient source values.
const (
	RecipientSourceRecent    = "recent"
	RecipientSourceContact   = "contact"
	RecipientSourceDirectory = "directory"
)

// AddressItem is a normalized email participant.
type AddressItem struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
}

// FolderItem describes one IMAP folder.
type FolderItem struct {
	Name        string   `json:"name"`
	Delimiter   string   `json:"delimiter,omitempty"`
	Flags       []string `json:"flags,omitempty"`
	TotalCount  int      `json:"total_count"`
	UnreadCount int      `json:"unread_count"`
}

// FoldersListOutput is the response for folders.list.
type FoldersListOutput struct {
	Folders []FolderItem `json:"folders"`
}

// MessagesSearchInput is the request for messages.search.
type MessagesSearchInput struct {
	Query             string   `json:"query,omitempty"`
	Folder            string   `json:"folder,omitempty"`
	Folders           []string `json:"folders,omitempty"`
	Limit             int      `json:"limit,omitempty"`
	Offset            int      `json:"offset,omitempty"`
	UnreadOnly        bool     `json:"unread_only,omitempty"`
	StarredOnly       bool     `json:"starred_only,omitempty"`
	IncludeSubfolders bool     `json:"include_subfolders,omitempty"`
}

// MessageSummaryItem is a bounded envelope summary returned by messages.search.
type MessageSummaryItem struct {
	UID            uint32        `json:"uid"`
	UIDValidity    uint32        `json:"uid_validity,omitempty"`
	Folder         string        `json:"folder"`
	MessageID      string        `json:"message_id,omitempty"`
	InReplyTo      string        `json:"in_reply_to,omitempty"`
	From           []AddressItem `json:"from,omitempty"`
	To             []AddressItem `json:"to,omitempty"`
	Subject        string        `json:"subject"`
	Snippet        string        `json:"snippet,omitempty"`
	Date           *time.Time    `json:"date,omitempty"`
	Flags          []string      `json:"flags,omitempty"`
	Labels         []string      `json:"labels,omitempty"`
	Seen           bool          `json:"seen"`
	Flagged        bool          `json:"flagged"`
	HasAttachments bool          `json:"has_attachments"`
	Size           int64         `json:"size,omitempty"`
}

// MessagesSearchOutput is the response for messages.search.
type MessagesSearchOutput struct {
	Messages  []MessageSummaryItem `json:"messages"`
	Total     int                  `json:"total"`
	Truncated bool                 `json:"truncated,omitempty"`
	HasMore   bool                 `json:"has_more,omitempty"`
}

// MessagesGetInput is the request for messages.get.
type MessagesGetInput struct {
	Folder       string `json:"folder,omitempty"`
	UID          uint32 `json:"uid"`
	MaxBodyBytes int    `json:"max_body_bytes,omitempty"`
}

// AttachmentItem describes attachment metadata (never raw binary bytes).
type AttachmentItem struct {
	PartID      string `json:"part_id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	SizeBytes   int64  `json:"size_bytes"`
	Inline      bool   `json:"inline,omitempty"`
}

// MessagesGetOutput is the response for messages.get.
type MessagesGetOutput struct {
	UID           uint32           `json:"uid"`
	UIDValidity   uint32           `json:"uid_validity,omitempty"`
	Folder        string           `json:"folder"`
	MessageID     string           `json:"message_id,omitempty"`
	InReplyTo     string           `json:"in_reply_to,omitempty"`
	From          []AddressItem    `json:"from,omitempty"`
	To            []AddressItem    `json:"to,omitempty"`
	Cc            []AddressItem    `json:"cc,omitempty"`
	ReplyTo       []AddressItem    `json:"reply_to,omitempty"`
	Subject       string           `json:"subject"`
	Date          *time.Time       `json:"date,omitempty"`
	Flags         []string         `json:"flags,omitempty"`
	Labels        []string         `json:"labels,omitempty"`
	Seen          bool             `json:"seen"`
	Flagged       bool             `json:"flagged"`
	TextBody      string           `json:"text_body"`
	BodyTruncated bool             `json:"body_truncated,omitempty"`
	Attachments   []AttachmentItem `json:"attachments"`
}

// ThreadsGetInput is the request for threads.get.
type ThreadsGetInput struct {
	Folder       string `json:"folder,omitempty"`
	UID          uint32 `json:"uid"`
	Limit        int    `json:"limit,omitempty"`
	Before       string `json:"before,omitempty"`
	MaxBodyBytes int    `json:"max_body_bytes,omitempty"`
}

// ThreadMessageItem is one message in a thread response.
type ThreadMessageItem struct {
	UID           uint32           `json:"uid"`
	UIDValidity   uint32           `json:"uid_validity,omitempty"`
	Folder        string           `json:"folder"`
	MessageID     string           `json:"message_id,omitempty"`
	InReplyTo     string           `json:"in_reply_to,omitempty"`
	From          []AddressItem    `json:"from,omitempty"`
	To            []AddressItem    `json:"to,omitempty"`
	Cc            []AddressItem    `json:"cc,omitempty"`
	Subject       string           `json:"subject"`
	Date          *time.Time       `json:"date,omitempty"`
	Flags         []string         `json:"flags,omitempty"`
	Labels        []string         `json:"labels,omitempty"`
	Seen          bool             `json:"seen"`
	Flagged       bool             `json:"flagged"`
	TextBody      string           `json:"text_body"`
	BodyTruncated bool             `json:"body_truncated,omitempty"`
	Attachments   []AttachmentItem `json:"attachments"`
}

// ThreadsGetOutput is the response for threads.get.
type ThreadsGetOutput struct {
	ThreadID     uint32              `json:"thread_id"`
	Total        int                 `json:"total"`
	UnreadCount  int                 `json:"unread_count"`
	Scope        string              `json:"scope,omitempty"`
	HasMoreOlder bool                `json:"has_more_older,omitempty"`
	Oldest       string              `json:"oldest,omitempty"`
	Messages     []ThreadMessageItem `json:"messages"`
}

// LabelItem describes a custom mailbox label backed by PG labels + IMAP keyword.
type LabelItem struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	ColorIdx int32  `json:"color_idx"`
	Sort     int32  `json:"sort"`
	Keyword  string `json:"keyword"`
}

// LabelsListOutput is the response for labels.list.
type LabelsListOutput struct {
	Labels []LabelItem `json:"labels"`
}

// LabelsApplyInput is the request for labels.apply.
// AddLabels / RemoveLabels accept custom label keywords ("$urmail_l_<id>") or
// numeric label IDs ("12"); AddFlags / RemoveFlags accept standard safe IMAP
// flags (\Seen, \Flagged, \Answered, $Forwarded). \Deleted is forbidden here.
type LabelsApplyInput struct {
	Folder       string   `json:"folder,omitempty"`
	UIDs         []uint32 `json:"uids"`
	AddLabels    []string `json:"add_labels,omitempty"`
	RemoveLabels []string `json:"remove_labels,omitempty"`
	AddFlags     []string `json:"add_flags,omitempty"`
	RemoveFlags  []string `json:"remove_flags,omitempty"`
}

// LabelsApplyOutput is the response for labels.apply.
type LabelsApplyOutput struct {
	Folder       string   `json:"folder"`
	Updated      int      `json:"updated"`
	AddedFlags   []string `json:"added_flags,omitempty"`
	RemovedFlags []string `json:"removed_flags,omitempty"`
}

// MessagesMoveInput is the request for messages.move.
type MessagesMoveInput struct {
	Folder       string   `json:"folder,omitempty"`
	UIDs         []uint32 `json:"uids"`
	TargetFolder string   `json:"target_folder"`
}

// MessagesMoveOutput is the response for messages.move.
type MessagesMoveOutput struct {
	Folder                 string   `json:"folder"`
	TargetFolder           string   `json:"target_folder"`
	Moved                  int      `json:"moved"`
	DestinationUIDs        []uint32 `json:"destination_uids,omitempty"`
	DestinationUIDValidity uint32   `json:"destination_uid_validity,omitempty"`
}

// DraftsCreateInput is the request for drafts.create.
type DraftsCreateInput struct {
	To                 []string `json:"to,omitempty"`
	Cc                 []string `json:"cc,omitempty"`
	Bcc                []string `json:"bcc,omitempty"`
	Subject            string   `json:"subject"`
	TextBody           string   `json:"text_body,omitempty"`
	HTMLBody           string   `json:"html_body,omitempty"`
	InReplyTo          string   `json:"in_reply_to,omitempty"`
	References         string   `json:"references,omitempty"`
	ReplaceUID         uint32   `json:"replace_uid,omitempty"`
	ReplaceUIDValidity uint32   `json:"replace_uid_validity,omitempty"`
}

// DraftsCreateOutput is the response for drafts.create.
type DraftsCreateOutput struct {
	Folder         string `json:"folder"`
	UID            uint32 `json:"uid"`
	UIDValidity    uint32 `json:"uid_validity"`
	CleanupPending bool   `json:"cleanup_pending,omitempty"`
}

// RecipientsCheckKnownInput is the request for recipients.check_known.
type RecipientsCheckKnownInput struct {
	Addresses []string `json:"addresses"`
}

// KnownRecipientItem reports whether a single address is known to the mailbox.
type KnownRecipientItem struct {
	Address string `json:"address"`
	Known   bool   `json:"known"`
	Source  string `json:"source,omitempty"`
}

// RecipientsCheckKnownOutput is the response for recipients.check_known.
type RecipientsCheckKnownOutput struct {
	Results []KnownRecipientItem `json:"results"`
}

// MessagesSendInput is the request for messages.send.
type MessagesSendInput struct {
	To         []string `json:"to"`
	Cc         []string `json:"cc,omitempty"`
	Bcc        []string `json:"bcc,omitempty"`
	Subject    string   `json:"subject"`
	TextBody   string   `json:"text_body,omitempty"`
	HTMLBody   string   `json:"html_body,omitempty"`
	InReplyTo  string   `json:"in_reply_to,omitempty"`
	References string   `json:"references,omitempty"`
	ReplyTo    string   `json:"reply_to,omitempty"`
}

// MessagesSendOutput is the response for messages.send.
type MessagesSendOutput struct {
	MessageID     string `json:"message_id"`
	Status        string `json:"status"`
	SentCopySaved bool   `json:"sent_copy_saved"`
}

// MessagesDeleteInput is the request for messages.delete.
type MessagesDeleteInput struct {
	Folder    string   `json:"folder,omitempty"`
	UIDs      []uint32 `json:"uids"`
	Permanent bool     `json:"permanent,omitempty"`
}

// MessagesDeleteOutput is the response for messages.delete.
type MessagesDeleteOutput struct {
	Folder      string `json:"folder"`
	Deleted     int    `json:"deleted"`
	Permanent   bool   `json:"permanent"`
	TrashFolder string `json:"trash_folder,omitempty"`
}
