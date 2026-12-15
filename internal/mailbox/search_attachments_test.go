package mailbox

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAdvancedSearchGrammar(t *testing.T) {
	criteria, attachment, err := buildSearchPlan(`since:2024-02-29 before:2026-10-28 to:"Bob Smith" body:invoice has:attachment`)
	if err != nil || !attachment || criteria != `SINCE 29-Feb-2024 BEFORE 28-Oct-2026 TO "Bob Smith" BODY "invoice"` {
		t.Fatalf("%q %v %v", criteria, attachment, err)
	}
	for _, tc := range []struct {
		query string
		want  string
	}{
		{"is:unread", "UNSEEN"},
		{"unread", "UNSEEN"},
		{"is:starred", "FLAGGED"},
		{"starred", "FLAGGED"},
	} {
		if got, _, err := buildSearchPlan(tc.query); err != nil || got != tc.want {
			t.Fatalf("buildSearchPlan(%q) = (%q, %v), want %q", tc.query, got, err, tc.want)
		}
	}
	for _, query := range []string{`since:2025-02-29`, `since:0000-01-01`, `before:2026-1-01`, `has:attachments`, `to:`, `body:`, `before:"2026-10-28 OR ALL"`} {
		if _, _, err := buildSearchPlan(query); err == nil {
			t.Fatalf("accepted %q", query)
		}
	}
}

func TestMIMEAttachmentMetadata(t *testing.T) {
	cases := []struct {
		body string
		want bool
	}{
		{`("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 12 1 NIL NIL NIL)`, false},
		{`("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "invoice.pdf")) NIL)`, true},
		{`("IMAGE" "PNG" ("NAME" "logo.png") NIL NIL "BASE64" 20 NIL ("INLINE" NIL) NIL)`, true},
		{`("TEXT" "PLAIN" NIL NIL NIL "7BIT" 12 1 NIL ("INLINE" ("FILENAME" "notes.txt")) NIL)`, true},
		{`(("TEXT" "PLAIN" NIL NIL NIL "7BIT" 12 1 NIL NIL NIL)("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" NIL) NIL) "MIXED" ("BOUNDARY" "test") NIL NIL)`, true},
		{`(("TEXT" "PLAIN" NIL NIL NIL "7BIT" 12 1 NIL NIL NIL) "ALTERNATIVE" ("BOUNDARY" "attachment") NIL NIL)`, false},
	}
	for _, tc := range cases {
		if got := bodyStructureHasAttachment(tc.body, 0); got != tc.want {
			t.Fatalf("got %v for %s", got, tc.body)
		}
	}
}

