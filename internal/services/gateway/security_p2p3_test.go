package gateway

import (
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestHasDeleteAction(t *testing.T) {
	for _, actions := range [][]string{
		{"delete"},
		{" mark_read ", "Delete"},
		{"DELETE"},
	} {
		if !hasDeleteAction(actions) {
			t.Errorf("hasDeleteAction(%v) = false, want true", actions)
		}
	}
	for _, actions := range [][]string{
		{"mark_read", "set_starred"},
		{""},
	} {
		if hasDeleteAction(actions) {
			t.Errorf("hasDeleteAction(%v) = true, want false", actions)
		}
	}
}

func TestIsHostReservedKVKey(t *testing.T) {
	for _, key := range []string{"_bind_secret:abc", "_bind_secret:"} {
		if !isHostReservedKVKey(key) {
			t.Errorf("isHostReservedKVKey(%q) = false, want true", key)
		}
	}
	for _, key := range []string{"cursor", "bind_secret:abc", "_bind_secrets"} {
		if isHostReservedKVKey(key) {
			t.Errorf("isHostReservedKVKey(%q) = true, want false", key)
		}
	}
}

func TestDelegatedMinPolicy(t *testing.T) {
	cases := map[string]string{
		"mail:read":     ContentPolicyFullBody,
		"mail:send":     ContentPolicyAllowSend,
		"contacts:read": ContentPolicyNotifyOnly,
		"calendar:read": ContentPolicyNotifyOnly,
	}
	for scope, want := range cases {
		if got := delegatedMinPolicy(scope); got != want {
			t.Errorf("delegatedMinPolicy(%q) = %q, want %q", scope, got, want)
		}
	}
}
