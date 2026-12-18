import {
  useContext,
  useLayoutEffect,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ScopeField, useScopeOptions } from "../scope-field";
import { NotesAppDataProvider } from "@urmail/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  UNSAFE_NavigationContext,
  useSearchParams,
  useLocation,
} from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, FileText, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { getMailboxAddress } from "@/features/mailbox/mailbox-api";
import { cn } from "@/lib/utils";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  createNote,
  createNoteComment,
  createNoteSpace,
  deleteNote,
  deleteNoteComment,
  deleteNoteSpace,
  listNoteComments,
  listNoteRevisions,
  listNoteSpaces,
  listNotes,
  updateNoteSpace,
} from "./api";
import { NoteEditor } from "./note-editor";
import { NoteLinks } from "./note-links";
import { consumeNotesNewIntent } from "./notes-new-intent";
import {
  BTN_PRIMARY_LG,
  BTN_SECONDARY,
  BTN_SECONDARY_LG,
  DIALOG_CONTENT,
  DIALOG_DESC,
  DIALOG_TITLE,
  FIELD,
  LABEL,
  SELECT_CONTENT,
  type EditorMode,
  type SidePanel,
} from "./notes-chrome";
import { NotesSidePanel } from "./notes-side-panel";
import { NotesSidebar } from "./notes-sidebar";
import { NotesToolbar } from "./notes-toolbar";
import type {
  NoteComment,
  NoteRevision,
  NoteSpace,
  NoteSpaceVisibility,
  WorkspaceNote,
} from "./types";
import { useNoteEditor } from "./use-note-editor";

// Keep only UI positions in memory. History stores a reference, never text.
let taskReturn:
  | {
      key: string;
      mailbox: string;
      note: number;
      version: number;
      task: string;
      list: number;
      scroll: number;
      start: number;
      end: number;
    }
  | undefined;

