package handlers

import (
	"encoding/json"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/timeutil"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/store"
)

type auditResponseDetail struct {
	Status  *int   `json:"status,omitempty"`
	Outcome string `json:"outcome,omitempty"`
	Phase   string `json:"phase,omitempty"`
}

type auditResponse struct {
	ID          int64                `json:"id"`
	TenantID    pgtype.Int8          `json:"tenant_id"`
	ActorUserID pgtype.Int8          `json:"actor_user_id"`
	ActorIP     *netip.Addr          `json:"actor_ip"`
	Action      string               `json:"action"`
	TargetType  pgtype.Text          `json:"target_type"`
	TargetID    pgtype.Text          `json:"target_id"`
	Detail      *auditResponseDetail `json:"detail"`
	CreatedAt   time.Time            `json:"created_at"`
}

// auditResponses returns only the list contract's outcome metadata as JSON,
// never a base64 blob or arbitrary business/debug payload from the audit row.
func auditResponses(rows []store.AuditLogs) []auditResponse {
	result := make([]auditResponse, 0, len(rows))
	for _, row := range rows {
		safe := safeAuditDetail(row)
		result = append(result, auditResponse{ID: row.ID, TenantID: row.TenantID, ActorUserID: row.ActorUserID, ActorIP: row.ActorIp, Action: row.Action, TargetType: row.TargetType, TargetID: row.TargetID, Detail: safe, CreatedAt: timeutil.FromMicro(row.CreatedAt)})
	}
	return result
}

func safeAuditDetail(row store.AuditLogs) *auditResponseDetail {
	if strings.HasPrefix(row.Action, "mailbox.scheduled_send.") {
		return scheduledAuditDetail(row)
	}
	var detail auditResponseDetail
	if json.Unmarshal(row.Detail, &detail) != nil {
		return nil
	}
	if detail.Status != nil && (*detail.Status < 100 || *detail.Status > 599) {
		detail.Status = nil
	}
	if len(detail.Outcome) > 64 {
		detail.Outcome = ""
	}
	if len(detail.Phase) > 64 {
		detail.Phase = ""
	}
	if detail.Status == nil && detail.Outcome == "" && detail.Phase == "" {
		return nil
	}
	return &detail
}

const scheduleCanceledAction = "cancelled" //nolint:misspell // Persisted action.

// Events describe one point in time. Never infer an earlier SMTP result from
// today's copy state, or expose a raw error as an outcome or an HTTP code.
func scheduledAuditDetail(row store.AuditLogs) *auditResponseDetail {
	if !row.TargetType.Valid || row.TargetType.String != "mailbox_scheduled_send" || !row.TargetID.Valid || len(row.Detail) > 4096 {
		return nil
	}
	var event struct {
		auditResponseDetail
		ID      int64  `json:"schedule_id"`
		Mailbox int64  `json:"mailbox_id"`
		Actor   string `json:"actor_type"`
		Code    string `json:"result_code"`
		Result  string `json:"result"`
	}
	if json.Unmarshal(row.Detail, &event) != nil || event.ID <= 0 || event.Mailbox <= 0 {
		return nil
	}
	conflict := &auditResponseDetail{Outcome: "needs_review"}
	if row.TargetID.String != strconv.FormatInt(event.ID, 10) || event.Status != nil {
		return conflict
	}
	action := strings.TrimPrefix(row.Action, "mailbox.scheduled_send.")
	phase, outcome, code, result, actor := "schedule", "", "", "", "system"
	switch action {
	case "created":
		outcome, actor = "queued", "mailbox"
	case "rescheduled":
		outcome, actor = "rescheduled", "mailbox"
	case scheduleCanceledAction:
		outcome, actor = scheduleCanceledAction, "mailbox"
	case "reconfirmed":
		outcome, actor = "reconfirmed", "mailbox"
	case "acknowledged":
		outcome, actor = "acknowledged", "mailbox"
	case "held":
		outcome = "held"
	case "review":
		outcome = "review_required"
	case "retry":
		outcome = "retrying"
	case "failed":
		outcome = "stopped"
	case "uncertain":
		outcome, phase, code = "delivery_uncertain", "submission", "SCHEDULE_DELIVERY_UNCERTAIN"
	case "sent":
		outcome, phase, code = "accepted_copy_pending", "submission", "SENT_COPY_PENDING"
	case "sent_copy_saved":
		outcome, phase, result = "copy_saved", "sent_copy", "complete"
	case "sent_copy_held":
		outcome, phase = "copy_held", "sent_copy"
	case "sent_copy_repaired":
		outcome, phase, result = "copy_repaired", "sent_copy", "complete"
		if event.Actor == "mailbox" {
			actor = "mailbox"
		}
	default:
		return nil
	}
	if (action == "created" || action == scheduleCanceledAction) && event.Actor == "delegated" {
		actor = "delegated"
	}
	if event.Actor != actor {
		return nil
	}
	if event.Outcome == "" && event.Phase == "" {
		// Legacy records did not include an explicit phase or outcome.
		switch action {
		case "created", "rescheduled", scheduleCanceledAction, "uncertain", "sent", "sent_copy_repaired":
		case "retry", "failed":
			if !legacyScheduleError(action, event.Code) {
				return nil
			}
			code = event.Code
		default:
			return nil
		}
	} else if event.Outcome != outcome || event.Phase != phase {
		return conflict
	}
	if event.Code != code || event.Result != result {
		if event.Code == "" && event.Result == "" {
			return nil
		}
		return conflict
	}
	return &auditResponseDetail{Outcome: outcome, Phase: phase}
}

func legacyScheduleError(action, code string) bool {
	switch code {
	case "SCHEDULE_POLICY_UNAVAILABLE", "SCHEDULE_MAILBOX_UNAVAILABLE", "SCHEDULE_IMAP_UNAVAILABLE", "SCHEDULE_DRAFT_UNAVAILABLE", "SCHEDULE_SMTP_REJECTED":
		return true
	case "DRAFT_CHANGED", "MAILBOX_AUTHORIZATION_DENIED", "SCHEDULE_CREDENTIAL_UNAVAILABLE", "MAILBOX_FROM_NOT_AUTHORIZED", "MAIL_SENDING_SUSPENDED", "COMPOSE_HOOK_REJECTED":
		return action == "failed"
	}
	return false
}
