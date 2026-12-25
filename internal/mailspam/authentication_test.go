package mailspam

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/emersion/go-msgauth/dkim"

	"github.com/bushixiucai/urmail/internal/mailauth"
	"github.com/bushixiucai/urmail/internal/secrets"
)

func authenticationSession(t *testing.T) (*session, *secrets.Box) {
	t.Helper()
	box, err := secrets.New(bytes.Repeat([]byte{5}, 32))
	if err != nil {
		t.Fatal(err)
	}
	s := &session{cfg: MilterConfig{Authentication: &mailauth.Receiver{Secrets: box}}.withDefaults()}
	s.startAuthenticationCapture()
	t.Cleanup(s.resetMessage)
	return s, box
}

func authenticationActions(t *testing.T, s *session) (removed int, token string) {
	t.Helper()
	var out bytes.Buffer
	if err := s.finishMessage(t.Context(), &out); err != nil {
		t.Fatal(err)
	}
	for out.Len() > 0 {
		var header [4]byte
		if _, err := io.ReadFull(&out, header[:]); err != nil {
			t.Fatal(err)
		}
		payload := make([]byte, binary.BigEndian.Uint32(header[:]))
		if _, err := io.ReadFull(&out, payload); err != nil {
			t.Fatal(err)
		}
		if len(payload) > 5 {
			values := strings.Split(string(payload[5:]), "\x00")
			if len(values) >= 2 && values[0] == mailauth.HeaderName {
				if payload[0] == resChgHeader {
					removed++
				}
				if payload[0] == resInsHeader {
					token = values[1]
				}
			}
		}
	}
	return removed, token
}

