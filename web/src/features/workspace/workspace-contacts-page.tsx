import { lazy, Suspense, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Building2, Users } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { POPOUT_BLOCKED_COMPOSE_KEY, useMailEntry } from "./popout-entry";
import {
  ContactsAppDataProvider,
  type AddressBookSourceItem,
} from "@urmail/sdk";
import { OrgDirectoryView } from "./org-directory-view";
import { WorkspacePageHeader } from "./components/workspace-page-header";
import {
  WorkspaceSegmentedControl,
  type WorkspaceSegmentedOption,
} from "./components/segmented-control";
import { useDocumentTitle } from "./components/use-document-title";

const WebmailContactsWorkspace = lazy(() =>
  import("@/features/contacts/webmail-contacts-workspace").then((m) => ({
    default: m.WebmailContactsWorkspace,
  })),
);

export type ContactsPageTab = "org" | "personal";

export interface WorkspaceContactsPageProps {
  defaultTab?: ContactsPageTab;
}

function WorkspaceContactsPageDefault({
  defaultTab = "org",
}: WorkspaceContactsPageProps) {
  const { t } = useTranslation();
  useDocumentTitle(t("workspace.nav.contacts"));
  const navigate = useNavigate();
  const { composeTo } = useMailEntry();
  const [searchParams, setSearchParams] = useSearchParams();

  // Compose entries follow decision Q2 A: a real window on desktop, the in-app
  // composer on narrow screens, and a same-tab fallback when the popup is
  // blocked. The contacts pane only hands us addresses, not the click event.
  const openCompose = (fields: Parameters<typeof composeTo>[0]) => {
    if (composeTo(fields) === "blocked") {
      toast({
        title: t(POPOUT_BLOCKED_COMPOSE_KEY, {
          defaultValue:
            "Allow pop-up windows to open the composer in a new window",
        }),
        variant: "warning",
      });
    }
  };

  const activeTab: ContactsPageTab = useMemo(() => {
    const param = searchParams.get("tab");
    if (param === "personal" || param === "org") {
      return param;
    }
    return defaultTab;
  }, [searchParams, defaultTab]);

  const sources = useMemo(() => {
    const base: AddressBookSourceItem[] = [
      { id: "org", name: t("workspace.contacts.tab_org") },
      { id: "personal", name: t("workspace.contacts.tab_personal") },
    ];
    return base;
  }, [t]);

  const setTab = (tab: ContactsPageTab) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (tab === defaultTab) {
          next.delete("tab");
        } else {
          next.set("tab", tab);
        }
        return next;
      },
      { replace: true },
    );
  };

  const tabOptions = useMemo<
    readonly WorkspaceSegmentedOption<ContactsPageTab>[]
  >(
    () => [
      {
        value: "org",
        label: t("workspace.contacts.tab_org"),
        icon: <Building2 className="h-3.5 w-3.5" />,
        testId: "contacts-tab-org",
      },
      {
        value: "personal",
        label: t("workspace.contacts.tab_personal"),
        icon: <Users className="h-3.5 w-3.5" />,
        testId: "contacts-tab-personal",
      },
    ],
    [t],
  );

  const clearMemberFilter = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("member");
        return next;
      },
      { replace: true },
    );
  };

  return (
    <ContactsAppDataProvider
      addressBooks={{
        addressBooks: sources,
        activeAddressBookId: activeTab,
        isLoading: false,
      }}
    >
      <div
        data-testid="workspace-contacts-page"
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--um-ground)] text-[var(--um-ink)]"
      >
        <WorkspacePageHeader
          title={t("workspace.nav.contacts")}
          className="bg-[var(--um-surface)]"
          segmented={
            <WorkspaceSegmentedControl
              value={activeTab}
              onValueChange={setTab}
              options={tabOptions}
              size="sm"
              role="tablist"
              ariaLabel={t("workspace.nav.contacts")}
            />
          }
        />

        <div
          key={activeTab}
          className="ws-view-enter flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {activeTab === "org" ? (
            <OrgDirectoryView
              initialMemberId={Number(searchParams.get("member")) || undefined}
              hideHeader
              onClearMemberFilter={clearMemberFilter}
            />
          ) : (
            <Suspense fallback={null}>
              <WebmailContactsWorkspace
                initialContactId={
                  Number(searchParams.get("contact")) || undefined
                }
                hideBackToMail
                embedded
                onBackToMail={() => navigate("/workspace/mail")}
                onComposeTo={(address) => openCompose({ to: address })}
                onComposeMany={(addresses) =>
                  openCompose({ to: addresses.join(",") })
                }
                onViewCorrespondence={(email) =>
                  navigate(`/workspace/mail?q=${encodeURIComponent(email)}`)
                }
              />
            </Suspense>
          )}
        </div>
      </div>
    </ContactsAppDataProvider>
  );
}

export function WorkspaceContactsPage(props: WorkspaceContactsPageProps) {
  const Template = WorkspaceContactsPageDefault;
  return <Template {...props} />;
}
