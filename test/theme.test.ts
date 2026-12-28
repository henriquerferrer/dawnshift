import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const css = readFileSync("src/app/theme.css", "utf8");

/** The WCAG relative luminance of a colour token. */
function luminance(token: string): number {
  const hex = css.match(new RegExp(`--color-${token}:\\s*#([\\da-f]{6});`, "i"))?.[1];
  if (!hex) throw new Error(`no colour ${token} in theme.css`);
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: string, other: string): number {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

test("contrast is worked out the way WCAG does", () => {
  // Ink on white: 19.8 to 1, from the WCAG formula worked out by hand.
  expect(contrast("ink", "white")).toBeCloseTo(19.8, 1);
});

test.each(["white", "panel"])("a text field's edge shows on %s", (ground) => {
  expect(contrast("field-line", ground)).toBeGreaterThanOrEqual(3);
});
