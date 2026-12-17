export interface DeclarativeTemplate {
  id: string;
  slug: string;
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
}

export const DECLARATIVE_TEMPLATES: DeclarativeTemplate[] = [
  {
    id: "hitokoto",
    slug: "hitokoto",
    titleZh: "每日一言（Hitokoto）",
    titleEn: "Daily Hitokoto",
    descriptionZh:
      "自动请求 v1.hitokoto.cn/?c=f 随机展示一句话，支持切换分类、手动刷新与首页 2x1 小组件。",
    descriptionEn:
      "Fetches random quotes from v1.hitokoto.cn/?c=f with category buttons, manual refresh, and a 2x1 dashboard widget.",
  },
  {
    id: "json-card",
    slug: "json-card",
    titleZh: "公开 JSON 卡片",
    titleEn: "Public JSON Card",
    descriptionZh:
      "连接任意公开只读 HTTPS JSON 接口，支持定时可见刷新与手动刷新。",
    descriptionEn:
      "Reads any public HTTPS JSON endpoint with visible-tab auto-refresh and a manual refresh button.",
  },
  {
    id: "tracker",
    slug: "tracker",
    titleZh: "轻量记录清单",
    titleEn: "Simple Tracker",
    descriptionZh: "单集合记录表，支持弹窗新建、行内编辑与二次确认删除。",
    descriptionEn:
      "Single-collection tracker with create dialog, inline edit, and confirmed delete.",
  },
];

