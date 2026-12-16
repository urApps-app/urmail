package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/store"
)

type stubDiscoveryBrandReads struct {
	byHost map[string]store.PublicBrandByHostRow
}

func (s stubDiscoveryBrandReads) PublicBrandByHost(_ context.Context, host string) (store.PublicBrandByHostRow, error) {
	if row, ok := s.byHost[strings.ToLower(host)]; ok {
		return row, nil
	}
	return store.PublicBrandByHostRow{}, sql.ErrNoRows
}

func (s stubDiscoveryBrandReads) PublicBrandBySlug(_ context.Context, _ string) (store.PublicBrandBySlugRow, error) {
	return store.PublicBrandBySlugRow{}, sql.ErrNoRows
}

func (s stubDiscoveryBrandReads) PlatformPublicThemeSettings(_ context.Context, _ int64) ([]store.PlatformPublicThemeSettingsRow, error) {
	return nil, nil
}

func TestClientDiscoverySchemaETagAndBrandHost(t *testing.T) {
	gin.SetMode(gin.TestMode)

	branding := &BrandingHandler{
		PrimaryHost: "box.urmail.cn",
		AppName:     "urMail",
		PublicReads: stubDiscoveryBrandReads{
			byHost: map[string]store.PublicBrandByHostRow{
				"mail.acme.test": {
					ID:           2,
					Slug:         "acme",
					Name:         "Acme Mail",
					LogoUrl:      pgtype.Text{String: "https://cdn.acme.test/acme-logo.png", Valid: true},
					PrimaryColor: pgtype.Text{String: "#1E40AF", Valid: true},
				},
			},
		},
	}

	h := &ClientDiscoveryHandler{
		Version:          "2.10.0",
		MinClientVersion: "1.0.0",
		InstanceID:       "01jfw7k9m2n3p4q5r6s7t8v9w0",
		PrimaryHost:      "box.urmail.cn",
		AppName:          "urMail",
		Branding:         branding,
		CalDAVEnabled:    true,
		CardDAVEnabled:   true,
		EASEnabled:       true,
		WritableSync:     false,
	}

	r := gin.New()
	r.GET("/.well-known/urmail-client", h.Handle)

	// 1. Request on branded host resolves host-specific brand and sets Cache-Control + ETag.
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://mail.acme.test/.well-known/urmail-client", nil)
	req.Host = "mail.acme.test"
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=300" {
		t.Fatalf("Cache-Control = %q, want public, max-age=300", cc)
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected non-empty ETag header")
	}

	// Verify zero sensitive keywords appear in serialized discovery document.
	rawLower := strings.ToLower(rec.Body.String())
	for _, forbidden := range []string{"secret", "password", "private_key", "admin_email", "tenant_id", "user_id"} {
		if strings.Contains(rawLower, forbidden) {
			t.Fatalf("discovery payload leaked sensitive keyword %q: %s", forbidden, rec.Body.String())
		}
	}

	var doc ClientDiscoveryDocument
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("unmarshal discovery doc: %v", err)
	}
	if doc.SchemaVersion != 1 {
		t.Fatalf("schema_version = %d, want 1", doc.SchemaVersion)
	}
	if doc.Server.Product != "urmail" || doc.Server.Version != "2.10.0" || doc.Server.ClientProtocol != "1.1" || doc.Server.MinClientVersion != "1.0.0" {
		t.Fatalf("unexpected server section: %+v", doc.Server)
	}
	if doc.Server.InstanceID != "01jfw7k9m2n3p4q5r6s7t8v9w0" {
		t.Fatalf("instance_id = %q", doc.Server.InstanceID)
	}
	if doc.Server.Brand == nil || doc.Server.Brand.Name != "Acme Mail" || doc.Server.Brand.Accent != "#1E40AF" || doc.Server.Brand.LogoURL != "https://cdn.acme.test/acme-logo.png" {
		t.Fatalf("unexpected branded host section: %+v", doc.Server.Brand)
	}
	if doc.Endpoints.APIBase != "https://mail.acme.test/api/v1" ||
		doc.Endpoints.ClientAPI != "https://mail.acme.test/api/client/v1" ||
		doc.Endpoints.OAuthIssuer != "https://mail.acme.test" ||
		doc.Endpoints.EventsWS != "wss://mail.acme.test/api/client/v1/events/ws" {
		t.Fatalf("unexpected endpoints: %+v", doc.Endpoints)
	}
	if doc.Endpoints.IMAP == nil || doc.Endpoints.IMAP.Host != "box.urmail.cn" || doc.Endpoints.IMAP.Port != 993 || doc.Endpoints.IMAP.Security != "tls" {
		t.Fatalf("unexpected imap endpoint: %+v", doc.Endpoints.IMAP)
	}
	if doc.Endpoints.SMTPSubmission == nil || doc.Endpoints.SMTPSubmission.Host != "box.urmail.cn" || doc.Endpoints.SMTPSubmission.Port != 587 || doc.Endpoints.SMTPSubmission.Security != "starttls" {
		t.Fatalf("unexpected smtp_submission endpoint: %+v", doc.Endpoints.SMTPSubmission)
	}
	if doc.Auth.ClientID != oauth.OfficialPublicClientID || !doc.Auth.MFARequiredForConsole {
		t.Fatalf("unexpected auth section: %+v", doc.Auth)
	}
	if !slices.Contains(doc.Auth.RedirectURIs, "cn.urmail.client:/oauth/callback") || !slices.Contains(doc.Auth.RedirectURIs, "urmail://oauth/callback") {
		t.Fatalf("missing official redirect_uris: %v", doc.Auth.RedirectURIs)
	}
	if !slices.Equal(doc.Auth.Scopes, oauth.SupportedMemberScopes()) {
		t.Fatalf("auth scopes mismatch: got %v, want %v", doc.Auth.Scopes, oauth.SupportedMemberScopes())
	}
	if doc.Features.DSL != contracts.CurrentDSL || doc.Features.UIContract != contracts.CurrentUIContract {
		t.Fatalf("unexpected features: %+v", doc.Features)
	}
	if doc.Push.RelayEnabled || doc.Push.DefaultContentMode != "off" {
		t.Fatalf("unexpected push defaults: %+v", doc.Push)
	}

	// 2. Conditional GET with matching ETag returns 304 Not Modified.
	req304 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://mail.acme.test/.well-known/urmail-client", nil)
	req304.Host = "mail.acme.test"
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	r.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("If-None-Match status = %d, want 304", rec304.Code)
	}

	// 3. Default host returns fallback brand (not Acme).
	reqDef := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://box.urmail.cn/.well-known/urmail-client", nil)
	reqDef.Host = "box.urmail.cn"
	recDef := httptest.NewRecorder()
	r.ServeHTTP(recDef, reqDef)
	if recDef.Code != http.StatusOK {
		t.Fatalf("default host status = %d, want 200", recDef.Code)
	}
	var docDef ClientDiscoveryDocument
	_ = json.Unmarshal(recDef.Body.Bytes(), &docDef)
	if docDef.Server.Brand == nil || docDef.Server.Brand.Name != "urMail" || docDef.Server.Brand.Accent != "" {
		t.Fatalf("expected default brand urMail, got %+v", docDef.Server.Brand)
	}
}
