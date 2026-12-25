package gateway

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
	"github.com/bushixiucai/urmail/internal/testdb"
)

// TestClientBFFSQLTablesExistInLiveMigrations replays CREATE TABLE / DROP TABLE
// across migrations/*.up.sql and asserts every schema-qualified table referenced
// by the M0/native-client BFF and push SQL exists in the final live schema.
func TestClientBFFSQLTablesExistInLiveMigrations(t *testing.T) {
	t.Parallel()

	repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))
	upFiles, err := filepath.Glob(filepath.Join(repoRoot, "migrations", "*.up.sql"))
	if err != nil || len(upFiles) == 0 {
		t.Fatalf("glob migrations/*.up.sql: err=%v count=%d", err, len(upFiles))
	}
	sort.Strings(upFiles)

	createRe := regexp.MustCompile(`(?i)\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)`)
	dropRe := regexp.MustCompile(`(?i)\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)`)

	liveTables := make(map[string]bool)
	normalize := func(raw string) string {
		s := strings.ToLower(strings.TrimSpace(raw))
		if !strings.Contains(s, ".") {
			return "public." + s
		}
		return s
	}

	for _, f := range upFiles {
		data, rErr := os.ReadFile(f)
		if rErr != nil {
			t.Fatalf("read %s: %v", f, rErr)
		}
		txt := string(data)
		for _, m := range createRe.FindAllStringSubmatch(txt, -1) {
			liveTables[normalize(m[1])] = true
		}
		for _, m := range dropRe.FindAllStringSubmatch(txt, -1) {
			delete(liveTables, normalize(m[1]))
		}
	}

	if liveTables["mailbox.linked_accounts"] {
		t.Fatal("expected mailbox.linked_accounts to be dropped by migration 0207")
	}

	auditFiles := []string{
		filepath.Join(repoRoot, "internal", "services", "gateway", "client_bff.go"),
		filepath.Join(repoRoot, "internal", "services", "gateway", "client_bff_pg.go"),
		filepath.Join(repoRoot, "internal", "services", "gateway", "client_bff_delta.go"),
		filepath.Join(repoRoot, "internal", "services", "gateway", "client_bff_batch.go"),
		filepath.Join(repoRoot, "internal", "services", "gateway", "client_events.go"),
		filepath.Join(repoRoot, "internal", "store", "queries_postgres", "client_batch_idempotency.sql"),
		filepath.Join(repoRoot, "internal", "store", "queries_postgres", "client_devices.sql"),
		filepath.Join(repoRoot, "internal", "store", "queries_postgres", "client_push.sql"),
		filepath.Join(repoRoot, "internal", "store", "queries_postgres", "client_sync.sql"),
		filepath.Join(repoRoot, "internal", "api", "handlers", "dovecot_push.go"),
		filepath.Join(repoRoot, "internal", "api", "handlers", "mailbox_master_audit.go"),
	}

	sqlTableRe := regexp.MustCompile(`(?i)\b(?:FROM|JOIN|INTO|UPDATE)\s+((?:public|mailbox|identity|workspace|integration)\.[a-z_][a-z0-9_]*)`)
	for _, f := range auditFiles {
		data, rErr := os.ReadFile(f)
		if rErr != nil {
			t.Fatalf("read %s: %v", f, rErr)
		}
		for _, m := range sqlTableRe.FindAllStringSubmatch(string(data), -1) {
			tbl := strings.ToLower(m[1])
			if !liveTables[tbl] {
				t.Errorf("%s references table %q which does not exist in live migrations", filepath.Base(f), tbl)
			}
		}
	}
}

