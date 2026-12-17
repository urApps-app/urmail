package backupauto

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/bushixiucai/urmail/internal/secrets"
)

func newTestBox(t *testing.T) *secrets.Box {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	box, err := secrets.New(key)
	if err != nil {
		t.Fatal(err)
	}
	return box
}

func TestDestinationValidate(t *testing.T) {
	cases := []struct {
		name        string
		destination Destination
		wantErr     bool
	}{
		{"s3 ok", Destination{Type: "s3", Bucket: "b"}, false},
		{"s3 missing bucket", Destination{Type: "s3"}, true},
		{"s3 endpoint auto-scheme", Destination{Type: "s3", Bucket: "b", Endpoint: "minio.example.com:9000"}, false},
		{"s3 bad endpoint", Destination{Type: "s3", Bucket: "b", Endpoint: "ftp://x"}, true},
		{"sftp ok", Destination{Type: "sftp", Endpoint: "host:2222"}, false},
		{"sftp with scheme", Destination{Type: "sftp", Endpoint: "https://host"}, true},
		{"sftp with path", Destination{Type: "sftp", Endpoint: "host/path"}, true},
		{"webdav ok", Destination{Type: "webdav", Endpoint: "https://dav.example.com"}, false},
		{"webdav missing endpoint", Destination{Type: "webdav"}, true},
		{"webdav embedded creds", Destination{Type: "webdav", Endpoint: "https://u:p@dav.example.com"}, true},
		{"unknown type", Destination{Type: "ftp"}, true},
		{"empty type", Destination{}, true},
	}
	for _, tc := range cases {
		err := tc.destination.Validate()
		if tc.wantErr && err == nil {
			t.Fatalf("%s: expected error", tc.name)
		}
		if !tc.wantErr && err != nil {
			t.Fatalf("%s: unexpected error %v", tc.name, err)
		}
	}
}

func TestDestinationResolveBuildsURIs(t *testing.T) {
	box := newTestBox(t)

	credsBlob, err := json.Marshal(DestinationCredentials{
		S3:       S3Credentials{AccessKeyID: "AKID", SecretKey: "SECRET", Region: "eu-west-1"},
		SFTPUser: "ops",
		WebDAV:   WebDAVCredentials{Username: "dav", Password: "pw"},
	})
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := box.EncryptString(string(credsBlob))
	if err != nil {
		t.Fatal(err)
	}

	uri, creds, err := Destination{Type: "s3", Bucket: "b", Prefix: "/gen/", Endpoint: "https://minio:9000", Credentials: cipher}.Resolve(box)
	if err != nil {
		t.Fatal(err)
	}
	if uri != "s3://b/gen" {
		t.Fatalf("s3 uri %q", uri)
	}
	if creds.S3.AccessKeyID != "AKID" || creds.S3.Endpoint != "https://minio:9000" || creds.S3.Region != "eu-west-1" {
		t.Fatalf("s3 creds %+v", creds.S3)
	}

	uri, creds, err = Destination{Type: "sftp", Endpoint: "host.example.com:2222", Prefix: "urmail", Credentials: cipher}.Resolve(box)
	if err != nil {
		t.Fatal(err)
	}
	if uri != "sftp://ops@host.example.com:2222/urmail" {
		t.Fatalf("sftp uri %q", uri)
	}
	if creds.SFTP.Password != "" {
		t.Fatal("sftp credentials must come from the decrypted blob, not other members")
	}

	uri, creds, err = Destination{Type: "webdav", Endpoint: "https://dav.example.com:8443", Prefix: "/backups/", Credentials: cipher}.Resolve(box)
	if err != nil {
		t.Fatal(err)
	}
	if uri != "webdavs://dav.example.com:8443/backups" {
		t.Fatalf("webdav uri %q", uri)
	}
	if creds.WebDAV.Username != "dav" || creds.WebDAV.Password != "pw" {
		t.Fatalf("webdav creds %+v", creds.WebDAV)
	}

	// https endpoints map to the webdavs scheme.
	uri, _, err = Destination{Type: "webdav", Endpoint: "https://dav.example.com", Credentials: cipher}.Resolve(box)
	if err != nil {
		t.Fatal(err)
	}
	if uri != "webdavs://dav.example.com/" {
		t.Fatalf("webdav https uri %q", uri)
	}
}