export function buildTemplateManifest(
  templateId: string,
  mode: "org" | "personal",
  mailboxId?: number,
): Record<string, unknown> {
  const tpl =
    DECLARATIVE_TEMPLATES.find((t) => t.id === templateId) ??
    DECLARATIVE_TEMPLATES[0]!;
  const appId =
    mode === "personal"
      ? `user.${mailboxId && mailboxId > 0 ? mailboxId : 1}.${tpl.slug}`
      : `local.${tpl.slug}`;
  const publisher = mode === "personal" ? "user" : "local";

  if (tpl.id === "hitokoto") {
    return {
      schema_version: 5,
      kind: "plugin",
      runtime: "declarative",
      id: appId,
      name: "每日一言 / Hitokoto",
      version: "1.0.0",
      publisher,
      description:
        "从 v1.hitokoto.cn 随机获取一句话，支持切换分类与手动刷新。Random quotes from Hitokoto.",
      compatibility: {
        urmail_version: ">=2.7.0",
        dsl: ">=1.1.0",
      },
      views: [
        {
          id: "widget",
          title: "每日一言 / Hitokoto",
          dsl: {
            dsl: 1,
            title: "Hitokoto",
            state: {
              category: "f",
            },
            data: {
              quote: {
                kind: "http",
                url: "https://v1.hitokoto.cn/?c=f",
                query: {
                  encode: "json",
                  c: { $expr: "coalesce(state.category, 'f')" },
                },
                cache_ttl: 0,
              },
            },
            root: {
              type: "stack",
              gap: "sm",
              children: [
                {
                  type: "text",
                  value: {
                    $expr:
                      "coalesce(data.quote.value.hitokoto, if(starts_with(coalesce(ctx.locale, ''), 'zh'), '正在加载一言…', 'Loading quote…'))",
                  },
                },
                {
                  type: "text",
                  variant: "muted",
                  value: {
                    $expr:
                      "concat('—— ', coalesce(data.quote.value.from, ''), if(is_empty(data.quote.value.from_who), '', concat(' · ', data.quote.value.from_who)))",
                  },
                },
                {
                  type: "stack",
                  direction: "horizontal",
                  gap: "sm",
                  children: [
                    {
                      type: "button",
                      label: {
                        $expr:
                          "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '换一句', 'Refresh')",
                      },
                      on_click: [{ type: "refresh", sources: ["quote"] }],
                    },
                    {
                      type: "button",
                      label: {
                        $expr:
                          "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '网络', 'Web')",
                      },
                      on_click: [
                        { type: "set_state", key: "category", value: "f" },
                        { type: "refresh", sources: ["quote"] },
                      ],
                    },
                    {
                      type: "button",
                      label: {
                        $expr:
                          "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '文学', 'Lit')",
                      },
                      on_click: [
                        { type: "set_state", key: "category", value: "d" },
                        { type: "refresh", sources: ["quote"] },
                      ],
                    },
                    {
                      type: "button",
                      label: {
                        $expr:
                          "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '诗词', 'Poem')",
                      },
                      on_click: [
                        { type: "set_state", key: "category", value: "i" },
                        { type: "refresh", sources: ["quote"] },
                      ],
                    },
                    {
                      type: "button",
                      label: {
                        $expr:
                          "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '哲学', 'Phil')",
                      },
                      on_click: [
                        { type: "set_state", key: "category", value: "k" },
                        { type: "refresh", sources: ["quote"] },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
      nav: [
        {
          id: "hitokoto",
          label: "每日一言 / Hitokoto",
          view: "widget",
          order: 1,
          icon: "quote",
        },
      ],
      dashboard_widgets: [
        {
          id: "daily_hitokoto",
          title: "每日一言 / Hitokoto",
          view: "widget",
          size: "2x1",
        },
      ],
    };
  }

  if (tpl.id === "json-card") {
    return {
      schema_version: 5,
      kind: "plugin",
      runtime: "declarative",
      id: appId,
      name: "公开 JSON 卡片 / Public JSON Card",
      version: "1.0.0",
      publisher,
      description:
        "连接只读公开 HTTPS JSON 接口并展示在工作台首页。Read-only public HTTPS JSON card.",
      compatibility: {
        urmail_version: ">=2.7.0",
        dsl: ">=1.1.0",
      },
      views: [
        {
          id: "card",
          title: "数据卡片 / Card",
          dsl: {
            dsl: 1,
            title: "Public JSON Card",
            data: {
              feed: {
                kind: "http",
                url: "https://v1.hitokoto.cn/?c=f",
                cache_ttl: 30,
                refresh_interval: 120,
              },
            },
            root: {
              type: "stack",
              gap: "sm",
              children: [
                {
                  type: "text",
                  value: {
                    $expr: "coalesce(data.feed.value.hitokoto, '—')",
                  },
                },
                {
                  type: "button",
                  label: {
                    $expr:
                      "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '刷新', 'Refresh')",
                  },
                  on_click: [{ type: "refresh", sources: ["feed"] }],
                },
              ],
            },
          },
        },
      ],
      nav: [
        {
          id: "card",
          label: "数据卡片 / Card",
          view: "card",
          order: 1,
          icon: "globe",
        },
      ],
      dashboard_widgets: [
        {
          id: "json_card",
          title: "数据卡片 / Card",
          view: "card",
          size: "2x1",
        },
      ],
    };
  }

  const vis = mode === "personal" ? ["owner"] : ["app"];
  return {
    schema_version: 5,
    kind: "plugin",
    runtime: "declarative",
    id: appId,
    name: "轻量记录清单 / Simple Tracker",
    version: "1.0.0",
    publisher,
    description:
      "单集合记录表，支持新建与删除。Simple single-collection tracker.",
    compatibility: {
      urmail_version: ">=2.7.0",
      dsl: ">=1.0.0",
    },
    collections: [
      {
        name: "items",
        schema_version: 1,
        schema: {
          type: "object",
          required: ["title"],
          properties: {
            title: { type: "string", maxLength: 200, searchable: true },
            note: { type: "string", maxLength: 1000 },
          },
        },
        indexes: [{ name: "by_title", fields: ["title"] }],
        visibility: vis,
        retention: { soft_delete_days: 30 },
        quota: { max_records: mode === "personal" ? 2000 : 10000 },
      },
    ],
    views: [
      {
        id: "items",
        title: "记录 / Items",
        dsl: {
          dsl: 1,
          title: "Items",
          data: {
            items: {
              kind: "collection",
              collection: "items",
              sort: [{ field: "title", dir: "asc" }],
              limit: 100,
            },
          },
          root: {
            type: "stack",
            gap: "md",
            children: [
              {
                type: "button",
                label: {
                  $expr:
                    "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '新建记录', 'New item')",
                },
                on_click: [
                  {
                    type: "open_dialog",
                    title: {
                      $expr:
                        "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '新建记录', 'New item')",
                    },
                    content: {
                      type: "form",
                      id: "new_item",
                      fields: [
                        {
                          name: "title",
                          type: "text",
                          label: {
                            $expr:
                              "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '标题', 'Title')",
                          },
                          required: true,
                        },
                        {
                          name: "note",
                          type: "textarea",
                          label: {
                            $expr:
                              "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '备注', 'Note')",
                          },
                        },
                      ],
                      on_submit: [
                        {
                          type: "submit_form",
                          form: "new_item",
                          target: {
                            kind: "collection",
                            collection: "items",
                            mode: "create",
                          },
                        },
                      ],
                    },
                  },
                ],
              },
              {
                type: "table",
                source: "items",
                columns: [
                  {
                    label: {
                      $expr:
                        "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '标题', 'Title')",
                    },
                    value: { $expr: "row.title" },
                  },
                  {
                    label: {
                      $expr:
                        "if(starts_with(coalesce(ctx.locale, ''), 'zh'), '备注', 'Note')",
                    },
                    value: { $expr: "coalesce(row.note, '')" },
                  },
                ],
              },
            ],
          },
        },
      },
    ],
    operations: [
      {
        id: "add_item",
        kind: "collection.insert",
        collection: "items",
        fields: ["title", "note"],
        visibility: mode === "personal" ? "owner" : "app",
      },
      { id: "delete_item", kind: "collection.delete", collection: "items" },
    ],
    nav: [
      {
        id: "items",
        label: "记录 / Items",
        view: "items",
        order: 1,
        icon: "list",
      },
    ],
  };
}
