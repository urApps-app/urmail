package middleware

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/store"
)

// --- F-dbee9ee54d: rate limiter must not wipe live counters when the table is
// full. It has to evict expired or least-recently-active keys instead.

func TestWindowLimiterEvictionKeepsLiveCounters(t *testing.T) {
	l := newWindowLimiter()
	now := time.Now()

	// Prime k1 with two hits inside the current window.
	l.hits["k1"] = []time.Time{now.Add(-time.Second), now.Add(-2 * time.Second)}
	// Fill the table to the cap with fresh, unique keys (simulating a
	// distributed client spraying unique rate-limit keys. The spray keys are
	// older than k1 so k1 must never be the least-recently-active victim.
	for i := 0; i < maxRateLimitEntries; i++ {
		l.hits[fmt.Sprintf("filler-%d", i)] = []time.Time{now.Add(-30 * time.Second)}
	}

	// A new unique key must still be admitted.
	if !l.allow("spray-1", 1, time.Minute) {
		t.Fatal("new key should be admitted when the table is full")
	}
	// The pre-existing k1 counter must survive the eviction.
	if got := len(l.hits["k1"]); got != 2 {
		t.Fatalf("k1 counter lost entries after eviction: got %d, want 2", got)
	}
	// k1 is still within its limit of 3.
	if !l.allow("k1", 3, time.Minute) {
		t.Fatal("k1 should remain within its limit after eviction")
	}
	if l.allow("k1", 3, time.Minute) {
		t.Fatal("k1 should be rate limited after exhausting its budget")
	}
	if len(l.hits) > maxRateLimitEntries+1 {
		t.Fatalf("limiter map unbounded: %d entries", len(l.hits))
	}
}

func TestWindowLimiterEvictionPrefersExpiredKeys(t *testing.T) {
	l := newWindowLimiter()
	now := time.Now()

	// Fill the table with keys whose only hits are long expired.
	for i := 0; i < maxRateLimitEntries; i++ {
		l.hits[fmt.Sprintf("stale-%d", i)] = []time.Time{now.Add(-2 * time.Hour)}
	}
	l.hits["k1"] = []time.Time{now.Add(-time.Second)}

	if !l.allow("brand-new", 1, time.Minute) {
		t.Fatal("new key should be admitted")
	}
	if _, exists := l.hits["k1"]; !exists {
		t.Fatal("live key must not be evicted")
	}
	for i := 0; i < 5; i++ {
		if _, exists := l.hits[fmt.Sprintf("stale-%d", i)]; exists {
			t.Fatalf("expired key stale-%d should have been evicted", i)
		}
	}
	if len(l.hits) > maxRateLimitEntries+1 {
		t.Fatalf("limiter map unbounded: %d entries", len(l.hits))
	}
}

func TestWindowLimiterConcurrentAllowStaysBounded(t *testing.T) {
	l := newWindowLimiter()
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			for j := 0; j < 400; j++ {
				l.allow(fmt.Sprintf("k-%d-%d", n, j%600), 10, time.Minute)
			}
		}(i)
	}
	wg.Wait()
	l.mu.Lock()
	size := len(l.hits)
	l.mu.Unlock()
	if size > maxRateLimitEntries+1 {
		t.Fatalf("limiter map exceeded bound: %d", size)
	}
}

// --- F-b2a1c773d5: Audit must not write a second, tenant-attributed audit row
// for a mutation whose RequirePlatformTx transaction already recorded one.

type countingAuditWriter struct {
	mu    sync.Mutex
	calls int
}

func (w *countingAuditWriter) CreateAuditLog(context.Context, store.CreateAuditLogParams) (store.AuditLogs, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.calls++
	return store.AuditLogs{}, nil
}

func (w *countingAuditWriter) count() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.calls
}

func newAuditTestEngine(writer *countingAuditWriter, committed bool) *gin.Engine {
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.Use(Audit(writer, nil))
	// Mimic a successful RequirePlatformTx: the transaction audit was written
	// and committed, and the transaction handle was removed from the context.
	engine.Use(func(c *gin.Context) {
		c.Next()
		if committed {
			c.Set(contextPlatformAuditCommitted, true)
			delete(c.Keys, contextTransaction)
		}
	})
	engine.POST("/platform-mutation", func(c *gin.Context) { c.Status(200) })
	return engine
}

func TestAuditSkipsIndependentRowAfterPlatformTxCommit(t *testing.T) {
	writer := &countingAuditWriter{}
	engine := newAuditTestEngine(writer, true)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/platform-mutation", nil))
	if rec.Code != 200 {
		t.Fatalf("status %d", rec.Code)
	}
	if calls := writer.count(); calls != 0 {
		t.Fatalf("Audit wrote %d duplicate rows after committed platform transaction, want 0", calls)
	}
}

func TestAuditStillWritesWhenPlatformTxNotCommitted(t *testing.T) {
	writer := &countingAuditWriter{}
	engine := newAuditTestEngine(writer, false)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/platform-mutation", nil))
	if calls := writer.count(); calls != 1 {
		t.Fatalf("Audit wrote %d rows for a plain mutation, want 1", calls)
	}
}
