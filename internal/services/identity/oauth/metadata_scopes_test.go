package oauth

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"
)

// MCP 应用工具的三个风险 scope 必须出现在授权服务器 / 受保护资源元数据里（客户端据此发现并向成员请求），
// 且 apps:destructive 只以字面量出现，不存在会隐式包含它的通配项（如 apps:*）。
func TestMetadataAdvertisesAppToolScopesWithoutWildcard(t *testing.T) {
	for name, scopes := range map[string][]string{
		"authorization server": AuthorizationServerMetadata("https://mail.example.test").ScopesSupported,
		"protected resource":   ProtectedResourceMetadata("https://mail.example.test/mcp", "https://mail.example.test").ScopesSupported,
	} {
		for _, want := range []string{"apps:read", "apps:write", "apps:destructive"} {
			if !slices.Contains(scopes, want) {
				t.Errorf("%s metadata is missing %q: %v", name, want, scopes)
			}
		}
		for _, bad := range []string{"*", "apps:*", "mail:*", "calendar:*", "contacts:*", "tasks:*", "notes:*"} {
			if slices.Contains(scopes, bad) {
				t.Errorf("%s metadata must not advertise wildcard %q", name, bad)
			}
		}
	}
}

func TestSupportedMemberScopesCanonicalAndConsistent(t *testing.T) {
	want := []string{
		"mail:read", "mail:write", "mail:draft", "mail:send", "mail:delete",
		"calendar:read", "calendar:write", "calendar:delete",
		"contacts:read", "contacts:write", "contacts:delete",
		"directory:read",
		"tasks:read", "tasks:write", "tasks:delete",
		"notes:read", "notes:write", "notes:delete",
		"apps:read", "apps:write", "apps:destructive",
		"ai:run",
		"workspace:read", "workspace:write",
		"offline_access",
	}

	got := SupportedMemberScopes()
	if !slices.Equal(got, want) {
		t.Fatalf("SupportedMemberScopes() = %v, want %v", got, want)
	}

	// Returned slice must be a defensive copy.
	got[0] = "mutated"
	if SupportedMemberScopes()[0] != "mail:read" {
		t.Fatalf("SupportedMemberScopes() returned an aliased slice")
	}

	asScopes := AuthorizationServerMetadata("https://mail.example.test").ScopesSupported
	if !slices.Equal(asScopes, want) {
		t.Fatalf("AS metadata scopes = %v, want %v", asScopes, want)
	}

	prScopes := ProtectedResourceMetadata("https://mail.example.test/mcp", "https://mail.example.test").ScopesSupported
	if !slices.Equal(prScopes, want) {
		t.Fatalf("PR metadata scopes = %v, want %v", prScopes, want)
	}

	official := OfficialPublicClientRecord(time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC))
	if !slices.Equal(official.AllowedScopes, want) {
		t.Fatalf("OfficialPublicClientRecord.AllowedScopes = %v, want %v", official.AllowedScopes, want)
	}

	// Unverified clients must remain restricted to minimal safe scopes.
	wantUnverified := []string{"mail:read", "mail:draft", "offline_access"}
	if !slices.Equal(unverifiedAllowedScopes, wantUnverified) {
		t.Fatalf("unverifiedAllowedScopes = %v, want %v", unverifiedAllowedScopes, wantUnverified)
	}
}

func TestIsMailboxSafePATScope(t *testing.T) {
	for _, sc := range SupportedMemberScopes() {
		if sc == "offline_access" {
			if IsMailboxSafePATScope(sc) {
				t.Errorf("IsMailboxSafePATScope(%q) = true, want false (OAuth-only)", sc)
			}
			continue
		}
		if !IsMailboxSafePATScope(sc) {
			t.Errorf("IsMailboxSafePATScope(%q) = false, want true", sc)
		}
	}

	for _, extra := range []string{"pats:read", "pats:write", "ai:summarize", "profile:read", "profile:write"} {
		if !IsMailboxSafePATScope(extra) {
			t.Errorf("IsMailboxSafePATScope(%q) = false, want true", extra)
		}
	}

	for _, disallowed := range []string{
		"",
		"*",
		"offline_access",
		"messages:read",
		"attachments:read",
		"directory:sync",
		"domains:read",
		"mailboxes:write",
		"ops:read",
		"admin:read",
		"apps:*",
	} {
		if IsMailboxSafePATScope(disallowed) {
			t.Errorf("IsMailboxSafePATScope(%q) = true, want false", disallowed)
		}
	}
}

func TestMailboxSubjectPermitsCanonicalMemberScopesAndBlocksAdminScopes(t *testing.T) {
	store := newFakeStore()
	now := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	svc, err := NewService(store, "pepper", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	verifier := "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	challenge := s256Challenge(verifier)

	// Official public client can authorize every canonical member scope (including directory:read, *:delete, apps:*).
	if _, err := svc.Authorize(context.Background(), AuthorizeRequest{
		ClientID:            OfficialPublicClientID,
		TenantID:            1,
		MailboxID:           42,
		RedirectURI:         "urmail://oauth/callback",
		Scopes:              SupportedMemberScopes(),
		CodeChallenge:       challenge,
		CodeChallengeMethod: CodeChallengeMethodS256,
	}); err != nil {
		t.Fatalf("Authorize with full canonical member scopes failed: %v", err)
	}

	// Admin-only directory:sync must still be rejected for mailbox subjects.
	if err := enforceTierAndSubjectScopes(OfficialPublicClientRecord(now), SubTypeMailbox, []string{"directory:sync"}, false, nil); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("expected ErrInvalidScope for directory:sync on mailbox subject, got %v", err)
	}
}
