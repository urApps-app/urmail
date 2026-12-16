package push

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatalf("hex decode %q: %v", s, err)
	}
	return b
}

func TestHPKERFC9180VectorsAndCrossLanguageInterop(t *testing.T) {
	// 1. RFC 9180 Appendix A.2 (DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20Poly1305, Mode Base, seq=0).
	a2SK := mustHex(t, "8057991eef8f1f1af18f4a9491d16a1ce333f695d4db8e38da75975c4478e0fb")
	a2Info := mustHex(t, "4f6465206f6e2061204772656369616e2055726e")
	a2AAD := mustHex(t, "436f756e742d30")
	a2WantPT := mustHex(t, "4265617574792069732074727574682c20747275746820626561757479")
	a2Env := "GvoI097AR6ZDiFFj8RgEdvp921TGqAKeoz-VeWvyrEocUlDYA07Ct4S6LP1p29uK9AbP4_-TjhMfDe-Mi2C02yGZPGLOgYg9LdG1Gig"

	gotA2, err := OpenRawRFC9180(a2SK, a2Info, a2AAD, a2Env)
	if err != nil {
		t.Fatalf("OpenRawRFC9180(Appendix A.2): %v", err)
	}
	if !bytes.Equal(gotA2, a2WantPT) {
		t.Fatalf("Appendix A.2 plaintext mismatch: got %q want %q", gotA2, a2WantPT)
	}

	// 2. Shared cross-language vector from urmail-client/fixtures/push-vectors/hpke-rfc9180.json.
	vecSK := mustHex(t, "91e2dd577c3ed6d08ef5432abb9589d4e81fca0942a4decd4c29458124830733")
	vecPK := mustHex(t, "1a239249ea74403babc01f32df9931a16f71ac8972c461d69fed15640e310639")
	vecWantPT := mustHex(t, "7b2276223a312c226b696e64223a226d61696c222c2270726f66696c655f6964223a3132332c22636f6c6c656374696f6e223a226d61696c222c226964223a226d3a3432222c227469746c65223a224e6577206d6573736167652066726f6d20416c696365222c22626f6479223a2253656520796f752061742031303a3030222c226261646765223a352c227473223a313736353830303030307d")
	vecEnv := "47lwiqohp_HmKpXuKNHl1gsPzu1saFmQE6VLMY6eCxWteKqLuCgAcJApkEJkczrsG9lMG94xusvGhqoA4R4cwnCpTrZovq7T-ZULOuKA2QiXPzeQWnuWkF6ahshc-UE55urvqlilHHGZWZcrCbA84WNx2TFaHf6Ny9nxbg-IgrslKQSV35FoxEGuFGDpUUw7HLYfDZbzM3Fv-KERxQQU_FiaBbjCnBg8b1hwdJ_UJt2MYSZqUg_00T1n5CgDT4O50Dqgx1NIXBZug8Y"

	gotVec, err := OpenE2EE(vecSK, "box.urmail.cn", "dev-ios-01", vecEnv)
	if err != nil {
		t.Fatalf("OpenE2EE(urmail_e2ee_mail_preview_v1): %v", err)
	}
	if !bytes.Equal(gotVec, vecWantPT) {
		t.Fatalf("shared vector plaintext mismatch: got %s want %s", gotVec, vecWantPT)
	}

	// 3. Round-trip SealE2EE -> OpenE2EE with same key pair + wrong device_id fails.
	sealed, err := SealE2EE(vecPK, "box.urmail.cn", "dev-ios-01", vecWantPT)
	if err != nil {
		t.Fatalf("SealE2EE: %v", err)
	}
	opened, err := OpenE2EE(vecSK, "box.urmail.cn", "dev-ios-01", sealed)
	if err != nil || !bytes.Equal(opened, vecWantPT) {
		t.Fatalf("round-trip OpenE2EE failed: err=%v pt=%s", err, opened)
	}
	if _, err := OpenE2EE(vecSK, "box.urmail.cn", "wrong-device", sealed); err == nil {
		t.Fatalf("expected OpenE2EE with mismatched device_id info binding to fail")
	}

	// 4. Reject > 2 KiB plaintext.
	tooBig := bytes.Repeat([]byte("A"), MaxE2EEPlaintextBytes+1)
	if _, err := SealE2EE(vecPK, "box.urmail.cn", "dev-ios-01", tooBig); !errors.Is(err, ErrPlaintextTooLarge) {
		t.Fatalf("expected ErrPlaintextTooLarge, got %v", err)
	}

	// 5. MarshalE2EEPayload truncates title (120 runes) and body (240 runes).
	ptBytes, err := MarshalE2EEPayload(E2EEPayload{
		Kind:       "mail",
		ProfileID:  123,
		Collection: "mail",
		ID:         "m:1",
		Title:      strings.Repeat("标", 200),
		Body:       strings.Repeat("正", 400),
		TS:         1765800000,
	})
	if err != nil {
		t.Fatalf("MarshalE2EEPayload: %v", err)
	}
	var parsed E2EEPayload
	_ = json.Unmarshal(ptBytes, &parsed)
	if len([]rune(parsed.Title)) != MaxE2EETitleRunes || len([]rune(parsed.Body)) != MaxE2EEBodyRunes {
		t.Fatalf("unexpected truncation: title=%d body=%d", len([]rune(parsed.Title)), len([]rune(parsed.Body)))
	}
}