func TestDestinationResolveFailClosed(t *testing.T) {
	box := newTestBox(t)
	// Encrypted credentials without a box must fail, never fall back.
	_, _, err := Destination{Type: "s3", Bucket: "b", Credentials: "enc:v1:AAAA"}.Resolve(nil)
	if err == nil {
		t.Fatal("nil secrets box with encrypted credentials must fail")
	}
	// A corrupt ciphertext must fail, never silently pass through.
	_, _, err = Destination{Type: "s3", Bucket: "b", Credentials: "enc:v1:bm90LWF0YWxsLWEtY2lwaGVydGV4dA"}.Resolve(box)
	if err == nil {
		t.Fatal("corrupt credential ciphertext must fail")
	}
	// sftp without a username is unusable.
	plain, err := json.Marshal(DestinationCredentials{SFTP: SFTPCredentials{Password: "p"}})
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := box.EncryptString(string(plain))
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = Destination{Type: "sftp", Endpoint: "h:22", Credentials: cipher}.Resolve(box)
	if err == nil {
		t.Fatal("sftp without username must fail")
	}
}

func TestDestinationStatusOfRedactsCredentials(t *testing.T) {
	destination := Destination{
		Type: "s3", Bucket: "b", Prefix: "p", Endpoint: "http://minio:9000",
		Enabled: true, AgeRecipient: "age1public", Credentials: "enc:v1:SEEKRET",
	}
	status := destination.StatusOf()
	encoded, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	body := string(encoded)
	for _, forbidden := range []string{"SEEKRET", "enc:v1"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("status leaks %q: %s", forbidden, body)
		}
	}
	if !status.HasCredentials || !status.Enabled || status.Type != "s3" {
		t.Fatalf("status flags wrong: %+v", status)
	}
}

func TestProbeFailsClosedOnTransportFailure(t *testing.T) {
	if err := Probe(context.Background(), failingStore{}); err == nil {
		t.Fatal("probe against a broken store must fail")
	}
}

func TestDestinationValidateRejectsInsecureAndInternalEndpoints(t *testing.T) {
	cases := []struct {
		name        string
		destination Destination
		wantErr     bool
	}{
		{"s3 https custom endpoint", Destination{Type: "s3", Bucket: "b", Endpoint: "https://minio.example.com:9000"}, false},
		{"s3 public ip endpoint", Destination{Type: "s3", Bucket: "b", Endpoint: "https://8.8.8.8:9000"}, false},
		{"s3 plaintext http", Destination{Type: "s3", Bucket: "b", Endpoint: "http://minio.example.com:9000"}, true},
		{"s3 loopback", Destination{Type: "s3", Bucket: "b", Endpoint: "https://127.0.0.1:9000"}, true},
		{"s3 metadata", Destination{Type: "s3", Bucket: "b", Endpoint: "https://169.254.169.254"}, true},
		{"s3 private", Destination{Type: "s3", Bucket: "b", Endpoint: "https://10.0.0.5:9000"}, true},
		{"s3 localhost name", Destination{Type: "s3", Bucket: "b", Endpoint: "https://localhost:9000"}, true},
		{"s3 internal suffix", Destination{Type: "s3", Bucket: "b", Endpoint: "https://minio.internal:9000"}, true},
		{"webdav https", Destination{Type: "webdav", Endpoint: "https://dav.example.com"}, false},
		{"webdav plaintext http", Destination{Type: "webdav", Endpoint: "http://dav.example.com"}, true},
		{"webdav loopback", Destination{Type: "webdav", Endpoint: "https://127.0.0.1/"}, true},
		{"webdav ipv6 loopback", Destination{Type: "webdav", Endpoint: "https://[::1]/"}, true},
		{"webdav localhost", Destination{Type: "webdav", Endpoint: "https://localhost/"}, true},
		{"webdav metadata name", Destination{Type: "webdav", Endpoint: "https://metadata.google.internal/"}, true},
		{"sftp public host", Destination{Type: "sftp", Endpoint: "backup.example.com:22"}, false},
		{"sftp loopback ip", Destination{Type: "sftp", Endpoint: "127.0.0.1:22"}, true},
		{"sftp private ip", Destination{Type: "sftp", Endpoint: "192.168.1.10:22"}, true},
		{"sftp link local ip", Destination{Type: "sftp", Endpoint: "169.254.169.254:22"}, true},
		{"sftp localhost", Destination{Type: "sftp", Endpoint: "localhost:22"}, true},
	}
	for _, tc := range cases {
		err := tc.destination.Validate()
		if tc.wantErr && err == nil {
			t.Fatalf("%s: expected rejection", tc.name)
		}
		if !tc.wantErr && err != nil {
			t.Fatalf("%s: unexpected rejection: %v", tc.name, err)
		}
	}
}

