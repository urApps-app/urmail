import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { useTranslation } from "react-i18next";
import type { ToastOptions } from "@/components/ui/toast";
import { ApiRequestError } from "@/lib/api/client";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  getNote,
  restoreNoteRevision,
  updateNote,
  uploadNoteAttachment,
} from "./api";
import type { SidePanel } from "./notes-chrome";
import type { LinkedMessageRef, WorkspaceNote } from "./types";

type NoteTFn = ReturnType<typeof useTranslation>["t"];
type NoteToast = (input: ToastOptions | string) => void;

export interface UseNoteEditorInput {
  selectedNote: WorkspaceNote | null;
  notesQueryKey: QueryKey;
  mailboxScope: string;
  queryClient: QueryClient;
  t: NoteTFn;
  toast: NoteToast;
  formatApiError: (err: unknown) => string;
  sidePanel: SidePanel;
  loadRevisions: (noteId: number) => void | Promise<void>;
}

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function useNoteEditor({
  selectedNote,
  notesQueryKey,
  mailboxScope,
  queryClient,
  t,
  toast,
  formatApiError,
  sidePanel,
  loadRevisions,
}: UseNoteEditorInput) {
  const [savingNote, setSavingNote] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftTaskIds, setDraftTaskIds] = useState<number[]>([]);
  const [draftMessageRefs, setDraftMessageRefs] = useState<LinkedMessageRef[]>(
    [],
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef({
    title: "",
    content: "",
    taskIds: [] as number[],
    refs: [] as LinkedMessageRef[],
  });
  draftRef.current = {
    title: draftTitle,
    content: draftContent,
    taskIds: draftTaskIds,
    refs: draftMessageRefs,
  };
  const baseRef = useRef<WorkspaceNote | null>(null);
  const [conflict, setConflict] = useState<WorkspaceNote | null>(null);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const epoch = useRef(0);
  const savingRef = useRef(false);
  const restoring = useRef(false);
  const selectedNoteRef = useRef(selectedNote);
  selectedNoteRef.current = selectedNote;
  const base = baseRef.current;
  const isDirty =
    !!base &&
    (draftTitle !== base.title ||
      draftContent !== base.content_md ||
      !equal(draftTaskIds, base.linked_task_ids ?? []) ||
      !equal(draftMessageRefs, base.linked_message_refs ?? []));

  const replaceCachedNote = useCallback(
    (updated: WorkspaceNote) => {
      queryClient.setQueryData<WorkspaceNote[]>(notesQueryKey, (prev = []) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    },
    [notesQueryKey, queryClient],
  );

  const syncDraftFromNote = useCallback((note: WorkspaceNote | null) => {
    epoch.current++;
    baseRef.current = note;
    setConflict(null);
    setPendingImage(null);
    if (!note) {
      setDraftTitle("");
      setDraftContent("");
      setDraftTaskIds([]);
      setDraftMessageRefs([]);
      return;
    }
    setDraftTitle(note.title);
    setDraftContent(note.content_md);
    setDraftTaskIds(note.linked_task_ids ?? []);
    setDraftMessageRefs(note.linked_message_refs ?? []);
  }, []);

  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  const saveImplRef = useRef<(confirmed?: WorkspaceNote) => Promise<boolean>>(
    async () => false,
  );
  saveImplRef.current = async (confirmed) => {
    const id = selectedNoteRef.current?.id;
    if (
      !id ||
      savingRef.current ||
      restoring.current ||
      (conflict && !confirmed)
    )
      return false;
    const generation = epoch.current;
    const current = () =>
      epoch.current === generation && selectedNoteRef.current?.id === id;
    savingRef.current = true;
    setSavingNote(true);
    try {
      while (current()) {
        const original = baseRef.current;
        if (!original || original.id !== id) return false;
        const snapshot = draftRef.current;
        const updated = await updateNote(id, {
          expected_version: confirmed?.version ?? original.version,
          ...(snapshot.title !== original.title
            ? { title: snapshot.title.trim() || t("workspace.notes.untitled") }
            : {}),
          ...(snapshot.content !== original.content_md
            ? { content_md: snapshot.content }
            : {}),
          ...(!equal(snapshot.taskIds, original.linked_task_ids ?? [])
            ? { linked_task_ids: snapshot.taskIds }
            : {}),
          ...(!equal(snapshot.refs, original.linked_message_refs ?? [])
            ? { linked_message_refs: snapshot.refs }
            : {}),
        });
        replaceCachedNote(updated);
        void queryClient.invalidateQueries({
          queryKey: workspaceKeys.recentNotes(mailboxScope),
        });
        if (!current()) return false;
        if (sidePanel === "revisions") void loadRevisions(id);
        if (equal(snapshot, draftRef.current)) {
          baseRef.current = updated;
          setConflict(null);
          setDraftTitle(updated.title);
          setDraftContent(updated.content_md);
          setDraftTaskIds(updated.linked_task_ids ?? []);
          setDraftMessageRefs(updated.linked_message_refs ?? []);
          void queryClient.invalidateQueries({ queryKey: notesQueryKey });
          toast({
            variant: "success",
            title: t("workspace.notes.toast.note_saved"),
          });
          return true;
        }
        // Only edits made after this snapshot may be part of the next PATCH.
        baseRef.current = {
          ...updated,
          title: snapshot.title,
          content_md: snapshot.content,
          linked_task_ids: snapshot.taskIds,
          linked_message_refs: snapshot.refs,
        };
        confirmed = undefined;
      }
    } catch (err) {
      if (!current()) return false;
      if (err instanceof ApiRequestError && err.status === 409) {
        toast({
          variant: "destructive",
          title: t("workspace.notes.toast.save_conflict"),
        });
        try {
          const fresh = await getNote(id);
          if (current() && fresh.id === id) setConflict(fresh);
        } catch (loadErr) {
          toast({ variant: "destructive", title: formatApiError(loadErr) });
        }
      } else toast({ variant: "destructive", title: formatApiError(err) });
    } finally {
      savingRef.current = false;
      setSavingNote(false);
    }
    return false;
  };
  const handleSaveNote = useCallback(() => saveImplRef.current(), []);
  const insertImage = (markdown: string, start?: number, end?: number) => {
    setDraftContent((text) =>
      start === undefined
        ? text
          ? text + "\n" + markdown
          : markdown
        : text.slice(0, start) + markdown + text.slice(end ?? start),
    );
    setPendingImage(null);
    toast({
      variant: "success",
      title: t("workspace.notes.toast.image_uploaded"),
    });
  };
  const handleUploadImage = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedNote || uploadingImage || pendingImage) return;
    const generation = epoch.current;
    const start = textareaRef.current?.selectionStart,
      end = textareaRef.current?.selectionEnd;
    const text = draftRef.current.content;
    setUploadingImage(true);
    try {
      const { markdown } = await uploadNoteAttachment(selectedNote.id, file);
      if (
        epoch.current !== generation ||
        selectedNoteRef.current?.id !== selectedNote.id
      )
        return;
      if (
        text !== draftRef.current.content ||
        start !== textareaRef.current?.selectionStart ||
        end !== textareaRef.current?.selectionEnd
      ) {
        setPendingImage(markdown);
        return;
      }
      insertImage(markdown, start, end);
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    } finally {
      setUploadingImage(false);
    }
  };
  const handleRestoreRevision = async (revisionId: number) => {
    if (!selectedNote || restoring.current || savingRef.current) return;
    const generation = epoch.current;
    const snapshot = draftRef.current;
    restoring.current = true;
    try {
      const restored = await restoreNoteRevision(selectedNote.id, revisionId);
      replaceCachedNote(restored);
      void queryClient.invalidateQueries({ queryKey: notesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      if (
        epoch.current !== generation ||
        selectedNoteRef.current?.id !== restored.id
      )
        return;
      if (!equal(snapshot, draftRef.current)) {
        setConflict(restored);
        return;
      }
      syncDraftFromNote(restored);
      void loadRevisions(restored.id);
      toast({
        variant: "success",
        title: t("workspace.notes.toast.revision_restored"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    } finally {
      restoring.current = false;
    }
  };

  return {
    conflict,
    pendingImage,
    resolveConflict: (keepLocal: boolean) => {
      if (!conflict) return;
      if (keepLocal) void saveImplRef.current(conflict);
      else {
        replaceCachedNote(conflict);
        syncDraftFromNote(conflict);
      }
    },
    resolveImage: (append: boolean) => {
      if (pendingImage)
        insertImage(
          pendingImage,
          append ? undefined : textareaRef.current?.selectionStart,
        );
    },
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
  };
}
