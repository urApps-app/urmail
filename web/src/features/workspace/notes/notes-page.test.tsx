import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewNoteLink } from "./new-note-link";
import { markNotesNewIntent } from "./notes-new-intent";
import { MemoryRouter, type MemoryRouterProps } from "react-router-dom";
import * as mailboxApi from "@/features/mailbox/mailbox-api";
import {
  clearMailboxSession,
  setMailboxSession,
} from "@/features/mailbox/mailbox-api";
import { NotesPage } from "./notes-page";
import type {
  NoteComment,
  NoteRevision,
  NoteSpace,
  WorkspaceNote,
} from "./types";

const toastMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", exists: () => true },
  }),
}));

vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({
    toast: toastMock,
    toasts: [],
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "Error",
}));

vi.mock("@/features/mailbox/mailbox-api", async (importOriginal) => {
  const actual = await importOriginal<typeof mailboxApi>();
  return {
    ...actual,
    getMailboxToken: () => "mb-tok-1",
    mailboxRequest: vi.fn(),
  };
});

const SAMPLE_SPACES: NoteSpace[] = [
  {
    id: 1,
    name: "My Notes",
    visibility: "personal",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  },
  {
    id: 2,
    name: "Engineering",
    visibility: "team",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  },
];

const SAMPLE_NOTES: WorkspaceNote[] = [
  {
    id: 10,
    space_id: 1,
    title: "Release Checklist",
    content_md: "# Launch Plan\n\n- Verify **migrations**",
    version: 2,
    linked_task_ids: [42],
    linked_message_refs: [
      { subject: "Release Signoff", folder: "INBOX", uid: 7 },
    ],
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  },
];

