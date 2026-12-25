package gateway

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// Keep recipient outcomes separate from attempts and recipient-less notices.
// The collector supplies lifecycle_id. Legacy rows only have queue removal as
// a reliable boundary within the lookback window.
func (r *pgPluginOpsReader) readOpsDelivery(ctx context.Context, status map[string]any) bool {
	var sent, failed, waiting, unassigned, attempts int
	var raw []byte
	err := r.pool.QueryRow(ctx, `
 WITH events AS (
  SELECT id, instance, queue_id, lifecycle_id, sender, relay, recipient, recipient_domain, dsn, status, occurred_at,
    CASE WHEN lifecycle_id IN ('legacy','') THEN
     COUNT(*) FILTER (WHERE status='removed') OVER
     (PARTITION BY instance, queue_id, lifecycle_id ORDER BY occurred_at,id)
    ELSE 0 END AS generation
  FROM public.delivery_events
  WHERE occurred_at >= now()-interval '24 hours' AND status IN ('sent','deferred','expired','bounced','removed')
 ), outcomes AS (
  SELECT DISTINCT ON (instance, queue_id, lifecycle_id, generation, recipient)
   status, sender, relay, recipient_domain, dsn, occurred_at, id
  FROM events
  WHERE NULLIF(btrim(recipient),'') IS NOT NULL AND status<>'removed'
  ORDER BY instance, queue_id, lifecycle_id, generation, recipient, occurred_at DESC, id DESC
 ), filtered_outcomes AS (
  SELECT status, recipient_domain, dsn, occurred_at, id
  FROM outcomes
  WHERE NOT (
    status = 'sent'
    AND NULLIF(btrim(sender), '') IS NULL
    AND (
      COALESCE(relay, '') ILIKE '%dovecot%'
      OR COALESCE(relay, '') ILIKE '%lmtp%'
      OR COALESCE(relay, '') LIKE '%[127.0.0.1]:10025%'
      OR COALESCE(relay, '') LIKE '%[::1]:10025%'
      OR lower(COALESCE(relay, '')) = 'local'
    )
  )
 ), failures AS (
  SELECT status, COALESCE(recipient_domain,'') AS recipient_domain, COALESCE(dsn,'') AS dsn, occurred_at
  FROM filtered_outcomes WHERE status<>'sent' ORDER BY occurred_at DESC,id DESC LIMIT 5
 )
 SELECT COUNT(*) FILTER(WHERE status='sent'), COUNT(*) FILTER(WHERE status IN ('bounced','expired')),
  COUNT(*) FILTER(WHERE status='deferred'),
  (SELECT COUNT(*) FROM events WHERE status<>'removed' AND NULLIF(btrim(recipient),'') IS NULL),
  (SELECT COUNT(*) FROM events WHERE status='deferred' AND NULLIF(btrim(recipient),'') IS NOT NULL),
  COALESCE((SELECT json_agg(failures) FROM failures),'[]'::json)
 FROM filtered_outcomes`).Scan(&sent, &failed, &waiting, &unassigned, &attempts, &raw)
	var details []map[string]any
	if err != nil || json.Unmarshal(raw, &details) != nil {
		return false
	}
	status["delivery_24h"] = map[string]int{"sent": sent, "deferred": waiting, "bounced": failed, "unassigned": unassigned, "deferred_attempts": attempts}
	status["recent_delivery_errors"] = details
	return true
}

func opsCertificateWindow(now, expiry time.Time) (expired, soon bool) {
	if !expiry.After(now) {
		return true, false
	}
	return false, expiry.Before(now.Add(14 * 24 * time.Hour))
}

// Never pass through command output, filesystem paths or target URIs.
func opsErrorReason(raw string) string {
	message := strings.ToLower(raw)
	for _, item := range []struct {
		kind     string
		patterns []string
	}{
		{"timeout", []string{"timeout", "timed out", "deadline exceeded"}},
		{"storage", []string{"no space left", "disk full", "quota exceeded"}},
		{"denied", []string{"access denied", "permission denied", "unauthorized"}},
		{"network", []string{"connection refused", "no such host", "network is unreachable"}},
	} {
		for _, pattern := range item.patterns {
			if strings.Contains(message, pattern) {
				return item.kind
			}
		}
	}
	return "other"
}
