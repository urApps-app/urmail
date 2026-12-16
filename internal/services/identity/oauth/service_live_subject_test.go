package oauth

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

// stubSubjectResolver implements SubjectStatusResolver with an explicit
// inactive set; every subject not marked inactive is reported active.
type stubSubjectResolver struct {
	mu       sync.Mutex
	inactive map[string]bool
}

func newStubSubjectResolver() *stubSubjectResolver {
	return &stubSubjectResolver{inactive: make(map[string]bool)}
}

func subjectKey(tenantID, mailboxID, accountProfileID int64) string {
	return fmt.Sprintf("%d|%d|%d", tenantID, mailboxID, accountProfileID)
}

func (s *stubSubjectResolver) setInactive(tenantID, mailboxID, accountProfileID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.inactive[subjectKey(tenantID, mailboxID, accountProfileID)] = true
}

func (s *stubSubjectResolver) setActive(tenantID, mailboxID, accountProfileID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.inactive, subjectKey(tenantID, mailboxID, accountProfileID))
}

func (s *stubSubjectResolver) ResolveMailboxSubjectStatus(_ context.Context, tenantID, mailboxID, accountProfileID int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.inactive[subjectKey(tenantID, mailboxID, accountProfileID)], nil
}

// autoWireStore embeds fakeStore and adds ResolveAdminProfile so NewService
// must pick it up without WithAdminProfileResolver (production PGStore wiring).
type autoWireStore struct {
	*fakeStore
	resolver *stubAdminResolver
}

func (a *autoWireStore) ResolveAdminProfile(ctx context.Context, userID int64) (AdminProfileSnapshot, error) {
	return a.resolver.ResolveAdminProfile(ctx, userID)
}

// recordingSubjectAuthStore records RevokeUserAuthorizationForSubject calls.
type recordingSubjectAuthStore struct {
	*fakeStore

	mu    sync.Mutex
	calls []string
}

func (r *recordingSubjectAuthStore) RevokeUserAuthorizationForSubject(_ context.Context, tenantID int64, subType string, userID, mailboxID, accountProfileID int64, clientID string, _ time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, fmt.Sprintf("%d|%s|%d|%d|%d|%s", tenantID, subType, userID, mailboxID, accountProfileID, clientID))
	return nil
}

func (r *recordingSubjectAuthStore) recordedCalls() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.calls...)
}

func TestMailboxSubjectTokenRejectedWhenSubjectDisabled(t *testing.T) {
	ctx := context.Background()
	st := newFakeStore()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	resolver := newStubSubjectResolver()
	svc, err := NewService(st, "test-pepper-1234",
		WithClock(func() time.Time { return now }),
		WithSubjectStatusResolver(resolver),
	)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	client, err := st.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-mailbox",
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"mail:read", "offline_access"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         client.ClientID,
		TenantID:         1,
		SubType:          SubTypeMailbox,
		MailboxID:        55,
		AccountProfileID: 700,
		Scopes:           []string{"mail:read", "offline_access"},
		FamilyID:         "fam-mb-1",
		WithRefresh:      true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}

	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("VerifyAccessToken while active: %v", err)
	}

	// Admin disables the mailbox: the access token must stop verifying and
	// the refresh token must stop rotating (X-251382549e).
	resolver.setInactive(1, 55, 700)
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("disabled mailbox VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("disabled mailbox RefreshToken = %v, want ErrInvalidGrant", err)
	}

	// A rejected refresh must not rotate the family: replaying the same
	// refresh token after re-enabling the mailbox must still work.
	resolver.setActive(1, 55, 700)
	refreshed, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken})
	if err != nil {
		t.Fatalf("RefreshToken after re-enable: %v", err)
	}
	if refreshed.RefreshToken == pair.RefreshToken {
		t.Fatal("expected rotated refresh token")
	}
}

func TestAccountProfileOnlySubjectRejectedWhenProfileDisabled(t *testing.T) {
	ctx := context.Background()
	st := newFakeStore()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	resolver := newStubSubjectResolver()
	svc, err := NewService(st, "test-pepper-1234",
		WithClock(func() time.Time { return now }),
		WithSubjectStatusResolver(resolver),
	)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	client, err := st.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-profile",
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"mail:read", "offline_access"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         client.ClientID,
		TenantID:         1,
		SubType:          SubTypeMailbox,
		AccountProfileID: 700,
		Scopes:           []string{"mail:read", "offline_access"},
		FamilyID:         "fam-ap-1",
		WithRefresh:      true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}

	resolver.setInactive(1, 0, 700)
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("disabled profile VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("disabled profile RefreshToken = %v, want ErrInvalidGrant", err)
	}
}

