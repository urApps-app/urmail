package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

func TestCoalescingClientEventBrokerCoalesceAndLimits(t *testing.T) {
	broker := NewCoalescingClientEventBroker(WithCoalesceWindow(40 * time.Millisecond))

	ctx := t.Context()
	ch1, unsub1, err := broker.SubscribeDevice(ctx, 123, "dev-a")
	if err != nil {
		t.Fatalf("sub 1: %v", err)
	}
	defer unsub1()

	_, unsub2, err := broker.SubscribeDevice(ctx, 123, "dev-a")
	if err != nil {
		t.Fatalf("sub 2: %v", err)
	}
	defer unsub2()

	// 3rd stream for same device must be rejected (max 2 per device).
	if _, _, err := broker.SubscribeDevice(ctx, 123, "dev-a"); !errors.Is(err, ErrTooManyConnections) {
		t.Fatalf("expected ErrTooManyConnections on 3rd stream for dev-a, got %v", err)
	}

	// Fill up remaining 8 streams on distinct devices to reach profile limit 10.
	unsubs := make([]func(), 0, 8)
	for i := range 8 {
		_, u, sErr := broker.SubscribeDevice(ctx, 123, "dev-other-"+string(rune('0'+i)))
		if sErr != nil {
			t.Fatalf("sub %d: %v", i+3, sErr)
		}
		unsubs = append(unsubs, u)
	}
	defer func() {
		for _, u := range unsubs {
			u()
		}
	}()

	// 11th stream on profile must be rejected (max 10 per profile).
	if _, _, err := broker.SubscribeDevice(ctx, 123, "dev-overflow"); !errors.Is(err, ErrTooManyConnections) {
		t.Fatalf("expected ErrTooManyConnections on 11th stream for profile, got %v", err)
	}

	// Fire multiple delta events inside the coalesce window -> single coalesced delta frame.
	broker.PublishDelta(123, "notes")
	broker.PublishDelta(123, "mail")
	broker.PublishDelta(123, "notes")

	select {
	case ev := <-ch1:
		if ev.Event != "delta" {
			t.Fatalf("event = %q, want delta", ev.Event)
		}
		data, _ := ev.Data.(map[string]any)
		cols, _ := data["collections"].([]string)
		if !slices.Equal(cols, []string{"mail", "notes"}) {
			t.Fatalf("coalesced collections = %v, want [mail notes]", cols)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for coalesced delta")
	}

	// Ensure no duplicate second delta arrived.
	select {
	case extra := <-ch1:
		t.Fatalf("unexpected extra coalesced event: %+v", extra)
	case <-time.After(60 * time.Millisecond):
	}

	// Immediate session_revoked event.
	broker.PublishSessionRevoked(123, "oauth_revoked")
	select {
	case ev := <-ch1:
		if ev.Event != "session_revoked" {
			t.Fatalf("event = %q, want session_revoked", ev.Event)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for session_revoked")
	}

	// PG NOTIFY payload parser.
	tid, mid, col, ok := parseClientEventNotifyPayload("1:42:mail")
	if !ok || tid != 1 || mid != 42 || col != "mail" {
		t.Fatalf("parseClientEventNotifyPayload failed: ok=%v tid=%d mid=%d col=%q", ok, tid, mid, col)
	}
	if _, _, _, ok := parseClientEventNotifyPayload("bad-payload"); ok {
		t.Fatalf("expected bad payload to be rejected")
	}
}

func newM0B4TestServer(t *testing.T, broker *CoalescingClientEventBroker) (*gin.Engine, *resourcetoken.Signer) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	codec, err := mailsync.NewCodec(bytes.Repeat([]byte{0x61}, 32))
	if err != nil {
		t.Fatalf("NewCodec: %v", err)
	}
	signer, err := resourcetoken.NewSigner(bytes.Repeat([]byte{0x62}, 32))
	if err != nil {
		t.Fatalf("NewSigner: %v", err)
	}
	h, err := NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:     codec,
		TicketSigner:    signer,
		SyncBackend:     &PGClientSyncBackend{},
		DeviceStore:     &defaultClientDeviceStore{devices: make(map[int64]map[string]DeviceRegistration)},
		EventBroker:     broker,
		SSEPingInterval: 30 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("NewClientBFFHandler: %v", err)
	}

	r := gin.New()
	rg := r.Group("/api/client/v1")
	rg.Use(func(c *gin.Context) {
		if strings.HasPrefix(c.GetHeader("Authorization"), "Bearer native-oauth-token") {
			ctx := principal.WithContext(c.Request.Context(), principal.Principal{
				TenantID:         1,
				MailboxID:        501,
				AccountProfileID: 123,
				SubType:          principal.SubTypeMailbox,
				AuthType:         principal.AuthTypeOAuth,
				Scopes:           []string{"mail:read", "workspace:read"},
				ClientID:         "urmail-official-app",
				DeviceID:         "ios-dev-1",
			})
			c.Request = c.Request.WithContext(ctx)
		}
		c.Next()
	})
	h.RegisterRoutes(rg)
	return r, signer
}

