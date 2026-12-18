package handlers

import (
	"context"
	"errors"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/domain/collab"
	"github.com/bushixiucai/urmail/internal/services/workspace/sync/sched"
	"github.com/bushixiucai/urmail/internal/store"
)

// Keep the old UID and the newly created series in one mailbox transaction.
// Managed calendars use the preview/confirm transaction instead.
func (h MailboxCalendarHandler) updateSeries(c *gin.Context, p appcollab.Principal, id int64, req eventRequest, event collab.Event, rid string) {
	if h.Pool == nil {
		authError(c, 503, "CALENDAR_UNAVAILABLE")
		return
	}
	tx, err := h.Pool.MailboxTx(c.Request.Context(), p.TenantID, p.MailboxID)
	if err != nil {
		authError(c, 503, "CALENDAR_UNAVAILABLE")
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	ctx := platformCtx(c)
	q := db.Queries(tx)
	row, err := q.PlatformLockCalendarInvitationEvent(ctx, store.PlatformLockCalendarInvitationEventParams{TenantID: p.TenantID, MailboxID: p.MailboxID, ID: id})
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (row.Version != req.Version || req.CalendarID > 0 && req.CalendarID != row.CalendarID) {
		authError(c, 409, "EVENT_CONFLICT")
		return
	}
	if err != nil {
		authError(c, 503, "CALENDAR_UNAVAILABLE")
		return
	}
	master, _, err := appcollab.EventFromRow(row)
	if err != nil {
		authError(c, 503, "CALENDAR_UNAVAILABLE")
		return
	}
	var updated collab.Event
	var created *collab.Event
	if req.TruncateFrom != "" {
		stamp, parseErr := time.Parse(time.RFC3339, req.TruncateFrom)
		if parseErr != nil {
			authError(c, 400, "INVALID_PARAMS")
			return
		}
		updated, err = sched.TruncateSeries(master, stamp)
	} else {
		stamp, _ := time.Parse(time.RFC3339, rid)
		result, splitErr := sched.SplitSeriesWithCount(master, stamp, preserveAttendeeStatuses(event, row.Attendees), uuid.NewString()+"@urmail", req.ResetCount)
		err = splitErr
		updated = result.Created
		if !stamp.Equal(master.StartsAt) {
			updated = result.Truncated
			created = &result.Created
		}
	}
	if err != nil {
		writeSchedError(c, err)
		return
	}
	svc := appcollab.Service{Q: q}
	changed, err := svc.UpdateEvent(ctx, p, id, req.Version, updated)
	if err != nil {
		h.writeUpdateEventError(c, err)
		return
	}
	saved := store.MailboxEvents(changed)
	if created != nil {
		if _, readErr := formatEventRow(saved); readErr != nil {
			authError(c, 503, "CALENDAR_UNAVAILABLE")
			return
		}
		extra, err := svc.CreateEvent(ctx, p, row.CalendarID, created.UID, *created)
		if err != nil {
			h.writeUpdateEventError(c, err)
			return
		}
		saved = store.MailboxEvents(extra)
	}
	view, err := formatEventRow(saved)
	if err != nil || tx.Commit(c.Request.Context()) != nil {
		authError(c, 503, "CALENDAR_UNAVAILABLE")
		return
	}
	h.schedPublish(c, "calendar.event.updated.v1", store.MailboxEvents(changed))
	if created != nil {
		h.schedPublish(c, "calendar.event.created.v1", saved)
	}
	c.JSON(200, view)
}
