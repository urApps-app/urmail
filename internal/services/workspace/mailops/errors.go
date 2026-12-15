package mailops

import (
	"errors"
	"net/http"
	"time"
)

// Error is a stable, structured error returned by core:mail@1 operations.
// Code is an uppercase machine code; MessageKey is an i18n key without any
// user or message content.
type Error struct {
	Status     int
	Code       string
	MessageKey string
	RetryAfter time.Duration
}

// Error implements the error interface.
func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	return e.Code
}

func newErr(status int, code string) *Error {
	return &Error{
		Status:     status,
		Code:       code,
		MessageKey: "plugin.mail.error." + lowerCode(code),
	}
}

func lowerCode(code string) string {
	b := []byte(code)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 'a' - 'A'
		}
	}
	return string(b)
}

// Stable error sentinels for core:mail@1.
var (
	ErrUnknownOp        = newErr(http.StatusNotFound, "UNKNOWN_OP")
	ErrInvalidParams    = newErr(http.StatusBadRequest, "INVALID_PARAMS")
	ErrInvalidLabel     = newErr(http.StatusBadRequest, "INVALID_LABEL")
	ErrNotFound         = newErr(http.StatusNotFound, "NOT_FOUND")
	ErrForbidden        = newErr(http.StatusForbidden, "FORBIDDEN")
	ErrSendDenied       = newErr(http.StatusForbidden, "SEND_DENIED")
	ErrRateLimited      = newErr(http.StatusTooManyRequests, "RATE_LIMITED")
	ErrPayloadTooLarge  = newErr(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE")
	ErrMailBackend      = newErr(http.StatusBadGateway, "MAIL_BACKEND_UNAVAILABLE")
	ErrUnavailable      = newErr(http.StatusServiceUnavailable, "MAIL_UNAVAILABLE")
	ErrAICleanupPending = newErr(http.StatusServiceUnavailable, "AI_CLEANUP_PENDING")
)

// rateLimitedError returns a copy of ErrRateLimited carrying retryAfter.
func rateLimitedError(retryAfter time.Duration) *Error {
	cp := *ErrRateLimited
	cp.RetryAfter = retryAfter
	return &cp
}

// AsError normalizes any error into a *Error without leaking raw internals.
func AsError(err error) *Error {
	if err == nil {
		return nil
	}
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return ErrUnavailable
}