func TestBodyStructureFilenameMatching(t *testing.T) {
	asciiDoc := `(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 12 1 NIL NIL NIL)("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "Invoice_2026.pdf")) NIL) "MIXED" ("BOUNDARY" "utf-base64-mixed") NIL NIL)`
	// Must NOT false-match raw BODYSTRUCTURE wire tokens like utf, base64, text, mixed, boundary.
	for _, falseNeedle := range []string{"utf", "base64", "text", "plain", "mixed", "boundary", "attachment", "filename"} {
		if bodyStructureMatchesAttachment(asciiDoc, falseNeedle) {
			t.Fatalf("filename:%s falsely matched raw BODYSTRUCTURE tokens", falseNeedle)
		}
	}
	for _, trueNeedle := range []string{"invoice", ".pdf", "2026"} {
		if !bodyStructureMatchesAttachment(asciiDoc, trueNeedle) {
			t.Fatalf("filename:%s should match %s", trueNeedle, asciiDoc)
		}
	}

	// RFC 2047 UTF-8 Base64 Chinese filename ("合同2026.pdf")
	rfc2047UTF8 := `("APPLICATION" "PDF" ("NAME" "=?UTF-8?B?5ZCI5ZCMMjAyNi5wZGY=?=") NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "=?UTF-8?B?5ZCI5ZCMMjAyNi5wZGY=?=")) NIL)`
	if !bodyStructureMatchesAttachment(rfc2047UTF8, "合同") || !bodyStructureMatchesAttachment(rfc2047UTF8, "2026.pdf") {
		t.Fatalf("failed to match RFC 2047 UTF-8 Chinese filename")
	}
	if bodyStructureMatchesAttachment(rfc2047UTF8, "utf") {
		t.Fatalf("RFC 2047 charset token 'utf' must not match decoded filename")
	}

	// RFC 2047 GBK Base64 Chinese filename ("合同.pdf")
	rfc2047GBK := `("APPLICATION" "PDF" ("NAME" "=?GBK?B?us/NrC5wZGY=?=") NIL NIL "BASE64" 120 NIL ("ATTACHMENT" NIL) NIL)`
	if !bodyStructureMatchesAttachment(rfc2047GBK, "合同") {
		t.Fatalf("failed to match RFC 2047 GBK Chinese filename")
	}

	// RFC 2231 single extended param ("合同.pdf")
	rfc2231Single := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME*" "UTF-8''%E5%90%88%E5%90%8C.pdf")) NIL)`
	if !bodyStructureMatchesAttachment(rfc2231Single, "合同") {
		t.Fatalf("failed to match RFC 2231 FILENAME* Chinese filename")
	}
	if bodyStructureMatchesAttachment(rfc2231Single, "utf") {
		t.Fatalf("RFC 2231 charset token 'utf' must not match decoded filename")
	}

	// RFC 2231 split continuations with mixed encoded + literal part (preserving '+' and '%')
	rfc2231Cont := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME*0*" "UTF-8''%E5%90%88" "FILENAME*1*" "%E5%90%8C+A" "FILENAME*2" "_100%.pdf")) NIL)`
	if !bodyStructureMatchesAttachment(rfc2231Cont, "合同+a_100%.pdf") {
		t.Fatalf("failed to match RFC 2231 continuation filename")
	}

	// RFC 2231 GBK charset ("合同.pdf")
	rfc2231GBK := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME*" "gbk''%BA%CF%CD%AC.pdf")) NIL)`
	if !bodyStructureMatchesAttachment(rfc2231GBK, "合同") {
		t.Fatalf("failed to match RFC 2231 GBK filename")
	}
}

// expandTestUIDSet expands an IMAP UID set like "1:5,8,10:12" for mock servers.
func expandTestUIDSet(set string) []uint32 {
	var out []uint32
	for _, part := range strings.Split(set, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if a, b, ok := strings.Cut(part, ":"); ok {
			start, _ := strconv.ParseUint(a, 10, 32)
			end, _ := strconv.ParseUint(b, 10, 32)
			if start > end {
				start, end = end, start
			}
			for u := start; u <= end; u++ {
				out = append(out, uint32(u))
			}
			continue
		}
		u, err := strconv.ParseUint(part, 10, 32)
		if err == nil {
			out = append(out, uint32(u))
		}
	}
	return out
}

