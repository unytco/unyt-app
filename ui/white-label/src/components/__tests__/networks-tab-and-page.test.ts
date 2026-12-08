import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "lit";

/**
 * The Value Networks tab and the page it opens, read in every locale (happy-dom).
 *
 * The two were drawn from different copy keys whose en-US strings are identical and whose
 * other six differ, so an English reader cannot see the split at all. Asserting only en-US
 * is the same blindness, so every declared locale is checked.
 */

// The nav bar navigates through page.js on click and admin-view imports it for its own
// controls; the real module drives history at import time.
const { pageMock } = vi.hoisted(() => {
  const fn = (() => {}) as any;
  fn.redirect = () => {};
  fn.start = () => {};
  return { pageMock: fn };
});
vi.mock("page", () => ({ default: pageMock }));

import "../navigation-bar";
import "../admin/admin-view";
import { getLocale, setLocale, type Locale } from "../../copy/locale-store";
import { copy } from "../../copy/copy";
import { stubCanvasContext } from "../../__test-utils__/app-shell";

// The nav bar's header identicon paints onto a canvas.
stubCanvasContext();

// Taken off the key under test rather than listed here: a locale union cannot be enumerated
// at runtime, and a hand-written copy of it would leave an eighth locale unchecked with no
// failure to say so. copy.test.ts holds every key to the same set of locales.
const LOCALES = Object.keys(copy["networks"]!) as Locale[];

const STARTING_LOCALE = getLocale();

/** The tab that routes to /admin, found by the active state that route gives it. */
async function networksTabLabel(): Promise<string> {
  const el: any = document.createElement("navigation-bar");
  el.activeTab = "admin";
  document.body.appendChild(el);
  await el.updateComplete;
  const tab = el.shadowRoot.querySelector(".tab.active");
  expect(tab, "the admin route marks a tab active").toBeTruthy();
  return (tab.textContent || "").trim();
}

/** The heading the admin view draws, off its own template. Drawn into a detached node: the
 * <admin-page> inside it comes alive only once connected, and asks the conductor for the
 * whole page when it does. */
function adminPageTitle(): string {
  const view: any = document.createElement("admin-view");
  const drawn = document.createElement("div");
  render(view.render(), drawn);
  const heading = drawn.querySelector("h1.view-title");
  expect(heading, "the admin view draws a heading").toBeTruthy();
  return (heading!.textContent || "").trim();
}

afterEach(() => {
  document.body.innerHTML = "";
  setLocale(STARTING_LOCALE);
});

describe("the Value Networks tab and the page it opens", () => {
  it.each(LOCALES)("carry one name in %s", async locale => {
    setLocale(locale);

    const tab = await networksTabLabel();

    expect(adminPageTitle()).toBe(tab);
    expect(tab).not.toBe("---");
  });

  it("really translate, so a matching pair is not one string standing in for eight", () => {
    const titles = LOCALES.map(locale => {
      setLocale(locale);
      return adminPageTitle();
    });

    expect(new Set(titles).size).toBeGreaterThan(1);
  });
});