function NotesPageDefault() {
  const pane = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  const { toast } = useToast();
  const formatApiError = useApiErrorMessage();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const formatApiErrorRef = useRef(formatApiError);
  formatApiErrorRef.current = formatApiError;

  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const replacingSelection = useRef(false);
  const remember = useCallback(
    (space: number | null, note?: number, returnKey?: string) => {
      replacingSelection.current = true;
      try {
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.delete("new");
            if (space) next.set("space", String(space));
            else next.delete("space");
            if (note) next.set("note", String(note));
            else next.delete("note");
            return next;
          },
          {
            replace: true,
            state: returnKey ? { taskReturn: returnKey } : undefined,
          },
        );
      } finally {
        replacingSelection.current = false;
      }
    },
    [setSearchParams],
  );
  const queryClient = useQueryClient();
  const mailboxScope = (getMailboxAddress() || "").toLowerCase();

  const [selectedSpaceId, setSelectedSpaceId] = useState<number | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);

  const spacesQueryKey = useMemo(
    () => workspaceKeys.noteSpaces(mailboxScope),
    [mailboxScope],
  );
  const spacesQuery = useQuery({
    queryKey: spacesQueryKey,
    queryFn: () => listNoteSpaces(),
  });
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const loadingSpaces = spacesQuery.isLoading;

  const notesQueryKey = useMemo(
    () => workspaceKeys.notesBySpace(mailboxScope, selectedSpaceId ?? 0),
    [mailboxScope, selectedSpaceId],
  );
  const notesQuery = useQuery({
    queryKey: notesQueryKey,
    queryFn: () => listNotes(selectedSpaceId!),
    enabled: selectedSpaceId != null,
  });
  const notes = useMemo(() => notesQuery.data ?? [], [notesQuery.data]);
  const loadingNotes = selectedSpaceId != null && notesQuery.isLoading;

  useEffect(() => {
    if (spacesQuery.isError && spacesQuery.error) {
      toastRef.current({
        variant: "destructive",
        title: formatApiErrorRef.current(spacesQuery.error),
      });
    }
  }, [spacesQuery.isError, spacesQuery.error]);

  useEffect(() => {
    if (notesQuery.isError && notesQuery.error) {
      toastRef.current({
        variant: "destructive",
        title: formatApiErrorRef.current(notesQuery.error),
      });
    }
  }, [notesQuery.isError, notesQuery.error]);

  const [creatingNote, setCreatingNote] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorMode>(() =>
    typeof window !== "undefined" && window.innerWidth < 768 ? "edit" : "split",
  );
  const [sidePanel, setSidePanel] = useState<SidePanel>("none");
  // Narrow screens (<768px): list column and editor column swap as one column.
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Revisions & Comments
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [comments, setComments] = useState<NoteComment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentBody, setCommentBody] = useState("");

  // Create Space dialog
  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [newScopeId, setNewScopeId] = useState<number>();
  const scopes = useScopeOptions("note-spaces", spaceDialogOpen);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [newSpaceVisibility, setNewSpaceVisibility] =
    useState<NoteSpaceVisibility>("personal");

  // Rename / Delete Space state
  const [renameSpaceTarget, setRenameSpaceTarget] = useState<NoteSpace | null>(
    null,
  );
  const [renameSpaceName, setRenameSpaceName] = useState("");
  const [deleteSpaceTarget, setDeleteSpaceTarget] = useState<NoteSpace | null>(
    null,
  );
  const [deleteNoteTarget, setDeleteNoteTarget] =
    useState<WorkspaceNote | null>(null);
  const [deleteCommentTarget, setDeleteCommentTarget] =
    useState<NoteComment | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<
    | { type: "action"; run: () => void }
    | { type: "note"; note: WorkspaceNote }
    | { type: "space"; spaceId: number }
    | null
  >(null);

  const creation = useRef<symbol | null>(null);
  const creationNavigation = useRef<string | null>(null);
  const [missing, setMissing] = useState(false);
  const selectedSpaceRef = useRef(selectedSpaceId);
  selectedSpaceRef.current = selectedSpaceId;
  useEffect(
    () => () => {
      creation.current = null;
    },
    [mailboxScope],
  );
  const syncedNoteIdRef = useRef<number | null>(null);

  // Preview markdown in strict (no-remote-image) mode unless this viewer
  // verifiably authored the note in this browser session: another member's
  // shared note must not be able to load attacker image URLs and leak the
  // viewer's IP / view time. Unknown authorship fails closed (strict).
  // (F-46846d0e49)
  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) ?? null,
    [notes, selectedNoteId],
  );

  const strictPreview = useMemo(() => {
    if (!selectedNote) return false;
    const space = spaces.find((s) => s.id === selectedNote.space_id);
    if (space?.visibility === "personal") return false;
    return (
      !selectedNote.author_email ||
      selectedNote.author_email.toLowerCase() !== mailboxScope
    );
  }, [spaces, selectedNote, mailboxScope]);

  const loadRevisions = useCallback(async (noteId: number) => {
    setLoadingRevisions(true);
    try {
      const data = await listNoteRevisions(noteId);
      setRevisions(data);
    } catch (err) {
      toastRef.current({
        variant: "destructive",
        title: formatApiErrorRef.current(err),
      });
    } finally {
      setLoadingRevisions(false);
    }
  }, []);

  const loadComments = useCallback(async (noteId: number) => {
    setLoadingComments(true);
    try {
      const data = await listNoteComments(noteId);
      setComments(data);
    } catch (err) {
      toastRef.current({
        variant: "destructive",
        title: formatApiErrorRef.current(err),
      });
    } finally {
      setLoadingComments(false);
    }
  }, []);

  const {
    conflict,
    pendingImage,
    resolveConflict,
    resolveImage,
    draftTitle,
    setDraftTitle,
    draftContent,
    setDraftContent,
    draftTaskIds,
    setDraftTaskIds,
    draftMessageRefs,
    setDraftMessageRefs,
    isDirty,
    savingNote,
    uploadingImage,
    textareaRef,
    syncDraftFromNote,
    handleSaveNote,
    handleUploadImage,
    handleRestoreRevision,
  } = useNoteEditor({
    selectedNote,
    notesQueryKey,
    mailboxScope,
    queryClient,
    t,
    toast,
    formatApiError,
    sidePanel,
    loadRevisions,
  });

  const targetSpace = searchParams.get("space");
  const targetNote = searchParams.get("note");
  const requestingNew = searchParams.get("new") === "1";
  useEffect(() => {
    if (loadingSpaces || spacesQuery.isError) return;
    if (targetSpace) {
      const space = spaces.find((item) => String(item.id) === targetSpace);
      if (!space) {
        setSelectedSpaceId(null);
        setMissing(true);
        setMobileDetailOpen(true);
        return;
      }
      setSelectedSpaceId(space.id);
      return;
    }
    setSelectedSpaceId((prev) =>
      spaces.some((space) => space.id === prev)
        ? prev
        : (spaces[0]?.id ?? null),
    );
  }, [spaces, loadingSpaces, spacesQuery.isError, targetSpace]);

  useEffect(() => {
    if (targetSpace && String(selectedSpaceId) !== targetSpace) return;
    if (
      !selectedSpaceId ||
      notesQuery.isLoading ||
      notesQuery.isError ||
      requestingNew
    )
      return;
    // Explicit history entries must resolve to this exact space and note.
    if (
      targetNote &&
      notesQuery.isFetching &&
      String(selectedNoteId) !== targetNote
    )
      return;
    const matched = targetNote
      ? notes.find(
          (n) => String(n.id) === targetNote && n.space_id === selectedSpaceId,
        )
      : (notes.find((n) => n.id === selectedNoteId) ?? notes[0]);
    const unavailable = !!targetNote && !matched;
    setMissing(unavailable);
    if (targetNote) setMobileDetailOpen(true);
    if (isDirty && selectedNoteId && !matched) return;
    setSelectedNoteId(matched?.id ?? null);
    if (syncedNoteIdRef.current !== (matched?.id ?? null)) {
      syncedNoteIdRef.current = matched?.id ?? null;
      syncDraftFromNote(matched ?? null);
    }
  }, [
    selectedSpaceId,
    targetSpace,
    targetNote,
    requestingNew,
    notes,
    notesQuery.isLoading,
    notesQuery.isError,
    notesQuery.isFetching,
    isDirty,
    selectedNoteId,
    syncDraftFromNote,
  ]);

  useLayoutEffect(() => {
    const point = taskReturn;
    if (
      !point ||
      location.state?.taskReturn !== point.key ||
      mailboxScope !== point.mailbox ||
      selectedNote?.id !== point.note ||
      notesQuery.isFetching ||
      notesQuery.isError ||
      spacesQuery.isError ||
      missing ||
      !mobileDetailOpen
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (taskReturn !== point) return;
      const link = pane.current?.querySelector<HTMLAnchorElement>(
        `a[href="/workspace/tasks?task=${point.task}"]`,
      );
      const editor = textareaRef.current;
      (link ?? editor)?.focus({ preventScroll: true });
      const list = pane.current?.querySelector<HTMLElement>(
        "[data-notes-scroll]",
      );
      if (list) list.scrollTop = point.list;
      if (editor && selectedNote.version === point.version) {
        editor.setSelectionRange(point.start, point.end);
        editor.scrollTop = point.scroll;
      }
      taskReturn = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [
    location.state,
    mailboxScope,
    selectedNote,
    notesQuery.isFetching,
    notesQuery.isError,
    spacesQuery.isError,
    missing,
    mobileDetailOpen,
    textareaRef,
  ]);

  const backToList = () => {
    setMissing(false);
    setMobileDetailOpen(false);
    remember(selectedSpaceId);
  };
  const applySelectNote = useCallback(
    (note: WorkspaceNote) => {
      remember(note.space_id, note.id);
      setMissing(false);
      syncedNoteIdRef.current = note.id;
      setSelectedNoteId(note.id);
      syncDraftFromNote(note);
      setMobileDetailOpen(true);
    },
    [syncDraftFromNote, remember],
  );

  const handleSelectNote = (note: WorkspaceNote) => {
    if (creation.current) return;
    if (note.id === selectedNoteId) {
      remember(note.space_id, note.id);
      setMobileDetailOpen(true);
      return;
    }
    if (isDirty) {
      setPendingSwitch({ type: "note", note });
      return;
    }
    applySelectNote(note);
  };

  const handleSelectNoteRef = useRef(handleSelectNote);
  handleSelectNoteRef.current = handleSelectNote;
  const onSelectNoteFromList = useCallback(
    (note: WorkspaceNote) => handleSelectNoteRef.current(note),
    [],
  );
  const untitledLabel = t("workspace.notes.untitled");

  const handleSelectSpace = (spaceId: number) => {
    if (creation.current) return;
    if (spaceId === selectedSpaceId) return;
    if (isDirty) {
      setPendingSwitch({ type: "space", spaceId });
      return;
    }
    remember(spaceId);
    setSelectedSpaceId(spaceId);
  };

  const handleConfirmDiscardSwitch = () => {
    const target = pendingSwitch;
    setPendingSwitch(null);
    if (!target) return;
    if (target.type === "action") {
      target.run();
    } else if (target.type === "note") {
      applySelectNote(target.note);
    } else {
      remember(target.spaceId);
      setSelectedSpaceId(target.spaceId);
    }
  };

  useEffect(() => {
    if (!selectedNoteId) {
      setRevisions([]);
      setComments([]);
      return;
    }
    if (sidePanel === "revisions") {
      void loadRevisions(selectedNoteId);
    } else if (sidePanel === "comments") {
      void loadComments(selectedNoteId);
    }
  }, [selectedNoteId, sidePanel, loadRevisions, loadComments]);

  const handleCreateSpace = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (e && isDirty) {
      setPendingSwitch({ type: "action", run: () => void handleCreateSpace() });
      return;
    }
    const name = newSpaceName.trim();
    if (!name) return;
    try {
      const created = await createNoteSpace({
        name,
        visibility: newSpaceVisibility,
        scope_id: newScopeId,
      });
      queryClient.setQueryData<NoteSpace[]>(spacesQueryKey, (prev = []) => [
        ...prev,
        created,
      ]);
      void queryClient.invalidateQueries({ queryKey: spacesQueryKey });
      remember(created.id);
      setSelectedSpaceId(created.id);
      setNewSpaceName("");
      setSpaceDialogOpen(false);
      toast({
        variant: "success",
        title: t("workspace.notes.toast.space_created"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  const handleRenameSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameSpaceTarget) return;
    const name = renameSpaceName.trim();
    if (!name) return;
    try {
      const updated = await updateNoteSpace(renameSpaceTarget.id, { name });
      queryClient.setQueryData<NoteSpace[]>(spacesQueryKey, (prev = []) =>
        prev.map((sp) => (sp.id === updated.id ? updated : sp)),
      );
      void queryClient.invalidateQueries({ queryKey: spacesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      setRenameSpaceTarget(null);
      setRenameSpaceName("");
      toast({
        variant: "success",
        title: t("workspace.notes.toast.space_renamed"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  const handleDeleteSpace = async () => {
    if (!deleteSpaceTarget) return;
    const targetId = deleteSpaceTarget.id;
    try {
      await deleteNoteSpace(targetId);
      const remaining = spaces.filter((sp) => sp.id !== targetId);
      queryClient.setQueryData<NoteSpace[]>(spacesQueryKey, remaining);
      void queryClient.invalidateQueries({ queryKey: spacesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      if (selectedSpaceId === targetId) {
        remember(remaining[0]?.id ?? null);
        setSelectedSpaceId(remaining[0]?.id ?? null);
      }
      setDeleteSpaceTarget(null);
      toast({
        variant: "success",
        title: t("workspace.notes.toast.space_deleted"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  const handleCreateNote = useCallback(
    async (confirmed = false) => {
      if (isDirty && !confirmed) {
        setPendingSwitch({
          type: "action",
          run: () => void handleCreateNote(true),
        });
        return;
      }
      if (!selectedSpaceId || creation.current || creatingNote) return;
      const token = Symbol();
      creation.current = token;
      setCreatingNote(true);
      try {
        const created = await createNote({
          space_id: selectedSpaceId,
          title: t("workspace.notes.untitled"),
          content_md: "",
        });
        queryClient.setQueryData<WorkspaceNote[]>(
          workspaceKeys.notesBySpace(mailboxScope, selectedSpaceId),
          (prev = []) => [created, ...prev],
        );
        void queryClient.invalidateQueries({
          queryKey: workspaceKeys.notesBySpace(mailboxScope, selectedSpaceId),
        });
        void queryClient.invalidateQueries({
          queryKey: workspaceKeys.recentNotes(mailboxScope),
        });
        if (
          creation.current !== token ||
          selectedSpaceRef.current !== selectedSpaceId
        )
          return;
        remember(selectedSpaceId, created.id);
        setMissing(false);
        syncedNoteIdRef.current = created.id;
        setSelectedNoteId(created.id);
        syncDraftFromNote(created);
        setMobileDetailOpen(true);
        toast({
          variant: "success",
          title: t("workspace.notes.toast.note_created"),
        });
      } catch (err) {
        if (creation.current === token) {
          toast({
            variant: "destructive",
            title: formatApiError(err),
            description: t("workspace.notes.create_unconfirmed"),
          });
          void queryClient.invalidateQueries({
            queryKey: workspaceKeys.notesBySpace(mailboxScope, selectedSpaceId),
          });
        }
      } finally {
        if (creation.current === token) {
          creation.current = null;
          setCreatingNote(false);
        }
      }
    },
    [
      isDirty,
      selectedSpaceId,
      creatingNote,
      remember,
      t,
      queryClient,
      mailboxScope,
      syncDraftFromNote,
      toast,
      formatApiError,
    ],
  );

  useEffect(() => {
    if (
      !requestingNew ||
      loadingSpaces ||
      creationNavigation.current === location.key
    )
      return;
    if (!selectedSpaceId && spaces.length && !spacesQuery.isError && !missing)
      return;
    creationNavigation.current = location.key;
    const authorized = consumeNotesNewIntent(location.state, mailboxScope);
    remember(selectedSpaceId, selectedNoteId ?? undefined);
    if (!authorized) return;
    if (
      !selectedSpaceId ||
      spacesQuery.isError ||
      !spaces.some((space) => space.id === selectedSpaceId)
    ) {
      toastRef.current({
        variant: "destructive",
        title: t("workspace.notes.unavailable"),
      });
      return;
    }
    void handleCreateNote();
  }, [
    requestingNew,
    missing,
    loadingSpaces,
    location,
    mailboxScope,
    spaces,
    spacesQuery.isError,
    selectedSpaceId,
    selectedNoteId,
    remember,
    handleCreateNote,
    t,
  ]);

  const { navigator } = useContext(UNSAFE_NavigationContext);
  useEffect(() => {
    if (!isDirty) return;
    // BrowserRouter exposes a history navigator, but no data-router blocker.
    const { push, replace, go } = navigator;
    const guard = (run: () => void) =>
      setPendingSwitch((prev) => prev ?? { type: "action", run });
    navigator.push = (...args) => {
      const [to, state] = args;
      if (
        (state as { newNoteIntent?: unknown } | null)?.newNoteIntent &&
        typeof to === "object" &&
        to.pathname === "/workspace/notes"
      ) {
        push.apply(navigator, args);
        return;
      }
      if (
        typeof to === "object" &&
        to.pathname === window.location.pathname &&
        (state as { workspaceMobileMenu?: string } | null)?.workspaceMobileMenu
      ) {
        push.apply(navigator, args);
        return;
      }
      guard(() => push.apply(navigator, args));
    };
    navigator.replace = (...args) => {
      if (replacingSelection.current) replace.apply(navigator, args);
      else guard(() => replace.apply(navigator, args));
    };
    const index = window.history.state?.idx;
    let replay = false,
      returning = false;
    const onPop = (event: PopStateEvent) => {
      if (replay) return;
      const next = event.state?.idx;
      if (typeof index !== "number" || typeof next !== "number") return;
      if (returning && next === index) {
        event.stopImmediatePropagation();
        returning = false;
        return;
      }
      if (next === index) return;
      event.stopImmediatePropagation();
      returning = true;
      window.history.go(index - next);
      guard(() => {
        replay = true;
        go.call(navigator, next - index);
      });
    };
    window.addEventListener("popstate", onPop, true);
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => {
      navigator.push = push;
      navigator.replace = replace;
      window.removeEventListener("popstate", onPop, true);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [isDirty, navigator]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (!selectedNote || creation.current) return;
        e.preventDefault();
        void handleSaveNote();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedNote, handleSaveNote]);

  const handleDeleteNote = async () => {
    const target = deleteNoteTarget;
    if (!target) return;
    try {
      await deleteNote(target.id);
      const remaining = notes.filter((n) => n.id !== target.id);
      queryClient.setQueryData<WorkspaceNote[]>(notesQueryKey, remaining);
      void queryClient.invalidateQueries({ queryKey: notesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      setDeleteNoteTarget(null);
      const next = remaining[0] ?? null;
      remember(selectedSpaceId, next?.id);
      syncedNoteIdRef.current = next?.id ?? null;
      setSelectedNoteId(next?.id ?? null);
      syncDraftFromNote(next);
      toast({
        variant: "success",
        title: t("workspace.notes.toast.note_deleted"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNote) return;
    const body = commentBody.trim();
    if (!body) return;
    try {
      const created = await createNoteComment(selectedNote.id, body);
      setComments((prev) => [...prev, created]);
      setCommentBody("");
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  const handleDeleteComment = async () => {
    const target = deleteCommentTarget;
    if (!selectedNote || !target) return;
    try {
      await deleteNoteComment(selectedNote.id, target.id);
      setComments((prev) => prev.filter((c) => c.id !== target.id));
      setDeleteCommentTarget(null);
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  return (
    <NotesAppDataProvider
      notesList={{
        spaces,
        notes,
        activeSpaceId: selectedSpaceId,
        isLoading: loadingNotes,
        selectNote: (id) => {
          const note = notes.find((item) => item.id === id);
          if (note) handleSelectNote(note);
        },
        refresh: () =>
          void queryClient.invalidateQueries({ queryKey: notesQueryKey }),
      }}
      noteEditor={{
        note: selectedNote,
        title: draftTitle,
        content: draftContent,
        isDirty,
        isSaving: savingNote,
        setTitle: setDraftTitle,
        setContent: setDraftContent,
        insertText: (snippet) =>
          setDraftContent((prev) => (prev ? `${prev}\n${snippet}` : snippet)),
        save: async () => {
          await handleSaveNote();
        },
      }}
    >
      <div
        ref={pane}
        onClickCapture={(event) => {
          if (
            !selectedNote ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey ||
            !(event.target instanceof Element)
          )
            return;
          const task = event.target
            .closest("a")
            ?.getAttribute("href")
            ?.match(/^\/workspace\/tasks\?task=(\d+)$/)?.[1];
          if (!task) return;
          const editor = textareaRef.current;
          taskReturn = {
            key: crypto.randomUUID(),
            mailbox: mailboxScope,
            note: selectedNote.id,
            version: selectedNote.version,
            task,
            list:
              pane.current?.querySelector<HTMLElement>("[data-notes-scroll]")
                ?.scrollTop ?? 0,
            scroll: editor?.scrollTop ?? 0,
            start: editor?.selectionStart ?? 0,
            end: editor?.selectionEnd ?? 0,
          };
          remember(selectedNote.space_id, selectedNote.id, taskReturn.key);
        }}
        data-testid="workspace-notes-page"
        className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--um-ground)] text-[var(--um-ink)]"
      >
        <header
          data-testid="notes-page-header"
          className={cn(
            "min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--um-border)] bg-[var(--um-ground)] px-4 py-3 md:flex md:px-6",
            mobileDetailOpen ? "hidden" : "flex",
          )}
        >
          <h1 className="truncate text-[18px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--um-ink-emphasis)]">
            {t("workspace.nav.notes")}
          </h1>
        </header>

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <NotesSidebar
            spaces={spaces}
            notes={notes}
            selectedSpaceId={selectedSpaceId}
            selectedNoteId={selectedNoteId}
            loadingSpaces={loadingSpaces}
            loadingNotes={loadingNotes}
            creatingNote={creatingNote}
            untitledLabel={untitledLabel}
            mobileDetailOpen={mobileDetailOpen}
            onSelectSpace={handleSelectSpace}
            onSelectNote={onSelectNoteFromList}
            onCreateNote={() => void handleCreateNote()}
            onNewSpace={() => setSpaceDialogOpen(true)}
            onRenameSpace={(space) => {
              setRenameSpaceTarget(space);
              setRenameSpaceName(space.name);
            }}
            onDeleteSpace={setDeleteSpaceTarget}
          />

          {/* Paper editor pane (detail on mobile) */}
          <div
            inert={creatingNote}
            aria-busy={creatingNote}
            className={cn(
              "min-w-0 flex-1 flex-col overflow-hidden bg-[var(--um-surface)] md:flex",
              mobileDetailOpen ? "flex" : "hidden",
            )}
          >
            {missing || spacesQuery.isError || notesQuery.isError ? (
              <div role="alert" className="p-4">
                <p>
                  {missing
                    ? t("workspace.notes.unavailable")
                    : formatApiError(spacesQuery.error || notesQuery.error)}
                </p>
                {missing ? (
                  <Button onClick={backToList}>
                    {t("workspace.notes.back_to_list")}
                  </Button>
                ) : (
                  <Button
                    onClick={() =>
                      void (
                        spacesQuery.isError ? spacesQuery : notesQuery
                      ).refetch()
                    }
                  >
                    {t("action.retry")}
                  </Button>
                )}
              </div>
            ) : !selectedNote ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setMobileDetailOpen(false)}
                  className={cn(BTN_SECONDARY, "md:hidden")}
                >
                  <ChevronLeft className="h-4 w-4" />
                  {t("workspace.notes.spaces_title")}
                </Button>
                <div className="flex max-w-sm flex-col items-center">
                  <FileText
                    className="mb-3 h-5 w-5 text-[var(--um-ink-muted)]"
                    strokeWidth={1.5}
                  />
                  <h3 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)]">
                    {t("workspace.notes.empty_selection_title")}
                  </h3>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
                    {t("workspace.notes.empty_selection_desc")}
                  </p>
                  {selectedSpaceId ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={creatingNote}
                      onClick={() => void handleCreateNote()}
                      className={cn(BTN_PRIMARY_LG, "mt-5")}
                    >
                      <Plus className="h-4 w-4" />
                      {t("workspace.notes.action.new_note")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                {conflict && (
                  <aside
                    role="alert"
                    className="max-h-48 overflow-auto p-3 text-sm"
                  >
                    <p>
                      {t("workspace.notes.toast.save_conflict")} ·{" "}
                      {conflict.title} (v{conflict.version})
                    </p>
                    <pre className="whitespace-pre-wrap break-words">
                      {conflict.content_md}
                    </pre>
                    <p>
                      {conflict.linked_task_ids
                        ?.map((id) => "#" + id)
                        .join(", ")}{" "}
                      {conflict.linked_message_refs
                        ?.map((ref) => ref.subject)
                        .join(", ")}
                    </p>
                    <Button
                      disabled={savingNote}
                      onClick={() => resolveConflict(false)}
                    >
                      {t("workspace.notes.use_remote")}
                    </Button>
                    <Button
                      disabled={savingNote}
                      onClick={() => resolveConflict(true)}
                    >
                      {t("workspace.notes.keep_edits")}
                    </Button>
                  </aside>
                )}
                {pendingImage && (
                  <aside role="status" className="flex flex-wrap gap-2 p-2">
                    <Button
                      disabled={!textareaRef.current}
                      onClick={() => resolveImage(false)}
                    >
                      {t("workspace.notes.insert_here")}
                    </Button>
                    <Button onClick={() => resolveImage(true)}>
                      {t("workspace.notes.append_image")}
                    </Button>
                  </aside>
                )}
                <NotesToolbar
                  editorMode={editorMode}
                  sidePanel={sidePanel}
                  noteId={selectedNote.id}
                  version={selectedNote.version}
                  isDirty={isDirty}
                  saving={savingNote}
                  uploading={uploadingImage}
                  onEditorMode={setEditorMode}
                  onToggleRevisions={() =>
                    setSidePanel((prev) =>
                      prev === "revisions" ? "none" : "revisions",
                    )
                  }
                  onToggleComments={() =>
                    setSidePanel((prev) =>
                      prev === "comments" ? "none" : "comments",
                    )
                  }
                  onBack={backToList}
                  onUploadImage={(event) => void handleUploadImage(event)}
                  onSave={() => void handleSaveNote()}
                  onDelete={() => setDeleteNoteTarget(selectedNote)}
                />
                <NoteEditor
                  editorMode={editorMode}
                  draftTitle={draftTitle}
                  draftContent={draftContent}
                  selectedNoteId={selectedNote.id}
                  spaceId={selectedNote.space_id}
                  strictPreview={strictPreview}
                  textareaRef={textareaRef}
                  onTitleChange={setDraftTitle}
                  onContentChange={setDraftContent}
                  linksSlot={
                    <NoteLinks
                      mailboxScope={mailboxScope}
                      draftTaskIds={draftTaskIds}
                      draftMessageRefs={draftMessageRefs}
                      setDraftTaskIds={setDraftTaskIds}
                      setDraftMessageRefs={setDraftMessageRefs}
                      embedded
                    />
                  }
                />
              </>
            )}
          </div>

          {selectedNote && sidePanel !== "none" && (
            <NotesSidePanel
              sidePanel={sidePanel}
              revisions={revisions}
              loadingRevisions={loadingRevisions}
              comments={comments}
              loadingComments={loadingComments}
              commentBody={commentBody}
              onCommentBody={setCommentBody}
              onClose={() => setSidePanel("none")}
              onRestore={(revisionId) => void handleRestoreRevision(revisionId)}
              onAddComment={(event) => void handleAddComment(event)}
              onDeleteComment={setDeleteCommentTarget}
            />
          )}
        </div>

        {/* Create Note Space Dialog */}
        <Dialog open={spaceDialogOpen} onOpenChange={setSpaceDialogOpen}>
          <DialogContent
            data-testid="note-space-dialog"
            className={DIALOG_CONTENT}
          >
            <DialogHeader>
              <DialogTitle className={DIALOG_TITLE}>
                {t("workspace.notes.space_dialog.title")}
              </DialogTitle>
              <DialogDescription className={DIALOG_DESC}>
                {t("workspace.notes.space_dialog.desc")}
              </DialogDescription>
            </DialogHeader>

            <form
              onSubmit={(e) => void handleCreateSpace(e)}
              className="space-y-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="note-space-name" className={LABEL}>
                  {t("workspace.notes.space_dialog.name")}
                </Label>
                <Input
                  id="note-space-name"
                  data-testid="note-space-name-input"
                  value={newSpaceName}
                  onChange={(e) => setNewSpaceName(e.target.value)}
                  placeholder={t(
                    "workspace.notes.space_dialog.name_placeholder",
                  )}
                  autoFocus
                  className={FIELD}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={LABEL}>
                  {t("workspace.notes.space_dialog.visibility")}
                </Label>
                <Select
                  value={newSpaceVisibility}
                  onValueChange={(v) => {
                    setNewSpaceVisibility(v as NoteSpaceVisibility);
                    setNewScopeId(undefined);
                  }}
                >
                  <SelectTrigger
                    data-testid="note-space-visibility-select"
                    className={cn(FIELD, "flex items-center justify-between")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={SELECT_CONTENT}>
                    <SelectItem value="personal">
                      {t("workspace.notes.visibility.personal")}
                    </SelectItem>
                    <SelectItem value="department">
                      {t("workspace.notes.visibility.department")}
                    </SelectItem>
                    <SelectItem value="group">
                      {t("workspace.notes.visibility.group")}
                    </SelectItem>
                    <SelectItem value="team">
                      {t("workspace.notes.visibility.team")}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <ScopeField
                  kind={newSpaceVisibility}
                  options={scopes.data?.scopes}
                  value={newScopeId}
                  onChange={setNewScopeId}
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSpaceDialogOpen(false)}
                  className={BTN_SECONDARY_LG}
                >
                  {t("action.cancel")}
                </Button>
                <Button
                  type="submit"
                  data-testid="note-space-submit"
                  className={BTN_PRIMARY_LG}
                >
                  {t("workspace.notes.action.create_space")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Rename Note Space Dialog */}
        <Dialog
          open={renameSpaceTarget !== null}
          onOpenChange={(open) => {
            if (!open) setRenameSpaceTarget(null);
          }}
        >
          <DialogContent
            data-testid="note-space-rename-dialog"
            className={DIALOG_CONTENT}
          >
            <DialogHeader>
              <DialogTitle className={DIALOG_TITLE}>
                {t("workspace.notes.space_rename_dialog.title")}
              </DialogTitle>
              <DialogDescription className={DIALOG_DESC}>
                {t("workspace.notes.space_rename_dialog.desc")}
              </DialogDescription>
            </DialogHeader>

            <form
              onSubmit={(e) => void handleRenameSpace(e)}
              className="space-y-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="note-space-rename-input" className={LABEL}>
                  {t("workspace.notes.space_dialog.name")}
                </Label>
                <Input
                  id="note-space-rename-input"
                  data-testid="note-space-rename-input"
                  value={renameSpaceName}
                  onChange={(e) => setRenameSpaceName(e.target.value)}
                  placeholder={t(
                    "workspace.notes.space_dialog.name_placeholder",
                  )}
                  autoFocus
                  className={FIELD}
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRenameSpaceTarget(null)}
                  className={BTN_SECONDARY_LG}
                >
                  {t("action.cancel")}
                </Button>
                <Button
                  type="submit"
                  data-testid="note-space-rename-submit"
                  className={BTN_PRIMARY_LG}
                >
                  {t("action.save")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Delete Note Space Confirm */}
        <ConfirmDialog
          open={deleteSpaceTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteSpaceTarget(null);
          }}
          title={t("workspace.notes.space_delete_dialog.title")}
          description={t("workspace.notes.space_delete_dialog.desc", {
            name: deleteSpaceTarget?.name ?? "",
          })}
          confirmLabel={t("action.delete")}
          destructive
          onConfirm={() => void handleDeleteSpace()}
        />

        {/* Delete Note Confirm */}
        <ConfirmDialog
          open={deleteNoteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteNoteTarget(null);
          }}
          title={t("action.delete")}
          description={deleteNoteTarget?.title || t("workspace.notes.untitled")}
          confirmLabel={t("action.delete")}
          destructive
          onConfirm={() => void handleDeleteNote()}
        />

        {/* Delete Comment Confirm */}
        <ConfirmDialog
          open={deleteCommentTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteCommentTarget(null);
          }}
          title={t("action.delete")}
          description={deleteCommentTarget?.body ?? ""}
          confirmLabel={t("action.delete")}
          destructive
          onConfirm={() => void handleDeleteComment()}
        />

        <Dialog
          open={pendingSwitch !== null}
          onOpenChange={(open) => {
            if (!open) setPendingSwitch(null);
          }}
        >
          <DialogContent>
            <DialogTitle>
              {t(
                "page.webmail.close_window_warning",
                "You have unsaved changes.",
              )}
            </DialogTitle>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={savingNote}
                onClick={() => setPendingSwitch(null)}
              >
                {t("action.cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={savingNote}
                onClick={handleConfirmDiscardSwitch}
              >
                {t("workspace.notes.discard")}
              </Button>
              <Button
                disabled={savingNote || !!conflict}
                onClick={async () => {
                  if (await handleSaveNote()) handleConfirmDiscardSwitch();
                  else setPendingSwitch(null);
                }}
              >
                {t("action.save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </NotesAppDataProvider>
  );
}

export function NotesPage() {
  const Template = NotesPageDefault;
  return <Template />;
}

export default NotesPage;
