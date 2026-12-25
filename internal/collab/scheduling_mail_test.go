package collab

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"mime/quotedprintable"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/dkimsign"
)

const sampleGoogleICS = "BEGIN:VCALENDAR\r\nPRODID:-//Google Inc//Google Calendar 70.9054//EN\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nDTSTART;TZID=Asia/Shanghai:20261210T093000\r\nDTEND;TZID=Asia/Shanghai:20261210T103000\r\nRRULE:FREQ=WEEKLY;WKST=MO;BYDAY=MO,TU,WE,TH,FR\r\nDTSTAMP:20261209T010000Z\r\nORGANIZER;CN=snow:mailto:snow@dforce.network\r\nUID:google-sync-1@google.com\r\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:tiger@urmail.cn\r\nSUMMARY:Unified team meeting room.\r\nSEQUENCE:0\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"

func TestParseSchedulingMailGoogleCalendarAndSenderMismatch(t *testing.T) {
	raw := strings.Join([]string{
		"From: Google Calendar <calendar-notification@google.com>",
		"To: tiger@urmail.cn",
		"Cc: backup@urmail.cn",
		"Message-ID: <gcal-1@google.com>",
		"MIME-Version: 1.0",
		"Content-Type: multipart/mixed; boundary=\"b1\"",
		"",
		"--b1",
		"Content-Type: text/calendar; charset=utf-8; method=REQUEST",
		"",
		sampleGoogleICS,
		"--b1",
		"Content-Type: application/ics; name=\"invite.ics\"",
		"Content-Disposition: attachment; filename=\"invite.ics\"",
		"",
		sampleGoogleICS,
		"--b1--",
		"",
	}, "\r\n")

	parsed, err := ParseSchedulingMail(context.Background(), []byte(raw), func(context.Context, string) ([]string, error) {
		return nil, nil
	})
	if err != nil {
		t.Fatalf("ParseSchedulingMail failed: %v", err)
	}
	if parsed.Verified {
		t.Fatalf("expected Verified=false for sender mismatch")
	}
	if parsed.VerificationReason != "SENDER_MISMATCH" {
		t.Fatalf("expected SENDER_MISMATCH, got %q", parsed.VerificationReason)
	}
	if parsed.Message.Event == nil || parsed.Message.Event.Summary != "Unified team meeting room." {
		t.Fatalf("unexpected event: %+v", parsed.Message.Event)
	}
	if len(parsed.Recipients) != 2 || parsed.Recipients[0] != "tiger@urmail.cn" || parsed.Recipients[1] != "backup@urmail.cn" {
		t.Fatalf("unexpected recipients: %+v", parsed.Recipients)
	}
}

func TestParseSchedulingMailIdenticalVsDifferentTextCalendarParts(t *testing.T) {
	sameRaw := fmt.Sprintf("From: snow@dforce.network\r\nTo: tiger@urmail.cn\r\nMessage-ID: <dup-1@dforce.network>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b2\"\r\n\r\n--b2\r\nContent-Type: text/calendar; charset=utf-8\r\n\r\n%s--b2\r\nContent-Type: text/calendar; charset=utf-8\r\n\r\n%s--b2--\r\n", sampleGoogleICS, sampleGoogleICS)
	if _, err := ParseSchedulingMail(context.Background(), []byte(sameRaw), func(context.Context, string) ([]string, error) {
		return nil, nil
	}); err != nil {
		t.Fatalf("expected identical text/calendar parts to succeed, got %v", err)
	}

	diffICS := strings.Replace(sampleGoogleICS, "SUMMARY:Unified team meeting room.", "SUMMARY:Different summary", 1)
	diffRaw := fmt.Sprintf("From: snow@dforce.network\r\nTo: tiger@urmail.cn\r\nMessage-ID: <dup-2@dforce.network>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b3\"\r\n\r\n--b3\r\nContent-Type: text/calendar; charset=utf-8\r\n\r\n%s--b3\r\nContent-Type: text/calendar; charset=utf-8\r\n\r\n%s--b3--\r\n", sampleGoogleICS, diffICS)
	if _, err := ParseSchedulingMail(context.Background(), []byte(diffRaw), func(context.Context, string) ([]string, error) {
		return nil, nil
	}); err == nil || !strings.Contains(err.Error(), "ambiguous calendar parts") {
		t.Fatalf("expected ambiguous calendar parts error, got %v", err)
	}
}

