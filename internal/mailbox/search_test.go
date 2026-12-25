package mailbox

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"testing"
)

func TestBuildSearchCriteria(t *testing.T) {
	cases := []struct {
		q    string
		want string
	}{
		{"", "ALL"},
		{"   ", "ALL"},
		{"unseen", "UNSEEN"},
		{"is:unseen", "UNSEEN"},
		{"IS:UNSEEN", "UNSEEN"},
		{"flagged", "FLAGGED"},
		{"is:flagged", "FLAGGED"},
		{"IS:FLAGGED", "FLAGGED"},
		{"is:flagged is:unseen", "FLAGGED UNSEEN"},
		{`from:alice@example.test`, `FROM "alice@example.test"`},
		{`subject:Invoice`, `SUBJECT "Invoice"`},
		{`text:refund`, `TEXT "refund"`},
		{`hello`, `OR SUBJECT "hello" FROM "hello"`},
		{`hello world`, `OR SUBJECT "hello world" FROM "hello world"`},
		{`from:bob is:unseen`, `FROM "bob" UNSEEN`},
		{`subject:"foo bar" from:z`, `SUBJECT "foo bar" FROM "z"`},
		{`invoice is:unseen`, `UNSEEN OR SUBJECT "invoice" FROM "invoice"`},
		{`from:"Alice \"A\""`, `FROM "Alice \"A\""`},
	}
	for _, tc := range cases {
		got, err := BuildSearchCriteria(tc.q)
		if err != nil {
			t.Fatalf("q=%q err=%v", tc.q, err)
		}
		if got != tc.want {
			t.Fatalf("q=%q\n got %q\nwant %q", tc.q, got, tc.want)
		}
	}
}

func TestBuildSearchCriteriaColonTokensAsBareText(t *testing.T) {
	cases := []struct {
		q    string
		want string
	}{
		{`Re: Q4 Report`, `OR SUBJECT "Re: Q4 Report" FROM "Re: Q4 Report"`},
		{`"Re: Q4 Report"`, `OR SUBJECT "Re: Q4 Report" FROM "Re: Q4 Report"`},
		{`Fwd: Budget`, `OR SUBJECT "Fwd: Budget" FROM "Fwd: Budget"`},
		{`14:30`, `OR SUBJECT "14:30" FROM "14:30"`},
		{`https://box.urmail.cn/mail`, `OR SUBJECT "https://box.urmail.cn/mail" FROM "https://box.urmail.cn/mail"`},
		{`or:x`, `OR SUBJECT "or:x" FROM "or:x"`},
		{`from:alice@example.test Re: Q4`, `FROM "alice@example.test" OR SUBJECT "Re: Q4" FROM "Re: Q4"`},
		{`会议: 14:30`, `OR SUBJECT "会议: 14:30" FROM "会议: 14:30"`},
	}
	for _, tc := range cases {
		got, err := BuildSearchCriteria(tc.q)
		if err != nil {
			t.Fatalf("q=%q unexpected err=%v", tc.q, err)
		}
		if got != tc.want {
			t.Fatalf("q=%q\n got %q\nwant %q", tc.q, got, tc.want)
		}
	}
}

func TestBuildSearchCriteriaRejects(t *testing.T) {
	bads := []string{
		"before:1",
		"has:attachments",
		"from:",
		"subject:",
		"text:",
		"\"unclosed",
		"a\nb",
		"a\x00b",
		strings.Repeat("x", MaxSearchQueryLen+1),
	}
	for _, q := range bads {
		_, err := BuildSearchCriteria(q)
		if !errors.Is(err, ErrInvalidSearchQuery) {
			t.Fatalf("q=%q err=%v, want ErrInvalidSearchQuery", q, err)
		}
	}
}

func TestBuildSearchCriteriaNoInjection(t *testing.T) {
	// Bare quote mid-token is rejected (unclosed / malformed), not passed through.
	if _, err := BuildSearchCriteria(`subject:a"b`); !errors.Is(err, ErrInvalidSearchQuery) {
		t.Fatalf("expected reject, got %v", err)
	}
	got, err := BuildSearchCriteria(`subject:"a\"b"`)
	if err != nil {
		t.Fatal(err)
	}
	if got != `SUBJECT "a\"b"` {
		t.Fatalf("not escaped: %q", got)
	}
	if strings.Contains(got, "\r") || strings.Contains(got, "\n") {
		t.Fatalf("newline in criteria: %q", got)
	}
}

