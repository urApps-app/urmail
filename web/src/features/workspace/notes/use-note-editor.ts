import {
  useCallback,
  useMemo,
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

/**
 * Draft, dirty check, save, image insert, and revision restore.
 * Moved verbatim from the page so in-flight saves still close over the
 * note and draft snapshot from the render that started them.
 */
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
  const baseVersionRef = useRef(0);
  const savingRef = useRef(false);
  const continueSaveRef = useRef(false);
  const selectedNoteRef = useRef(selectedNote);
  selectedNoteRef.current = selectedNote;
  const saveImplRef = useRef<() => Promise<void>>(async () => {});

  const isDirty = useMemo(() => {
    if (!selectedNote) return false;
    return (
      draftTitle !== selectedNote.title ||
      draftContent !== selectedNote.content_md ||
      JSON.stringify(draftTaskIds) !==
        JSON.stringify(selectedNote.linked_task_ids ?? []) ||
      JSON.stringify(draftMessageRefs) !==
        JSON.stringify(selectedNote.linked_message_refs ?? [])
    );
  }, [selectedNote, draftTitle, draftContent, draftTaskIds, draftMessageRefs]);

  const replaceCachedNote = useCallback(
    (updated: WorkspaceNote) => {
      queryClient.setQueryData<WorkspaceNote[]>(notesQueryKey, (prev = []) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    },
    [notesQueryKey, queryClient],
  );

  const syncDraftFromNote = useCallback((note: WorkspaceNote | null) => {
    baseVersionRef.current = note?.version ?? 0;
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

  saveImplRef.current = async () => {
    const note = selectedNoteRef.current;
    if (!note) return;
    if (savingRef.current) {
      continueSaveRef.current = true;
      return;
    }
    const snapshot = {
      ...draftRef.current,
      version: baseVersionRef.current,
      noteId: note.id,
    };
    savingRef.current = true;
    setSavingNote(true);
    try {
      const updated = await updateNote(snapshot.noteId, {
        title: snapshot.title.trim() || t("workspace.notes.untitled"),
        content_md: snapshot.content,
        linked_task_ids: snapshot.taskIds,
        linked_message_refs: snapshot.refs,
        expected_version: snapshot.version,
      });
      replaceCachedNote(updated);
      void queryClient.invalidateQueries({ queryKey: notesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      const current = draftRef.current;
      const sameDraft =
        selectedNoteRef.current?.id === updated.id &&
        current.title === snapshot.title &&
        current.content === snapshot.content &&
        JSON.stringify(current.taskIds) === JSON.stringify(snapshot.taskIds) &&
        JSON.stringify(current.refs) === JSON.stringify(snapshot.refs);
      if (sameDraft) {
        syncDraftFromNote(updated);
        toast({
          variant: "success",
          title: t("workspace.notes.toast.note_saved"),
        });
      } else if (selectedNoteRef.current?.id === updated.id) {
        baseVersionRef.current = updated.version;
        continueSaveRef.current = true;
      }
      if (sidePanel === "revisions") {
        void loadRevisions(updated.id);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        toast({
          variant: "destructive",
          title: t("workspace.notes.toast.save_conflict"),
        });
        try {
          const fresh = await getNote(snapshot.noteId);
          if (selectedNoteRef.current?.id === fresh.id) {
            baseVersionRef.current = fresh.version;
            replaceCachedNote(fresh);
          }
        } catch {
          // Keep the local draft. The next save retries the same version.
        }
      } else {
        toast({ variant: "destructive", title: formatApiError(err) });
      }
    } finally {
      savingRef.current = false;
      setSavingNote(false);
      if (continueSaveRef.current) {
        continueSaveRef.current = false;
        void saveImplRef.current();
      }
    }
  };

  const handleSaveNote = useCallback(() => saveImplRef.current(), []);

  const handleUploadImage = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedNote) return;
    setUploadingImage(true);
    try {
      const { markdown } = await uploadNoteAttachment(selectedNote.id, file);
      const el = textareaRef.current;
      if (el && typeof el.selectionStart === "number") {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const nextContent = `${draftContent.slice(0, start)}${markdown}${draftContent.slice(end)}`;
        setDraftContent(nextContent);
      } else {
        setDraftContent((prev) => (prev ? `${prev}\n${markdown}` : markdown));
      }
      toast({
        variant: "success",
        title: t("workspace.notes.toast.image_uploaded"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleRestoreRevision = async (revisionId: number) => {
    if (!selectedNote) return;
    try {
      const restored = await restoreNoteRevision(selectedNote.id, revisionId);
      queryClient.setQueryData<WorkspaceNote[]>(notesQueryKey, (prev = []) =>
        prev.map((item) => (item.id === restored.id ? restored : item)),
      );
      void queryClient.invalidateQueries({ queryKey: notesQueryKey });
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.recentNotes(mailboxScope),
      });
      syncDraftFromNote(restored);
      void loadRevisions(selectedNote.id);
      toast({
        variant: "success",
        title: t("workspace.notes.toast.revision_restored"),
      });
    } catch (err) {
      toast({ variant: "destructive", title: formatApiError(err) });
    }
  };

  return {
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