func TestReceiveMilterDeletesForgedProofAndSealsOwnEvidence(t *testing.T) {
	s, box := authenticationSession(t)
	s.dirty = true
	headers := [][2]string{{"From", "alice@example.test"}, {"Subject", "Original"}, {mailauth.HeaderName, "forged-pass"}, {strings.ToLower(mailauth.HeaderName), "second-forgery"}, {"Authentication-Results", "box.example.test; dkim=pass; spf=pass"}}
	var ignored bytes.Buffer
	for _, h := range headers {
		if _, err := s.handlePacket(t.Context(), pkt(cmdHeader, h[0], h[1]), &ignored); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.handlePacket(t.Context(), append([]byte{cmdBody}, []byte("body\r\n")...), &ignored); err != nil {
		t.Fatal(err)
	}
	removed, token := authenticationActions(t, s)
	if removed != 2 || token == "" {
		t.Fatalf("forgeries=%d replacement=%q", removed, token)
	}
	raw := []byte(mailauth.HeaderName + ": " + token + "\r\nFrom: alice@example.test\r\nSubject: Original\r\nAuthentication-Results: box.example.test; dkim=pass; spf=pass\r\n\r\nbody\r\n")
	if result := mailauth.Read(raw, box); result.Status != "unknown" || result.Reason != "dkim_missing" || result.Source != mailauth.Source {
		t.Fatalf("forged auth headers trusted: %+v", result)
	}
}

func TestReceiveMilterDoesNotAttestIncompleteBodyOrHeaders(t *testing.T) {
	for _, name := range []string{"body", "headers"} {
		t.Run(name, func(t *testing.T) {
			s, _ := authenticationSession(t)
			s.dirty = true
			var out bytes.Buffer
			if name == "body" {
				chunk := append([]byte{cmdBody}, bytes.Repeat([]byte("a"), 1<<20)...)
				for i := 0; i < 17; i++ {
					if _, err := s.handlePacket(context.Background(), chunk, &out); err != nil {
						t.Fatal(err)
					}
				}
			} else {
				if _, err := s.handlePacket(t.Context(), pkt(cmdHeader, "Subject", strings.Repeat("a", mailauth.MaxHeaderBytes+1)), &out); err != nil {
					t.Fatal(err)
				}
			}
			if !s.authenticationIncomplete {
				t.Fatal("capture overflow was not recorded")
			}
			_, token := authenticationActions(t, s)
			if token != "" {
				t.Fatal("incomplete content received authentication proof")
			}
		})
	}
}

func TestReceiveMilterNegotiatesHdrLeadSpcForSimpleCanonicalization(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	box, err := secrets.New(bytes.Repeat([]byte{6}, 32))
	if err != nil {
		t.Fatal(err)
	}
	// Tab and omitted space after ':' are valid RFC 5322 and break c=simple
	// verification unless SMFIP_HDR_LEADSPC is negotiated and preserved.
	rawMsg := "From: Alice <alice@example.test>\r\nSubject:\tTab Header\r\nTo:bob@urmail.test\r\n\r\nExact body\r\n"
	var signed bytes.Buffer
	if err := dkim.Sign(&signed, strings.NewReader(rawMsg), &dkim.SignOptions{
		Domain:                 "example.test",
		Selector:               "s1",
		Signer:                 priv,
		HeaderCanonicalization: dkim.CanonicalizationSimple,
		BodyCanonicalization:   dkim.CanonicalizationSimple,
		HeaderKeys:             []string{"From", "Subject", "To"},
	}); err != nil {
		t.Fatal(err)
	}
	headerBlock, bodyBlock, ok := strings.Cut(signed.String(), "\r\n\r\n")
	if !ok {
		t.Fatal("missing header/body separator")
	}
	// Parse physical wire headers preserving exact post-colon bytes and LF folds
	// exactly as Postfix milter8_header sends when SMFIP_HDR_LEADSPC is active.
	var wireHeaders [][2]string
	for _, line := range strings.Split(headerBlock, "\r\n") {
		if len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(wireHeaders) > 0 {
			wireHeaders[len(wireHeaders)-1][1] += "\n" + line
			continue
		}
		k, v, found := strings.Cut(line, ":")
		if !found {
			t.Fatalf("malformed signed header line: %q", line)
		}
		wireHeaders = append(wireHeaders, [2]string{k, v})
	}

	receiver := &mailauth.Receiver{
		Secrets: box,
		LookupTXT: func(_ context.Context, name string) ([]string, error) {
			if name != "s1._domainkey.example.test" {
				return nil, errors.New("unexpected dns query")
			}
			return []string{"v=DKIM1; k=ed25519; p=" + base64.StdEncoding.EncodeToString(pub)}, nil
		},
	}
	s := &session{cfg: MilterConfig{Authentication: receiver}.withDefaults()}
	t.Cleanup(s.resetMessage)

	// Send OPTNEG offering SMFIP_HDR_LEADSPC.
	optReq := make([]byte, 13)
	optReq[0] = cmdOptNeg
	binary.BigEndian.PutUint32(optReq[1:5], protoVersion)
	binary.BigEndian.PutUint32(optReq[5:9], 0xff)
	binary.BigEndian.PutUint32(optReq[9:13], protoHdrLeadSpc)
	var optOut bytes.Buffer
	if _, err := s.handlePacket(t.Context(), optReq, &optOut); err != nil {
		t.Fatalf("OPTNEG: %v", err)
	}
	if !s.headerLeadSpace {
		t.Fatal("expected session to negotiate SMFIP_HDR_LEADSPC")
	}
	replyFlags := binary.BigEndian.Uint32(optOut.Bytes()[13:17])
	if replyFlags&protoHdrLeadSpc == 0 {
		t.Fatalf("OPTNEG reply did not set SMFIP_HDR_LEADSPC: %#x", replyFlags)
	}

	var ignored bytes.Buffer
	if _, err := s.handlePacket(t.Context(), pkt(cmdMail, "<alice@example.test>"), &ignored); err != nil {
		t.Fatal(err)
	}
	for _, h := range wireHeaders {
		if _, err := s.handlePacket(t.Context(), pkt(cmdHeader, h[0], h[1]), &ignored); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.handlePacket(t.Context(), append([]byte{cmdBody}, bodyBlock...), &ignored); err != nil {
		t.Fatal(err)
	}
	_, token := authenticationActions(t, s)
	if token == "" {
		t.Fatal("expected receive authentication proof")
	}
	fullWithProof := append([]byte(mailauth.HeaderName+": "+token+"\r\n"), signed.Bytes()...)
	res := mailauth.Read(fullWithProof, box)
	if res.Status != "pass" || res.Domain != "example.test" {
		t.Fatalf("c=simple DKIM verification failed with SMFIP_HDR_LEADSPC: %+v", res)
	}
}
