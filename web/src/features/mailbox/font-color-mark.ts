import { Mark } from "@tiptap/core";

/**
 * Strict single-CSS-color-value check.
 *
 * A font[color] attribute arrives from attacker-authored email HTML (a
 * reply/forward embeds the raw message into the editor), so anything that
 * is not one hex / rgb(a) / hsl(a) / plain keyword color is rejected
 * instead of being interpolated into the style attribute — arbitrary CSS
 * injection would allow app-origin overlay spoofing and url() requests.
 * (F-b560881e9d)
 */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const COLOR_KEYWORD_RE = /^[A-Za-z]{1,40}$/;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla)\([-+0-9.,%/\s]*\)$/i;

export function isSafeCssColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v) return false;
  return (
    HEX_COLOR_RE.test(v) || COLOR_KEYWORD_RE.test(v) || FUNC_COLOR_RE.test(v)
  );
}

export const FontColorMark = Mark.create({
  name: "textColor",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => {
          const cssColor = el.style.color;
          if (cssColor && isSafeCssColor(cssColor)) return cssColor;
          const attr = el.getAttribute("color");
          return attr && isSafeCssColor(attr) ? attr.trim() : null;
        },
        renderHTML: (attrs) => {
          if (!isSafeCssColor(attrs.color)) return {};
          return { style: `color: ${attrs.color.trim()}` };
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[style*=color]" }, { tag: "font[color]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});
