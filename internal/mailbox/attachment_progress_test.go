package mailbox

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestSparseAttachmentCursorAdvancesOnEmptyPage(t *testing.T) {
	addr, batches, _ := startLargeAttachmentIMAPServer(t, 25000, func(_ string, uid uint32) string {
		if uid == 100 {
			return `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "report.pdf")) NIL)`
		}
		return `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 12 1 NIL NIL NIL)`
	})
	client := dialTestClient(t, addr)
	ctx := context.Background()
	opts := ListOpts{Query: "filename:report", SortBy: "date", SortDesc: true, Limit: 50}
	res, err := client.ListMessages(withAttachmentScanBudget(ctx, time.Nanosecond), "INBOX", opts)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Truncated || len(res.Messages) != 0 || res.NextCursor == 0 || batches.Load() != 1 {
		t.Fatalf("missing progress: %#v", res)
	}
	for step := 1; step <= 50; step++ {
		opts.CursorUID = res.NextCursor
		res, err = client.ListMessages(withAttachmentScanBudget(ctx, time.Nanosecond), "INBOX", opts)
		if err != nil {
			t.Fatal(err)
		}
		if res.NextCursor == 0 {
			break
		}
		if res.NextCursor >= opts.CursorUID {
			t.Fatal("cursor did not advance")
		}
	}
	if res.Truncated || len(res.Messages) != 1 || res.Messages[0].UID != 100 {
		t.Fatalf("missing sparse hit: %#v", res)
	}
}

func TestDraftReplayFetchesFullBodyOnce(t *testing.T) {
	for _, count := range []int{0, 1, 10} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			draft := Outgoing{To: []string{"to@example.test"}, Bcc: []string{"hidden@example.test"}, Text: "test"}
			for i := 0; i < count; i++ {
				draft.Attachments = append(draft.Attachments, OutgoingAttachment{Filename: fmt.Sprintf("file%d.bin", i), ContentType: "application/octet-stream", Content: []byte{0, 255, byte(i)}})
			}
			raw := BuildDraftMIME("owner@example.test", draft)
			addr, cmds := startPreviewServer(t, []uint32{7}, map[uint32][]byte{7: []byte(raw)}, 0)
			client := dialTestClient(t, addr)
			got, err := OutgoingFromDraft(context.Background(), client, "Drafts", 7)
			if err != nil || len(got.Bcc) != 1 || len(got.Attachments) != count {
				t.Fatalf("err=%v bcc=%d parts=%d", err, len(got.Bcc), len(got.Attachments))
			}
			for i, part := range got.Attachments {
				if !bytes.Equal(part.Content, draft.Attachments[i].Content) {
					t.Fatal("corrupt attachment")
				}
			}
			full := 0
			for len(cmds) > 0 {
				if strings.Contains(<-cmds, "(BODY.PEEK[])") {
					full++
				}
			}
			if full != 1 {
				t.Fatalf("full body reads=%d", full)
			}
		})
	}
}