func startLargeAttachmentIMAPServer(t *testing.T, totalUIDs uint32, bodyStructFor func(folder string, uid uint32) string) (addr string, bodyStructBatches, dateHeaderFetches *atomic.Int64) {
	t.Helper()
	ln, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	var bsBatches, dateFetches atomic.Int64
	var inboxSearchLine strings.Builder
	inboxSearchLine.WriteString("* SEARCH")
	for u := uint32(1); u <= totalUIDs; u++ {
		inboxSearchLine.WriteByte(' ')
		inboxSearchLine.WriteString(strconv.FormatUint(uint64(u), 10))
	}
	inboxSearch := inboxSearchLine.String()

	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer conn.Close()
		w := bufio.NewWriter(conn)
		r := bufio.NewReader(conn)
		_, _ = io.WriteString(w, "* OK ready\r\n")
		_ = w.Flush()
		selected := "INBOX"
		for {
			line, readErr := r.ReadString('\n')
			if readErr != nil {
				return
			}
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			tag := fields[0]
			switch {
			case strings.Contains(line, " LIST "):
				_, _ = io.WriteString(w, "* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n* LIST (\\HasNoChildren \\Sent) \"/\" \"Sent\"\r\n"+tag+" OK\r\n")
			case strings.Contains(line, "SELECT"):
				if strings.Contains(line, "Sent") {
					selected = "Sent"
					_, _ = io.WriteString(w, "* OK [UIDVALIDITY 19] selected\r\n"+tag+" OK\r\n")
				} else {
					selected = "INBOX"
					_, _ = io.WriteString(w, "* OK [UIDVALIDITY 7] selected\r\n"+tag+" OK\r\n")
				}
			case strings.Contains(line, "UID SEARCH"):
				if selected == "Sent" {
					_, _ = io.WriteString(w, "* SEARCH 1 2 3 4 5\r\n"+tag+" OK\r\n")
				} else {
					_, _ = io.WriteString(w, inboxSearch+"\r\n"+tag+" OK\r\n")
				}
			case strings.Contains(line, "(UID BODYSTRUCTURE)"):
				bsBatches.Add(1)
				uids := expandTestUIDSet(fields[3])
				for _, u := range uids {
					_, _ = fmt.Fprintf(w, "* 1 FETCH (UID %d BODYSTRUCTURE %s)\r\n", u, bodyStructFor(selected, u))
				}
				_, _ = io.WriteString(w, tag+" OK\r\n")
			case strings.Contains(line, "(UID BODY.PEEK[HEADER.FIELDS (DATE)])"):
				dateFetches.Add(1)
				uids := expandTestUIDSet(fields[3])
				for _, u := range uids {
					_, _ = fmt.Fprintf(w, "* 1 FETCH (UID %d BODY[HEADER.FIELDS (DATE)] \"Date: Tue, 1 Dec 2026 10:00:00 +0000\\r\\n\\r\\n\")\r\n", u)
				}
				_, _ = io.WriteString(w, tag+" OK\r\n")
			case strings.Contains(line, "UID FETCH"):
				uids := expandTestUIDSet(fields[3])
				for _, u := range uids {
					bs := bodyStructFor(selected, u)
					_, _ = fmt.Fprintf(w, "* 1 FETCH (UID %d FLAGS (\\Seen) RFC822.SIZE 128 ENVELOPE (\"Tue, 1 Dec 2026 10:00:00 +0000\" \"Msg %d\" NIL NIL NIL NIL NIL NIL NIL NIL) BODYSTRUCTURE %s)\r\n", u, u, bs)
				}
				_, _ = io.WriteString(w, tag+" OK\r\n")
			default:
				_, _ = io.WriteString(w, tag+" OK\r\n")
			}
			_ = w.Flush()
			if strings.Contains(line, "LOGOUT") {
				return
			}
		}
	}()
	return ln.Addr().String(), &bsBatches, &dateFetches
}

