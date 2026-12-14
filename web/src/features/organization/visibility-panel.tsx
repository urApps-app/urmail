import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { cn } from "@/lib/utils";
import { CONSOLE_CARD_CLASS, type DirectoryVisibilityPolicy } from "./shared";

export interface VisibilityPanelProps {
  canWrite: boolean;
}

export function VisibilityPanel({ canWrite }: VisibilityPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();

  const {
    data: visibilityData,
    isLoading: visibilityLoading,
    error: visibilityError,
  } = useQuery({
    queryKey: ["console", "org", "directory-settings"],
    queryFn: ({ signal }) =>
      request<{ visibility_policy: DirectoryVisibilityPolicy }>(
        "/api/v1/org/directory-settings",
        { signal },
      ),
  });

  const savedPolicy: DirectoryVisibilityPolicy =
    visibilityData?.visibility_policy ?? "all";
  const [policyDraft, setPolicyDraft] =
    useState<DirectoryVisibilityPolicy>("all");

  useEffect(() => {
    if (visibilityData?.visibility_policy) {
      setPolicyDraft(visibilityData.visibility_policy);
    }
  }, [visibilityData?.visibility_policy]);

  const saveVisibilityMutation = useMutation({
    mutationFn: (policy: DirectoryVisibilityPolicy) =>
      request<{ visibility_policy: DirectoryVisibilityPolicy }>(
        "/api/v1/org/directory-settings",
        {
          method: "PUT",
          body: { visibility_policy: policy },
        },
      ),
    onSuccess: () => {
      toast.success(
        t("org.visibility.saved", { defaultValue: "通讯录可见性策略已保存" }),
      );
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "directory-settings"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const visibilityOptions: Array<{
    value: DirectoryVisibilityPolicy;
    title: string;
    description: string;
  }> = [
    {
      value: "all",
      title: t("org.visibility.all_title", { defaultValue: "全员可见" }),
      description: t("org.visibility.all_desc", {
        defaultValue: "所有平台成员均可浏览组织架构与同事名片。",
      }),
    },
    {
      value: "domain",
      title: t("org.visibility.domain_title", { defaultValue: "仅同域名可见" }),
      description: t("org.visibility.domain_desc", {
        defaultValue: "成员仅可查看同一邮箱域名下的同事与部门。",
      }),
    },
    {
      value: "department",
      title: t("org.visibility.department_title", {
        defaultValue: "仅本部门可见",
      }),
      description: t("org.visibility.department_desc", {
        defaultValue: "成员仅可查看所属部门内的同事名片。",
      }),
    },
  ];

  return (
    <Card className={cn("w-full console-enter", CONSOLE_CARD_CLASS)}>
      <CardHeader className="border-b border-[var(--console-border,var(--border))] pb-4">
        <CardTitle className="text-[15px] font-semibold tracking-tight">
          {t("org.visibility.title", { defaultValue: "通讯录可见性策略" })}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("org.visibility.subtitle", {
            defaultValue: "控制成员在工作台组织通讯录中可以浏览的同事范围。",
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 pt-5">
        {visibilityError && (
          <InlineAlert
            variant="destructive"
            message={errorMessage(visibilityError)}
          />
        )}
        {visibilityLoading ? (
          <div className="grid gap-3 md:grid-cols-3">
            <Skeleton className="h-28 w-full rounded-lg console-skeleton-fade" />
            <Skeleton className="h-28 w-full rounded-lg console-skeleton-fade" />
            <Skeleton className="h-28 w-full rounded-lg console-skeleton-fade" />
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-3" role="radiogroup">
            {visibilityOptions.map((option) => {
              const active = policyDraft === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canWrite}
                  data-testid={`visibility-option-${option.value}`}
                  onClick={() => setPolicyDraft(option.value)}
                  className={cn(
                    "console-press flex flex-col justify-between rounded-lg border p-4 text-left cursor-pointer",
                    active
                      ? "border-[var(--console-accent,var(--primary))] bg-[var(--console-surface-selected,var(--accent))] shadow-[var(--console-shadow-card,none)]"
                      : "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] hover:border-[var(--console-border-strong,var(--border))] hover:bg-[var(--console-surface-hover,var(--muted))]",
                    !canWrite && "opacity-70 cursor-not-allowed",
                  )}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 font-medium text-sm text-foreground">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                            active
                              ? "border-[var(--console-accent,var(--primary))]"
                              : "border-[var(--console-border-strong,var(--input))]",
                          )}
                        >
                          {active && (
                            <span className="h-2 w-2 rounded-full bg-[var(--console-accent,var(--primary))] console-check-pop" />
                          )}
                        </span>
                        <span>{option.title}</span>
                      </span>
                      {active && (
                        <Badge variant="default" className="text-[11px]">
                          {t("org.visibility.selected", {
                            defaultValue: "已选择",
                          })}
                        </Badge>
                      )}
                    </div>
                    <p className="pl-6 text-xs leading-relaxed text-[var(--console-ink-secondary,var(--muted-foreground))]">
                      {option.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {canWrite && (
          <div className="flex justify-end border-t border-[var(--console-border,var(--border))] pt-4">
            <Button
              type="button"
              size="sm"
              className="h-8 px-4 text-xs console-press"
              disabled={
                policyDraft === savedPolicy || saveVisibilityMutation.isPending
              }
              onClick={() => saveVisibilityMutation.mutate(policyDraft)}
            >
              {t("action.save", { defaultValue: "保存" })}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