func TestBuildSearchPlanLabelAndFilename(t *testing.T) {
	criteria, hasAtt, fn, _, err := buildSearchPlanWithMeta(`label:7 filename:.pdf invoice`)
	if err != nil {
		t.Fatal(err)
	}
	if !hasAtt || fn != ".pdf" {
		t.Fatalf("expected attachment filename filter, got hasAtt=%v fn=%q", hasAtt, fn)
	}
	if !strings.Contains(criteria, `KEYWORD $urmail_l_7`) || strings.Contains(criteria, `KEYWORD "`) {
		t.Fatalf("expected unquoted KEYWORD atom criterion, got: %q", criteria)
	}
	if _, _, _, _, err := buildSearchPlanWithMeta(`label:bad!name`); !errors.Is(err, ErrInvalidSearchQuery) {
		t.Fatalf("expected invalid label rejection, got %v", err)
	}
}

func TestSplitIMAPCriteriaLiterals(t *testing.T) {
	segs, lits, nonASCII := splitIMAPCriteriaLiterals(`UNDELETED OR SUBJECT "hello" FROM "hello"`)
	if nonASCII || len(lits) != 0 || len(segs) != 1 || segs[0] != `UNDELETED OR SUBJECT "hello" FROM "hello"` {
		t.Fatalf("ascii split = (%v, %v, %v)", segs, lits, nonASCII)
	}

	segs, lits, nonASCII = splitIMAPCriteriaLiterals(`UNDELETED OR SUBJECT "合同" FROM "合同"`)
	if !nonASCII || len(lits) != 2 || len(segs) != 3 {
		t.Fatalf("cjk split = (%v, %v, %v)", segs, lits, nonASCII)
	}
	if segs[0] != `UNDELETED OR SUBJECT {6}` || segs[1] != ` FROM {6}` || segs[2] != `` {
		t.Fatalf("unexpected segments: %#v", segs)
	}
	if string(lits[0]) != "合同" || string(lits[1]) != "合同" {
		t.Fatalf("unexpected literals: %q %q", lits[0], lits[1])
	}

	// Escaped quote inside non-ASCII string must be unescaped in the raw literal.
	segs, lits, nonASCII = splitIMAPCriteriaLiterals(`UNDELETED SUBJECT "中文\"测试" UNSEEN`)
	if !nonASCII || len(lits) != 1 || string(lits[0]) != `中文"测试` || segs[0] != fmt.Sprintf("UNDELETED SUBJECT {%d}", len(`中文"测试`)) || segs[1] != " UNSEEN" {
		t.Fatalf("escaped cjk split = (%#v, %q, %v)", segs, lits, nonASCII)
	}
}

// readIMAPCommandWithLiterals reads one RFC 3501 client command, enforcing that
// command text outside literals is strictly 7-bit ASCII and answering each
// synchronizing {N}\r\n literal with "+ Ready\r\n".
func readIMAPCommandWithLiterals(r *bufio.Reader, w *bufio.Writer) (headerLine string, literals []string, fullText string, err error) {
	var raw strings.Builder
	for {
		line, readErr := r.ReadString('\n')
		if readErr != nil {
			return "", nil, "", readErr
		}
		trimmed := strings.TrimRight(line, "\r\n")
		for i := 0; i < len(trimmed); i++ {
			if trimmed[i] >= 0x80 {
				return "", nil, "", fmt.Errorf("RFC 3501 violation: raw 8-bit byte 0x%02x in command line %q", trimmed[i], trimmed)
			}
		}
		if headerLine == "" {
			headerLine = trimmed
		}
		raw.WriteString(trimmed)
		litSize, hasLit := trailingLiteralSize(trimmed)
		if !hasLit {
			return headerLine, literals, raw.String(), nil
		}
		if _, err := io.WriteString(w, "+ Ready\r\n"); err != nil {
			return "", nil, "", err
		}
		if err := w.Flush(); err != nil {
			return "", nil, "", err
		}
		buf := make([]byte, litSize)
		if _, err := io.ReadFull(r, buf); err != nil {
			return "", nil, "", err
		}
		literals = append(literals, string(buf))
		raw.WriteString("<LIT:" + string(buf) + ">")
	}
}

