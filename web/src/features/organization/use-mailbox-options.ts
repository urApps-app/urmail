import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "@/lib/api/client";
import type { MailboxOption } from "./shared";

export function useMailboxOptions(enabled: boolean): {
  mailboxOptions: MailboxOption[];
} {
  const { data } = useQuery({
    queryKey: ["console", "org", "mailboxes"],
    enabled,
    queryFn: ({ signal }) =>
      request<{ mailboxes?: MailboxOption[]; items?: MailboxOption[] }>(
        "/api/v1/mailboxes?page_size=200",
        { signal },
      ),
  });
  const mailboxOptions = useMemo(
    () => data?.mailboxes ?? data?.items ?? [],
    [data],
  );
  return { mailboxOptions };
}
