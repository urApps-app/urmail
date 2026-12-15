package plugin_test

import (
	"slices"
	"testing"

	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func TestValidatePersonalDeclarativeManifest_Hitokoto(t *testing.T) {
	raw := []byte(`{
		"schema_version": 5, "kind": "plugin", "runtime": "declarative",
		"id": "user.42.hitokoto", "name": "每日一言", "version": "1.0.0", "publisher": "user",
		"compatibility": {"urmail_version": ">=2.7.0", "dsl": ">=1.1.0"},
		"views": [{
			"id": "widget", "title": "每日一言",
			"dsl": {
				"dsl": 1,
				"state": {"category": "f"},
				"data": {
					"quote": {
						"kind": "http",
						"url": "https://v1.hitokoto.cn/?c=f",
						"query": {"encode": "json", "c": {"$expr": "coalesce(state.category, 'f')"}},
						"cache_ttl": 0
					}
				},
				"root": {
					"type": "stack",
					"children": [
						{"type": "text", "value": {"$expr": "coalesce(data.quote.value.hitokoto, '')"}},
						{"type": "button", "label": "换一句", "on_click": [{"type": "refresh", "sources": ["quote"]}]}
					]
				}
			}
		}],
		"dashboard_widgets": [{"id": "daily", "title": "每日一言", "view": "widget", "size": "2x1"}]
	}`)

	m, issues := plugin.ValidatePersonalDeclarativeManifest(raw, 42)
	if len(issues) > 0 {
		t.Fatalf("expected valid personal manifest, got issues: %+v", issues)
	}
	if !slices.Contains(m.Scopes, plugin.ScopeNetHTTPRead) {
		t.Fatalf("expected derived scope %q, got %v", plugin.ScopeNetHTTPRead, m.Scopes)
	}
	if !slices.Equal(m.AllowedHosts, []string{"v1.hitokoto.cn"}) {
		t.Fatalf("expected derived host [v1.hitokoto.cn], got %v", m.AllowedHosts)
	}

	// Wrong owner mailbox ID is rejected.
	if _, wrongOwner := plugin.ValidatePersonalDeclarativeManifest(raw, 99); len(wrongOwner) == 0 {
		t.Fatal("expected mismatching owner mailbox to be rejected")
	}
}

func TestDeclarativePolicy_CheckPersonalHTTPHost(t *testing.T) {
	pol, err := (plugin.DeclarativePolicy{
		PersonalEnabled:    true,
		PersonalHTTPPolicy: plugin.HTTPPolicyAllowlistOnly,
		HTTPHostAllowlist:  []string{"V1.Hitokoto.CN"},
	}).NormalizeAndValidate()
	if err != nil {
		t.Fatalf("NormalizeAndValidate: %v", err)
	}
	if err := pol.CheckPersonalHTTPHost("v1.hitokoto.cn"); err != nil {
		t.Fatalf("expected allowlisted host to pass, got %v", err)
	}
	if err := pol.CheckPersonalHTTPHost("evil.example.com"); err == nil {
		t.Fatal("expected non-allowlisted host to fail")
	}
	pol.PersonalHTTPPolicy = plugin.HTTPPolicyDisabled
	if err := pol.CheckPersonalHTTPHost("v1.hitokoto.cn"); err == nil {
		t.Fatal("expected disabled policy to reject all hosts")
	}
}