func TestUIDSearchAndSortNonASCIILiterals(t *testing.T) {
	type capturedCmd struct {
		header   string
		literals []string
		full     string
	}
	ln, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	cmdCh := make(chan capturedCmd, 32)
	errCh := make(chan error, 8)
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
		for {
			hdr, lits, full, readErr := readIMAPCommandWithLiterals(r, w)
			if readErr != nil {
				if !errors.Is(readErr, io.EOF) {
					errCh <- readErr
				}
				return
			}
			fields := strings.Fields(hdr)
			if len(fields) == 0 {
				continue
			}
			tag := fields[0]
			switch {
			case strings.Contains(hdr, "SELECT"):
				_, _ = io.WriteString(w, "* OK [UIDVALIDITY 7] selected\r\n"+tag+" OK\r\n")
			case strings.Contains(hdr, "UID SEARCH"):
				cmdCh <- capturedCmd{header: hdr, literals: lits, full: full}
				_, _ = io.WriteString(w, "* SEARCH 42\r\n"+tag+" OK\r\n")
			case strings.Contains(hdr, "UID SORT"):
				cmdCh <- capturedCmd{header: hdr, literals: lits, full: full}
				_, _ = io.WriteString(w, "* SORT 42\r\n"+tag+" OK\r\n")
			case strings.Contains(hdr, "UID FETCH"):
				_, _ = io.WriteString(w, "* 1 FETCH (UID 42 FLAGS (\\Seen) RFC822.SIZE 120 ENVELOPE (NIL \"合同\" NIL NIL NIL NIL NIL NIL NIL NIL))\r\n"+tag+" OK\r\n")
			default:
				_, _ = io.WriteString(w, tag+" OK\r\n")
			}
			_ = w.Flush()
			if strings.Contains(hdr, "LOGOUT") {
				return
			}
		}
	}()

	client := dialTestClient(t, ln.Addr().String())

	// 1. Bare Chinese query -> UID SEARCH CHARSET UTF-8 with 2 synchronizing literals
	res, err := client.ListMessages(context.Background(), "INBOX", ListOpts{Query: "合同", Limit: 10})
	if err != nil || len(res.Messages) != 1 || res.Messages[0].UID != 42 {
		t.Fatalf("chinese bare search failed: res=%+v err=%v", res, err)
	}
	cmd := <-cmdCh
	if !strings.Contains(cmd.header, "UID SEARCH CHARSET UTF-8 UNDELETED OR SUBJECT {6}") {
		t.Fatalf("expected CHARSET UTF-8 + literal header, got %q", cmd.header)
	}
	if len(cmd.literals) != 2 || cmd.literals[0] != "合同" || cmd.literals[1] != "合同" {
		t.Fatalf("expected two '合同' literals, got %#v", cmd.literals)
	}

	// 2. Chinese query with UID SORT (size) -> UTF-8 + synchronizing literals
	res, err = client.ListMessages(context.Background(), "INBOX", ListOpts{Query: "subject:发票", SortBy: "size", SortDesc: true, Limit: 10})
	if err != nil || len(res.Messages) != 1 || res.Messages[0].UID != 42 || !res.ServerSorted {
		t.Fatalf("chinese sort search failed: res=%+v err=%v", res, err)
	}
	cmd = <-cmdCh
	if !strings.Contains(cmd.header, "UID SORT (REVERSE SIZE) UTF-8 UNDELETED SUBJECT {"+strconv.Itoa(len("发票"))+"}") {
		t.Fatalf("expected UID SORT literal header, got %q", cmd.header)
	}
	if len(cmd.literals) != 1 || cmd.literals[0] != "发票" {
		t.Fatalf("expected one '发票' literal, got %#v", cmd.literals)
	}

	// 3. Pure ASCII query -> stays single-line without CHARSET UTF-8 or literals
	res, err = client.ListMessages(context.Background(), "INBOX", ListOpts{Query: "invoice", Limit: 10})
	if err != nil || len(res.Messages) != 1 {
		t.Fatalf("ascii search failed: res=%+v err=%v", res, err)
	}
	cmd = <-cmdCh
	if strings.Contains(cmd.header, "CHARSET") || len(cmd.literals) != 0 {
		t.Fatalf("ascii search should not use CHARSET/literals: %+v", cmd)
	}

	select {
	case serverErr := <-errCh:
		t.Fatalf("mock IMAP server protocol error: %v", serverErr)
	default:
	}
}
