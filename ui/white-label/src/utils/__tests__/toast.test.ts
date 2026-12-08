import { describe, it, expect, afterEach, vi, onTestFinished } from "vitest";
import { escapeHtml, showToast } from "../toast";

afterEach(() => {
  document.querySelectorAll("sl-alert").forEach(a => a.remove());
});

describe("escapeHtml", () => {
  it("escapes &, <, >, and double-quote", () => {
    expect(escapeHtml('a & b <c> "d"')).toBe("a &amp; b &lt;c&gt; &quot;d&quot;");
  });

  it("leaves already-safe copy (em-dashes, apostrophes) unchanged", () => {
    const s = "Balance is safe — if it doesn't appear, rejoin to retry.";
    expect(escapeHtml(s)).toBe(s);
  });
});

describe("showToast", () => {
  it("appends an sl-alert with the variant, icon, and ESCAPED message by default", () => {
    showToast({ variant: "warning", icon: "lock", message: "<b>x</b>" });
    const alert = document.body.querySelector("sl-alert") as any;
    expect(alert).toBeTruthy();
    expect(alert.variant).toBe("warning");
    expect(alert.innerHTML).toContain('name="lock"');
    expect(alert.innerHTML).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(alert.innerHTML).not.toContain("<b>x</b>");
  });

  it("does NOT escape when html:true (trusted markup)", () => {
    showToast({ variant: "primary", icon: "info-circle", message: "<em>ok</em>", html: true });
    const alert = document.body.querySelector("sl-alert") as any;
    expect(alert.innerHTML).toContain("<em>ok</em>");
  });

  it("sets duration when given and omits it for a persistent toast", () => {
    showToast({ variant: "primary", icon: "i", message: "a", duration: 4000 });
    expect((document.body.querySelector("sl-alert") as any).duration).toBe(4000);
    document.querySelectorAll("sl-alert").forEach(a => a.remove());
    showToast({ variant: "primary", icon: "i", message: "b" });
    // No duration set → not the auto-dismiss value (persistent until hide()).
    expect((document.body.querySelector("sl-alert") as any).duration).not.toBe(4000);
  });

  it("keeps the message out of the log when it cannot show", () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(document.body, "append").mockImplementation(() => {
      throw new Error("no body yet");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(showToast({ variant: "warning", icon: "i", message: "Memo MARKERxq7" })).toBeNull();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls.flat().filter(arg => String(arg).includes("MARKERxq7"))).toEqual([]);
  });
});
