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
    <Card className={cn("max-w-2xl", CONSOLE_CARD_CLASS)}>
      <CardHeader>
        <CardTitle className="text-[15px] font-semibold">
          {t("org.visibility.title", { defaultValue: "通讯录可见性策略" })}
        </CardTitle>
        <CardDescription>
          {t("org.visibility.subtitle", {
            defaultValue: "控制成员在工作台组织通讯录中可以浏览的同事范围。",
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {visibilityError && (
          <InlineAlert
            variant="destructive"
            message={errorMessage(visibilityError)}
          />
        )}
        {visibilityLoading ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            {t("common.loading", { defaultValue: "加载中..." })}
          </div>
        ) : (
          <div className="space-y-2.5" role="radiogroup">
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
                    "w-full rounded-lg border p-4 text-left transition-colors",
                    active
                      ? "border-primary bg-primary/5"
                      : "border-[var(--console-border,var(--border))] hover:bg-muted/40",
                    !canWrite && "opacity-70 cursor-not-allowed",
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm text-foreground">
                      {option.title}
                    </span>
                    {active && (
                      <Badge variant="default" className="text-xs">
                        {t("org.visibility.selected", {
                          defaultValue: "已选择",
                        })}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {option.description}
                  </p>
                </button>
              );
            })}
          </div>
        )}
        {canWrite && (
          <div className="flex justify-end pt-2">
            <Button
              type="button"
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
