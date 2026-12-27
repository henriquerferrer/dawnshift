// The rules of docs/ui/surface-contract.md that a browser can check, for any page.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { PageRoute, State } from "../src/app/route-data.ts";

const WIDTHS = [360, 390, 1280];
const SIDEBAR_FROM = 900;
const ENTRIES = { waiting: "Waiting", runs: "Runs", project: "Project" };
const PRESSED = "a, button, input, select, summary, textarea, [role=button]";
const CONTROLS = `${PRESSED}, [tabindex='0']`;

const main = (page: Page) => page.getByRole("main");
/**
 * The shared controls for these states say which one they show. While a screen loads, React keeps
 * the one before it in the page, hidden, and that one's state does not count.
 */
const mark = (page: Page, state: State) =>
  main(page).locator(`[data-state=${state}]`).filter({ visible: true });

/** The text that can be seen, without that of controls: "Retry" does not say what happened. */
const wordsOf = (locator: Locator) =>
  locator.evaluate((element, pressed) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let words = "";
    while (texts.nextNode()) {
      const parent = texts.currentNode.parentElement;
      if (parent?.checkVisibility({ visibilityProperty: true }) && !parent.closest(pressed)) {
        words += texts.currentNode.nodeValue;
      }
    }
    return words;
  }, PRESSED);

/** Two texts that look the same can be spaced differently in the document. */
const withoutSpaces = (words: string) => words.replace(/\s/g, "");

async function checkNavigation(page: Page, width: number, current: PageRoute["nav"]) {
  const navigation = page.getByRole("navigation", { name: "Main" });
  if (current === "none") return expect(page.getByRole("navigation")).toHaveCount(0);
  // Waiting may carry a count.
  await expect(navigation.getByRole("link")).toHaveText([/^Waiting\s*\d*$/, "Runs", "Project"]);
  const marked = navigation.locator("[aria-current]");
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText(ENTRIES[current]);
  const box = await navigation.boundingBox();
  if (!box) throw new Error("the navigation takes no room");
  const height = page.viewportSize()?.height;
  if (width < SIDEBAR_FROM) {
    expect([box.x, box.width, box.y + box.height], "a bar at the bottom").toEqual([
      0,
      width,
      height,
    ]);
  } else {
    expect([box.x, box.y, box.height], "a bar at the left").toEqual([0, 0, height]);
    expect(box.width).toBeLessThan(width / 3);
  }
}

/** Everything that does not depend on what the page is about, at each width. */
export async function checkLayout(page: Page, nav: PageRoute["nav"]): Promise<void> {
  for (const width of WIDTHS) {
    await test.step(`at ${width}px`, async () => {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator("h1")).toHaveText(/\S/);
      await expect(page.locator("main, [role=main]")).toHaveCount(1);
      await checkNavigation(page, width, nav);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        "scrolls sideways",
      ).toBe(width);
      for (const control of await page.locator(CONTROLS).filter({ visible: true }).all()) {
        const box = await control.boundingBox();
        const what = await control.evaluate((element) => element.outerHTML.slice(0, 200));
        if (!box) throw new Error(`takes no room: ${what}`);
        expect(Math.min(box.height, box.width), `under 44px: ${what}`).toBeGreaterThanOrEqual(44);
        expect(box.x, `cut off: ${what}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `cut off: ${what}`).toBeLessThanOrEqual(width);
      }
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }
}

/** The page is in this state, says so in words, and does not say it is in another one. */
export async function checkState(page: Page, state: State): Promise<void> {
  for (const other of ["loading", "empty", "failed"] as const) {
    if (other !== state) await expect(mark(page, other)).toHaveCount(0);
  }
  if (state === "ready") {
    const heading = await page.locator("h1").innerText();
    const words = (await main(page).innerText()).replace(heading, "");
    return expect(words, "nothing but a heading").toMatch(/\p{L}/u);
  }
  await expect(mark(page, state)).toBeVisible();
  await expect(mark(page, state)).toHaveText(/\p{L}/u);
  expect(await wordsOf(mark(page, state)), "no words but those of a control").toMatch(/\p{L}/u);
}

/** What the page says when there is nothing, outside its controls. */
export async function emptyWords(page: Page): Promise<string> {
  return (await wordsOf(mark(page, "empty"))).trim();
}

/**
 * Opens `from`, then moves to `address` without a new document, as a link does, while the page's
 * requests for data wait or fail. Returns a way to let them through.
 */
async function moveWithout(
  page: Page,
  from: string,
  address: string,
  how: "loading" | "failed",
): Promise<() => void> {
  await page.goto(from);
  await page.waitForLoadState("networkidle");
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  let through = false;
  await page.route("**/_serverFn/**", async (route) => {
    if (through) return route.fallback();
    if (how === "failed") return route.fulfill({ status: 500 });
    await held;
    await route.fallback();
  });
  // The router follows this as it follows its own links.
  await page.evaluate((to) => history.pushState(null, "", to), address);
  await expect(page).toHaveURL(address);
  return () => {
    through = true;
    letThrough();
  };
}

/** Puts the page in a state that depends on its requests, and checks what it says then. */
export async function checkUnfinished(
  page: Page,
  {
    from,
    address,
    nav,
    state,
  }: Pick<PageRoute, "address" | "nav"> & {
    from: string;
    state: "loading" | "failed";
  },
  empty?: string,
): Promise<void> {
  const letThrough = await moveWithout(page, from, address, state);
  await checkState(page, state);
  await checkLayout(page, nav);
  if (state === "loading") {
    letThrough();
  } else {
    if (empty) {
      const words = withoutSpaces(await wordsOf(main(page)));
      expect(words.includes(withoutSpaces(empty)), `says the empty text: ${empty}`).toBe(false);
    }
    const retry = mark(page, "failed").getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();
    letThrough();
    await retry.press("Enter");
  }
  await expect(mark(page, state), "stays after the data came").toHaveCount(0);
  // Focus went somewhere when Retry was replaced, and not to the top of the document.
  if (state === "failed") await expect(page.locator(":focus")).toBeVisible();
}
