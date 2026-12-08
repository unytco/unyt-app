import { describe, it, expect } from "vitest";
import { linkableWebAddress } from "../validation";

describe("linkableWebAddress", () => {
  it.each([
    ["https://example.com", "https://example.com/"],
    ["http://example.com", "http://example.com/"],
    ["https://example.com/path?q=1#top", "https://example.com/path?q=1#top"],
    ["HTTPS://EXAMPLE.COM", "https://example.com/"],
    ["http:example.com", "http://example.com/"],
  ])("%j is followed, as %j", (address, href) => {
    expect(linkableWebAddress(address)).toBe(href);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "mailto:someone@example.com",
    "www.example.com",
    "example.com",
    "//example.com",
    "/settings",
    "   ",
    "",
  ])("%j is not followed", address => {
    expect(linkableWebAddress(address)).toBeUndefined();
  });

  it("an address that is not there at all is not followed", () => {
    expect(linkableWebAddress(undefined)).toBeUndefined();
  });
});
