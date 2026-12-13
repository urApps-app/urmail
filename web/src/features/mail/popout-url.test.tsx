import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { LegacyMailPopoutRedirect } from "./mail-popout-redirect";
import {
  legacyPopoutTarget,
  popoutComposePath,
  popoutReadPath,
} from "./popout-url";

afterEach(() => {
  cleanup();
});

function Landed() {
  const location = useLocation();
  return (
    <div data-testid="landed">
      {location.pathname}
      {location.search}
    </div>
  );
}

describe("mail popout URLs", () => {
  it("keeps a read id and drops credentials", () => {
    expect(popoutReadPath("INBOX", 42)).toBe(
      "/workspace/popout/read?folder=INBOX&uid=42",
    );
    expect(
      legacyPopoutTarget("read", "?folder=INBOX&uid=7&token=secret&body=hello"),
    ).toBe("/workspace/popout/read?folder=INBOX&uid=7");
  });

  it("keeps compose startup fields and a draft id, never body or tokens", () => {
    expect(
      popoutComposePath({
        to: "a@x.test",
        cc: "b@x.test",
        subject: "Hi",
        folder: "Drafts",
        uid: 3,
        uidValidity: 9,
      }),
    ).toBe(
      "/workspace/popout/compose?to=a%40x.test&cc=b%40x.test&subject=Hi&folder=Drafts&uid=3&uid_validity=9",
    );
    const redirected = legacyPopoutTarget(
      "compose",
      "?to=a@x.test&subject=Hi&body=<p>secret</p>&html=<p>secret</p>&token=abc&attachments=e30",
    );
    expect(redirected).toBe(
      "/workspace/popout/compose?to=a%40x.test&subject=Hi",
    );
    expect(redirected).not.toContain("secret");
    expect(redirected).not.toContain("token");
    expect(redirected).not.toContain("attachments");
  });

  it("redirects the old mail routes immediately and preserves compatible params", () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/workspace/mail/compose?to=a@x.test&body=secret&token=abc&folder=Drafts&uid=4",
        ]}
      >
        <Routes>
          <Route
            path="/workspace/mail/compose"
            element={<LegacyMailPopoutRedirect kind="compose" />}
          />
          <Route path="/workspace/popout/compose" element={<Landed />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("landed").textContent).toBe(
      "/workspace/popout/compose?to=a%40x.test&folder=Drafts&uid=4",
    );
  });
});
