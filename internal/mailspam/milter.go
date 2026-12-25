// Milter wire transport for the spam verdict service.
//
// This file implements the Postfix milter protocol (v6 subset) needed to
// observe a message and insert spam verdict headers. The framing follows the
// same length-prefixed, one-command-byte design as internal/mail/frommilter;
// it is deliberately self-contained because this transport needs WRITE
// actions (SMFIR_INSHEADER at end-of-body), RCPT and BODY events, none of
// which the From-authorization enforcer negotiates or handles.
//
// Protocol subset handled:
//
//	'O' SMFIC_OPTNEG   -> negotiate version 6 with SMFIF_ADDHDRS; keep RCPT,
//	                      HEADER and BODY events enabled
//	'D' SMFIC_MACRO    -> accumulate macro key=value pairs (no reply)
//	'C' SMFIC_CONNECT  -> continue
//	'H' SMFIC_HELO     -> continue
//	'M' SMFIC_MAIL     -> reset per-message state; capture envelope from
//	'R' SMFIC_RCPT     -> capture envelope recipients (needed for the
//	                      per-mailbox policy lookup)
//	'T' SMFIC_DATA     -> continue
//	'L' SMFIC_HEADER   -> collect headers (bounded)
//	'N' SMFIC_EOH      -> continue (classification happens at EOM so the
//	                      body sample is available)
//	'B' SMFIC_BODY     -> append to the bounded body sample; continue
//	'E' SMFIC_BODYEOB  -> classify; reply with SMFIR_INSHEADER actions and
//	                      continue, or reject when explicitly configured
//	'A' SMFIC_ABORT    -> reset session state (no reply)
//	'Q' SMFIC_QUIT     -> close
//
// Safety: this milter NEVER discards, quarantines or silently drops mail.
// The only actions it can send are header insertions, continue, and (only
// when DenyActions is explicitly enabled in configuration, default OFF) a
// rejection of messages whose verdict reached the deny threshold.

package mailspam

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/mailauth"
)

// Milter protocol command bytes (SMFIC_*).
const (
	cmdAbort   = 'A'
	cmdBody    = 'B'
	cmdConnect = 'C'
	cmdMacro   = 'D'
	cmdEOB     = 'E'
	cmdHelo    = 'H'
	cmdHeader  = 'L'
	cmdMail    = 'M'
	cmdOptNeg  = 'O'
	cmdEOH     = 'N'
	cmdQuit    = 'Q'
	cmdRcpt    = 'R'
	cmdData    = 'T'
	cmdUnknown = 'U'
)

// Milter response bytes (SMFIR_*).
const (
	resContinue  = 'c'
	resReject    = 'r'
	resTempFail  = 't'
	resReplyCode = 'y'
	resAccept    = 'a'
	resInsHeader = 'i'
	resChgHeader = 'm'
)

// Negotiated capability bits.
const (
	protoVersion    = 6
	actionAddHdrs   = 1 << 0
	actionChgHdrs   = 1 << 4  // Strip sender-supplied verdict headers before adding trusted ones.
	protoHdrLeadSpc = 1 << 20 // SMFIP_HDR_LEADSPC: preserve exact post-colon header whitespace.
	// maxPacket bounds one wire packet; headers are small, body chunks are
	// split by the MTA. Same bound as the frommilter transport.
	maxPacket = 1 << 21 // 2 MiB

	// maxHeaders bounds collected headers per message (header storms are a
	// known milter resource risk).
	maxHeaders = 512
	// maxMacroEntries and maxMacroBytes bound per-connection and per-message
	// SMFIC_MACRO storage against multi-packet memory exhaustion.
	maxMacroEntries = 64
	maxMacroBytes   = 16 << 10 // 16 KiB
	// DefaultMaxBodySampleBytes bounds the body kept for classification;
	// token evidence rarely needs more, and the memory ceiling is then
	// bounded per connection.
	DefaultMaxBodySampleBytes = 64 << 10 // 64 KiB
	// DefaultMaxFullBodyBytes bounds KeepFullBody retention (32 MiB).
	DefaultMaxFullBodyBytes = 32 << 20
	// DefaultIdleTimeout bounds one wire read; a stuck client cannot pin a
	// goroutine forever.
	DefaultIdleTimeout = 5 * time.Minute
)