function renderNotes(
  initialEntries: MemoryRouterProps["initialEntries"] = ["/workspace/notes"],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <NotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NotesPage", () => {
  it("renders spaces, notes, live markdown preview, and linked task/email chips", async () => {
    vi.mocked(mailboxApi.mailboxRequest)
      .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
      .mockResolvedValueOnce({ notes: SAMPLE_NOTES });

    renderNotes();

    await waitFor(() => {
      expect(screen.getByTestId("note-space-item-1")).toBeTruthy();
      expect(screen.getByTestId("note-item-10")).toBeTruthy();
    });

    expect(screen.getByTestId("note-space-item-2").textContent).toContain(
      "Engineering",
    );
    expect(
      (screen.getByTestId("note-title-input") as HTMLInputElement).value,
    ).toBe("Release Checklist");

    // Split preview renders markdown heading and bold text
    const preview = screen.getByTestId("note-preview-pane");
    expect(preview.textContent).toContain("Launch Plan");
    expect(preview.textContent).toContain("Verify migrations");

    // Unified full-width document header contains both title and links bar above split body
    const editorHeader = screen.getByTestId("note-editor-header");
    expect(editorHeader.contains(screen.getByTestId("note-title-input"))).toBe(
      true,
    );
    expect(editorHeader.contains(screen.getByTestId("note-links-bar"))).toBe(
      true,
    );
    expect(editorHeader.contains(preview)).toBe(false);

    // Linked task and linked email chips
    const taskChip = screen.getByTestId("note-linked-task-42");
    expect(taskChip.textContent).toContain("#42");
    expect(taskChip.querySelector("a")?.getAttribute("href")).toBe(
      "/workspace/tasks?task=42",
    );
    const emailChip = screen.getByTestId("note-linked-email-0");
    expect(emailChip.textContent).toContain("Release Signoff");
    expect(emailChip.querySelector("a")?.getAttribute("href")).toBe(
      "/workspace/popout/read?folder=INBOX&uid=7",
    );
  });

  it("creates a space, creates a note, uploads an image attachment, and saves", async () => {
    const newSpace: NoteSpace = {
      id: 3,
      name: "Security Ops",
      visibility: "department",
      created_at: "2026-12-07T10:00:00Z",
      updated_at: "2026-12-07T10:00:00Z",
    };

    const newNote: WorkspaceNote = {
      id: 20,
      space_id: 3,
      title: "workspace.notes.untitled",
      content_md: "",
      version: 1,
      linked_task_ids: [],
      linked_message_refs: [],
      created_at: "2026-12-07T10:00:00Z",
      updated_at: "2026-12-07T10:00:00Z",
    };

    const savedNote: WorkspaceNote = {
      ...newNote,
      title: "Incident Runbook",
      content_md:
        "![diagram.png](/api/v1/mailbox/workspace/notes/20/attachments/99)",
      version: 2,
    };

    let spacesList = [...SAMPLE_SPACES];
    let notesBySpace: Record<number, WorkspaceNote[]> = { 1: SAMPLE_NOTES };

    vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
      async (path, opts) => {
        if (path === "/api/v1/mailbox/workspace/note-spaces") {
          if (opts?.method === "POST") {
            spacesList = [...spacesList, newSpace];
            notesBySpace = { ...notesBySpace, 3: [] };
            return { space: newSpace };
          }
          return { spaces: spacesList };
        }
        if (path.startsWith("/api/v1/mailbox/workspace/notes?space_id=")) {
          const sid = Number(
            new URLSearchParams(path.split("?")[1]).get("space_id"),
          );
          return { notes: notesBySpace[sid] ?? [] };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes" &&
          opts?.method === "POST"
        ) {
          notesBySpace = { ...notesBySpace, 3: [newNote] };
          return { note: newNote };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes/20" &&
          opts?.method === "PATCH"
        ) {
          notesBySpace = { ...notesBySpace, 3: [savedNote] };
          return { note: savedNote };
        }
        return {};
      },
    );

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        attachment: {
          id: 99,
          note_id: 20,
          filename: "diagram.png",
          mime_type: "image/png",
          size_bytes: 128,
        },
        url: "/api/v1/mailbox/workspace/notes/20/attachments/99",
        markdown:
          "![diagram.png](/api/v1/mailbox/workspace/notes/20/attachments/99)",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    renderNotes();

    await waitFor(() => {
      expect(screen.getByTestId("notes-new-space-btn")).toBeTruthy();
    });

    // Create space
    fireEvent.click(screen.getByTestId("notes-new-space-btn"));
    fireEvent.change(screen.getByTestId("note-space-name-input"), {
      target: { value: "Security Ops" },
    });
    fireEvent.click(screen.getByTestId("note-space-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("note-space-item-3")).toBeTruthy();
    });

    // Create note
    fireEvent.click(screen.getByTestId("notes-new-note-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("note-item-20")).toBeTruthy();
    });

    // Upload image attachment
    const file = new File(["png"], "diagram.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("note-image-input"), {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(
        (screen.getByTestId("note-markdown-editor") as HTMLTextAreaElement)
          .value,
      ).toContain(
        "![diagram.png](/api/v1/mailbox/workspace/notes/20/attachments/99)",
      );
    });

    // Update title and save
    fireEvent.change(screen.getByTestId("note-title-input"), {
      target: { value: "Incident Runbook" },
    });
    fireEvent.click(screen.getByTestId("note-save-btn"));

    await waitFor(() => {
      expect(mailboxApi.mailboxRequest).toHaveBeenCalledWith(
        "/api/v1/mailbox/workspace/notes/20",
        expect.objectContaining({
          method: "PATCH",
          body: expect.objectContaining({
            title: "Incident Runbook",
          }),
        }),
      );
    });
  });

  it("opens revisions and comments panels, restores a revision, and manages comments", async () => {
    const revisions: NoteRevision[] = [
      {
        id: 50,
        note_id: 10,
        version: 1,
        title: "Old Checklist",
        content_md: "# Initial Draft",
        editor_email: "alice@acme.test",
        created_at: "2026-12-01T09:00:00Z",
      },
    ];

    const restoredNote: WorkspaceNote = {
      ...SAMPLE_NOTES[0],
      title: "Old Checklist",
      content_md: "# Initial Draft",
      version: 3,
    };

    const comments: NoteComment[] = [
      {
        id: 70,
        note_id: 10,
        author_email: "bob@acme.test",
        body: "Looks good!",
        created_at: "2026-12-01T11:00:00Z",
        updated_at: "2026-12-01T11:00:00Z",
      },
    ];

    const addedComment: NoteComment = {
      id: 71,
      note_id: 10,
      author_email: "alice@acme.test",
      body: "Updated section 2",
      created_at: "2026-12-01T12:00:00Z",
      updated_at: "2026-12-01T12:00:00Z",
    };

    let currentNotes = [...SAMPLE_NOTES];
    vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
      async (path, opts) => {
        if (path === "/api/v1/mailbox/workspace/note-spaces") {
          return { spaces: SAMPLE_SPACES };
        }
        if (path.startsWith("/api/v1/mailbox/workspace/notes?space_id=")) {
          return { notes: currentNotes };
        }
        if (path === "/api/v1/mailbox/workspace/notes/10/revisions") {
          return { revisions };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes/10/revisions/50/restore" &&
          opts?.method === "POST"
        ) {
          currentNotes = [restoredNote];
          return { note: restoredNote };
        }
        if (path === "/api/v1/mailbox/workspace/notes/10/comments") {
          if (opts?.method === "POST") return { comment: addedComment };
          return { comments };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes/10/comments/70" &&
          opts?.method === "DELETE"
        ) {
          return undefined;
        }
        return {};
      },
    );

    renderNotes();

    await waitFor(() => {
      expect(screen.getByTestId("note-revisions-btn")).toBeTruthy();
    });

    // Open revisions panel and restore
    fireEvent.click(screen.getByTestId("note-revisions-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("note-revision-50")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("note-restore-revision-50"));
    await waitFor(() => {
      expect(
        (screen.getByTestId("note-title-input") as HTMLInputElement).value,
      ).toBe("Old Checklist");
    });

    // Open comments panel, add comment, delete comment
    fireEvent.click(screen.getByTestId("note-comments-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("note-comment-70")).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId("note-comment-input"), {
      target: { value: "Updated section 2" },
    });
    fireEvent.click(screen.getByTestId("note-comment-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("note-comment-71")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("note-comment-delete-70"));
    const confirmDialog = await screen.findByRole("dialog");
    expect(confirmDialog.textContent).toContain("Looks good!");
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: "action.delete" }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("note-comment-70")).toBeNull();
    });
  });

  it("shows header, unsaved dot, Cmd/Ctrl+S save, and link-email Enter/Escape/Cancel", async () => {
    const savedNote: WorkspaceNote = {
      ...SAMPLE_NOTES[0],
      title: "Updated Checklist",
      version: 3,
    };

    vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
      async (path, opts) => {
        if (path === "/api/v1/mailbox/workspace/note-spaces") {
          return { spaces: SAMPLE_SPACES };
        }
        if (path.startsWith("/api/v1/mailbox/workspace/notes?space_id=")) {
          return { notes: SAMPLE_NOTES };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes/10" &&
          opts?.method === "PATCH"
        ) {
          return { note: savedNote };
        }
        return {};
      },
    );

    renderNotes();

    await waitFor(() => {
      expect(screen.getByTestId("notes-page-header")).toBeTruthy();
      expect(screen.getByTestId("note-item-10")).toBeTruthy();
      expect(
        (screen.getByTestId("note-title-input") as HTMLInputElement).value,
      ).toBe("Release Checklist");
    });

    // Notes list shows formatted updated date instead of raw v2
    expect(screen.getByTestId("note-item-10").textContent).not.toContain("v2");

    // Unsaved dot hidden initially, appears when dirty
    expect(screen.queryByTestId("note-unsaved-dot")).toBeNull();
    fireEvent.change(screen.getByTestId("note-title-input"), {
      target: { value: "Updated Checklist" },
    });
    expect(screen.getByTestId("note-unsaved-dot")).toBeTruthy();

    // Link email inline input: Escape cancels, Enter adds
    fireEvent.click(screen.getByTestId("note-add-email-link-btn"));
    const emailInput = screen.getByTestId("note-link-email-input");
    fireEvent.keyDown(emailInput, { key: "Escape" });
    expect(screen.queryByTestId("note-link-email-input")).toBeNull();

    fireEvent.click(screen.getByTestId("note-add-email-link-btn"));
    const emailInput2 = screen.getByTestId("note-link-email-input");
    fireEvent.change(emailInput2, { target: { value: "Follow-up Thread" } });
    fireEvent.keyDown(emailInput2, { key: "Enter" });
    expect(screen.getByTestId("note-linked-email-1").textContent).toContain(
      "Follow-up Thread",
    );

    // Cmd/Ctrl+S saves the active note
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(mailboxApi.mailboxRequest).toHaveBeenCalledWith(
        "/api/v1/mailbox/workspace/notes/10",
        expect.objectContaining({
          method: "PATCH",
          body: expect.objectContaining({ title: "Updated Checklist" }),
        }),
      );
    });
  });

  it("keeps newer editor input when an older save response returns", async () => {
    const note = SAMPLE_NOTES[0];
    let releasePatch: (value: WorkspaceNote) => void = () => {};
    vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
      async (path, opts) => {
        const method = (opts as { method?: string } | undefined)?.method;
        if (path === "/api/v1/mailbox/workspace/note-spaces") {
          return { spaces: SAMPLE_SPACES };
        }
        if (String(path).startsWith("/api/v1/mailbox/workspace/notes?")) {
          return { notes: [note] };
        }
        if (
          path === "/api/v1/mailbox/workspace/notes/10" &&
          method === "PATCH"
        ) {
          return new Promise((resolve) => {
            releasePatch = resolve;
          });
        }
        return { notes: [note] };
      },
    );

    renderNotes();
    const editor = (await screen.findByTestId(
      "note-markdown-editor",
    )) as HTMLTextAreaElement;
    fireEvent.click(screen.getByTestId("note-save-btn"));
    const newer = `${note.content_md}\n\nnewer line`;
    fireEvent.change(editor, { target: { value: newer } });
    releasePatch({ ...note, version: 3, content_md: note.content_md });

    await waitFor(() => {
      expect(
        (screen.getByTestId("note-markdown-editor") as HTMLTextAreaElement)
          .value,
      ).toBe(newer);
    });
    await waitFor(() => {
      const patches = vi
        .mocked(mailboxApi.mailboxRequest)
        .mock.calls.filter(
          ([path, opts]) =>
            path === "/api/v1/mailbox/workspace/notes/10" &&
            (opts as { method?: string } | undefined)?.method === "PATCH",
        );
      expect(patches.length).toBeGreaterThanOrEqual(2);
      expect(
        (
          patches[1][1] as {
            body?: { content_md?: string; expected_version?: number };
          }
        ).body,
      ).toEqual(
        expect.objectContaining({
          content_md: newer,
          expected_version: 3,
        }),
      );
    });
  });
});