func TestRFC9421Ed25519SignAndVerify(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	body := []byte(`{"grant":"g1","mode":"wake","priority":"high","collapse_id":"p1-mail","ttl":300,"category":"MAIL","alert_fallback_key":"push.generic.mail"}`)

	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "https://push.urmail.cn/v1/push", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if err := SignRelayRequest(req, body, "inst-box-urmail-cn", priv, now); err != nil {
		t.Fatalf("SignRelayRequest: %v", err)
	}

	if err := VerifyRelayRequest(req, body, pub, now.Add(5*time.Second), time.Minute); err != nil {
		t.Fatalf("VerifyRelayRequest valid request failed: %v", err)
	}
	// Tampered body must fail.
	if err := VerifyRelayRequest(req, append(body, 'x'), pub, now, time.Minute); err == nil {
		t.Fatalf("expected tampered body to fail RFC 9421 verification")
	}
	// Wrong key must fail.
	otherPub, _, _ := ed25519.GenerateKey(rand.Reader)
	if err := VerifyRelayRequest(req, body, otherPub, now, time.Minute); err == nil {
		t.Fatalf("expected wrong public key to fail RFC 9421 verification")
	}
}

type fakePushDeviceStore struct {
	mu         sync.Mutex
	devices    []RegisteredPushDevice
	deliveries []DeliveryRecord
	failCounts map[int64]int
}

func (s *fakePushDeviceStore) ListPushableDevices(_ context.Context, _, _ int64) ([]RegisteredPushDevice, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]RegisteredPushDevice, 0, len(s.devices))
	for _, d := range s.devices {
		if d.PushMode != PushModeOff {
			out = append(out, d)
		}
	}
	return out, nil
}

func (s *fakePushDeviceStore) RecordDelivery(_ context.Context, rec DeliveryRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deliveries = append(s.deliveries, rec)
	return nil
}

func (s *fakePushDeviceStore) RecordFailure(_ context.Context, _, rowID int64) (int, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failCounts == nil {
		s.failCounts = make(map[int64]int)
	}
	s.failCounts[rowID]++
	cnt := s.failCounts[rowID]
	mode := PushModeWake
	for i := range s.devices {
		if s.devices[i].RowID == rowID {
			s.devices[i].FailureCount = cnt
			if cnt >= MaxConsecutivePushFailures {
				s.devices[i].PushMode = PushModeOff
			}
			mode = s.devices[i].PushMode
		}
	}
	return cnt, mode, nil
}