func TestDestinationCredentialScopeBinding(t *testing.T) {
	box := newTestBox(t)
	plain, err := json.Marshal(DestinationCredentials{WebDAV: WebDAVCredentials{Username: "u", Password: "p"}})
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := box.EncryptString(string(plain))
	if err != nil {
		t.Fatal(err)
	}
	binding := Destination{Type: "webdav", Endpoint: "https://dav.example.com", Credentials: cipher}.CredentialScope()
	if binding != "webdav|dav.example.com" {
		t.Fatalf("unexpected webdav credential scope %q", binding)
	}
	bound := Destination{Type: "webdav", Endpoint: "https://dav.example.com", Credentials: cipher, CredentialTarget: binding}
	if err := bound.Validate(); err != nil {
		t.Fatalf("bound destination must validate: %v", err)
	}
	redirected := bound
	redirected.Endpoint = "https://attacker.example.com"
	if err := redirected.Validate(); err == nil {
		t.Fatal("credentials bound to dav.example.com must not validate for a different endpoint")
	}
	s3Binding := Destination{Type: "s3", Bucket: "b", Endpoint: "https://minio.example.com:9000"}.CredentialScope()
	if s3Binding != "s3|minio.example.com:9000" {
		t.Fatalf("unexpected s3 credential scope %q", s3Binding)
	}
	if (Destination{Type: "s3", Bucket: "b"}).CredentialScope() == s3Binding {
		t.Fatal("AWS default endpoint and custom endpoint must not share a credential binding")
	}
}

func TestOffsiteDialerBlocksInternalAddresses(t *testing.T) {
	ln, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	for _, addr := range []string{ln.Addr().String(), "localhost:" + strings.Split(ln.Addr().String(), ":")[1]} {
		conn, dialErr := publicOnlyDialContext(t.Context(), "tcp", addr)
		if conn != nil {
			_ = conn.Close()
		}
		if dialErr == nil {
			t.Fatalf("public-only dialer connected to internal address %q", addr)
		}
	}
}

func TestParseDestinationHardensPublicDialing(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	parsed, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	store, err := ParseDestination("webdav://"+parsed.Host+"/", Credentials{WebDAV: WebDAVCredentials{Username: "u", Password: "p"}})
	if err == nil {
		if err := store.Upload(t.Context(), "x.age", strings.NewReader("x"), 1); err == nil {
			t.Fatal("production ParseDestination must not dial a loopback destination")
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("loopback server received %d requests through hardened ParseDestination", hits.Load())
	}
}

func TestParseOperatorDestinationAllowsExplicitLoopback(t *testing.T) {
	endpoint := newWebDAVServer(t, "", "")
	store, err := ParseOperatorDestination("webdav://"+endpoint.Host+"/", Credentials{})
	if err != nil {
		t.Fatalf("explicit operator destination rejected: %v", err)
	}
	if err := store.Upload(t.Context(), "x.age", strings.NewReader("x"), 1); err != nil {
		t.Fatalf("explicit operator loopback destination failed: %v", err)
	}
}
