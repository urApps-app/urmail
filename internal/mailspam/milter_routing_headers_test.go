package mailspam

import (
	"bytes"
	"context"
	"encoding/binary"
	"strings"
	"testing"
)

func TestMilterTracksRoutingHeadersBeyondMaxHeaders(t *testing.T) {
	s := &session{}
	var buf bytes.Buffer
	ctx := context.Background()

	// Fill up to maxHeaders with benign headers.
	for i := 0; i < maxHeaders+5; i++ {
		pkt := append([]byte{cmdHeader}, []byte("X-Filler\x00val\x00")...)
		if _, err := s.handlePacket(ctx, pkt, &buf); err != nil {
			t.Fatalf("filler header %d: %v", i, err)
		}
	}

	// Send X-Urmail-Folder (mixed case, twice) and X-Urmail-Tags past maxHeaders.
	for _, h := range []string{
		"x-urmail-folder\x00Inbox\x00",
		"X-UrMail-Folder\x00Forged\x00",
		"X-URMAIL-TAGS\x00vip\x00",
	} {
		pkt := append([]byte{cmdHeader}, []byte(h)...)
		if _, err := s.handlePacket(ctx, pkt, &buf); err != nil {
			t.Fatalf("routing header: %v", err)
		}
	}

	if s.verdictHeaders[headerNameFolder] != 2 {
		t.Fatalf("expected %s count=2, got %d", headerNameFolder, s.verdictHeaders[headerNameFolder])
	}
	if s.verdictHeaders[headerNameTags] != 1 {
		t.Fatalf("expected %s count=1, got %d", headerNameTags, s.verdictHeaders[headerNameTags])
	}

	// Drive finishMessage (SMFIC_BODYEOB) and verify SMFIR_CHGHEADER wire packets
	// strip every forged routing header even when no VerdictHandler sets DeleteHeaders.
	buf.Reset()
	if _, err := s.handlePacket(ctx, []byte{cmdEOB}, &buf); err != nil {
		t.Fatalf("EOB: %v", err)
	}
	type chg struct {
		index uint32
		name  string
		val   string
	}
	var deletions []chg
	raw := buf.Bytes()
	for len(raw) >= 5 {
		n := binary.BigEndian.Uint32(raw[:4])
		pkt := raw[4 : 4+n]
		raw = raw[4+n:]
		if pkt[0] == resChgHeader {
			idx := binary.BigEndian.Uint32(pkt[1:5])
			parts := strings.SplitN(string(pkt[5:]), "\x00", 3)
			deletions = append(deletions, chg{index: idx, name: parts[0], val: parts[1]})
		}
	}
	want := []chg{
		{index: 2, name: headerNameFolder, val: ""},
		{index: 1, name: headerNameFolder, val: ""},
		{index: 1, name: headerNameTags, val: ""},
	}
	if len(deletions) != len(want) {
		t.Fatalf("wire CHGHEADER deletions = %+v, want %+v", deletions, want)
	}
	for i := range want {
		if deletions[i] != want[i] {
			t.Fatalf("deletion[%d] = %+v, want %+v", i, deletions[i], want[i])
		}
	}
}