// MilterConfig controls the wire layer only; classification thresholds live
// in the pure engine constants.
type MilterConfig struct {
	// Authentication seals bounded, receive-time DKIM facts. Nil preserves
	// delivery behavior while mail without a verifiable proof remains unknown.
	Authentication *mailauth.Receiver
	// DenyActions enables SMFIR_REJECT for verdicts at DenyScoreThreshold.
	// It is OFF by default: v1 classification + Junk foldering is the
	// product behavior and nothing must be rejected by accident.
	DenyActions bool
	// DenyScoreThreshold is the score at or above which rejection applies
	// when DenyActions is enabled. The default matches the sender-list
	// weight, so only an explicit deny rule would reject.
	DenyScoreThreshold float64
	// MaxBodySampleBytes caps the retained body sample.
	MaxBodySampleBytes int
	// KeepFullBody retains the ENTIRE body in VerdictRequest.FullBody for
	// handlers that must transform it (DKIM signing). Off by default: the
	// classifier only needs the bounded sample.
	KeepFullBody bool
	// MaxFullBodyBytes caps KeepFullBody retention (default 32 MiB).
	// Exceeding it marks the capture incomplete and the handler must
	// degrade to pass-through.
	MaxFullBodyBytes int
	// IdleTimeout bounds one wire read.
	IdleTimeout time.Duration
}

// setDefaults fills unset fields.
func (c MilterConfig) withDefaults() MilterConfig {
	if c.MaxBodySampleBytes <= 0 {
		c.MaxBodySampleBytes = DefaultMaxBodySampleBytes
	}
	if c.IdleTimeout <= 0 {
		c.IdleTimeout = DefaultIdleTimeout
	}
	if c.DenyScoreThreshold <= 0 {
		c.DenyScoreThreshold = WeightSenderList
	}
	return c
}

// VerdictRequest is everything the wire layer learned about one message.
type VerdictRequest struct {
	SASLUser     string
	EnvelopeFrom string
	Recipients   []string
	Headers      []Header
	BodySample   []byte
	// FullBody carries the complete body (raw wire bytes) when the milter
	// config enables KeepFullBody; nil otherwise.
	FullBody []byte
	// ClientAddr is the {client_addr} macro / SMFIC_CONNECT peer address.
	ClientAddr string
	// PeerAddr is the actual transport RemoteAddr() of the milter TCP peer.
	PeerAddr string
	// FullBodyIncomplete / HeadersIncomplete mark captures that were
	// truncated by size caps; transformation handlers must degrade to
	// pass-through because a signature over a truncated capture would not
	// verify on delivery.
	FullBodyIncomplete bool
	HeadersIncomplete  bool
}

// VerdictResponse is the classification outcome expressed as milter actions.
// InsertHeaders are inserted at the top of the header block in slice order.
type VerdictResponse struct {
	InsertHeaders  [][2]string
	DeleteHeaders  []string
	Reject         bool
	RejectReason   string
	TempFail       bool
	TempFailReason string
}

// VerdictHandler classifies one message. Implementations must never panic:
// a milter crash with milter_default_action=accept silently degrades to
// unflagged delivery, which is exactly what the alert surface exists to make
// visible.
type VerdictHandler interface {
	Decide(ctx context.Context, req VerdictRequest) VerdictResponse
}

// VerdictFunc adapts a function to VerdictHandler.
type VerdictFunc func(ctx context.Context, req VerdictRequest) VerdictResponse

// Decide implements VerdictHandler.
func (f VerdictFunc) Decide(ctx context.Context, req VerdictRequest) VerdictResponse {
	return f(ctx, req)
}

// HeaderNameSpam / HeaderNameScore are the two headers this service writes.
const (
	HeaderNameSpam  = "X-UrMail-Spam"
	HeaderNameScore = "X-UrMail-Spam-Score"
)

// VerdictHeaders renders a verdict as the wire-layer header pair. The value
// of X-UrMail-Spam is yes|no|unsure; the score keeps two decimals so the
// header is stable and grep-able.
func VerdictHeaders(v Verdict) [][2]string {
	flag := "no"
	switch v.Class {
	case ClassSpam:
		flag = "yes"
	case ClassUnsure:
		flag = "unsure"
	}
	return [][2]string{
		{HeaderNameSpam, flag},
		{HeaderNameScore, formatScore(v.Score)},
	}
}

