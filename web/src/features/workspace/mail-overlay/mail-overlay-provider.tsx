/**
 * Shell-level mail overlay host (residual R2 / review N2).
 *
 * Mounted by `WorkspaceShellDefault` next to the routed `<Outlet/>`, it
 * registers the overlay service the iframe bridge asks first. Opening a
 * message or composer therefore never changes the route: the app iframe stays
 * mounted underneath the dialog and keeps its state.
 *
 * The dialog is the shared `components/ui/dialog` primitive, so the focus
 * trap, Escape handling, body scroll lock and the overlay backdrop come from
 * Radix. Views stack: replying from the reader pushes a composer and closing
 * it returns to the message; closing the last view returns to the app.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { wsDialogContent } from "../components/vellum";
import { MailOverlayCompose } from "./mail-overlay-compose";
import { MailOverlayRead } from "./mail-overlay-read";
import {
  registerMailOverlayService,
  type MailOverlayComposeRequest,
  type MailOverlayMessageRequest,
} from "./overlay-service";

/**
 * One overlay stack entry. `id` is the React key of the rendered surface: a
 * replacement view (second message, re-opened composer) must remount instead
 * of reusing the previous instance and its phase/draft state.
 */
type MailOverlayView = { id: number } & (
  | { kind: "read"; request: MailOverlayMessageRequest }
  | { kind: "compose"; request: MailOverlayComposeRequest }
);

export function MailOverlayProvider({
  children,
}: {
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [views, setViews] = useState<MailOverlayView[]>([]);
  /** Monotonic id so every opened view gets a fresh React instance. */
  const viewSequence = useRef(0);

  const pop = useCallback(() => {
    setViews((previous) => previous.slice(0, -1));
  }, []);
  const closeAll = useCallback(() => setViews([]), []);

  const openMessage = useCallback((request: MailOverlayMessageRequest) => {
    const id = ++viewSequence.current;
    setViews((previous) => {
      // Never replace an open composer: that would unmount an unsaved draft.
      if (previous[previous.length - 1]?.kind === "compose") return previous;
      // One reader at a time, like the reused read popout window.
      return [{ id, kind: "read", request }];
    });
    return true;
  }, []);

  const openComposer = useCallback((request?: MailOverlayComposeRequest) => {
    const id = ++viewSequence.current;
    setViews((previous) => {
      if (previous[previous.length - 1]?.kind === "compose") return previous;
      return [...previous, { id, kind: "compose", request: request ?? {} }];
    });
    return true;
  }, []);

  useEffect(
    () =>
      registerMailOverlayService({
        openMessage,
        openComposer,
        close: closeAll,
      }),
    [closeAll, openComposer, openMessage],
  );

  const view = views.length ? views[views.length - 1] : null;
  const isCompose = view?.kind === "compose";

  return (
    <>
      {children}
      <Dialog
        open={view !== null}
        onOpenChange={(open) => {
          if (open) return;
          // A composer closes through its own close button so the debounced
          // draft is flushed first; Escape inside it reaches that handler.
          if (isCompose) return;
          pop();
        }}
      >
        {view ? (
          <DialogContent
            data-testid="workspace-mail-overlay"
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              if (isCompose) event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              if (isCompose) event.preventDefault();
            }}
            className={cn(
              wsDialogContent,
              "flex h-[min(90dvh,900px)] w-[min(96vw,1180px)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:rounded-[var(--um-radius-lg)]",
              // Mobile: the overlay becomes a full-screen sheet (the base
              // DialogContent centres itself, so every anchor is reset).
              "max-md:left-0 max-md:top-0 max-md:h-dvh max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:border-0",
              // The composer's own header carries a close button that flushes
              // the draft; the dialog's built-in X would unmount it unflushed.
              isCompose && "[&>button]:hidden",
            )}
          >
            <DialogTitle className="sr-only">
              {isCompose
                ? t("webmail_next.compose", "New message")
                : t("webmail_next.open_message", "Message")}
            </DialogTitle>
            {view.kind === "read" ? (
              <MailOverlayRead
                key={view.id}
                request={view.request}
                onClose={pop}
              />
            ) : (
              <MailOverlayCompose
                key={view.id}
                request={view.request}
                onClose={pop}
              />
            )}
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