// TestNewServiceAutoWiresStoreResolvers proves the production wiring path:
// a store that implements AdminProfileResolver (like PGStore) must be used
// for live RBAC re-resolution without WithAdminProfileResolver (F-a2c8e941c4).
func TestNewServiceAutoWiresStoreResolvers(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	resolver := &stubAdminResolver{
		snap: AdminProfileSnapshot{
			Active:           true,
			IsSuperAdmin:     true,
			DomainScope:      "all",
			Permissions:      []string{"domains:read"},
			AllowedDomainIDs: []int64{},
		},
	}
	st := &autoWireStore{fakeStore: newFakeStore(), resolver: resolver}
	svc, err := NewService(st, "test-pepper-1234", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	client, err := st.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-autowire",
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"domains:read", "domains:write"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:     client.ClientID,
		TenantID:     1,
		SubType:      SubTypeAdmin,
		UserID:       7,
		IsSuperAdmin: true,
		DomainScope:  "all",
		Scopes:       []string{"domains:read", "domains:write"},
		FamilyID:     "fam-aw-1",
		WithRefresh:  true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}

	resolver.snap.IsSuperAdmin = false
	resolver.snap.DomainScope = "selected"
	resolver.snap.AllowedDomainIDs = []int64{10}
	resolver.snap.Permissions = []string{"domains:read"}
	info, err := svc.VerifyAccessToken(ctx, pair.AccessToken)
	if err != nil {
		t.Fatalf("VerifyAccessToken with auto-wired resolver: %v", err)
	}
	if info.IsSuperAdmin || info.DomainScope != "selected" || len(info.Scopes) != 1 {
		t.Fatalf("expected live downgrade via auto-wired resolver, got %+v", info)
	}

	resolver.snap.Active = false
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("deactivated admin VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("deactivated admin RefreshToken = %v, want ErrInvalidGrant", err)
	}
}

// storeOnly hides every optional resolver interface while forwarding the
// required Store contract, modelling a custom/wrapped store that forgot to
// provide live status resolution.
type storeOnly struct {
	Store
}

// TestSubjectResolversFailClosedWhenStoreLacksThem proves the live checks are
// mandatory: without an admin/mailbox status resolver, user-bound admin tokens
// and mailbox tokens are rejected rather than silently accepted (F-a2c8e941c4,
// X-251382549e). Client-credentials service tokens without a user subject stay
// unaffected.
func TestSubjectResolversFailClosedWhenStoreLacksThem(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	backing := newFakeStore()
	client, err := backing.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-failclosed",
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken, GrantClientCredentials},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"mail:read", "domains:read", "plugin:host"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}
	svc, err := NewService(&storeOnly{Store: backing}, "test-pepper-1234", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	adminPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:    client.ClientID,
		TenantID:    1,
		SubType:     SubTypeAdmin,
		UserID:      42,
		DomainScope: "all",
		Scopes:      []string{"domains:read"},
		WithRefresh: true,
	})
	if err != nil {
		t.Fatalf("issue admin pair: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, adminPair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("admin token without resolver VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: adminPair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("admin token without resolver RefreshToken = %v, want ErrInvalidGrant", err)
	}

	mailboxPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:    client.ClientID,
		TenantID:    1,
		SubType:     SubTypeMailbox,
		MailboxID:   55,
		Scopes:      []string{"mail:read"},
		WithRefresh: true,
	})
	if err != nil {
		t.Fatalf("issue mailbox pair: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, mailboxPair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("mailbox token without resolver VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: mailboxPair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("mailbox token without resolver RefreshToken = %v, want ErrInvalidGrant", err)
	}

	// Client-credentials tokens have no user subject and do not depend on an
	// admin-profile resolver.
	ccPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID: client.ClientID,
		TenantID: 1,
		SubType:  SubTypeAdmin,
		Scopes:   []string{"plugin:host"},
	})
	if err != nil {
		t.Fatalf("issue client_credentials pair: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, ccPair.AccessToken); err != nil {
		t.Fatalf("client_credentials token without admin resolver VerifyAccessToken: %v", err)
	}
}

func TestRevokeUserAuthorizationForSubjectValidation(t *testing.T) {
	ctx := context.Background()
	st := &recordingSubjectAuthStore{fakeStore: newFakeStore()}
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	svc, err := NewService(st, "test-pepper-1234", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, SubTypeMailbox, 0, 55, 700, "cli-x"); err != nil {
		t.Fatalf("mailbox subject revoke: %v", err)
	}
	// Empty sub_type defaults to the mailbox subject.
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, "", 0, 0, 700, "cli-x"); err != nil {
		t.Fatalf("default subject revoke: %v", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, SubTypeAdmin, 42, 0, 0, "cli-x"); err != nil {
		t.Fatalf("admin subject revoke: %v", err)
	}

	want := []string{
		"1|mailbox|0|55|700|cli-x",
		"1|mailbox|0|0|700|cli-x",
		"1|admin|42|0|0|cli-x",
	}
	got := st.recordedCalls()
	if len(got) != len(want) {
		t.Fatalf("recorded calls = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("call %d = %q, want %q", i, got[i], want[i])
		}
	}

	// Invalid inputs must be rejected before reaching the store.
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 0, SubTypeMailbox, 0, 55, 700, "cli-x"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("tenant 0 = %v, want ErrInvalidInput", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, SubTypeMailbox, 0, 0, 0, "cli-x"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("subjectless mailbox revoke = %v, want ErrInvalidInput", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, SubTypeAdmin, 0, 0, 0, "cli-x"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("admin without user id = %v, want ErrInvalidInput", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, SubTypeMailbox, 0, 55, 700, "  "); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("blank client id = %v, want ErrInvalidInput", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, 1, "device", 0, 55, 700, "cli-x"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("unsupported sub_type = %v, want ErrInvalidInput", err)
	}
}

func TestRevokeUserAuthorizationForSubjectUnsupportedStore(t *testing.T) {
	svc, err := NewService(newFakeStore(), "test-pepper-1234")
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	err = svc.RevokeUserAuthorizationForSubject(context.Background(), 1, SubTypeMailbox, 0, 55, 700, "cli-x")
	if err == nil || err.Error() != "oauth: user authorization management unsupported by store" {
		t.Fatalf("unsupported store err = %v", err)
	}
}
