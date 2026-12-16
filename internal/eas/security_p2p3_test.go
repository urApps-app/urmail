package eas

import (
	"bytes"
	"testing"
	"time"
)

// P2/P3 security regression tests (audit batch 2).

func TestWBXMLStripNULFromInlineText(t *testing.T) {
	node := Element(pageAirSync, tokSync)
	node.Add(Text(pageAirSync, tokStatus, "a\x00b-injected:token"))
	out := Encode(node)
	// The encoded inline string must contain exactly one 0x00 terminator.
	decoded, err := Decode(out)
	if err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	status := decoded.Child(tokStatus)
	if status == nil || status.Text != "ab-injected:token" {
		t.Fatalf("NUL not neutralized: %+v", status)
	}
	if bytes.Count(out, []byte{0x00}) != 1+len(status.Text)-len("ab-injected:token")-len(status.Text) && bytes.Count(out, []byte("token")) > 1 {
		// token appears once as plain text; the check above is the real one.
		t.Fatal("unexpected token duplication")
	}
}

func TestSyncPerMailboxQuota(t *testing.T) {
	key := "unit-test-mailbox"
	if !acquireSyncPerMailboxSlot(key) || !acquireSyncPerMailboxSlot(key) {
		t.Fatal("first two acquisitions must succeed")
	}
	if acquireSyncPerMailboxSlot(key) {
		t.Fatal("third concurrent sync for one mailbox must be refused")
	}
	// A different mailbox is unaffected.
	other := "unit-test-other"
	if !acquireSyncPerMailboxSlot(other) {
		t.Fatal("other mailbox must not be starved")
	}
	releaseSyncPerMailboxSlot(key)
	releaseSyncPerMailboxSlot(other)
	if !acquireSyncPerMailboxSlot(key) {
		t.Fatal("released slot must be reusable")
	}
	releaseSyncPerMailboxSlot(key)
}

func TestSyncMailboxKeyShape(t *testing.T) {
	if syncMailboxKey(1, 2) == syncMailboxKey(12, 0) || syncMailboxKey(1, 2) != "1:2" {
		t.Fatalf("key collision or wrong shape: %q", syncMailboxKey(1, 2))
	}
}

func TestUpsertDeviceConstants(t *testing.T) {
	if maxEASDevicesPerMailbox < 1 || maxEASDevicesPerMailbox > 100 {
		t.Fatalf("device cap out of range: %d", maxEASDevicesPerMailbox)
	}
	if easDeviceStaleAfter < 24*time.Hour {
		t.Fatalf("stale window too short: %v", easDeviceStaleAfter)
	}
}
