package backupauto

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"syscall"
	"time"
)

const offsiteDialTimeout = 30 * time.Second

// blockedDestinationHostname reports hostnames that are local or link-local
// infrastructure by definition rather than a public offsite destination.
func blockedDestinationHostname(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	if h == "" {
		return true
	}
	switch h {
	case "localhost", "metadata", "metadata.google.internal", "instance-data":
		return true
	}
	for _, suffix := range []string{".localhost", ".local", ".internal", ".lan", ".home.arpa", ".localdomain"} {
		if strings.HasSuffix(h, suffix) {
			return true
		}
	}
	return false
}

// isBlockedDestinationIP reports loopback, private, link-local, multicast and
// other non-public ranges that an offsite backup destination must never reach.
func isBlockedDestinationIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 0 || v4[0] >= 240 {
			return true
		}
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 { // 100.64.0.0/10 carrier-grade NAT
			return true
		}
		if v4[0] == 192 && v4[1] == 0 && v4[2] == 0 { // 192.0.0.0/24 IETF protocol assignments
			return true
		}
		if v4[0] == 198 && (v4[1] == 18 || v4[1] == 19) { // 198.18.0.0/15 benchmarking
			return true
		}
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() || ip.Equal(net.IPv4bcast)
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified()
}

func validatePublicDestinationHost(host string) error {
	h := strings.TrimSuffix(strings.Trim(host, "[]"), ".")
	if h == "" {
		return fmt.Errorf("destination host is required")
	}
	if ip := net.ParseIP(h); ip != nil {
		if isBlockedDestinationIP(ip) {
			return fmt.Errorf("destination host %q is not a public endpoint", host)
		}
		return nil
	}
	if blockedDestinationHostname(h) {
		return fmt.Errorf("destination host %q is not a public endpoint", host)
	}
	return nil
}

func validateOffsiteHTTPSURL(endpoint string, allowBareHost bool) error {
	raw := strings.TrimSpace(endpoint)
	if raw == "" {
		return fmt.Errorf("requires an https URL")
	}
	if allowBareHost && !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return fmt.Errorf("must be a valid https URL")
	}
	if parsed.Scheme != "https" {
		return fmt.Errorf("must use https, got %q", parsed.Scheme)
	}
	if parsed.User != nil {
		return fmt.Errorf("must not embed credentials")
	}
	return validatePublicDestinationHost(parsed.Hostname())
}

func validateOffsiteHostPortEndpoint(endpoint string) error {
	host := endpoint
	if h, _, err := net.SplitHostPort(endpoint); err == nil {
		host = h
	} else if ip := net.ParseIP(strings.Trim(endpoint, "[]")); ip != nil {
		host = strings.Trim(endpoint, "[]")
	} else if strings.Contains(endpoint, ":") {
		i := strings.LastIndex(endpoint, ":")
		if i <= 0 {
			return fmt.Errorf("sftp endpoint must be host[:port]")
		}
		host = endpoint[:i]
	}
	return validatePublicDestinationHost(host)
}

// validateOffsiteDestinationURI applies the public-endpoint policy to a URI
// that is about to be used directly by the CLI or backup worker, not only to
// destinations saved through the admin API.
func validateOffsiteDestinationURI(parsed *url.URL, creds Credentials) error {
	switch parsed.Scheme {
	case "s3":
		if creds.S3.Endpoint != "" {
			if err := validateOffsiteHTTPSURL(creds.S3.Endpoint, true); err != nil {
				return fmt.Errorf("s3 endpoint %w", err)
			}
		}
	case "sftp":
		if err := validateOffsiteHostPortEndpoint(parsed.Host); err != nil {
			return fmt.Errorf("sftp endpoint %w", err)
		}
	case "webdav", "webdavs":
		if err := validatePublicDestinationHost(parsed.Hostname()); err != nil {
			return fmt.Errorf("webdav endpoint %w", err)
		}
	}
	return nil
}

// publicOnlyDialContextWithTimeout resolves and dials only public addresses.
// The Control hook checks the address actually being connected to, so DNS
// rebinding and multi-address records cannot reach an internal service.
func publicOnlyDialContextWithTimeout(ctx context.Context, network, addr string, timeout time.Duration) (net.Conn, error) {
	if timeout <= 0 {
		timeout = offsiteDialTimeout
	}
	dialer := &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 30 * time.Second,
		Control: func(network, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			ip := net.ParseIP(host)
			if ip == nil || isBlockedDestinationIP(ip) {
				return fmt.Errorf("offsite destination address %s is not a public endpoint", host)
			}
			return nil
		},
	}
	return dialer.DialContext(ctx, network, addr)
}

func publicOnlyDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return publicOnlyDialContextWithTimeout(ctx, network, addr, offsiteDialTimeout)
}

// publicOnlyHTTPTransport clones the default transport and replaces the dialer
// with the public-only dialer. Proxy environment variables are ignored so an
// internal proxy cannot be used to reach blocked addresses.
func publicOnlyHTTPTransport() *http.Transport {
	var transport *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		transport = base.Clone()
	} else {
		transport = &http.Transport{}
	}
	transport.Proxy = nil
	transport.DialContext = publicOnlyDialContext
	return transport
}

func hardenOffsiteStore(store OffsiteStore) {
	switch s := store.(type) {
	case *s3Store:
		if s.client == nil {
			s.client = &http.Client{}
		}
		client := *s.client
		client.Transport = publicOnlyHTTPTransport()
		s.client = &client
	case *webdavStore:
		if s.client == nil {
			s.client = &http.Client{}
		}
		s.client.Transport = publicOnlyHTTPTransport()
	case *sftpStore:
		s.publicOnly = true
	}
}
