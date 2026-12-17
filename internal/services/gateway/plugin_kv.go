package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func pluginKVKey(c *gin.Context) string {
	if encoded := c.Param("encoded"); encoded != "" {
		key, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil || strings.TrimSpace(string(key)) != string(key) {
			return ""
		}
		return string(key)
	}
	return strings.TrimSpace(c.Param("key"))
}

type extendedKV interface {
	KVPage(context.Context, string, string, string, int) ([]string, string, error)
	KVConditionalPut(context.Context, string, string, []byte, *time.Time, string, string) error
}

func (h *pluginHostHandler) extendedKV(c *gin.Context) extendedKV {
	if pg, ok := h.deps.Store.(*pgPluginHostStore); ok && pg.pool != nil {
		return plugin.NewPGStore(pg.pool)
	}
	if store, ok := h.deps.Store.(extendedKV); ok {
		return store
	}
	problem.Write(c, problem.New(503, "KV_UNAVAILABLE", "Service Unavailable", "extended KV unavailable"))
	return nil
}

func (h *pluginHostHandler) pageKV(c *gin.Context, id string) {
	store := h.extendedKV(c)
	if store == nil {
		return
	}
	prefix, limit := c.Query("prefix"), parseIntDefault(c.Query("limit"), 100)
	var cursor [3]string
	if raw := c.Query("cursor"); raw != "" {
		data, err := base64.RawURLEncoding.DecodeString(raw)
		if err != nil || json.Unmarshal(data, &cursor) != nil || cursor[0] != id || cursor[1] != prefix || cursor[2] == "" || !strings.HasPrefix(cursor[2], prefix) {
			problem.Write(c, problem.BadRequest("INVALID_CURSOR", "Bad Request", "invalid KV cursor"))
			return
		}
	}
	if limit < 1 || limit > 1000 {
		problem.Write(c, problem.BadRequest("INVALID_LIMIT", "Bad Request", "invalid KV limit"))
		return
	}
	keys, next, err := store.KVPage(c.Request.Context(), id, prefix, cursor[2], limit)
	if err != nil {
		writePluginStoreError(c, err)
		return
	}
	if next != "" {
		data, _ := json.Marshal([3]string{id, prefix, next})
		next = base64.RawURLEncoding.EncodeToString(data)
	}
	c.JSON(200, plugingo.KVListResponse{Paged: true, Keys: keys, NextCursor: next})
}

func (h *pluginHostHandler) conditionalKV(c *gin.Context) {
	ident, _ := pluginIdentityFromContext(c)
	if !slices.Contains(ident.ApprovedHostCapabilities, contracts.HostCapabilityKV) {
		problem.Write(c, problem.Forbidden(PluginCallCodeHostCapabilityDenied, "Forbidden", "host capability not approved: "+contracts.HostCapabilityKV))
		return
	}
	store := h.extendedKV(c)
	if store == nil {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512*1024)
	var req plugingo.KVConditionalPutRequest
	invalid := func(key string) bool {
		return strings.TrimSpace(key) != key || isHostReservedKVKey(key) || strings.HasPrefix(key, "secret:")
	}
	if c.ShouldBindJSON(&req) != nil || req.ConditionalKey == "" || req.IfDigest == "" || invalid(req.ConditionalKey) || invalid(req.GuardKey) || req.TTLSeconds < 0 || req.TTLSeconds > 1<<33 {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid conditional write"))
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.ValueB64)
	if err != nil {
		problem.Write(c, problem.BadRequest("INVALID_BASE64", "Bad Request", "invalid KV value"))
		return
	}
	var expires *time.Time
	if req.TTLSeconds > 0 {
		t := time.Now().Add(time.Duration(req.TTLSeconds) * time.Second)
		expires = &t
	}
	err = store.KVConditionalPut(c.Request.Context(), ident.PluginID, req.ConditionalKey, raw, expires, req.IfDigest, req.GuardKey)
	if errors.Is(err, plugin.ErrKVConflict) {
		problem.Write(c, problem.New(409, "KV_CONFLICT", "Conflict", "KV precondition failed"))
		return
	}
	if errors.Is(err, plugin.ErrKVQuotaExceeded) {
		problem.Write(c, problem.New(413, "KV_QUOTA", "Payload Too Large", "KV quota exceeded"))
		return
	}
	if err != nil {
		writePluginStoreError(c, err)
		return
	}
	c.JSON(200, plugingo.KVPutResponse{OK: true})
}
