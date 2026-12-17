package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

type certificateOwnerLookup struct {
	owners map[int64]int64 // certificate id -> tenant id
}

func (f certificateOwnerLookup) GetTLSCertificate(_ context.Context, arg store.GetTLSCertificateParams) (store.TlsCertificates, error) {
	if owner, ok := f.owners[arg.ID]; ok && owner == arg.TenantID {
		return store.TlsCertificates{ID: arg.ID, TenantID: arg.TenantID}, nil
	}
	return store.TlsCertificates{}, pgx.ErrNoRows
}

func TestValidateCaddySiteCertificateRejectsForeignKey(t *testing.T) {
	ctx := context.Background()
	lookup := certificateOwnerLookup{owners: map[int64]int64{7: 1}}

	own := int64(7)
	if err := validateCaddySiteCertificate(ctx, lookup, 1, &own); err != nil {
		t.Fatalf("own certificate rejected: %v", err)
	}
	foreign := int64(7)
	if err := validateCaddySiteCertificate(ctx, lookup, 2, &foreign); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("foreign certificate error = %v, want pgx.ErrNoRows", err)
	}
	if err := validateCaddySiteCertificate(ctx, lookup, 1, nil); err != nil {
		t.Fatalf("nil certificate rejected: %v", err)
	}
	if err := validateCaddySiteCertificate(ctx, nil, 1, &own); err == nil {
		t.Fatal("nil lookup accepted a certificate")
	}
	if err := validateCaddySiteCertificate(ctx, lookup, 0, &own); err == nil {
		t.Fatal("missing tenant accepted a certificate")
	}
}

