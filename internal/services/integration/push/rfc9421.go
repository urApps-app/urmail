package push

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	// HeaderContentDigest carries RFC 9530 sha-256 content digest for RFC 9421 signatures.
	HeaderContentDigest = "Content-Digest"
	// HeaderSignatureInput carries RFC 9421 Signature-Input metadata.
	HeaderSignatureInput = "Signature-Input"
	// HeaderSignature carries RFC 9421 Ed25519 signature bytes.
	HeaderSignature = "Signature"
)

var (
	// ErrInvalidSignature is returned when RFC 9421 signature verification fails.
	ErrInvalidSignature = errors.New("push: invalid RFC 9421 signature")
)

// SignRelayRequest signs an outbound HTTP request to the push relay using RFC 9421
// HTTP Message Signatures with Ed25519 over ("@method" "@target-uri" "content-digest").
func SignRelayRequest(req *http.Request, body []byte, keyID string, priv ed25519.PrivateKey, now time.Time) error {
	if req == nil || req.URL == nil {
		return fmt.Errorf("%w: nil request", ErrInvalidConfig)
	}
	if len(priv) != ed25519.PrivateKeySize {
		return fmt.Errorf("%w: invalid Ed25519 private key", ErrInvalidConfig)
	}
	keyID = strings.TrimSpace(keyID)
	if keyID == "" {
		return fmt.Errorf("%w: keyID (instance_id) is required for RFC 9421 signing", ErrInvalidConfig)
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}

	digestVal := formatContentDigest(body)
	req.Header.Set(HeaderContentDigest, digestVal)

	sigParams := fmt.Sprintf(`("@method" "@target-uri" "content-digest");created=%d;keyid=%q;alg="ed25519"`, now.UTC().Unix(), keyID)
	sigBase := buildRFC9421SignatureBase(req.Method, req.URL.String(), digestVal, sigParams)
	sig := ed25519.Sign(priv, []byte(sigBase))

	req.Header.Set(HeaderSignatureInput, "sig1="+sigParams)
	req.Header.Set(HeaderSignature, "sig1=:"+base64.StdEncoding.EncodeToString(sig)+":")
	return nil
}

// VerifyRelayRequest verifies an RFC 9421 Ed25519 signed HTTP request against body and pub.
func VerifyRelayRequest(req *http.Request, body []byte, pub ed25519.PublicKey, now time.Time, maxSkew time.Duration) error {
	if req == nil || req.URL == nil || len(pub) != ed25519.PublicKeySize {
		return ErrInvalidSignature
	}
	wantDigest := formatContentDigest(body)
	gotDigest := strings.TrimSpace(req.Header.Get(HeaderContentDigest))
	if gotDigest == "" || gotDigest != wantDigest {
		return fmt.Errorf("%w: content-digest mismatch", ErrInvalidSignature)
	}

	sigInput := strings.TrimSpace(req.Header.Get(HeaderSignatureInput))
	sigParams, ok := strings.CutPrefix(sigInput, "sig1=")
	if !ok || sigParams == "" {
		return fmt.Errorf("%w: missing sig1 Signature-Input", ErrInvalidSignature)
	}
	if maxSkew > 0 && !now.IsZero() {
		if created, ok := extractRFC9421Created(sigParams); ok {
			diff := now.UTC().Sub(time.Unix(created, 0).UTC())
			if diff < -maxSkew || diff > maxSkew {
				return fmt.Errorf("%w: signature timestamp skew exceeded", ErrInvalidSignature)
			}
		}
	}

	sigHdr := strings.TrimSpace(req.Header.Get(HeaderSignature))
	rawSig, ok := strings.CutPrefix(sigHdr, "sig1=:")
	if !ok || !strings.HasSuffix(rawSig, ":") {
		return fmt.Errorf("%w: malformed sig1 Signature header", ErrInvalidSignature)
	}
	sigBytes, err := base64.StdEncoding.DecodeString(strings.TrimSuffix(rawSig, ":"))
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return fmt.Errorf("%w: invalid signature encoding", ErrInvalidSignature)
	}

	sigBase := buildRFC9421SignatureBase(req.Method, req.URL.String(), gotDigest, sigParams)
	if !ed25519.Verify(pub, []byte(sigBase), sigBytes) {
		return fmt.Errorf("%w: signature verification failed", ErrInvalidSignature)
	}
	return nil
}

func formatContentDigest(body []byte) string {
	sum := sha256.Sum256(body)
	return "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
}

func buildRFC9421SignatureBase(method, targetURI, contentDigest, sigParams string) string {
	var b strings.Builder
	b.WriteString(`"@method": `)
	b.WriteString(strings.ToUpper(strings.TrimSpace(method)))
	b.WriteString("\n")
	b.WriteString(`"@target-uri": `)
	b.WriteString(targetURI)
	b.WriteString("\n")
	b.WriteString(`"content-digest": `)
	b.WriteString(contentDigest)
	b.WriteString("\n")
	b.WriteString(`"@signature-params": `)
	b.WriteString(sigParams)
	return b.String()
}

func extractRFC9421Created(sigParams string) (int64, bool) {
	for part := range strings.SplitSeq(sigParams, ";") {
		if val, ok := strings.CutPrefix(strings.TrimSpace(part), "created="); ok {
			n, err := strconv.ParseInt(strings.TrimSpace(val), 10, 64)
			if err == nil {
				return n, true
			}
		}
	}
	return 0, false
}
