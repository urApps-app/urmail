package mailbox

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestListFoldersWithLiteralNameDoesNotSwallowTaggedOK(t *testing.T) {
	client, server := net.Pipe()
	defer func() { _ = client.Close() }()
	go func() {
		defer func() { _ = server.Close() }()
		r := bufio.NewReader(server)
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		tag := strings.Fields(line)[0]
		litName := `Foo"Bar`
		_, _ = fmt.Fprintf(server, "* LIST (\\HasNoChildren) \"/\" INBOX\r\n")
		_, _ = fmt.Fprintf(server, "* LIST (\\HasNoChildren) \"/\" {%d}\r\n%s\r\n", len(litName), litName)
		_, _ = fmt.Fprintf(server, "%s OK List completed\r\n", tag)
	}()

	c := &imapConn{conn: client, r: bufio.NewReader(client), timeout: time.Second}
	folders, err := c.ListFolders(context.Background())
	if err != nil {
		t.Fatalf("ListFolders failed: %v", err)
	}
	if len(folders) != 2 || folders[0].Name != "INBOX" || folders[1].Name != `Foo"Bar` {
		t.Fatalf("folders = %+v, want [INBOX, Foo\"Bar]", folders)
	}
}

func TestReadLogicalLinePreservesRawNonUTF8LiteralBytes(t *testing.T) {
	gbk := []byte{0xc4, 0xe3, 0xba, 0xc3} // "你好" in GBK (invalid UTF-8)
	var wire bytes.Buffer
	fmt.Fprintf(&wire, "* 1 FETCH (UID 1 BODY[HEADER] {%d}\r\n", len(gbk))
	wire.Write(gbk)
	wire.WriteString(")\r\nA1 OK Fetch done\r\n")

	c := &imapConn{r: bufio.NewReader(&wire)}
	line, err := c.readLogicalLine()
	if err != nil {
		t.Fatalf("readLogicalLine: %v", err)
	}
	payload, ok := extractFetchPayload(line)
	if !ok {
		t.Fatalf("extractFetchPayload failed for %q", line)
	}
	attrs := parseFetchAttrs(payload)
	got := []byte(nstring(attrs["BODY[HEADER]"]))
	if !bytes.Equal(got, gbk) {
		t.Fatalf("literal bytes = %x, want %x", got, gbk)
	}
	nextLine, err := c.readLogicalLine()
	if err != nil || nextLine != "A1 OK Fetch done" {
		t.Fatalf("next line = (%q, %v), want A1 OK Fetch done", nextLine, err)
	}
}

func TestTrailingLiteralSizeRejectsStatusLinesAndMalformedTokens(t *testing.T) {
	valid := []struct {
		line string
		want int
	}{
		{`* 1 FETCH (BODY[] {10}`, 10},
		{`* LIST (\HasNoChildren) "/" {8}`, 8},
		{`A4 APPEND "Drafts" (\Draft) {123}`, 123},
		{`({0}`, 0},
	}
	for _, tc := range valid {
		got, ok := trailingLiteralSize(tc.line)
		if !ok || got != tc.want {
			t.Fatalf("trailingLiteralSize(%q) = (%d, %v), want (%d, true)", tc.line, got, ok, tc.want)
		}
	}

	invalid := []string{
		`* OK Welcome {5}`,
		`* NO Mailbox busy {5}`,
		`* BAD Syntax {5}`,
		`* BYE Logging out {5}`,
		`* PREAUTH Ready {5}`,
		`A1 OK Logged in {5}`,
		`A1 NO Denied {5}`,
		`A1 BAD Parse error {5}`,
		`* 1 FETCH (SUBJECT foo{5}`,
		`* 1 FETCH (BODY[] {-5}`,
		`* 1 FETCH (BODY[] {+5}`,
		`* 1 FETCH (BODY[] {}`,
	}
	for _, line := range invalid {
		if n, ok := trailingLiteralSize(line); ok {
			t.Fatalf("trailingLiteralSize(%q) = (%d, true), want false", line, n)
		}
	}
}

func TestUIDFetchBodyOversizedLiteralErrorsAndDiscardsConn(t *testing.T) {
	client, server := net.Pipe()
	defer func() { _ = server.Close() }()
	go func() {
		r := bufio.NewReader(server)
		_, err := r.ReadString('\n')
		if err != nil {
			return
		}
		_, _ = io.WriteString(server, fmt.Sprintf("* 1 FETCH (UID 7 BODY[] {%d}\r\n", maxIMAPLiteral+1))
	}()

	c := &imapConn{conn: client, r: bufio.NewReader(client), timeout: time.Second}
	body, err := c.uidFetchBody(context.Background(), 7)
	if err == nil || body != nil {
		t.Fatalf("uidFetchBody oversized literal = (%d bytes, %v), want explicit error", len(body), err)
	}
	if !c.closed {
		t.Fatal("expected desynchronized IMAP connection to be discarded on oversized literal error")
	}
}

func TestReadLogicalLineContinuationWithOKTokenBeforeLiteral(t *testing.T) {
	// Post-literal continuation fragment whose 2nd token is "OK" followed by a
	// second literal must NOT be misclassified as an IMAP tagged status line.
	wire := "* 1 FETCH (UID 1 ENVELOPE (NIL {5}\r\nhello NIL OK {3}\r\nbar))\r\nA1 OK Fetch done\r\n"
	c := &imapConn{r: bufio.NewReader(strings.NewReader(wire))}
	line, err := c.readLogicalLine()
	if err != nil {
		t.Fatalf("readLogicalLine: %v", err)
	}
	want := `* 1 FETCH (UID 1 ENVELOPE (NIL "hello" NIL OK "bar"))`
	if line != want {
		t.Fatalf("logical line = %q, want %q", line, want)
	}
	nextLine, err := c.readLogicalLine()
	if err != nil || nextLine != "A1 OK Fetch done" {
		t.Fatalf("next line = (%q, %v), want A1 OK Fetch done", nextLine, err)
	}
}