func formatScore(score float64) string {
	// Fixed two-decimal formatting is deterministic across architectures and
	// locale-independent.
	return strconv.FormatFloat(score, 'f', 2, 64)
}

// packet reads one length-prefixed packet including its command byte.
func packet(r io.Reader, timeout time.Duration) ([]byte, error) {
	var lenBuf [4]byte
	if err := readFullDeadline(r, lenBuf[:], timeout); err != nil {
		return nil, err
	}
	length := binary.BigEndian.Uint32(lenBuf[:])
	if length == 0 || length > maxPacket {
		return nil, errors.New("mailspam: packet length out of bounds")
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

func readFullDeadline(r io.Reader, buf []byte, timeout time.Duration) error {
	type deadliner interface{ SetReadDeadline(time.Time) error }
	if d, ok := r.(deadliner); ok {
		if err := d.SetReadDeadline(time.Now().Add(timeout)); err != nil {
			return err
		}
	}
	_, err := io.ReadFull(r, buf)
	return err
}

func writeResponse(w io.Writer, response byte) error {
	buf := []byte{0, 0, 0, 1, response}
	binary.BigEndian.PutUint32(buf[:4], 1)
	_, err := w.Write(buf)
	return err
}

// writePayload writes one action packet with a payload.
func writePayload(w io.Writer, response byte, payload []byte) error {
	if len(payload) > maxPacket-1 {
		return errors.New("mailspam: action payload too large")
	}
	buf := make([]byte, 5+len(payload))
	//nolint:gosec // G115: len(payload) <= maxPacket-1 by the guard above.
	binary.BigEndian.PutUint32(buf[:4], uint32(1+len(payload)))
	buf[4] = response
	copy(buf[5:], payload)
	_, err := w.Write(buf)
	return err
}

// optNeg replies to SMFIC_OPTNEG: protocol v6, SMFIF_ADDHDRS|SMFIF_CHGHDRS,
// and NO skip flags because RCPT and BODY events are required for the
// per-mailbox policy lookup and the content sample. When the MTA offers
// SMFIP_HDR_LEADSPC, negotiate it so receive-side c=simple DKIM verification
// sees exact post-colon whitespace.
func optNeg(w io.Writer, payload []byte) (bool, error) {
	var protoFlags uint32
	if len(payload) >= 12 {
		offered := binary.BigEndian.Uint32(payload[8:12])
		if offered&protoHdrLeadSpc != 0 {
			protoFlags |= protoHdrLeadSpc
		}
	}
	reply := make([]byte, 17)
	reply[4] = cmdOptNeg
	binary.BigEndian.PutUint32(reply[5:9], protoVersion)
	binary.BigEndian.PutUint32(reply[9:13], actionAddHdrs|actionChgHdrs)
	binary.BigEndian.PutUint32(reply[13:17], protoFlags)
	binary.BigEndian.PutUint32(reply[:4], 13)
	_, err := w.Write(reply)
	return protoFlags&protoHdrLeadSpc != 0, err
}

// splitNUL decodes an NUL-separated payload into fields.
func splitNUL(payload []byte) []string {
	parts := strings.Split(string(payload), "\x00")
	if len(parts) > 0 && parts[len(parts)-1] == "" {
		parts = parts[:len(parts)-1]
	}
	return parts
}

// address cleanup: milter MAIL/RCPT payloads carry the address as
// "<user@example.com>" possibly followed by ESMTP parameters.
func cleanAddress(raw string) string {
	raw = strings.TrimSpace(raw)
	if at := strings.IndexByte(raw, '<'); at >= 0 {
		if end := strings.IndexByte(raw[at:], '>'); end > 0 {
			raw = raw[at+1 : at+end]
		} else {
			raw = raw[at+1:]
		}
	}
	raw = strings.TrimSpace(raw)
	if strings.EqualFold(raw, "postmaster") {
		return raw
	}
	return strings.ToLower(raw)
}

// Full-message DKIM capture is an optional enrichment, never a delivery gate.
// Limit concurrent 16 MiB captures and their verification buffers; overload
// delivers normally without a proof instead of retaining unbounded MIME bodies.
var authenticationCaptureSlots = make(chan struct{}, 4)

// session is one connection's mutable state.
type session struct {
	cfg     MilterConfig
	handler VerdictHandler
	// connectionMacros survive the whole TCP connection (CONNECT/Helo
	// stage: {daemon_name}, {client_addr}, ...); messageMacros are reset
	// per message (MAIL/DATA stage: {auth_authen}, ...). Lookup merges
	// both with the message level winning (QA wiring-fix-2 S-2b: clearing
	// the connection level at EOM made the SECOND mail on a persistent
	// SMTP connection lose {client_addr} and skip signing).
	connectionMacros         map[string]string
	messageMacros            map[string]string
	connectionMacroBytes     int
	messageMacroBytes        int
	connectionAddr           string
	peerAddr                 string
	headerLeadSpace          bool
	recipients               []string
	headers                  []Header
	authHeaders              []mailauth.Header
	body                     []byte
	fullBody                 []byte
	fullBodyIncomplete       bool
	headersIncomplete        bool
	authenticationBody       []byte
	authenticationIncomplete bool
	authenticationSlot       bool
	headerBytes              int
	envelopeFrom             string
	verdictHeaders           map[string]uint32
	// dirty marks that a message is in flight (MAIL seen, not yet EOM/ABORT).
	dirty bool
}

func (s *session) resetMessage() {
	if s.authenticationSlot {
		<-authenticationCaptureSlots
		s.authenticationSlot = false
	}
	s.recipients = nil
	s.headers = nil
	s.authHeaders = nil
	s.body = nil
	s.fullBody = nil
	s.fullBodyIncomplete = false
	s.headersIncomplete = false
	s.authenticationBody = nil
	s.authenticationIncomplete = false
	s.headerBytes = 0
	s.envelopeFrom = ""
	s.verdictHeaders = nil
	// messageMacros are NOT cleared here: Postfix may deliver MAIL-stage
	// macros ({auth_authen}) before or after MAIL, and stale ones are
	// cleared at EOM/ABORT instead (the original contract).
	s.dirty = false
}

func (s *session) startAuthenticationCapture() {
	if s.cfg.Authentication == nil {
		return
	}
	select {
	case authenticationCaptureSlots <- struct{}{}:
		s.authenticationSlot = true
	default:
		s.authenticationIncomplete = true
	}
}

// handlePacket advances the session for one command. The returned actions are
// response packets to write (nil means no reply), and done reports connection
// completion.
func (s *session) handlePacket(ctx context.Context, pkt []byte, w io.Writer) (done bool, err error) {
	if len(pkt) == 0 {
		return true, errors.New("mailspam: empty packet")
	}
	cmd, payload := pkt[0], pkt[1:]
	switch cmd {
	case cmdOptNeg:
		leadSpace, err := optNeg(w, payload)
		if err == nil {
			s.headerLeadSpace = leadSpace
		}
		return false, err
	case cmdMacro:
		// SMFIC_MACRO packets expect NO reply; answering would desynchronize
		// the response stream. The payload's FIRST byte is the stage the
		// macros apply to: Connect/Helo macros are CONNECTION-level
		// (survive EOM — {client_addr} rides there), later stages are
		// message-level (QA wiring-fix-2 S-2b).
		if len(payload) == 0 {
			return false, nil
		}
		stage := payload[0]
		fields := splitNUL(payload[1:])
		dst := &s.messageMacros
		bytesUsed := &s.messageMacroBytes
		if stage == 'C' || stage == 'H' {
			if s.connectionMacros == nil {
				s.connectionMacros = make(map[string]string, 8)
			}
			dst = &s.connectionMacros
			bytesUsed = &s.connectionMacroBytes
		} else if *dst == nil {
			*dst = make(map[string]string, 8)
		}
		for i := 0; i+1 < len(fields); i += 2 {
			k, v := fields[i], fields[i+1]
			prev, exists := (*dst)[k]
			if !exists && len(*dst) >= maxMacroEntries {
				return true, errors.New("mailspam: too many milter macros")
			}
			delta := len(k) + len(v)
			if exists {
				delta -= len(k) + len(prev)
			}
			if *bytesUsed+delta > maxMacroBytes {
				return true, errors.New("mailspam: milter macros exceed byte limit")
			}
			*bytesUsed += delta
			(*dst)[k] = v
		}
		return false, nil
	case cmdConnect:
		// SMFIC_CONNECT payload: hostname\0 family(1B) then per family —
		// '4'/'6': port (2B network order) followed by the peer address,
		// 'L': NUL-terminated socket path, 'U': no address. TWO address
		// wire forms exist and BOTH are pinned by fixtures (rev-8):
		//   - libmilter spec form: fixed-width binary (4/16B, no
		//     separator) — the address bytes legitimately contain NULs;
		//   - Postfix 3.x wire form: NUL-terminated ASCII dotted/colon
		//     string. Captured from Postfix 3.7.11 (Debian 12, the
		//     production family) on a port-25 loopback injection:
		//     43 5b3132372e302e302e315d 00 34 e0fc 3132372e302e302e3100 —
		//     '[127.0.0.1]' hostname, family '4', source port, ASCII
		//     address. The previous decoders (split-on-NUL, then
		//     binary-only) both corrupted THIS form — rest[2:6] read the
		//     ASCII bytes as an IP and the loopback peer never reached the
		//     signing gate, so port-25 local injections went unsigned
		//     while the SASL path (587) kept signing (its identity rides
		//     MAIL-stage macros, not the CONNECT payload).
		// Decode by length: exactly 4/16 bytes → binary, otherwise ASCII
		// (trailing NUL trimmed). Normalize through net.IP.String(), which
		// also unwraps an IPv4-mapped IPv6 peer (::ffff:127.0.0.1 → its
		// dotted form). Trailing bytes beyond the address are ignored.
		nul := bytes.IndexByte(payload, 0)
		if nul >= 0 && nul+1 < len(payload) {
			family, rest := payload[nul+1], payload[nul+2:]
			switch family {
			case 'L':
				path := rest
				if end := bytes.IndexByte(rest, 0); end >= 0 {
					path = rest[:end]
				}
				s.connectionAddr = "unix:" + string(path)
			case '4', '6':
				if len(rest) >= 2 {
					addr := rest[2:]
					switch {
					case family == '4' && len(addr) == 4, family == '6' && len(addr) == 16:
						if ip := net.IP(addr); ip != nil {
							s.connectionAddr = ip.String()
						}
					default:
						if end := bytes.IndexByte(addr, 0); end >= 0 {
							addr = addr[:end]
						}
						if ip := net.ParseIP(string(addr)); ip != nil {
							s.connectionAddr = ip.String()
						}
					}
				}
			}
		}
		return false, writeResponse(w, resContinue)
	case cmdHelo, cmdData, cmdUnknown:
		return false, writeResponse(w, resContinue)
	case cmdMail:
		// Macros for the MAIL stage (SASL identity) arrive BEFORE the MAIL
		// command, so they must survive into this event; stale macros were
		// already cleared at the previous EOM/ABORT boundary.
		s.resetMessage()
		s.startAuthenticationCapture()
		s.dirty = true
		if len(payload) > 0 {
			fields := splitNUL(payload)
			if len(fields) > 0 {
				s.envelopeFrom = cleanAddress(fields[0])
			}
		}
		return false, writeResponse(w, resContinue)
	case cmdRcpt:
		fields := splitNUL(payload)
		if len(fields) > 0 {
			if addr := cleanAddress(fields[0]); addr != "" && len(s.recipients) < maxHeaders {
				s.recipients = append(s.recipients, addr)
			}
		}
		return false, writeResponse(w, resContinue)
	case cmdHeader:
		fields := splitNUL(payload)
		if len(fields) >= 1 && isVerdictHeader(fields[0]) {
			if s.verdictHeaders == nil {
				s.verdictHeaders = make(map[string]uint32)
			}
			s.verdictHeaders[canonicalVerdictHeader(fields[0])]++
		}
		if len(fields) >= 1 {
			s.headerBytes += len(fields[0])
			if len(fields) >= 2 {
				s.headerBytes += len(fields[1])
			}
			if len(s.headers) >= maxHeaders || s.headerBytes > mailauth.MaxHeaderBytes {
				s.authenticationIncomplete = true
				s.headersIncomplete = true
			}
		}
		if len(fields) >= 1 && len(s.headers) < maxHeaders && s.headerBytes <= mailauth.MaxHeaderBytes {
			name := fields[0]
			rawValue := ""
			if len(fields) >= 2 {
				rawValue = fields[1]
			}
			s.authHeaders = append(s.authHeaders, mailauth.Header{Name: name, Value: rawValue})
			value := rawValue
			if s.headerLeadSpace {
				value = strings.TrimPrefix(value, " ")
			}
			s.headers = append(s.headers, Header{Name: name, Value: value})
		}
		return false, writeResponse(w, resContinue)
	case cmdEOH:
		return false, writeResponse(w, resContinue)
	case cmdBody:
		if s.dirty && s.authenticationSlot && !s.authenticationIncomplete {
			if len(s.authenticationBody)+len(payload) > mailauth.MaxBodyBytes {
				s.authenticationIncomplete = true
				s.authenticationBody = nil
			} else {
				s.authenticationBody = append(s.authenticationBody, payload...)
			}
		}
		if s.dirty && s.cfg.KeepFullBody {
			limit := s.cfg.MaxFullBodyBytes
			if limit <= 0 {
				limit = DefaultMaxFullBodyBytes
			}
			if len(s.fullBody)+len(payload) > limit {
				s.fullBodyIncomplete = true
				s.fullBody = nil
			} else {
				s.fullBody = append(s.fullBody, payload...)
			}
		}
		if s.dirty && len(s.body) < s.cfg.MaxBodySampleBytes {
			room := s.cfg.MaxBodySampleBytes - len(s.body)
			if len(payload) < room {
				room = len(payload)
			}
			s.body = append(s.body, payload[:room]...)
		}
		return false, writeResponse(w, resContinue)
	case cmdEOB:
		return false, s.finishMessage(ctx, w)
	case cmdAbort:
		// ABORT expects no reply per the milter protocol. Connection-level
		// macros and the connection address survive (they describe the TCP
		// peer, not the aborted message).
		s.resetMessage()
		s.messageMacros = nil
		return false, nil
	case cmdQuit:
		return true, nil
	default:
		return false, writeResponse(w, resContinue)
	}
}

// finishMessage classifies at end-of-body and emits the response actions.
func (s *session) finishMessage(ctx context.Context, w io.Writer) error {
	req := VerdictRequest{
		SASLUser:           s.macro("{auth_authen}"),
		EnvelopeFrom:       s.envelopeFrom,
		Recipients:         s.recipients,
		Headers:            s.headers,
		BodySample:         s.body,
		FullBody:           s.fullBody,
		ClientAddr:         s.clientAddr(),
		PeerAddr:           s.peerAddr,
		FullBodyIncomplete: s.fullBodyIncomplete,
		HeadersIncomplete:  s.headersIncomplete,
	}
	verdict := VerdictResponse{}
	if s.handler != nil {
		// A handler panic must not take the whole milter process down; the
		// degrade path (accept unflagged) is Postfix-side, so we surface the
		// panic as a connection error and let the metrics see it.
		var decideErr error
		verdict, decideErr = decideSafely(ctx, s.handler, req)
		if decideErr != nil {
			s.resetMessage()
			s.messageMacros = nil
			s.messageMacroBytes = 0
			return decideErr
		}
	}
	if s.cfg.Authentication != nil && s.authenticationSlot && !s.authenticationIncomplete {
		headers := s.authHeaders
		if len(headers) == 0 && len(s.headers) > 0 {
			headers = make([]mailauth.Header, 0, len(s.headers))
			for _, header := range s.headers {
				headers = append(headers, mailauth.Header{Name: header.Name, Value: header.Value})
			}
		}
		if token, attestErr := s.cfg.Authentication.AttestWire(ctx, headers, s.authenticationBody, s.headerLeadSpace); attestErr == nil && token != "" {
			verdict.InsertHeaders = append(verdict.InsertHeaders, [2]string{mailauth.HeaderName, token})
		}
	}
	if !s.cfg.DenyActions {
		verdict.Reject = false
	}
	// SMFIR_CHGHEADER uses a 32-bit network-order, one-based occurrence index.
	// Delete every incoming verdict and internal routing occurrence, including
	// ones beyond the bounded classification header sample; clients must not
	// forge delivery tags or routing directives.
	for _, name := range []string{HeaderNameSpam, HeaderNameScore, mailauth.HeaderName, headerNameFolder, headerNameTags} {
		count := s.verdictHeaders[name]
		for index := count; index > 0; index-- {
			payload := make([]byte, 4, 4+len(name)+2)
			binary.BigEndian.PutUint32(payload, index)
			payload = append(payload, name...)
			payload = append(payload, 0, 0)
			if err := writePayload(w, resChgHeader, payload); err != nil {
				return err
			}
		}
	}
	seenDelete := make(map[string]struct{}, len(verdict.DeleteHeaders))
	for _, name := range verdict.DeleteHeaders {
		if name == "" || isVerdictHeader(name) {
			continue
		}
		lower := strings.ToLower(name)
		if _, dup := seenDelete[lower]; dup {
			continue
		}
		seenDelete[lower] = struct{}{}
		for _, hdr := range s.headers {
			if strings.EqualFold(hdr.Name, name) {
				payload := make([]byte, 4, 4+len(name)+2)
				binary.BigEndian.PutUint32(payload, 1)
				payload = append(payload, name...)
				payload = append(payload, 0, 0)
				if err := writePayload(w, resChgHeader, payload); err != nil {
					return err
				}
			}
		}
	}
	s.resetMessage()
	// Connection-level macros and the connection address survive: they
	// describe the TCP peer, not this message (QA wiring-fix-2 S-2b).
	s.messageMacros = nil
	s.messageMacroBytes = 0
	if verdict.Reject {
		recordVerdict(Verdict{Class: ClassSpam}, true)
		if reply := formatReplyCode("550", "5.7.1", verdict.RejectReason); reply != "" {
			return writePayload(w, resReplyCode, append([]byte(reply), 0))
		}
		return writeResponse(w, resReject)
	}
	if verdict.TempFail {
		if reply := formatReplyCode("451", "4.7.1", verdict.TempFailReason); reply != "" {
			return writePayload(w, resReplyCode, append([]byte(reply), 0))
		}
		return writeResponse(w, resTempFail)
	}
	// Insert at the top of the header block. Inserting in reverse order at
	// index 0 yields the request order top-down in the final message (each
	// later insert at position 0 lands above the previous one).
	for i := len(verdict.InsertHeaders) - 1; i >= 0; i-- {
		name, value := verdict.InsertHeaders[i][0], normalizeMilterHeaderValue(verdict.InsertHeaders[i][1])
		payload := make([]byte, 0, 4+len(name)+1+len(value)+1)
		var index [4]byte
		binary.BigEndian.PutUint32(index[:], 0)
		payload = append(payload, index[:]...)
		payload = append(payload, name...)
		payload = append(payload, 0)
		payload = append(payload, value...)
		payload = append(payload, 0)
		if err := writePayload(w, resInsHeader, payload); err != nil {
			return err
		}
	}
	return writeResponse(w, resContinue)
}

// normalizeMilterHeaderValue enforces the libmilter/Postfix SMFIR_INSHEADER
// wire contract: folded continuation lines use LF (\n), never CRLF (\r\n),
// with no stray CR/NUL bytes and no trailing newline. Any LF not followed by
// WSP (space or tab) is replaced with a single space to prevent header
// injection.
func normalizeMilterHeaderValue(value string) string {
	value = strings.ReplaceAll(value, "\r\n", "\n")
	value = strings.ReplaceAll(value, "\r", "")
	value = strings.ReplaceAll(value, "\x00", "")
	value = strings.TrimRight(value, "\n")
	if !strings.ContainsRune(value, '\n') {
		return value
	}
	var b strings.Builder
	b.Grow(len(value))
	for i := 0; i < len(value); i++ {
		if value[i] == '\n' && (i+1 >= len(value) || (value[i+1] != ' ' && value[i+1] != '\t')) {
			b.WriteByte(' ')
			continue
		}
		b.WriteByte(value[i])
	}
	return b.String()
}

// serveConn runs one connection to completion.
func serveConn(ctx context.Context, conn net.Conn, cfg MilterConfig, h VerdictHandler) error {
	defer func() { _ = conn.Close() }()
	peerAddr := ""
	if conn != nil && conn.RemoteAddr() != nil {
		peerAddr = conn.RemoteAddr().String()
	}
	s := &session{cfg: cfg.withDefaults(), handler: h, peerAddr: peerAddr}
	defer s.resetMessage()
	for {
		pkt, err := packet(conn, cfg.withDefaults().IdleTimeout)
		if err != nil {
			recordSession("error")
			return err
		}
		done, err := s.handlePacket(ctx, pkt, conn)
		if err != nil {
			recordSession("error")
			return err
		}
		if done {
			recordSession("ok")
			return nil
		}
	}
}

const (
	headerNameFolder = "X-Urmail-Folder"
	headerNameTags   = "X-Urmail-Tags"
)

// isVerdictHeader identifies private delivery classifications supplied by us.
func isVerdictHeader(name string) bool {
	return strings.EqualFold(name, HeaderNameSpam) ||
		strings.EqualFold(name, HeaderNameScore) ||
		strings.EqualFold(name, mailauth.HeaderName) ||
		strings.EqualFold(name, headerNameFolder) ||
		strings.EqualFold(name, headerNameTags)
}

func canonicalVerdictHeader(name string) string {
	switch {
	case strings.EqualFold(name, mailauth.HeaderName):
		return mailauth.HeaderName
	case strings.EqualFold(name, HeaderNameSpam):
		return HeaderNameSpam
	case strings.EqualFold(name, headerNameFolder):
		return headerNameFolder
	case strings.EqualFold(name, headerNameTags):
		return headerNameTags
	default:
		return HeaderNameScore
	}
}

// macro resolves a macro by name: the message level wins over the
// connection level.
func (s *session) macro(name string) string {
	if v, ok := s.messageMacros[name]; ok {
		return v
	}
	return s.connectionMacros[name]
}

// clientAddr resolves the connecting peer for the signing gate: SMFIC_CONNECT
// address takes precedence over client-supplied macros when present.
func (s *session) clientAddr() string {
	if s.connectionAddr != "" {
		return s.connectionAddr
	}
	if v, ok := s.connectionMacros["{client_addr}"]; ok && v != "" {
		return v
	}
	return s.messageMacros["{client_addr}"]
}

// sanitizeReplyReason strips non-printable and non-ASCII characters so the
// resulting text complies with RFC 5321 §4.2 textstring (%d32-126) and
// collapses whitespace to single spaces.
func sanitizeReplyReason(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 0x20 && c <= 0x7e:
			b.WriteByte(c)
		case c == '\t' || c == '\r' || c == '\n':
			b.WriteByte(' ')
		}
	}
	clean := strings.Join(strings.Fields(b.String()), " ")
	if len(clean) > 400 {
		clean = strings.TrimRight(clean[:400], " ")
	}
	return clean
}

