package push

import (
	"crypto/ecdh"
	"crypto/hpke"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	// HPKEInfoPrefix is prepended to instance_id || device_id per design §3.1.
	HPKEInfoPrefix = "urmail-push-v1"
	// MaxE2EEPlaintextBytes is the strict 2 KiB upper bound on HPKE plaintext payloads.
	MaxE2EEPlaintextBytes = 2048
	// MaxE2EETitleRunes truncates notification preview titles before HPKE sealing.
	MaxE2EETitleRunes = 120
	// MaxE2EEBodyRunes truncates notification preview bodies before HPKE sealing.
	MaxE2EEBodyRunes = 240
	// X25519KeyBytes is the fixed size of an X25519 public/private key and HPKE enc output.
	X25519KeyBytes = 32
)

var (
	// ErrPlaintextTooLarge is returned when an E2EE push payload exceeds MaxE2EEPlaintextBytes.
	ErrPlaintextTooLarge = errors.New("push: e2ee plaintext exceeds 2048 bytes")
	// ErrInvalidHPKEKey is returned when an X25519 public or private key is invalid.
	ErrInvalidHPKEKey = errors.New("push: invalid X25519 HPKE key")
	// ErrHPKEDecryptFailed is returned when HPKE decryption fails.
	ErrHPKEDecryptFailed = errors.New("push: HPKE decryption failed")
)

// E2EEPayload is the structured client-side notification preview encrypted under
// RFC 9180 HPKE (DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20Poly1305, mode_base).
// Server logs MUST NEVER record any serialized form or fields of this struct.
type E2EEPayload struct {
	V          int    `json:"v"`
	Kind       string `json:"kind"`
	ProfileID  int64  `json:"profile_id"`
	Collection string `json:"collection"`
	ID         string `json:"id"`
	Title      string `json:"title"`
	Body       string `json:"body"`
	Badge      int    `json:"badge,omitempty"`
	TS         int64  `json:"ts"`
}

// HPKEInfo constructs the RFC 9180 info binding: "urmail-push-v1" || instance_id || device_id.
func HPKEInfo(instanceID, deviceID string) []byte {
	return []byte(HPKEInfoPrefix + instanceID + deviceID)
}

// MarshalE2EEPayload normalizes (truncates title/body to 120/240 runes), validates,
// and encodes p into JSON guaranteed to be <= 2048 bytes.
func MarshalE2EEPayload(p E2EEPayload) ([]byte, error) {
	if p.V == 0 {
		p.V = 1
	}
	if p.V != 1 {
		return nil, fmt.Errorf("%w: unsupported e2ee payload version %d", ErrInvalidPayload, p.V)
	}
	if strings.TrimSpace(p.Kind) == "" || p.ProfileID <= 0 || p.TS <= 0 {
		return nil, fmt.Errorf("%w: e2ee payload missing kind, profile_id, or ts", ErrInvalidPayload)
	}
	p.Title = truncateRunes(p.Title, MaxE2EETitleRunes)
	p.Body = truncateRunes(p.Body, MaxE2EEBodyRunes)

	raw, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	if len(raw) > MaxE2EEPlaintextBytes {
		return nil, ErrPlaintextTooLarge
	}
	return raw, nil
}

// SealE2EE encrypts plaintext (<= 2 KiB) to a device's 32-byte X25519 public key using
// RFC 9180 HPKE Mode Base: DHKEM(X25519, HKDF-SHA256) + HKDF-SHA256 + ChaCha20Poly1305.
// Returns unpadded base64url(enc || ct) with empty AAD matching urmail-push-crypto.
func SealE2EE(recipientPKBytes []byte, instanceID, deviceID string, plaintext []byte) (string, error) {
	if len(plaintext) > MaxE2EEPlaintextBytes {
		return "", ErrPlaintextTooLarge
	}
	if len(recipientPKBytes) != X25519KeyBytes {
		return "", fmt.Errorf("%w: expected 32 bytes, got %d", ErrInvalidHPKEKey, len(recipientPKBytes))
	}
	ecdhPub, err := ecdh.X25519().NewPublicKey(recipientPKBytes)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrInvalidHPKEKey, err)
	}
	pub, err := hpke.NewDHKEMPublicKey(ecdhPub)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrInvalidHPKEKey, err)
	}
	info := HPKEInfo(instanceID, deviceID)
	envelope, err := hpke.Seal(pub, hpke.HKDFSHA256(), hpke.ChaCha20Poly1305(), info, plaintext)
	if err != nil {
		return "", fmt.Errorf("push: HPKE seal failed: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(envelope), nil
}

// OpenE2EE decrypts an unpadded base64url(enc || ct) HPKE envelope using the device's
// 32-byte X25519 private key and info = "urmail-push-v1" || instance_id || device_id.
func OpenE2EE(recipientSKBytes []byte, instanceID, deviceID, envelopeB64URL string) ([]byte, error) {
	return OpenRawRFC9180(recipientSKBytes, HPKEInfo(instanceID, deviceID), nil, envelopeB64URL)
}

// OpenRawRFC9180 decrypts a raw RFC 9180 Mode Base envelope (base64url(enc || ct))
// with explicit info and aad bytes (used for RFC 9180 Appendix A.2 vector verification).
func OpenRawRFC9180(recipientSKBytes, info, aad []byte, envelopeB64URL string) ([]byte, error) {
	if len(recipientSKBytes) != X25519KeyBytes {
		return nil, fmt.Errorf("%w: expected 32 bytes, got %d", ErrInvalidHPKEKey, len(recipientSKBytes))
	}
	envelope, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(envelopeB64URL))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid base64url envelope: %w", ErrHPKEDecryptFailed, err)
	}
	if len(envelope) <= X25519KeyBytes {
		return nil, fmt.Errorf("%w: envelope too short", ErrHPKEDecryptFailed)
	}
	ecdhPriv, err := ecdh.X25519().NewPrivateKey(recipientSKBytes)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidHPKEKey, err)
	}
	priv, err := hpke.NewDHKEMPrivateKey(ecdhPriv)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidHPKEKey, err)
	}
	enc := envelope[:X25519KeyBytes]
	ct := envelope[X25519KeyBytes:]
	recip, err := hpke.NewRecipient(enc, priv, hpke.HKDFSHA256(), hpke.ChaCha20Poly1305(), info)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrHPKEDecryptFailed, err)
	}
	pt, err := recip.Open(aad, ct)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrHPKEDecryptFailed, err)
	}
	return pt, nil
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	n := 0
	for _, r := range s {
		if n >= maxRunes {
			break
		}
		b.WriteRune(r)
		n++
	}
	return b.String()
}
