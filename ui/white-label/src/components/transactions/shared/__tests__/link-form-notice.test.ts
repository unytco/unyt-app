import { describe, it, expect, afterEach } from "vitest";
import { render } from "lit";
import { renderLinkFormNotice } from "../link-form-notice";
import { iconExists } from "../../../../__test-utils__/icon-assets";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("link form notice", () => {
  it("says the form was filled in from a link, under an icon the app ships", () => {
    render(renderLinkFormNotice(), document.body);

    const notice = document.body.querySelector(".link-form-notice");
    expect(notice?.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Filled in from a link. Check the details before you submit."
    );
    const icon = notice?.querySelector("sl-icon");
    expect(iconExists("material", icon?.getAttribute("name"))).toBe(true);
  });
});
