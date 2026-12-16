import { describe, expect, it } from "vitest";
import { contactsToVcf } from "./contact-utils";
import type { PeopleContact } from "@/features/mailbox/mailbox-people-api";

/**
 * Regression for F-db595e09c9: EMAIL/TEL/BDAY were interpolated raw and a
 * bare CR escaped nothing, letting stored contact values inject vCard
 * lines/properties into the exported file.
 */
describe("contactsToVcf vCard injection hardening", () => {
  const base = {
    id: 1,
    display_name: "Evil Contact",
  } as unknown as PeopleContact;

  it("escapes CRLF in EMAIL, TEL and BDAY values", () => {
    const vcf = contactsToVcf([
      {
        ...base,
        emails: [
          { address: "a@x.test\r\nURL:https://evil.example", label: "work" },
        ],
        phones: [
          { number: "+8613800000000\nTEL;TYPE=VOICE:+100", label: "mobile" },
        ],
        birthday: "2000-01-01\rX-evil:1",
      } as unknown as PeopleContact,
    ]);
    // RFC 2426 §2.4.2: CR / CRLF / LF are normalized and escaped as literal
    // \n text, never surviving as raw line breaks or non-standard \r escapes.
    expect(vcf).not.toContain("\r\nURL:");
    expect(vcf).not.toContain("\r\nTEL;TYPE=VOICE");
    expect(vcf).not.toContain("\rX-evil:1");
    expect(vcf).not.toContain("\\r");
    expect(vcf).toContain("a@x.test\\nURL:https://evil.example");
    expect(vcf).toContain("2000-01-01\\nX-evil:1");
  });

  it("keeps plain values untouched", () => {
    const vcf = contactsToVcf([
      {
        ...base,
        emails: [{ address: "plain@x.test", label: "home" }],
        phones: [{ number: "+1234567", label: "work" }],
        birthday: "1990-12-31",
      } as unknown as PeopleContact,
    ]);
    expect(vcf).toContain("EMAIL;TYPE=HOME:plain@x.test");
    expect(vcf).toContain("TEL;TYPE=WORK:+1234567");
    expect(vcf).toContain("BDAY:1990-12-31");
  });
});