// formatReplyCode builds a Milter v6 SMFIR_REPLYCODE payload ("NNN X.Y.Z text")
// without duplicating leading SMTP status / RFC 3463 enhanced status codes.
func formatReplyCode(defaultCode, defaultEnhanced, rawReason string) string {
	reason := sanitizeReplyReason(rawReason)
	if reason == "" {
		return ""
	}
	wantClass := defaultCode[0]
	fields := strings.Fields(reason)
	if len(fields) == 0 {
		return ""
	}
	if isSMTPCode(fields[0], wantClass) {
		code := fields[0]
		rest := fields[1:]
		if len(rest) == 0 {
			return ""
		}
		if isEnhancedStatusCode(rest[0], wantClass) {
			if len(rest) < 2 {
				return ""
			}
			return code + " " + rest[0] + " " + strings.Join(rest[1:], " ")
		}
		return code + " " + defaultEnhanced + " " + strings.Join(rest, " ")
	}
	return defaultCode + " " + defaultEnhanced + " " + reason
}

func isSMTPCode(tok string, class byte) bool {
	return len(tok) == 3 && tok[0] == class &&
		tok[1] >= '0' && tok[1] <= '9' &&
		tok[2] >= '0' && tok[2] <= '9'
}

func isEnhancedStatusCode(tok string, class byte) bool {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 || len(parts[0]) != 1 || parts[0][0] != class {
		return false
	}
	for _, p := range parts[1:] {
		if len(p) == 0 || len(p) > 3 {
			return false
		}
		for i := 0; i < len(p); i++ {
			if p[i] < '0' || p[i] > '9' {
				return false
			}
		}
	}
	return true
}

func decideSafely(ctx context.Context, h VerdictHandler, req VerdictRequest) (resp VerdictResponse, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = errors.New("mailspam: verdict handler panicked")
		}
	}()
	return h.Decide(ctx, req), nil
}
