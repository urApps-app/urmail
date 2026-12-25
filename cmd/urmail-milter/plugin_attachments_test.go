package main

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/mailspam"
)

func hdrs(contentType string) []mailspam.Header {
	return []mailspam.Header{{Name: "From", Value: "a@x.test"}, {Name: "Content-Type", Value: contentType}}
}

func TestExtractHookAttachmentsParsesBase64AndSkipsBodies(t *testing.T) {
	payload := "MZ-fake-binary"
	body := "--B\r\nContent-Type: text/plain\r\n\r\nhello\r\n" +
		"--B\r\nContent-Type: application/octet-stream; name=\"evil.exe\"\r\nContent-Disposition: attachment; filename=\"evil.exe\"\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
		base64.StdEncoding.EncodeToString([]byte(payload)) + "\r\n--B--\r\n"
	got := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte(body))
	if len(got) != 1 {
		t.Fatalf("want 1 attachment, got %+v", got)
	}
	a := got[0]
	if a.Filename != "evil.exe" || a.Size != int64(len(payload)) || a.SHA256 == "" {
		t.Fatalf("metadata: %+v", a)
	}
	raw, _ := base64.StdEncoding.DecodeString(a.ContentBase64)
	if string(raw) != payload {
		t.Fatalf("content = %q", raw)
	}
}

func TestExtractHookAttachmentsSanitizesNamesAndLimitsCount(t *testing.T) {
	var b strings.Builder
	for i := 0; i < maxScanAttachments+5; i++ {
		b.WriteString("--B\r\nContent-Disposition: attachment; filename=\"../../etc/passwd\"\r\n\r\nx\r\n")
	}
	b.WriteString("--B--\r\n")
	got := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte(b.String()))
	if len(got) != maxScanAttachments {
		t.Fatalf("count = %d", len(got))
	}
	if strings.ContainsAny(got[0].Filename, "/\\") {
		t.Fatalf("filename not sanitized: %q", got[0].Filename)
	}
}

func TestExtractHookAttachmentsOversizedKeepsNoContent(t *testing.T) {
	big := strings.Repeat("A", maxScanAttachmentBytes+10)
	body := "--B\r\nContent-Disposition: attachment; filename=\"big.bin\"\r\n\r\n" + big + "\r\n--B--\r\n"
	got := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte(body))
	if len(got) != 1 || got[0].ContentBase64 != "" || got[0].SHA256 != "" {
		t.Fatalf("oversized attachment must carry no content/hash: %+v", got)
	}
}

func TestExtractHookAttachmentsIgnoresPlainAndMalformed(t *testing.T) {
	if got := extractHookAttachments(hdrs("text/plain"), []byte("hello")); len(got) != 0 {
		t.Fatalf("plain mail: %+v", got)
	}
	if got := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte("garbage")); len(got) != 0 {
		t.Fatalf("malformed: %+v", got)
	}
	if got := extractHookAttachments(nil, nil); got != nil {
		t.Fatalf("empty: %+v", got)
	}
}

func TestExtractHookAttachmentsNestedDepthIsBounded(t *testing.T) {
	// 深层嵌套 multipart 不能导致无限递归。
	inner := "--D\r\nContent-Disposition: attachment; filename=\"deep.bin\"\r\n\r\nx\r\n--D--\r\n"
	body := inner
	for i := 0; i < maxScanMIMEDepth+4; i++ {
		body = "--D\r\nContent-Type: multipart/mixed; boundary=\"D\"\r\n\r\n" + body + "\r\n--D--\r\n"
	}
	_ = extractHookAttachments(hdrs(`multipart/mixed; boundary="D"`), []byte(body))
}

func TestSanitizeAttachmentName(t *testing.T) {
	if got := sanitizeAttachmentName("a/b\\c\x01d.exe"); got != "a_b_c_d.exe" {
		t.Fatalf("got %q", got)
	}
	if got := sanitizeAttachmentName(strings.Repeat("é", 300)); len(got) > 200 {
		t.Fatalf("len=%d", len(got))
	}
}

func TestExtractHookAttachmentsQuotedPrintableRFC2047AndBlankLines(t *testing.T) {
	// 1. quoted-printable attachment + RFC 2047 encoded filename
	qpBody := "--B\r\nContent-Type: text/html\r\n" +
		"Content-Disposition: attachment; filename=\"=?UTF-8?B?5oql5ZGK?=.html\"\r\n" +
		"Content-Transfer-Encoding: quoted-printable\r\n\r\n" +
		"<script>alert(=22x=22)</script>\r\n--B--\r\n"
	got := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte(qpBody))
	if len(got) != 1 {
		t.Fatalf("want 1 QP attachment, got %+v", got)
	}
	if got[0].Filename != "报告.html" {
		t.Fatalf("RFC 2047 filename = %q, want 报告.html", got[0].Filename)
	}
	decoded, err := base64.StdEncoding.DecodeString(got[0].ContentBase64)
	if err != nil || string(decoded) != `<script>alert("x")</script>` {
		t.Fatalf("QP decoded content = %q err=%v", decoded, err)
	}

	// 2. base64 with >120 blank lines must not hit io.ErrNoProgress
	blankHeavy := strings.Repeat(" \t\r\n", 150) + base64.StdEncoding.EncodeToString([]byte("payload-after-blanks"))
	b64Body := "--B\r\nContent-Disposition: attachment; filename=\"b.bin\"\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
		blankHeavy + "\r\n--B--\r\n"
	gotB64 := extractHookAttachments(hdrs(`multipart/mixed; boundary="B"`), []byte(b64Body))
	if len(gotB64) != 1 {
		t.Fatalf("want 1 base64 attachment, got %+v", gotB64)
	}
	decodedB64, err := base64.StdEncoding.DecodeString(gotB64[0].ContentBase64)
	if err != nil || string(decodedB64) != "payload-after-blanks" {
		t.Fatalf("base64 after blanks = %q err=%v", decodedB64, err)
	}
}
