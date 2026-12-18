import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JsonSchemaForm } from "./json-schema-form";

const translations: Record<string, string> = {};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      translations[key] ?? opts?.defaultValue ?? key,
  }),
}));

const telegramPolicySchema = {
  type: "object",
  properties: {
    content_policy: {
      type: "string",
      title: "Content Delivery Policy",
      enum: ["notify_only", "summary", "full_body", "allow_send"],
      default: "notify_only",
    },
    admin_chat_ids: {
      type: "array",
      title: "Admin Group Chat IDs",
      items: { type: "integer" },
      default: [],
    },
    default_filters: {
      type: "object",
      title: "Default Notification Filters",
      properties: {
        senders: {
          type: "array",
          title: "Allowed Senders or @Domains",
          items: { type: "string" },
          default: [],
        },
        folders: {
          type: "array",
          title: "Extra Monitored Folders",
          items: { type: "string" },
          default: [],
        },
      },
    },
    notify_anomalous_logins: {
      type: "boolean",
      title: "Notify Anomalous Logins",
      default: true,
    },
  },
};

describe("JsonSchemaForm", () => {
  it("previews Telegram personal IDs only for the upgraded schema and respects explicit revocation", () => {
    const list = { type: "array", items: { type: "integer" } };
    const original = {
      ops_chat_ids: [5131924767, -100123456],
      admin_chat_ids: [888],
    };
    const onChange = vi.fn();
    const renderConfig = (
      value: Record<string, unknown>,
      upgraded: boolean,
    ) => (
      <JsonSchemaForm
        i18nPrefix="plugin.sample-bot.config"
        schema={{
          "x-split-by-sign": {
            source: "ops_chat_ids",
            positive: "ops_user_ids",
            negative: "ops_chat_ids",
          },
          properties: {
            ops_chat_ids: { ...list, title: "Groups" },
            ...(upgraded
              ? { ops_user_ids: { ...list, title: "Operators" } }
              : {}),
          },
        }}
        value={value}
        onChange={onChange}
      />
    );
    const { rerender } = render(renderConfig(original, false));
    expect(screen.queryByLabelText("Operators")).toBeNull();
    rerender(renderConfig(original, true));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("Operators"), { key: "Backspace" });
    expect(onChange).toHaveBeenCalledWith({
      ops_user_ids: [],
      ops_chat_ids: [-100123456],
      admin_chat_ids: [888],
    });
    rerender(renderConfig({ ...original, ops_user_ids: [] }, true));
    fireEvent.keyDown(screen.getByLabelText("Operators"), { key: "Backspace" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(original.ops_chat_ids).toEqual([5131924767, -100123456]);
  });

  it("keeps the raw payload distinct from the legacy form preview and blocks invalid edits", () => {
    const original = { ops_chat_ids: [101, -222] };
    const list = { type: "array", items: { type: "integer" } };
    const change = vi.fn();
    const invalidate = vi.fn();
    function Harness() {
      const [draft, setDraft] = useState<Record<string, unknown>>(original);
      return (
        <form>
          <JsonSchemaForm
            i18nPrefix="plugin.sample-bot.config"
            schema={{
              "x-split-by-sign": {
                source: "ops_chat_ids",
                positive: "ops_user_ids",
                negative: "ops_chat_ids",
              },
              properties: { ops_user_ids: list, ops_chat_ids: list },
            }}
            value={draft}
            onChange={(next) => {
              change(next);
              setDraft(next);
            }}
            onInvalidDraft={invalidate}
          />
          <button type="button" onClick={() => setDraft({ label: "reloaded" })}>
            Reload
          </button>
        </form>
      );
    }
    render(<Harness />);
    fireEvent.click(
      screen.getByText("page.open_platform.plugins.use_json_editor"),
    );
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const toggle = screen.getByText(
      "page.open_platform.plugins.use_form_editor",
    ) as HTMLButtonElement;
    const edit = (value: string) => {
      fireEvent.change(input, { target: { value } });
      expect(input.value).toBe(value);
    };
    expect(JSON.parse(input.value)).toEqual(original);
    expect(change).not.toHaveBeenCalled();
    edit(' {  "ops_chat_ids": [123, -345] } ');
    expect(change).toHaveBeenLastCalledWith({ ops_chat_ids: [123, -345] });
    for (const value of ['{"ops_user_ids":[', "null", "[]", "false"]) {
      edit(value);
      expect(input.form?.checkValidity()).toBe(false);
      expect(toggle.disabled).toBe(true);
      expect(input.getAttribute("aria-invalid")).toBe("true");
    }
    expect(invalidate).toHaveBeenCalledTimes(4);
    expect(change).toHaveBeenCalledTimes(1);
    edit('{"ops_user_ids": []}');
    expect(input.form?.checkValidity()).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(change).toHaveBeenLastCalledWith({ ops_user_ids: [] });
    edit("{}");
    expect(change).toHaveBeenLastCalledWith({});
    edit("{");
    fireEvent.click(screen.getByText("Reload"));
    expect(input.form?.checkValidity()).toBe(true);
    expect(JSON.parse(input.value)).toEqual({ label: "reloaded" });
  });

  it("parses integer and string arrays and nested object fields without stringifying", () => {
    let latest: Record<string, unknown> = {};

    function Harness() {
      const [val, setVal] = useState<Record<string, unknown>>({});
      return (
        <JsonSchemaForm
          schema={telegramPolicySchema}
          value={val}
          onChange={(next) => {
            latest = next;
            setVal(next);
          }}
        />
      );
    }

    render(<Harness />);

    const chatInput = screen.getByLabelText("Admin Group Chat IDs");
    fireEvent.change(chatInput, {
      target: { value: "5131924767, -100123456" },
    });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    expect(latest.admin_chat_ids).toEqual([5131924767, -100123456]);

    const sendersInput = screen.getByLabelText("Allowed Senders or @Domains");
    fireEvent.change(sendersInput, {
      target: { value: "alice@example.com, @example.com" },
    });
    fireEvent.keyDown(sendersInput, { key: "Enter" });
    expect(latest.default_filters).toEqual({
      senders: ["alice@example.com", "@example.com"],
    });

    fireEvent.click(
      screen.getByText("page.open_platform.plugins.use_json_editor"),
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value)).toEqual({
      admin_chat_ids: [5131924767, -100123456],
      default_filters: {
        senders: ["alice@example.com", "@example.com"],
      },
    });
  });

  it("masks configured password fields and supports replace and clear", () => {
    let latest: Record<string, unknown> = {};
    const secretSchema = {
      type: "object",
      properties: {
        bot_token: {
          type: "string",
          title: "Bot Token",
          format: "password",
        },
      },
    };

    function Harness() {
      const [val, setVal] = useState<Record<string, unknown>>({
        bot_token: "********",
      });
      return (
        <JsonSchemaForm
          schema={secretSchema}
          value={val}
          onChange={(next) => {
            latest = next;
            setVal(next);
          }}
        />
      );
    }

    render(<Harness />);

    expect(
      screen.getByText("page.open_platform.plugins.secret_configured"),
    ).toBeTruthy();
    const input = screen.getByLabelText("Bot Token") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
    expect(input.placeholder).toBe(
      "page.open_platform.plugins.secret_keep_placeholder",
    );

    fireEvent.click(
      screen.getByText("page.open_platform.plugins.secret_clear"),
    );
    expect(latest.bot_token).toBe("");
    expect(
      screen.queryByText("page.open_platform.plugins.secret_configured"),
    ).toBeNull();

    fireEvent.click(
      screen.getByText("page.open_platform.plugins.secret_keep_existing"),
    );
    expect(latest.bot_token).toBe("********");

    fireEvent.change(input, { target: { value: "new-secret-123" } });
    expect(latest.bot_token).toBe("new-secret-123");
  });

  it("translates field title_key, description_key, and x-enum-label-keys", () => {
    translations["plugin.urmail-mcp.config.min_confirm_tier.title"] =
      "最低二次确认档位";
    translations["plugin.urmail-mcp.config.min_confirm_tier.description"] =
      "设定全组织最低安全基线";
    translations["plugin.urmail-mcp.config.min_confirm_tier.enum.balanced"] =
      "平衡档";
    translations["plugin.urmail-mcp.config.min_confirm_tier.enum.strict"] =
      "严格档";

    try {
      const schema = {
        type: "object",
        properties: {
          min_confirm_tier: {
            type: "string",
            title: "Minimum Confirmation Tier",
            title_key: "plugin.urmail-mcp.config.min_confirm_tier.title",
            description: "Enforce minimum baseline",
            description_key:
              "plugin.urmail-mcp.config.min_confirm_tier.description",
            enum: ["balanced", "strict"],
            "x-enum-label-keys": {
              balanced:
                "plugin.urmail-mcp.config.min_confirm_tier.enum.balanced",
              strict: "plugin.urmail-mcp.config.min_confirm_tier.enum.strict",
            },
            default: "balanced",
          },
        },
      };

      render(
        <JsonSchemaForm
          schema={schema}
          value={{ min_confirm_tier: "balanced" }}
          i18nPrefix="plugin.urmail-mcp.config"
          onChange={() => {}}
        />,
      );

      expect(screen.getByText("最低二次确认档位")).toBeTruthy();
      expect(screen.getByText("设定全组织最低安全基线")).toBeTruthy();
      expect(screen.getByText("平衡档")).toBeTruthy();
    } finally {
      for (const k of Object.keys(translations)) {
        delete translations[k];
      }
    }
  });
});
