package agentd

import (
	"bufio"
	"context"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// OpHostObserve reports fixed host resources and daemon state without secrets.
const OpHostObserve = "host.observe"

// BackupSchedulerObservation exposes bounded, secret-free scheduler health facts.
type BackupSchedulerObservation struct {
	Status              string    `json:"status"`
	UpdatedAt           time.Time `json:"updated_at"`
	LastRunAt           time.Time `json:"last_run_at,omitempty"`
	HasError            bool      `json:"has_error,omitempty"`
	ConsecutiveFailures int       `json:"consecutive_failures,omitempty"`
}

// HostObservation contains counters, filesystem capacity and fixed daemon names.
type HostObservation struct {
	ObservedAt             time.Time                        `json:"observed_at"`
	ComposeMode            bool                             `json:"compose_mode,omitempty"`
	CPUTotal               uint64                           `json:"cpu_total"`
	CPUIdle                uint64                           `json:"cpu_idle"`
	MemoryTotal            uint64                           `json:"memory_total"`
	MemoryAvailable        uint64                           `json:"memory_available"`
	Filesystems            map[string]FilesystemObservation `json:"filesystems"`
	Daemons                map[string]bool                  `json:"daemons"`
	CertificateExpiresAt   *time.Time                       `json:"certificate_expires_at"`
	CertificateUnavailable bool                             `json:"certificate_unavailable"`
	BackupScheduler        *BackupSchedulerObservation      `json:"backup_scheduler,omitempty"`
}

// FilesystemObservation exposes only bounded fixed storage roots.
type FilesystemObservation struct {
	Total           uint64 `json:"total"`
	Available       uint64 `json:"available"`
	Inodes          uint64 `json:"inodes"`
	AvailableInodes uint64 `json:"available_inodes"`
}

// ObserveHost accepts no paths, shell arguments, units or certificate names.
func (m *ApplyManager) ObserveHost(raw json.RawMessage) (string, string, error) {
	var empty struct{}
	if err := strictParams(raw, &empty); err != nil {
		return "", "", err
	}
	cpu, err := os.ReadFile("/proc/stat")
	if err != nil {
		return "", "", errors.New("host CPU source unavailable")
	}
	memory, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return "", "", errors.New("host memory source unavailable")
	}
	observation, err := parseHostCounters(string(cpu), string(memory))
	if err != nil {
		return "", "", err
	}
	observation.ObservedAt = time.Now().UTC()
	observation.Filesystems = map[string]FilesystemObservation{}
	observation.Daemons = map[string]bool{}
	for _, entry := range []struct {
		key   string
		paths []string
	}{
		{key: "/var/mail", paths: []string{"/srv/urmail/data/mail", "/var/mail"}},
		{key: "/var/lib/urmail", paths: []string{"/var/lib/urmail"}},
	} {
		var stat syscall.Statfs_t
		var statErr error
		for _, candidate := range entry.paths {
			statErr = syscall.Statfs(candidate, &stat)
			if statErr == nil {
				break
			}
		}
		if statErr != nil {
			return "", "", fmt.Errorf("host fixed storage unavailable")
		}
		if stat.Bsize <= 0 {
			return "", "", errors.New("host fixed storage block size unavailable")
		}
		blockSize := uint64(stat.Bsize)
		observation.Filesystems[entry.key] = FilesystemObservation{Total: stat.Blocks * blockSize, Available: stat.Bavail * blockSize, Inodes: stat.Files, AvailableInodes: stat.Ffree}
	}
	if m != nil && m.isComposeRendered() {
		observation.ComposeMode = true
		observation.Daemons["postfix"] = pathExistsAny("/var/spool/postfix/pid/master.pid", "/var/spool/postfix/public/pickup")
		observation.Daemons["dovecot"] = pathExistsAny("/run/dovecot/master.pid", "/run/dovecot/stats-reader")
		observation.Daemons["caddy"] = probeCaddyAdminSocket(caddyAdminSocketPath)
	} else {
		for _, unit := range []string{"postfix", "dovecot", "nginx", "opendkim", "nsd"} {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			observation.Daemons[unit] = exec.CommandContext(ctx, "/usr/bin/systemctl", "is-active", "--quiet", unit+".service").Run() == nil
			cancel()
		} // #nosec G204 G702 -- executable and service allowlist are fixed; no shell.
	}
	certificate, readErr := os.ReadFile(certificateCertPath(m.certificatePaths(m.hostname()))) // #nosec G304 -- fixed root-owned certificate path from validated hostname.
	observation.CertificateUnavailable = true
	if readErr == nil {
		if block, _ := pem.Decode(certificate); block != nil {
			if leaf, e := x509.ParseCertificate(block.Bytes); e == nil {
				observation.CertificateExpiresAt = &leaf.NotAfter
				observation.CertificateUnavailable = false
			}
		}
	}
	if m != nil && m.root != "" {
		if health, hErr := readBackupSchedulerHealth(m.root); hErr == nil {
			failures := health.ConsecutiveFailures
			if failures == 0 && strings.TrimSpace(health.LastError) != "" {
				failures = 1
			}
			observation.BackupScheduler = &BackupSchedulerObservation{
				Status:              health.Status,
				UpdatedAt:           health.UpdatedAt,
				LastRunAt:           health.LastRunAt,
				HasError:            strings.TrimSpace(health.LastError) != "",
				ConsecutiveFailures: failures,
			}
		}
	}
	encoded, err := json.Marshal(observation)
	return string(encoded), "", err
}

func parseHostCounters(cpu, memory string) (HostObservation, error) {
	var result HostObservation
	lines := strings.SplitN(cpu, "\n", 2)
	fields := strings.Fields(lines[0])
	if len(fields) < 5 || fields[0] != "cpu" {
		return result, errors.New("invalid host CPU counters")
	}
	for index, value := range fields[1:] {
		if index >= 8 {
			break
		}
		counter, err := strconv.ParseUint(value, 10, 64)
		if err != nil {
			return result, errors.New("invalid host CPU counter")
		}
		result.CPUTotal += counter
		if index == 3 || index == 4 {
			result.CPUIdle += counter
		}
	}
	scanner := bufio.NewScanner(strings.NewReader(memory))
	for scanner.Scan() {
		values := strings.Fields(scanner.Text())
		if len(values) < 2 {
			continue
		}
		value, err := strconv.ParseUint(values[1], 10, 64)
		if err != nil {
			continue
		}
		switch values[0] {
		case "MemTotal:":
			result.MemoryTotal = value * 1024
		case "MemAvailable:":
			result.MemoryAvailable = value * 1024
		}
	}
	if result.MemoryTotal == 0 || result.MemoryAvailable > result.MemoryTotal {
		return result, errors.New("invalid host memory counters")
	}
	return result, nil
}

func pathExistsAny(paths ...string) bool {
	for _, p := range paths {
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}

// probeCaddyAdminSocket verifies that the running Caddy process actually
// answers GET /config/ over its admin Unix socket rather than relying on
// os.Stat, which returns true for stale socket files left behind after a crash.
func probeCaddyAdminSocket(socketPath string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	dialer := &net.Dialer{Timeout: time.Second}
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(dialCtx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(dialCtx, "unix", socketPath)
		},
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Timeout:   time.Second,
		Transport: transport,
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://localhost/config/", nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req) // #nosec G704 -- fixed local Caddy admin unix socket probe.
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}