func (s *fakePushDeviceStore) RecordSuccess(_ context.Context, _, rowID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failCounts != nil {
		s.failCounts[rowID] = 0
	}
	return nil
}

func TestOutboxPushDispatcherDisabledByDefaultE2EEFailureCapAndZeroPIILogs(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	devPriv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	devPK := devPriv.PublicKey().Bytes()

	const (
		secretGrant   = "grant-secret-token-xyz987"
		secretToken   = "apns-raw-token-abc123"
		secretSubject = "CONFIDENTIAL Q4 ACQUISITION"
		secretBody    = "Meet alice.secret@corp.test in room 404"
	)

	var (
		httpCalls  int
		lastReq    *http.Request
		lastBody   []byte
		returnCode = http.StatusAccepted
	)
	httpClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			httpCalls++
			lastReq = r.Clone(r.Context())
			b, _ := io.ReadAll(r.Body)
			lastBody = b
			return &http.Response{
				StatusCode: returnCode,
				Body:       io.NopCloser(strings.NewReader(`{"ok":true}`)),
				Header:     make(http.Header),
			}, nil
		}),
	}

	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	core, logs := observer.New(zap.DebugLevel)
	logger := zap.New(core)

	store := &fakePushDeviceStore{
		devices: []RegisteredPushDevice{
			{
				RowID:            11,
				TenantID:         1,
				AccountProfileID: 123,
				DeviceID:         "ios-dev-01",
				Platform:         "ios",
				PushProvider:     ProviderRelay,
				PushMode:         PushModeE2EE,
				RelayGrant:       secretGrant,
				PushToken:        secretToken,
				DeviceHPKEPK:     devPK,
			},
		},
	}

	settings := RelaySettings{
		RelayEnabled: false, // Disabled by default!
		RelayURL:     "https://push.urmail.cn",
		ContentMode:  PushModeE2EE,
		InstanceID:   "box.urmail.cn",
		SigningKey:   priv,
	}

	dispatcher := &OutboxPushDispatcher{
		Settings: func(context.Context) (RelaySettings, error) { return settings, nil },
		Store:    store,
		Sender:   &HTTPRelayV1Sender{Client: httpClient, Now: func() time.Time { return now }},
		Debounce: 3 * time.Second,
		Now:      func() time.Time { return now },
		Logger:   logger,
	}

	// 1. Disabled by default -> ErrRelayDisabled and ZERO outbound HTTP calls.
	mailPayload, _ := json.Marshal(map[string]any{
		"tenant_id":          1,
		"account_profile_id": 123,
		"mailbox_id":         42,
		"event":              "MessageNew",
		"resource_id":        "m:1001:INBOX:1:99",
		"title":              secretSubject,
		"body":               secretBody,
	})
	if err := dispatcher.HandleOutboxEvent(t.Context(), EventClientMailChanged, mailPayload); !errors.Is(err, ErrRelayDisabled) {
		t.Fatalf("disabled relay expected ErrRelayDisabled, got %v", err)
	}
	if httpCalls != 0 {
		t.Fatalf("disabled relay made %d HTTP calls, want 0", httpCalls)
	}

	// 2. Flag-only mail change must NOT push even when relay is enabled.
	settings.RelayEnabled = true
	flagPayload, _ := json.Marshal(map[string]any{
		"tenant_id":          1,
		"account_profile_id": 123,
		"event":              "FlagsSet",
	})
	if err := dispatcher.HandleOutboxEvent(t.Context(), EventClientMailChanged, flagPayload); err != nil {
		t.Fatalf("flag-only event err = %v", err)
	}
	if httpCalls != 0 {
		t.Fatalf("flag-only change must not send push, got %d calls", httpCalls)
	}

	// 3. Enabled relay + e2ee device -> RFC 9421 signed HPKE ciphertext push.
	if err := dispatcher.HandleOutboxEvent(t.Context(), EventClientMailChanged, mailPayload); err != nil {
		t.Fatalf("e2ee push failed: %v", err)
	}
	if httpCalls != 1 {
		t.Fatalf("expected 1 HTTP call, got %d", httpCalls)
	}
	if err := VerifyRelayRequest(lastReq, lastBody, pub, now, time.Minute); err != nil {
		t.Fatalf("outbound relay request failed RFC 9421 verification: %v", err)
	}
	var wire RelayPushRequest
	if err := json.Unmarshal(lastBody, &wire); err != nil {
		t.Fatalf("unmarshal relay wire: %v", err)
	}
	if wire.Mode != PushModeE2EE || wire.Category != "MAIL" || wire.AlertFallbackKey != I18nPushGenericMail || wire.Priority != "high" {
		t.Fatalf("unexpected relay wire metadata: %+v", wire)
	}
	// Plaintext subject/body MUST NOT appear in cleartext wire JSON.
	if strings.Contains(string(lastBody), secretSubject) || strings.Contains(string(lastBody), secretBody) {
		t.Fatalf("e2ee wire body leaked plaintext!")
	}
	// Decrypt ciphertext on device side and verify exact content.
	pt, err := OpenE2EE(devPriv.Bytes(), "box.urmail.cn", "ios-dev-01", wire.Ciphertext)
	if err != nil {
		t.Fatalf("device OpenE2EE failed: %v", err)
	}
	if !strings.Contains(string(pt), secretSubject) || !strings.Contains(string(pt), secretBody) {
		t.Fatalf("decrypted e2ee payload mismatch: %s", pt)
	}

	// 4. 3-second debounce suppresses immediate duplicate for same device+kind.
	now = now.Add(1 * time.Second)
	if err := dispatcher.HandleOutboxEvent(t.Context(), EventClientMailChanged, mailPayload); err != nil {
		t.Fatalf("debounced call err = %v", err)
	}
	if httpCalls != 1 {
		t.Fatalf("expected debounce to suppress duplicate within 3s, got %d calls", httpCalls)
	}

	// 5. Verify HMS category mappings for calendar, task, admin_mfa.
	if HMSCategoryForKind("calendar_reminder") != "WORK" || HMSCategoryForKind("task") != "WORK" || HMSCategoryForKind("admin_mfa") != "ACCOUNT" {
		t.Fatalf("unexpected HMS category mappings")
	}
	if AlertFallbackKeyForKind("calendar_reminder") != I18nPushGenericCalendar ||
		AlertFallbackKeyForKind("task") != I18nPushGenericTask ||
		AlertFallbackKeyForKind("admin_mfa") != I18nPushGenericWorkspace {
		t.Fatalf("unexpected fallback i18n keys")
	}

	// 6. 20 consecutive failures auto-disable device push_mode -> 'off'.
	returnCode = http.StatusBadGateway
	for range MaxConsecutivePushFailures {
		now = now.Add(4 * time.Second)
		_ = dispatcher.HandleOutboxEvent(t.Context(), EventClientMailChanged, mailPayload)
	}
	if store.devices[0].PushMode != PushModeOff {
		t.Fatalf("expected device push_mode='off' after %d failures, got %q", MaxConsecutivePushFailures, store.devices[0].PushMode)
	}
	lastDel := store.deliveries[len(store.deliveries)-1]
	if lastDel.Status != "disabled" {
		t.Fatalf("expected final delivery status='disabled', got %q", lastDel.Status)
	}

	// 7. Zero-PII log redaction check across ALL emitted log entries!
	forbidden := []string{secretGrant, secretToken, secretSubject, secretBody, wire.Ciphertext, "alice.secret@corp.test"}
	for _, entry := range logs.All() {
		raw, _ := json.Marshal(entry.ContextMap())
		line := entry.Message + " " + string(raw)
		for _, needle := range forbidden {
			if needle != "" && strings.Contains(line, needle) {
				t.Fatalf("PII/secret leak detected in push log (%q): %s", needle, line)
			}
		}
	}
}