func TestParseSchedulingMailPublishAttachment(t *testing.T) {
	publishICS := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:pub-1@example.test\r\nDTSTART:20261210T100000Z\r\nDTEND:20261210T110000Z\r\nSUMMARY:Published Event\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	raw := fmt.Sprintf("From: sender@example.test\r\nCc: tiger@urmail.cn\r\nMessage-ID: <pub-1@example.test>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b4\"\r\n\r\n--b4\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee attached.\r\n--b4\r\nContent-Type: application/octet-stream; name=\"invite.ics\"\r\nContent-Disposition: attachment; filename=\"invite.ics\"\r\n\r\n%s--b4--\r\n", publishICS)

	parsed, err := ParseSchedulingMail(context.Background(), []byte(raw), func(context.Context, string) ([]string, error) {
		return nil, nil
	})
	if err != nil {
		t.Fatalf("ParseSchedulingMail failed: %v", err)
	}
	if parsed.Message.Method != "PUBLISH" {
		t.Fatalf("expected PUBLISH method, got %q", parsed.Message.Method)
	}
	if parsed.Verified || parsed.VerificationReason != "PUBLISH_ONLY" {
		t.Fatalf("expected unverified PUBLISH_ONLY, got verified=%v reason=%q", parsed.Verified, parsed.VerificationReason)
	}
	if parsed.Message.Event == nil || parsed.Message.Event.Summary != "Published Event" {
		t.Fatalf("unexpected event: %+v", parsed.Message.Event)
	}
}

func TestParseSchedulingMailQuotedPrintableAndDKIMSignRoundTrip(t *testing.T) {
	// 1. Quoted-printable text/calendar part (common from Gmail/Outlook/Exchange)
	// must NOT be double-decoded.
	icsWithEquals := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Remote//EN\r\nMETHOD:REQUEST\r\n" +
		"BEGIN:VEVENT\r\nUID:qp-1@sender.test\r\nDTSTAMP:20261209T010000Z\r\n" +
		"DTSTART;TZID=Asia/Shanghai:20261210T093000\r\nDTEND;TZID=Asia/Shanghai:20261210T103000\r\n" +
		"ORGANIZER;CN=Alice:mailto:alice@sender.test\r\n" +
		"ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:tiger@urmail.cn\r\n" +
		"SUMMARY:QP Meeting ?id=123&pwd=ab\r\nSEQUENCE:0\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	var qpBuf bytes.Buffer
	qpw := quotedprintable.NewWriter(&qpBuf)
	if _, err := qpw.Write([]byte(icsWithEquals)); err != nil {
		t.Fatal(err)
	}
	if err := qpw.Close(); err != nil {
		t.Fatal(err)
	}
	raw := "From: Alice <alice@sender.test>\r\n" +
		"To: tiger@urmail.cn\r\n" +
		"Subject: Invitation: QP Meeting\r\n" +
		"Date: Wed, 09 Dec 2026 01:00:00 +0000\r\n" +
		"Message-ID: <qp-1@sender.test>\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: multipart/alternative; boundary=\"qp-b\"\r\n\r\n" +
		"--qp-b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nInvite\r\n" +
		"--qp-b\r\nContent-Type: text/calendar; charset=utf-8; method=REQUEST\r\n" +
		"Content-Transfer-Encoding: quoted-printable\r\n\r\n" +
		qpBuf.String() + "\r\n--qp-b--\r\n"

	// 2. Sign with urMail's own dkimsign.SignHeader and verify ParseSchedulingMail
	// accepts the DKIM signature as Verified=true (requires content-type in h=).
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	sigVal, err := dkimsign.SignHeader([]byte(raw), key, "sender.test", "mail")
	if err != nil {
		t.Fatalf("SignHeader: %v", err)
	}
	signedRaw := "DKIM-Signature: " + strings.ReplaceAll(sigVal, "\n", "\r\n") + "\r\n" + raw
	pubDER, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	txt := "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(pubDER)

	parsed, err := ParseSchedulingMail(context.Background(), []byte(signedRaw), func(_ context.Context, name string) ([]string, error) {
		if name == "mail._domainkey.sender.test" {
			return []string{txt}, nil
		}
		return nil, fmt.Errorf("unexpected lookup %s", name)
	})
	if err != nil {
		t.Fatalf("ParseSchedulingMail failed on QP+DKIM invite: %v", err)
	}
	if parsed.Message.Event == nil || parsed.Message.Event.Summary != "QP Meeting ?id=123&pwd=ab" {
		t.Fatalf("QP event corrupted: %+v", parsed.Message.Event)
	}
	if !parsed.Verified || parsed.VerificationReason != "DKIM_VERIFIED" {
		t.Fatalf("expected Verified=true (DKIM_VERIFIED), got verified=%v reason=%q", parsed.Verified, parsed.VerificationReason)
	}
}