// TestClientBFFDeltaEmptyMailDeltaNever500 verifies GET /api/client/v1/sync/delta
// returns 200 OK with empty changes and a valid next_cursor when mailDelta is nil.
func TestClientBFFDeltaEmptyMailDeltaNever500(t *testing.T) {
	t.Parallel()
	gin.SetMode(gin.TestMode)

	cursorKey := sha256.Sum256([]byte("test-delta-cursor-key"))
	ticketKey := sha256.Sum256([]byte("test-delta-ticket-key"))
	codec, err := mailsync.NewCodec(cursorKey[:])
	if err != nil {
		t.Fatalf("NewCodec: %v", err)
	}
	signer, err := resourcetoken.NewSigner(ticketKey[:])
	if err != nil {
		t.Fatalf("NewSigner: %v", err)
	}

	h, err := NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:  codec,
		TicketSigner: signer,
		SyncBackend:  &PGClientSyncBackend{},
		DeviceStore:  &defaultClientDeviceStore{devices: make(map[int64]map[string]DeviceRegistration)},
	})
	if err != nil {
		t.Fatalf("NewClientBFFHandler: %v", err)
	}

	r := gin.New()
	rg := r.Group("/api/client/v1")
	rg.Use(func(c *gin.Context) {
		p := principal.Principal{
			TenantID:         1,
			MailboxID:        42,
			AccountProfileID: 7,
			SubType:          principal.SubTypeMailbox,
			AuthType:         principal.AuthTypeOAuth,
			Scopes: []string{
				"mail:read", "calendar:read", "contacts:read",
				"tasks:read", "notes:read", "workspace:read", "directory:read",
			},
		}
		c.Request = c.Request.WithContext(principal.WithContext(c.Request.Context(), p))
		c.Next()
	})
	h.RegisterRoutes(rg)

	for _, tc := range []struct {
		name  string
		proto string
		query string
	}{
		{name: "v1.0 default", proto: "1.0", query: ""},
		{name: "v1.1 all collections", proto: ClientProtocolVersion, query: "?collections=mail,folders,calendar,contacts,tasks,notes,notifications,directory,trash"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/client/v1/sync/delta"+tc.query, nil)
			req.Header.Set(HeaderClientProtocol, tc.proto)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
			}
			var resp SyncDeltaResponse
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal response: %v", err)
			}
			if resp.NextCursor == "" {
				t.Fatal("expected non-empty next_cursor")
			}
			if resp.Changes == nil {
				t.Fatal("expected non-nil changes slice")
			}
			if resp.Accounts == nil {
				t.Fatal("expected non-nil accounts slice")
			}
		})
	}
}

// TestClientBFFDeltaAgainstPG exercises PGClientSyncBackend.Delta against a real
// migrated PostgreSQL database (including account_profiles, mailbox_changes,
// workspace.change_log, identity.directory_state) when URMAIL_TEST_DATABASE_URL is set.
func TestClientBFFDeltaAgainstPG(t *testing.T) {
	ctx := t.Context()
	_, pool := testdb.OpenMigrated(t)

	// Seed a domain, mailbox, and account_profile.
	var domainID, mailboxID, profileID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO public.domains (tenant_id, name, status)
		VALUES (1, 'delta-audit.example.test', 'active')
		RETURNING id
	`).Scan(&domainID); err != nil {
		t.Fatalf("seed domain: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO public.mailboxes (tenant_id, domain_id, address, local_part, password_hash, status)
		VALUES (1, $1, 'alice@delta-audit.example.test', 'alice', 'hash', 'active')
		RETURNING id
	`, domainID).Scan(&mailboxID); err != nil {
		t.Fatalf("seed mailbox: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO mailbox.account_profiles (tenant_id, primary_mailbox_id, email_identifier, status)
		VALUES (1, $1, 'alice@delta-audit.example.test', 'active')
		RETURNING id
	`, mailboxID).Scan(&profileID); err != nil {
		t.Fatalf("seed account_profile: %v", err)
	}

	pCtx := principal.WithContext(ctx, principal.Principal{
		TenantID:         1,
		MailboxID:        mailboxID,
		AccountProfileID: profileID,
		SubType:          principal.SubTypeMailbox,
		AuthType:         principal.AuthTypeOAuth,
	})

	backend := &PGClientSyncBackend{pool: pool.Pool}
	res, err := backend.Delta(pCtx, DeltaQuery{
		ProfileID:       profileID,
		ProtocolVersion: ClientProtocolVersion,
		Collections:     []string{"mail", "folders", "calendar", "contacts", "tasks", "notes", "notifications", "directory", "trash"},
		Limit:           50,
	})
	if err != nil {
		t.Fatalf("PGClientSyncBackend.Delta failed: %v", err)
	}
	if len(res.Accounts) != 1 {
		t.Fatalf("accounts len = %d, want 1", len(res.Accounts))
	}
	if res.Accounts[0].Provider != "local_dovecot" || res.Accounts[0].DisplayAddress != "alice@delta-audit.example.test" {
		t.Fatalf("unexpected account state: %+v", res.Accounts[0])
	}
	if res.Changes == nil {
		t.Fatal("expected non-nil changes slice")
	}
}
