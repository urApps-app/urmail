package gateway

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	"github.com/bushixiucai/urmail/internal/services/integration/push"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

type stubFullDeviceStore struct {
	byProfile map[int64]map[string]DeviceRegistration
}

func newStubFullDeviceStore() *stubFullDeviceStore {
	return &stubFullDeviceStore{byProfile: make(map[int64]map[string]DeviceRegistration)}
}

func (s *stubFullDeviceStore) RegisterDevice(_ context.Context, profileID int64, req RegisterDeviceRequest) (DeviceRegistration, error) {
	if s.byProfile[profileID] == nil {
		s.byProfile[profileID] = make(map[string]DeviceRegistration)
	}
	reg := DeviceRegistration{
		AccountProfileID: profileID,
		DeviceID:         req.DeviceID,
		Platform:         req.Platform,
		DeviceName:       req.DeviceName,
		AppVersion:       req.AppVersion,
		PushProvider:     req.PushProvider,
		PushMode:         req.PushMode,
		PushEnv:          req.PushEnv,
		AppID:            req.AppID,
		Locale:           req.Locale,
		RegisteredAt:     time.Now().UTC(),
	}
	s.byProfile[profileID][req.DeviceID] = reg
	return reg, nil
}

func (s *stubFullDeviceStore) ListDevices(_ context.Context, profileID int64) ([]DeviceRegistration, error) {
	out := make([]DeviceRegistration, 0, len(s.byProfile[profileID]))
	for _, r := range s.byProfile[profileID] {
		out = append(out, r)
	}
	return out, nil
}

func (s *stubFullDeviceStore) PatchDevice(_ context.Context, profileID int64, deviceID string, req PatchDeviceRequest) (DeviceRegistration, error) {
	if s.byProfile[profileID] == nil {
		return DeviceRegistration{}, ErrDeviceNotFound
	}
	reg, ok := s.byProfile[profileID][deviceID]
	if !ok {
		return DeviceRegistration{}, ErrDeviceNotFound
	}
	if req.PushMode != nil {
		reg.PushMode = *req.PushMode
	}
	if req.Locale != nil {
		reg.Locale = *req.Locale
	}
	s.byProfile[profileID][deviceID] = reg
	return reg, nil
}

func (s *stubFullDeviceStore) DeleteDevice(_ context.Context, profileID int64, deviceID string) error {
	if s.byProfile[profileID] != nil {
		if _, ok := s.byProfile[profileID][deviceID]; ok {
			delete(s.byProfile[profileID], deviceID)
			return nil
		}
	}
	return ErrDeviceNotFound
}

func TestClientBFFM0B1DevicesHarmonyOSAndDeviceMismatch(t *testing.T) {
	gin.SetMode(gin.TestMode)

	codec, _ := mailsync.NewCodec([]byte("0123456789abcdef0123456789abcdef"))
	signer, _ := resourcetoken.NewSigner([]byte("fedcba9876543210fedcba9876543210"))
	devStore := newStubFullDeviceStore()

	h, err := NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:  codec,
		TicketSigner: signer,
		SyncBackend:  &defaultClientSyncBackend{},
		DeviceStore:  devStore,
	})
	if err != nil {
		t.Fatalf("NewClientBFFHandler: %v", err)
	}

	var curPrincipal principal.Principal
	r := gin.New()
	rg := r.Group("/api/client/v1", func(c *gin.Context) {
		c.Request = c.Request.WithContext(principal.WithContext(c.Request.Context(), curPrincipal))
		c.Next()
	})
	h.RegisterRoutes(rg)

	pk32 := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x42}, 32))
	curPrincipal = principal.Principal{
		TenantID:         1,
		MailboxID:        42,
		AccountProfileID: 10,
		DeviceID:         "harmony-phone-1",
		SubType:          principal.SubTypeMailbox,
		AuthType:         principal.AuthTypeOAuth,
		Scopes:           []string{"mail:read", "workspace:read"},
	}

	// 1. Register HarmonyOS device with hms_push_kit + 32-byte HPKE pubkey + X-Client-Protocol echo.
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/client/v1/devices", bytes.NewBufferString(`{
		"device_id":"harmony-phone-1",
		"platform":"harmonyos",
		"push_provider":"`+push.ProviderHMSPushKit+`",
		"push_mode":"e2ee",
		"device_hpke_pk":"`+pk32+`",
		"relay_grant":"opaque-grant-1",
		"app_id":"cn.urmail.client",
		"locale":"zh-CN"
	}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST /devices = %d (%s), want 201", rec.Code, rec.Body.String())
	}
	if proto := rec.Header().Get(HeaderClientProtocol); proto != "1.1" {
		t.Fatalf("X-Client-Protocol = %q, want 1.1", proto)
	}

	// 2. GET /devices lists the registered device.
	reqList := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/client/v1/devices", nil)
	recList := httptest.NewRecorder()
	r.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("GET /devices = %d (%s), want 200", recList.Code, recList.Body.String())
	}
	var listResp struct {
		Devices []DeviceRegistration `json:"devices"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &listResp); err != nil || len(listResp.Devices) != 1 {
		t.Fatalf("unexpected GET /devices response: %s", recList.Body.String())
	}

	// 3. PATCH /devices/:id updates push_mode & locale.
	reqPatch := httptest.NewRequestWithContext(context.Background(), http.MethodPatch, "/api/client/v1/devices/harmony-phone-1", bytes.NewBufferString(`{"push_mode":"wake","locale":"en"}`))
	reqPatch.Header.Set("Content-Type", "application/json")
	recPatch := httptest.NewRecorder()
	r.ServeHTTP(recPatch, reqPatch)
	if recPatch.Code != http.StatusOK {
		t.Fatalf("PATCH /devices = %d (%s), want 200", recPatch.Code, recPatch.Body.String())
	}

	// 4. Token device_id mismatch returns 403 DEVICE_MISMATCH on POST/PATCH/DELETE.
	for _, tc := range []struct {
		method, path, body string
	}{
		{http.MethodPost, "/api/client/v1/devices", `{"device_id":"other-device","platform":"ios","push_provider":"relay"}`},
		{http.MethodPatch, "/api/client/v1/devices/other-device", `{"push_mode":"off"}`},
		{http.MethodDelete, "/api/client/v1/devices/other-device", ``},
	} {
		q := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, bytes.NewBufferString(tc.body))
		q.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, q)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s %s with mismatched device_id = %d (%s), want 403", tc.method, tc.path, w.Code, w.Body.String())
		}
	}

	// 5. Invalid HPKE key length (< 32 bytes) rejected with 400.
	badPK := base64.RawURLEncoding.EncodeToString([]byte("too-short"))
	reqBadPK := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/client/v1/devices", bytes.NewBufferString(`{
		"device_id":"harmony-phone-1","platform":"harmonyos","push_provider":"relay","device_hpke_pk":"`+badPK+`"
	}`))
	reqBadPK.Header.Set("Content-Type", "application/json")
	recBadPK := httptest.NewRecorder()
	r.ServeHTTP(recBadPK, reqBadPK)
	if recBadPK.Code != http.StatusBadRequest {
		t.Fatalf("short HPKE key = %d, want 400", recBadPK.Code)
	}

	// 6. Production PGClientBFFHandler fails loud when pool or secret missing.
	if _, err := NewPGClientBFFHandler(PGClientBFFConfig{}); err == nil {
		t.Fatal("expected NewPGClientBFFHandler to fail when PlatformPool is nil")
	}
}
