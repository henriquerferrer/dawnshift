// The shared controls, on the gallery page that `just gallery` serves.
import { readdirSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import { createServer } from "vite";
import { Stage, Status } from "../src/core/contract.ts";
import { freePort } from "./app.ts";

const test = base.extend<object, { gallery: string }>({
  gallery: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
    async ({}, use) => {
      const port = await freePort();
      const server = await createServer({
        configFile: "vite.gallery.config.ts",
        logLevel: "error",
        server: { port, strictPort: true },
      });
      await server.listen();
      await use(`http://127.0.0.1:${port}/`);
      await server.close();
    },
    { scope: "worker" },
  ],
});

/** Each control and the states the gallery has to show. */
const STATES: Record<string, readonly string[]> = {
  Button: [
    "Main",
    "Other",
    "Main, disabled",
    "Other, disabled",
    "Main, busy",
    "Other, busy",
    "Busy once pressed",
  ],
  Card: ["With content"],
  ConfirmDialog: ["Closed, opens on press", "Busy"],
  EmptyState: ["With a sentence", "With an action"],
  ListRow: ["Plain", "Link", "Button", "Opens in place, closed", "Opens in place, open", "Long"],
  Notice: ["Information", "Done, with an action", "Needs you, with an action"],
  Skeleton: ["Loading"],
  StageIcon: [...Stage.options, ...Status.options],
  Tag: [...Stage.options, ...Status.options],
  TextField: ["Empty", "Filled", "With help", "Refused", "Several lines", "Disabled"],
};

const WIDTHS = [360, 1280];

async function openGallery(page: Page, url: string, width = 1280) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const stop = (page: Page) => page.getByRole("button", { name: "Stop", exact: true });

test("shows each shared control in each of its states", async ({ page, gallery }) => {
  const controls = readdirSync("src/app/components/ui")
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.replace(".tsx", ""));
  expect(controls.sort()).toEqual(Object.keys(STATES).sort());

  await openGallery(page, gallery);
  for (const [control, states] of Object.entries(STATES)) {
    const section = page.getByRole("region", { name: control, exact: true });
    const captions = section.locator("figcaption");
    expect(await captions.allTextContents(), control).toEqual(states);
    for (const figure of await section.getByRole("figure").all()) {
      await expect(figure.locator("> div > *").first(), control).toBeVisible();
    }
  }
});

for (const width of WIDTHS) {
  test(`at ${width}px: axe is clean, controls are 44px high, nothing scrolls sideways`, async ({
    page,
    gallery,
  }) => {
    await openGallery(page, gallery, width);
    const check = async () => {
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      const controls = await page.locator("button:visible, a:visible, input, textarea").all();
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        const { height = 0 } = (await control.boundingBox()) ?? {};
        expect(height, await control.innerText()).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    };
    await check();
    await stop(page).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await check();
  });
}

test("the main button is 52px high and the other 48px", async ({ page, gallery }) => {
  await openGallery(page, gallery);
  const height = async (name: string) =>
    (await page.getByRole("button", { name, exact: true }).boundingBox())?.height;
  expect(await height("Start")).toBe(52);
  expect(await height("Not now")).toBe(48);
});

test("the page is set in Inter, and asks no other host for anything", async ({ page, gallery }) => {
  const hosts = new Set<string>();
  const fonts: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:") hosts.add(url.host);
    if (request.resourceType() === "font") fonts.push(url.pathname);
  });
  await openGallery(page, gallery);
  await page.waitForLoadState("networkidle");
  expect(fonts.join()).toMatch(/inter-latin-wght-normal/);
  expect([...hosts]).toEqual([new URL(gallery).host]);
});

test("ConfirmDialog keeps focus inside, in both directions", async ({ page, gallery }) => {
  await openGallery(page, gallery);
  await stop(page).click();
  const dialog = page.getByRole("dialog", { name: "Stop this run?" });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Stop the run" });
  await expect(cancel).toBeFocused();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let presses = 0; presses < 3; presses++) {
      await page.keyboard.press(key);
      await expect(presses % 2 === 0 ? confirm : cancel).toBeFocused();
    }
    await cancel.focus();
  }
});

for (const [how, open] of [
  ["the keyboard", async (page: Page) => stop(page).press("Enter")],
  // Safari opens it like this: a tapped button does not get focus there.
  ["a tap that gives the button no focus", async (page: Page) => stop(page).dispatchEvent("click")],
] as const) {
  test(`ConfirmDialog opened with ${how} closes on Escape and gives focus back`, async ({
    page,
    gallery,
  }) => {
    await openGallery(page, gallery);
    const dialog = page.getByRole("dialog");
    for (let times = 0; times < 2; times++) {
      await open(page);
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(stop(page)).toBeFocused();
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    }
    await expect(page.getByText("Confirmed 0 times")).toBeVisible();
  });
}

test("ConfirmDialog acts on the confirm button and not on Cancel", async ({ page, gallery }) => {
  await openGallery(page, gallery);
  await stop(page).click();
  await page.getByRole("button", { name: "Stop the run" }).click();
  await expect(page.getByText("Confirmed 1 times")).toBeVisible();
  await expect(stop(page)).toBeFocused();

  await stop(page).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(stop(page)).toBeFocused();
  // Escape after a confirmation must not count as another one.
  await stop(page).click();
  await page.keyboard.press("Escape");
  await expect(stop(page)).toBeFocused();
  await expect(page.getByText("Confirmed 1 times")).toBeVisible();
});

test("a busy button keeps focus and ignores presses", async ({ page, gallery }) => {
  await openGallery(page, gallery);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.press("Enter");
  const saving = page.getByRole("button", { name: "Saving" });
  await expect(saving).toBeFocused();
  await saving.press("Enter");
  await expect(page.getByText("Pressed 1 times")).toBeVisible();
});

test("a refused field says why, next to the field and to a screen reader", async ({
  page,
  gallery,
}) => {
  await openGallery(page, gallery);
  const field = page.getByRole("textbox", { name: "Pairing code" });
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(/That code has been used/);
  await expect(field).toHaveValue("K7QP-22MX");
});

test("a notice is a status message, and its action is not part of it", async ({
  page,
  gallery,
}) => {
  await openGallery(page, gallery);
  const messages = page.getByRole("region", { name: "Notice", exact: true }).getByRole("status");
  await expect(messages).toHaveText([
    "Reconnecting. This is what was here before.",
    "Yes, edit the test. Continuing in a few seconds.",
    "The runs could not be read.",
  ]);
});