func TestListMessagesLargeMailboxAttachmentPaginationAndEarlyExit(t *testing.T) {
	const totalUIDs uint32 = 25000 // > old 20,000 hard error cap
	plainBS := `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 12 1 NIL NIL NIL)`
	attBS := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "report.pdf")) NIL)`
	cnAttBS := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "=?UTF-8?B?5ZCI5ZCMMjAyNi5wZGY=?=")) NIL)`

	addr, bsBatches, dateFetches := startLargeAttachmentIMAPServer(t, totalUIDs, func(_ string, uid uint32) string {
		if uid == 24995 || uid == 24905 {
			return cnAttBS
		}
		if uid%10 == 0 {
			return attBS
		}
		return plainBS
	})

	client := dialTestClient(t, addr)

	// Page 1: newest-first has:attachment on 25,000-message inbox with sort=date desc.
	res1, err := client.ListMessages(context.Background(), "INBOX", ListOpts{
		Query:    "has:attachment",
		SortBy:   "date",
		SortDesc: true,
		Limit:    50,
	})
	if err != nil {
		t.Fatalf("page 1 has:attachment failed on 25k mailbox: %v", err)
	}
	if len(res1.Messages) != 50 {
		t.Fatalf("page 1 count = %d, want 50", len(res1.Messages))
	}
	if res1.Messages[0].UID != 25000 || res1.Messages[1].UID != 24995 {
		t.Fatalf("expected newest-first attachment UIDs [25000, 24995, ...], got [%d, %d]", res1.Messages[0].UID, res1.Messages[1].UID)
	}
	if res1.NextCursor == 0 || !res1.Truncated {
		t.Fatalf("expected NextCursor>0 and Truncated=true, got next=%d truncated=%v", res1.NextCursor, res1.Truncated)
	}
	if gotBatches := bsBatches.Load(); gotBatches > 2 {
		t.Fatalf("expected early exit in <=2 batches of 500, scanned %d batches", gotBatches)
	}
	if gotDate := dateFetches.Load(); gotDate != 0 {
		t.Fatalf("must not fetch all 25k date headers on paginated attachment scan, got %d batches", gotDate)
	}

	// Page 2 anchored by NextCursor must continue seamlessly with zero duplicates/skips.
	bsBatches.Store(0)
	res2, err := client.ListMessages(context.Background(), "INBOX", ListOpts{
		Query:     "has:attachment",
		SortBy:    "date",
		SortDesc:  true,
		Limit:     50,
		CursorUID: res1.NextCursor,
	})
	if err != nil {
		t.Fatalf("page 2 has:attachment failed: %v", err)
	}
	if len(res2.Messages) != 50 {
		t.Fatalf("page 2 count = %d, want 50", len(res2.Messages))
	}
	if res2.Messages[0].UID >= res1.Messages[len(res1.Messages)-1].UID {
		t.Fatalf("page 2 overlaps page 1: page1_last=%d page2_first=%d", res1.Messages[len(res1.Messages)-1].UID, res2.Messages[0].UID)
	}
	if gotBatches := bsBatches.Load(); gotBatches > 2 {
		t.Fatalf("page 2 expected early exit in <=2 batches, scanned %d batches", gotBatches)
	}

	// Chinese filename:合同 on 25,000-message inbox must find decoded RFC 2047 filenames and NOT false-match raw BODYSTRUCTURE.
	resCN, err := client.ListMessages(context.Background(), "INBOX", ListOpts{
		Query:    "filename:合同",
		SortBy:   "date",
		SortDesc: true,
		Limit:    2,
	})
	if err != nil {
		t.Fatalf("filename:合同 failed: %v", err)
	}
	if len(resCN.Messages) != 2 || resCN.Messages[0].UID != 24995 || resCN.Messages[1].UID != 24905 {
		t.Fatalf("filename:合同 returned %+v, want UIDs [24995, 24905]", resCN.Messages)
	}

	// Raw wire token filename:utf must NOT match UTF-8 charset / RFC 2047 headers.
	resFalse, err := client.ListMessages(context.Background(), "INBOX", ListOpts{
		Query:    "filename:utf",
		SortBy:   "date",
		SortDesc: true,
		Limit:    10,
	})
	if err != nil {
		t.Fatalf("filename:utf failed: %v", err)
	}
	if len(resFalse.Messages) != 0 {
		t.Fatalf("filename:utf falsely matched %d messages", len(resFalse.Messages))
	}
}

func TestSearchAllLargeInboxHasAttachmentNotDropped(t *testing.T) {
	const totalUIDs uint32 = 25000
	plainBS := `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 12 1 NIL NIL NIL)`
	attBS := `("APPLICATION" "PDF" NIL NIL NIL "BASE64" 120 NIL ("ATTACHMENT" ("FILENAME" "doc.pdf")) NIL)`

	addr, _, _ := startLargeAttachmentIMAPServer(t, totalUIDs, func(folder string, uid uint32) string {
		if folder == "Sent" && uid == 5 {
			return attBS
		}
		if folder == "INBOX" && uid%10 == 0 {
			return attBS
		}
		return plainBS
	})

	client := dialTestClient(t, addr)
	merged, truncated, err := SearchAllSorted(context.Background(), client, "has:attachment", nil, 10, false, "date", true)
	if err != nil {
		t.Fatalf("SearchAllSorted failed: %v", err)
	}
	if !truncated {
		t.Fatalf("expected truncated=true for large inbox with more attachments")
	}
	var inboxHits, sentHits int
	for _, m := range merged {
		switch m.Folder {
		case "INBOX":
			inboxHits++
		case "Sent":
			sentHits++
		}
	}
	if inboxHits != 10 || sentHits != 1 {
		t.Fatalf("expected 10 INBOX hits and 1 Sent hit (INBOX must not be dropped!), got inbox=%d sent=%d", inboxHits, sentHits)
	}
}