func TestClientBFFM0B4NativeBearerSSEWithoutOriginAndBrowserTicketWithOrigin(t *testing.T) {
	broker := NewCoalescingClientEventBroker(WithCoalesceWindow(20 * time.Millisecond))
	r, _ := newM0B4TestServer(t, broker)

	// 1. Native OAuth Bearer SSE without Origin and without ticket -> 200 OK, retry: 5000, connected, coalesced delta, ping!
	ctx, cancel := context.WithCancel(t.Context())
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/client/v1/events", nil)
	req.Header.Set("Authorization", "Bearer native-oauth-token")
	rec := httptest.NewRecorder()

	done := make(chan struct{})
	go func() {
		defer close(done)
		r.ServeHTTP(rec, req)
	}()

	time.Sleep(15 * time.Millisecond)
	broker.PublishDelta(123, "mail")
	broker.PublishDelta(123, "tasks")
	time.Sleep(80 * time.Millisecond)
	cancel()
	<-done

	if rec.Code != http.StatusOK {
		t.Fatalf("native Bearer SSE status = %d body = %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{
		"retry: 5000\n\n",
		"event: connected\n",
		"event: delta\n",
		`"collections":["mail","tasks"]`,
		": ping\n\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("SSE stream missing %q:\n%s", want, body)
		}
	}

	// 2. Browser ticket issued via POST /events/ticket binds client_id + device_id,
	//    and GET /events?ticket=... WITHOUT Origin MUST be rejected with 403 MISSING_ORIGIN.
	ticketReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/events/ticket", strings.NewReader(`{"transport":"sse"}`))
	ticketReq.Header.Set("Authorization", "Bearer native-oauth-token")
	ticketReq.Header.Set("Origin", "https://mail.example.com")
	ticketReq.Header.Set("Content-Type", "application/json")
	ticketRec := httptest.NewRecorder()
	r.ServeHTTP(ticketRec, ticketReq)
	if ticketRec.Code != http.StatusCreated {
		t.Fatalf("POST /events/ticket status = %d body = %s", ticketRec.Code, ticketRec.Body.String())
	}
	var ticketResp EventsTicketResponse
	_ = json.Unmarshal(ticketRec.Body.Bytes(), &ticketResp)

	noOriginReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/client/v1/events?ticket="+ticketResp.Ticket, nil)
	noOriginRec := httptest.NewRecorder()
	r.ServeHTTP(noOriginRec, noOriginReq)
	if noOriginRec.Code != http.StatusForbidden || !strings.Contains(noOriginRec.Body.String(), "MISSING_ORIGIN") {
		t.Fatalf("browser ticket without Origin: expected 403 MISSING_ORIGIN, got %d %s", noOriginRec.Code, noOriginRec.Body.String())
	}
}

func TestClientBFFM0B4WebSocketSubprotocolAndEvents(t *testing.T) {
	broker := NewCoalescingClientEventBroker(WithCoalesceWindow(20 * time.Millisecond))
	r, _ := newM0B4TestServer(t, broker)

	ts := httptest.NewServer(r)
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/client/v1/events/ws"
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	conn, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		Subprotocols: []string{EventWSSubprotocol},
		HTTPHeader: http.Header{
			"Authorization": []string{"Bearer native-oauth-token"},
		},
	})
	if err != nil {
		t.Fatalf("websocket.Dial failed: %v", err)
	}
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	defer func() { _ = conn.Close(websocket.StatusNormalClosure, "") }()

	if conn.Subprotocol() != EventWSSubprotocol {
		t.Fatalf("subprotocol = %q, want %q", conn.Subprotocol(), EventWSSubprotocol)
	}

	// Read connected frame.
	_, rawConn, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read connected frame: %v", err)
	}
	var connectedFrame map[string]any
	if err := json.Unmarshal(rawConn, &connectedFrame); err != nil {
		t.Fatalf("unmarshal connected: %v", err)
	}
	if connectedFrame["event"] != "connected" {
		t.Fatalf("first WS event = %v, want connected", connectedFrame["event"])
	}

	// Trigger coalesced delta and verify frame arrives on WS.
	broker.PublishDelta(123, "calendar")
	broker.PublishDelta(123, "mail")

	_, rawDelta, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read delta frame: %v", err)
	}
	if !strings.Contains(string(rawDelta), `"event":"delta"`) || !strings.Contains(string(rawDelta), `"calendar"`) || !strings.Contains(string(rawDelta), `"mail"`) {
		t.Fatalf("unexpected WS delta frame: %s", string(rawDelta))
	}
}
