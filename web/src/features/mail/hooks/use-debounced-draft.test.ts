import { beforeEach, describe, expect, it } from "vitest";
import {
  clearStoredDraftForUids,
  draftStorageKey,
} from "./use-debounced-draft";

const BASE = "urmail.webmail.active_draft:reader@example.test";

beforeEach(() => {
  window.localStorage.clear();
});

describe("draftStorageKey", () => {
  it("keys saved drafts by uid and validity (F13)", () => {
    expect(draftStorageKey(BASE, { uid: 7, uid_validity: 3 })).toBe(
      `${BASE}:draft:7:3`,
    );
    expect(draftStorageKey(BASE, { uid: 7 })).toBe(`${BASE}:draft:7`);
  });

  it("gives the workbench and each popout their own new-draft slot", () => {
    expect(draftStorageKey(BASE, {})).toBe(`${BASE}:new`);
    expect(draftStorageKey(BASE, {}, "composer-a")).toBe(
      `${BASE}:new:composer-a`,
    );
    expect(draftStorageKey(BASE, {}, "composer-b")).toBe(
      `${BASE}:new:composer-b`,
    );
  });
});

describe("clearStoredDraftForUids", () => {
  it("removes saved-draft slots for the trashed uids", () => {
    localStorage.setItem(`${BASE}:draft:7:3`, JSON.stringify({ subject: "a" }));
    localStorage.setItem(`${BASE}:draft:8:3`, JSON.stringify({ subject: "b" }));
    clearStoredDraftForUids("reader@example.test", [7], 3);
    expect(localStorage.getItem(`${BASE}:draft:7:3`)).toBeNull();
    expect(localStorage.getItem(`${BASE}:draft:8:3`)).not.toBeNull();
  });

  it("keeps slots belonging to another uid validity", () => {
    localStorage.setItem(`${BASE}:draft:7:3`, JSON.stringify({ subject: "a" }));
    clearStoredDraftForUids("reader@example.test", [7], 9);
    expect(localStorage.getItem(`${BASE}:draft:7:3`)).not.toBeNull();
  });

  it("removes new-draft slots whose payload already carries the uid", () => {
    localStorage.setItem(
      `${BASE}:new:composer-a`,
      JSON.stringify({ uid: 11, uid_validity: 2, subject: "a" }),
    );
    localStorage.setItem(`${BASE}:new`, JSON.stringify({ subject: "main" }));
    clearStoredDraftForUids("reader@example.test", [11], 2);
    expect(localStorage.getItem(`${BASE}:new:composer-a`)).toBeNull();
    expect(localStorage.getItem(`${BASE}:new`)).not.toBeNull();
  });

  it("still removes the legacy single slot", () => {
    localStorage.setItem(BASE, JSON.stringify({ uid: 5, uid_validity: 1 }));
    clearStoredDraftForUids("reader@example.test", [5], 1);
    expect(localStorage.getItem(BASE)).toBeNull();
  });

  it("never touches another mailbox", () => {
    const other = "urmail.webmail.active_draft:other@example.test:draft:7:3";
    localStorage.setItem(other, JSON.stringify({ subject: "other" }));
    clearStoredDraftForUids("reader@example.test", [7], 3);
    expect(localStorage.getItem(other)).not.toBeNull();
  });
});
