import { describe, expect, it } from "vitest";
import { isSafeCssColor } from "./font-color-mark";

/**
 * Regression for F-b560881e9d: the font[color] attribute comes from
 * attacker-authored email HTML and used to be interpolated into the style
 * attribute verbatim, allowing arbitrary CSS injection in the app-origin
 * compose editor.
 */
describe("isSafeCssColor (FontColorMark color validation)", () => {
  it("accepts plain color values", () => {
    expect(isSafeCssColor("#fff")).toBe(true);
    expect(isSafeCssColor("#aabbccdd")).toBe(true);
    expect(isSafeCssColor("rgb(1, 2, 3)")).toBe(true);
    expect(isSafeCssColor("rgba(1 2 3 / 50%)")).toBe(true);
    expect(isSafeCssColor("hsl(120, 50%, 50%)")).toBe(true);
    expect(isSafeCssColor("red")).toBe(true);
    expect(isSafeCssColor("currentColor")).toBe(true);
  });

  it("rejects declarations, functions and escapes that are not colors", () => {
    expect(isSafeCssColor("red; position: fixed")).toBe(false);
    expect(isSafeCssColor("url(https://attacker.example/track)")).toBe(false);
    expect(isSafeCssColor("var(--x)")).toBe(false);
    expect(isSafeCssColor("expression(alert(1))")).toBe(false);
    expect(isSafeCssColor("red \\")).toBe(false); // a bare backslash escape
    expect(isSafeCssColor("background-image:url(x)")).toBe(false);
    expect(isSafeCssColor("")).toBe(false);
    expect(isSafeCssColor(null)).toBe(false);
    expect(isSafeCssColor(undefined)).toBe(false);
    expect(isSafeCssColor(42)).toBe(false);
  });
});