func TestCaddySiteCertificateTenantIsolationPG(t *testing.T) {
	platform, app := authIntegrationDatabase(t)
	ctx := context.Background()
	scalar := func(query string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := platform.QueryRow(ctx, query, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := platform.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	brand := scalar("INSERT INTO brands(slug,name) VALUES('caddy-cert-tenant','Caddy Cert Tenant') RETURNING id")
	tenantA := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Caddy A','caddy-a','active') RETURNING id", brand)
	tenantB := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Caddy B','caddy-b','active') RETURNING id", brand)
	userA := scalar("INSERT INTO users(email,password_hash) VALUES('caddy-a@example.test','hash') RETURNING id")
	exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", userA, tenantA)

	// Tenant B owns a certificate with private key paths.
	certB := scalar(`INSERT INTO tls_certificates(tenant_id,name,usage,primary_domain,source,status,cert_path,key_path,not_after)
		VALUES($1,'foreign-cert','web','foreign.example.test','uploaded','active','/etc/ssl/foreign.crt','/etc/ssl/foreign.key',now() + interval '30 days')
		RETURNING id`, tenantB)
	certA := scalar(`INSERT INTO tls_certificates(tenant_id,name,usage,primary_domain,source,status,cert_path,key_path,not_after)
		VALUES($1,'own-cert','web','own.example.test','uploaded','active','/etc/ssl/own.crt','/etc/ssl/own.key',now() + interval '30 days')
		RETURNING id`, tenantA)

	// Legacy/bad row: tenant A's site points at tenant B's certificate.
	legacySite := scalar(`INSERT INTO caddy_sites(tenant_id,site_key,domain,mode,tls_mode,certificate_id)
		VALUES($1,'legacy-a','legacy-a.example.test','static','certificate',$2) RETURNING id`, tenantA, certB)
	ownSite := scalar(`INSERT INTO caddy_sites(tenant_id,site_key,domain,mode,tls_mode,certificate_id)
		VALUES($1,'own-b','own-b.example.test','static','certificate',$2) RETURNING id`, tenantB, certB)

	q := store.New(platform.Pool)
	rows, err := q.PlatformListEnabledCaddySites(ctx)
	if err != nil {
		t.Fatalf("PlatformListEnabledCaddySites: %v", err)
	}
	byID := make(map[int64]store.PlatformListEnabledCaddySitesRow, len(rows))
	for _, row := range rows {
		byID[row.ID] = row
	}
	bad, ok := byID[legacySite]
	if !ok {
		t.Fatalf("legacy site missing from platform snapshot: %+v", rows)
	}
	if bad.CertPath != "" || bad.KeyPath != "" || bad.CertStatus != "" {
		t.Fatalf("cross-tenant certificate material leaked into tenant A site: cert_path=%q key_path=%q cert_status=%q", bad.CertPath, bad.KeyPath, bad.CertStatus)
	}
	good, ok := byID[ownSite]
	if !ok {
		t.Fatalf("tenant B site missing from platform snapshot: %+v", rows)
	}
	if good.CertPath != "/etc/ssl/foreign.crt" || good.KeyPath != "/etc/ssl/foreign.key" || good.CertStatus != "active" {
		t.Fatalf("tenant B own certificate binding was lost: cert_path=%q key_path=%q cert_status=%q", good.CertPath, good.KeyPath, good.CertStatus)
	}

	// Handler writes: tenant A must not be able to bind tenant B's certificate.
	h := &CaddySitesHandler{Store: store.New(app.Pool), AppPool: app}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, tenantA)
		c.Set(middleware.ContextUserID, userA)
		c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
			UserID:           userA,
			Permissions:      []string{rbac.PermSystemRead, rbac.PermSystemManage},
			DomainScope:      rbac.DomainScopeAll,
			AllowedDomainIDs: []int64{},
		})
		c.Next()
	})
	r.Use(middleware.RequireTenantTx(app, zap.NewNop()))
	r.POST("/sites", h.Create)
	r.PUT("/sites/:id", h.Update)

	createBody := fmt.Sprintf(`{"site_key":"cert-create","domain":"cert-create.example.test","mode":"static","aliases":[],"tls_mode":"certificate","certificate_id":%d}`, certB)
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/sites", strings.NewReader(createBody))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("create with foreign certificate = %d body=%s, want 400", w.Code, w.Body.String())
	}
	var crossCount int64
	if err := platform.QueryRow(ctx, "SELECT count(*) FROM caddy_sites WHERE tenant_id=$1 AND domain='cert-create.example.test'", tenantA).Scan(&crossCount); err != nil {
		t.Fatal(err)
	}
	if crossCount != 0 {
		t.Fatalf("cross-tenant certificate create persisted a site")
	}

	// A same-tenant certificate still works.
	ownCreateBody := fmt.Sprintf(`{"site_key":"cert-own","domain":"cert-own.example.test","mode":"static","aliases":[],"tls_mode":"certificate","certificate_id":%d}`, certA)
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(ctx, http.MethodPost, "/sites", strings.NewReader(ownCreateBody))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("create with own certificate = %d body=%s, want 201", w.Code, w.Body.String())
	}

	// Update must reject a foreign certificate and leave the existing binding intact.
	var ownSiteID int64
	if err := platform.QueryRow(ctx, "SELECT id FROM caddy_sites WHERE tenant_id=$1 AND site_key='cert-own'", tenantA).Scan(&ownSiteID); err != nil {
		t.Fatal(err)
	}
	updateBody := fmt.Sprintf(`{"site_key":"cert-own","domain":"cert-own.example.test","mode":"static","aliases":[],"tls_mode":"certificate","certificate_id":%d}`, certB)
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(ctx, http.MethodPut, "/sites/"+fmt.Sprint(ownSiteID), strings.NewReader(updateBody))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("update with foreign certificate = %d body=%s, want 400", w.Code, w.Body.String())
	}
	var boundCert int64
	if err := platform.QueryRow(ctx, "SELECT COALESCE(certificate_id, 0) FROM caddy_sites WHERE id=$1", ownSiteID).Scan(&boundCert); err != nil {
		t.Fatal(err)
	}
	if boundCert != certA {
		t.Fatalf("site certificate changed after rejected update: got %d want %d", boundCert, certA)
	}
}