describe("NotesPage ?new=1 intent gate (F-5da20a7e1b)", () => {
  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("does not auto-create a note from a bare ?new=1 deep link", async () => {
    vi.mocked(mailboxApi.mailboxRequest)
      .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
      .mockResolvedValueOnce({ notes: SAMPLE_NOTES });
    // No intent recorded: an attacker link must not POST a note creation.
    renderNotes(["/workspace/notes?new=1"]);

    await waitFor(() => {
      expect(screen.getByTestId("note-space-item-1")).toBeTruthy();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const creates = vi
      .mocked(mailboxApi.mailboxRequest)
      .mock.calls.filter(
        ([path, opts]) =>
          path === "/api/v1/mailbox/workspace/notes" &&
          (opts as { method?: string } | undefined)?.method === "POST",
      );
    expect(creates).toHaveLength(0);
  });

  it("auto-creates exactly once when the in-app intent was recorded", async () => {
    vi.mocked(mailboxApi.mailboxRequest)
      .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
      .mockResolvedValueOnce({ notes: SAMPLE_NOTES })
      .mockResolvedValue({
        note: { ...SAMPLE_NOTES[0]!, id: 99, space_id: 1 },
      });
    // In-app click on the workspace home / command palette records this
    // token before navigating.
    renderNotes([
      {
        pathname: "/workspace/notes",
        search: "?new=1",
        state: markNotesNewIntent(),
      },
    ]);

    await waitFor(() => {
      const creates = vi
        .mocked(mailboxApi.mailboxRequest)
        .mock.calls.filter(
          ([path, opts]) =>
            path === "/api/v1/mailbox/workspace/notes" &&
            (opts as { method?: string } | undefined)?.method === "POST",
        );
      expect(creates).toHaveLength(1);
    });
  });
});

describe("NotesPage shared-note preview hardening (F-46846d0e49)", () => {
  beforeEach(() => {
    setMailboxSession({
      token: "t",
      address: "alice@acme.test",
      expires_at: "2099-01-01T00:00:00Z",
    });
  });

  afterEach(() => {
    clearMailboxSession();
  });

  const trackedNote = (
    id: number,
    spaceId: number,
    author?: string,
  ): WorkspaceNote => ({
    id,
    space_id: spaceId,
    title: "Tracked",
    content_md: "![pixel](https://attacker.example/pixel.png)",
    author_email: author,
    version: 1,
    linked_task_ids: [],
    linked_message_refs: [],
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  });

  it("does not load remote images from another member's shared note", async () => {
    vi.mocked(mailboxApi.mailboxRequest)
      .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
      .mockResolvedValueOnce({ notes: SAMPLE_NOTES })
      .mockResolvedValueOnce({ notes: [trackedNote(20, 2)] });

    renderNotes();
    await waitFor(() => {
      expect(screen.getByTestId("note-space-item-2")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("note-space-item-2"));
    await waitFor(() => {
      expect(screen.getByTestId("note-item-20")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("note-item-20"));

    await waitFor(() => {
      expect(
        (screen.getByTestId("note-title-input") as HTMLInputElement).value,
      ).toBe("Tracked");
    });
    const preview = screen.getByTestId("note-preview-pane");
    expect(preview.querySelector("img")).toBeNull();
    // Alt text still shows.
    expect(preview.textContent).toContain("pixel");
  });

  it("still renders remote images for the viewer's own personal note", async () => {
    vi.mocked(mailboxApi.mailboxRequest)
      .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
      .mockResolvedValueOnce({
        notes: [trackedNote(11, 1, "alice@acme.test")],
      });

    renderNotes(["/workspace/notes?space=1&note=11"]);
    await waitFor(() => {
      expect(screen.getByTestId("note-item-11")).toBeTruthy();
    });

    await waitFor(() => {
      expect(
        (screen.getByTestId("note-title-input") as HTMLInputElement).value,
      ).toBe("Tracked");
    });
    const preview = screen.getByTestId("note-preview-pane");
    const img = preview.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("https://attacker.example/pixel.png");
  });
});

it("guards a dirty draft before creating any empty note", async () => {
  let notes = [...SAMPLE_NOTES];
  vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
    async (path, opts) => {
      if (path.includes("note-spaces")) return { spaces: SAMPLE_SPACES };
      if (opts?.method === "POST") {
        const note = { ...notes[0], title: "new", content_md: "", id: 12 };
        notes = [note, ...notes];
        return { note };
      }
      return { notes };
    },
  );
  renderNotes();
  const editor = await screen.findByTestId("note-markdown-editor");
  fireEvent.change(editor, { target: { value: "unsaved draft" } });
  expect(screen.getByTestId("note-unsaved-dot")).toBeTruthy();
  fireEvent.click(screen.getByTestId("notes-new-note-btn"));
  const dialog = await screen.findByRole("dialog");
  expect(screen.queryByTestId("note-item-12")).toBeNull();
  fireEvent.click(within(dialog).getByText("action.cancel"));
  expect((editor as HTMLTextAreaElement).value).toBe("unsaved draft");
  fireEvent.click(screen.getByTestId("notes-new-note-btn"));
  fireEvent.click(await screen.findByText("workspace.notes.discard"));
  await screen.findByTestId("note-item-12");
  fireEvent.click(screen.getByTestId("note-item-10"));
  await waitFor(() =>
    expect(
      (screen.getByTestId("note-markdown-editor") as HTMLTextAreaElement).value,
    ).toBe(SAMPLE_NOTES[0].content_md),
  );
});
it("lets the author choose where to insert an upload after typing", async () => {
  vi.mocked(mailboxApi.mailboxRequest)
    .mockResolvedValueOnce({ spaces: SAMPLE_SPACES })
    .mockResolvedValueOnce({ notes: SAMPLE_NOTES });
  let resolve!: (response: unknown) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    ),
  );
  renderNotes();
  const editor = await screen.findByTestId("note-markdown-editor");
  fireEvent.change(screen.getByTestId("note-image-input"), {
    target: { files: [new File(["a"], "x.png", { type: "image/png" })] },
  });
  fireEvent.change(editor, { target: { value: "after-upload-start" } });
  expect((editor as HTMLTextAreaElement).value).toContain("after-upload-start");
  resolve({
    ok: true,
    json: async () => ({ attachment: { id: 88 }, markdown: "![x](image.png)" }),
  });
  fireEvent.click(await screen.findByText("workspace.notes.append_image"));
  await waitFor(() =>
    expect((editor as HTMLTextAreaElement).value).toContain("![x](image.png)"),
  );
  expect((editor as HTMLTextAreaElement).value).toContain("after-upload-start");
});
import { ApiRequestError } from "@/lib/api/client";
it("requires explicit approval after duplicate shortcuts hit a conflict", async () => {
  let reject!: (err: unknown) => void;
  const bodies: Record<string, unknown>[] = [];
  const note = SAMPLE_NOTES[0];
  const remote = { ...note, version: 3, content_md: "other member content" };
  vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
    async (path, opts) => {
      if (path.includes("note-spaces")) return { spaces: SAMPLE_SPACES };
      if (opts?.method === "PATCH") {
        bodies.push(opts.body as Record<string, unknown>);
        if (bodies.length === 1)
          return new Promise((_, r) => {
            reject = r;
          });
        return { note: { ...remote, ...bodies[1], version: 4 } };
      }
      if (path.endsWith("/10")) return { note: remote };
      return { notes: [note] };
    },
  );
  renderNotes();
  const editor = await screen.findByTestId("note-markdown-editor");
  fireEvent.change(editor, { target: { value: "my new text" } });
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  expect(bodies.length).toBe(1);
  reject(
    new ApiRequestError(409, {
      error: { code: "CONFLICT", message: "conflict" },
    }),
  );
  const confirm = await screen.findByText("workspace.notes.keep_edits");
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toHaveProperty("linked_task_ids");
  fireEvent.click(confirm);
  await waitFor(() => expect(bodies.length).toBe(2));
  expect(bodies.map((b) => b.expected_version)).toEqual([2, 3]);
  expect(bodies[1].content_md).toBe("my new text");
});

it("consumes each creation navigation exactly once while mounted", async () => {
  let rows = [...SAMPLE_NOTES];
  let count = 0;
  vi.mocked(mailboxApi.mailboxRequest).mockImplementation(
    async (path, opts) => {
      if (path.includes("note-spaces")) return { spaces: SAMPLE_SPACES };
      if (opts?.method === "POST") {
        const note = {
          ...SAMPLE_NOTES[0],
          id: 20 + count,
          title: "created-" + ++count,
          content_md: "",
        };
        rows = [note, ...rows];
        return { note };
      }
      return { notes: rows };
    },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/workspace/notes"]}>
        <NewNoteLink>create</NewNoteLink>
        <NotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByTestId("note-item-10");
  for (const n of [1, 2]) {
    fireEvent.click(screen.getByText("create"));
    await waitFor(() =>
      expect(
        (screen.getByTestId("note-title-input") as HTMLInputElement).value,
      ).toBe("created-" + n),
    );
    expect(count).toBe(n);
  }
});

it("does not substitute the first note when an explicit target is gone", async () => {
  vi.mocked(mailboxApi.mailboxRequest).mockImplementation(async (path) =>
    path.includes("note-spaces")
      ? { spaces: SAMPLE_SPACES }
      : { notes: SAMPLE_NOTES },
  );
  renderNotes(["/workspace/notes?space=1&note=99"]);
  await screen.findByText("workspace.notes.unavailable");
  expect(screen.queryByTestId("note-title-input")).toBeNull();
});
