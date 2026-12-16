package mailbox

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"

	"github.com/bushixiucai/urmail/internal/certs"
	"github.com/bushixiucai/urmail/internal/mailauth"
	"github.com/bushixiucai/urmail/internal/platform/principal"
)

const defaultMasterUser = "urmail-master"

var masterDialTotal = promauto.NewCounterVec(prometheus.CounterOpts{
	Name: "urmail_master_dial_total",
	Help: "Dovecot master-user proxy IMAP dials and SMTP submissions by fixed source and result; no address labels.",
}, []string{"source", "result"})

// RecordMasterDialMetric increments urmail_master_dial_total using bounded labels only.
func RecordMasterDialMetric(source, result string) {
	switch source {
	case "oauth", "session", "plugin":
	default:
		source = "session"
	}
	switch result {
	case "ok", "denied", "error":
	default:
		result = "error"
	}
	masterDialTotal.WithLabelValues(source, result).Inc()
}

func masterDialSourceFromPrincipal(p principal.Principal) string {
	switch p.AuthType {
	case principal.AuthTypeOAuth:
		return "oauth"
	case "plugin":
		return "plugin"
	default:
		return "session"
	}
}

// ErrMasterDialDenied is returned when a master-user proxy dial is rejected by
// principal, address, or network policy before any IMAP connection is attempted.
var ErrMasterDialDenied = errors.New("webmail master dial denied")

// MasterUserDialer opens an IMAP session on behalf of an authenticated mailbox
// principal using Dovecot master-user credentials over a local or internal
// container network connection.
type MasterUserDialer struct {
	Addr                  string
	MasterUser            string
	MasterSecret          string
	Timeout               time.Duration
	TLS                   *tls.Config
	DialContext           func(ctx context.Context, network, address string) (net.Conn, error)
	LoopbackPolicy        *certs.LoopbackCertificatePolicy
	DateIndex             *DateIndex
	AuthenticationSecrets mailauth.Secrets
	AuditFunc             func(ctx context.Context, p principal.Principal, targetAddress string)
	AllowedAddressCheck   func(ctx context.Context, p principal.Principal, targetAddress string) bool
}

// DialForPrincipal authorizes p for targetAddress, emits a mandatory audit
// event (when AuditFunc is configured), and logs into Dovecot using
// "<targetAddress>*<MasterUser>" with MasterSecret.
func (d MasterUserDialer) DialForPrincipal(ctx context.Context, p principal.Principal, targetAddress string) (Client, error) {
	src := masterDialSourceFromPrincipal(p)
	if !isMailboxPrincipal(p) {
		RecordMasterDialMetric(src, "denied")
		return nil, fmt.Errorf("%w: mailbox principal required", ErrMasterDialDenied)
	}

	targetAddress = strings.TrimSpace(targetAddress)
	if targetAddress == "" || strings.ContainsAny(targetAddress, "*\r\n\t ") {
		RecordMasterDialMetric(src, "denied")
		return nil, fmt.Errorf("%w: invalid target address", ErrMasterDialDenied)
	}

	if d.AllowedAddressCheck == nil || !d.AllowedAddressCheck(ctx, p, targetAddress) {
		RecordMasterDialMetric(src, "denied")
		return nil, fmt.Errorf("%w: target address not permitted for principal", ErrMasterDialDenied)
	}

	if !isAllowedMasterDialAddr(d.Addr) {
		RecordMasterDialMetric(src, "denied")
		return nil, fmt.Errorf("%w: non-loopback dial address rejected", ErrMasterDialDenied)
	}

	masterUser := strings.TrimSpace(d.MasterUser)
	if masterUser == "" {
		masterUser = defaultMasterUser
	}
	if strings.ContainsAny(masterUser, "*:\r\n\t ") || d.MasterSecret == "" {
		RecordMasterDialMetric(src, "denied")
		return nil, fmt.Errorf("%w: invalid master credentials configuration", ErrMasterDialDenied)
	}

	if d.AuditFunc != nil {
		d.AuditFunc(ctx, p, targetAddress)
	}

	nd := NetDialer{
		DateIndex:             d.DateIndex,
		AuthenticationSecrets: d.AuthenticationSecrets,
		Addr:                  d.Addr,
		Timeout:               d.Timeout,
		TLS:                   d.TLS,
		DialContext:           d.DialContext,
		LoopbackPolicy:        d.LoopbackPolicy,
	}
	masterLogin := fmt.Sprintf("%s*%s", targetAddress, masterUser)
	client, err := nd.Dial(ctx, masterLogin, d.MasterSecret)
	if err != nil {
		RecordMasterDialMetric(src, "error")
		return nil, err
	}
	RecordMasterDialMetric(src, "ok")
	return client, nil
}

func isMailboxPrincipal(p principal.Principal) bool {
	if p.TenantID <= 0 || p.MailboxID <= 0 {
		return false
	}
	if p.SubType != "" && p.SubType != principal.SubTypeMailbox {
		return false
	}
	if p.UserID != 0 || p.Role == principal.RolePlatformAdmin {
		return false
	}
	return true
}

func isAllowedMasterDialAddr(addr string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil || host == "" {
		return false
	}
	if certs.IsLoopbackHost(host) {
		return true
	}
	trimmed := strings.Trim(strings.TrimSpace(host), "[]")
	if ip := net.ParseIP(trimmed); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate()
	}
	// Single-label container service hostname (no dots); public FQDNs are rejected.
	return !strings.Contains(trimmed, ".")
}
