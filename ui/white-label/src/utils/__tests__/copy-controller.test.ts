import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The app's only copy confirmation. A confirmation stands for text that reached the
 * clipboard: never for a write that failed, threw, was superseded by a later click, or
 * had nothing to write.
 */

const { copyToClipboardMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
}));

vi.mock("../clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

import { CopyController } from "../copy-controller";
import { getCopy } from "../../copy/copy";
// Registers sl-alert, so a raised toast is the real component and not an inert tag.
import "@shoelace-style/shoelace/dist/components/alert/alert.js";

/** The message on the toast Shoelace actually raised, or "" when none was.
 * Read from the toast stack, because that is where `.toast()` moves an alert it
 * displayed: an alert merely appended to the body was never shown to anyone. */
function toastText(): string {
  return document.querySelector(".sl-toast-stack sl-alert")?.textContent?.trim() ?? "";
}

/** The slice of ReactiveControllerHost the controller uses, with the update count. */
function fakeHost() {
  const controllers: any[] = [];
  return {
    updates: 0,
    controllers,
    addController(c: any) {
      controllers.push(c);
    },
    removeController(c: any) {
      controllers.splice(controllers.indexOf(c), 1);
    },
    requestUpdate() {
      this.updates++;
    },
    updateComplete: Promise.resolve(true),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  copyToClipboardMock.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  document.querySelectorAll("sl-alert").forEach(a => a.remove());
});

describe("the copy controller", () => {
  it("registers itself with its host", () => {
    const host = fakeHost();
    const copy = new CopyController(host as any);
    expect(host.controllers).toContain(copy);
  });

  it("confirms a copy the clipboard took, and passes the context through", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any);

    expect(copy.copied).toBe(false);
    await expect(copy.copy("payload", { context: "claim URL" })).resolves.toBe(true);

    expect(copyToClipboardMock).toHaveBeenCalledWith("payload", "claim URL");
    expect(copy.copied).toBe(true);
    expect(host.updates).toBe(1);
  });

  it("never confirms a write the clipboard refused", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const host = fakeHost();
    const copy = new CopyController(host as any);

    await expect(copy.copy("payload")).resolves.toBe(false);

    expect(copy.copied).toBe(false);
  });

  it("never confirms a write that threw", async () => {
    copyToClipboardMock.mockRejectedValue(new Error("clipboard denied"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = fakeHost();
    const copy = new CopyController(host as any);

    await expect(copy.copy("payload", { context: "claim URL" })).resolves.toBe(false);

    expect(copy.copied).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("clears a confirmation still showing when the next write fails", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any);
    await copy.copy("first");
    expect(copy.copied).toBe(true);

    copyToClipboardMock.mockResolvedValue(false);
    await copy.copy("second");

    // Otherwise the first copy's "Copied!" reads as the second one having succeeded.
    expect(copy.copied).toBe(false);
  });

  it("clears the confirmation once, after the full duration", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any, 2000);
    await copy.copy("payload");

    vi.advanceTimersByTime(1999);
    expect(copy.copied).toBe(true);

    vi.advanceTimersByTime(1);
    expect(copy.copied).toBe(false);
  });

  it("gives a second click its own full confirmation, not the rest of the first's", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any, 2000);

    await copy.copy("payload");
    vi.advanceTimersByTime(1500);
    await copy.copy("payload");

    // The first click's timer would have expired here, cutting the second short.
    vi.advanceTimersByTime(600);
    expect(copy.copied).toBe(true);

    vi.advanceTimersByTime(1400);
    expect(copy.copied).toBe(false);
  });

  it("lets the last click decide, even when an earlier write resolves after it", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any);

    let releaseSlow: (ok: boolean) => void = () => {};
    copyToClipboardMock.mockReturnValueOnce(
      new Promise<boolean>(resolve => {
        releaseSlow = resolve;
      })
    );
    const slow = copy.copy("first");

    copyToClipboardMock.mockResolvedValue(false);
    await copy.copy("second");
    expect(copy.copied).toBe(false);

    releaseSlow(true);
    await slow;

    // The stale success must not resurrect a confirmation the later failure cleared.
    expect(copy.copied).toBe(false);
  });

  describe("a host with several controls", () => {
    it("confirms only the control that was clicked", async () => {
      const host = fakeHost();
      const copy = new CopyController(host as any);

      await copy.copy("payload", { key: "address" });

      expect(copy.copiedIs("address")).toBe(true);
      expect(copy.copiedIs("dna-hash")).toBe(false);
    });

    it("moves the confirmation to the second control rather than showing both", async () => {
      const host = fakeHost();
      const copy = new CopyController(host as any);

      await copy.copy("payload", { key: "address" });
      await copy.copy("other", { key: "dna-hash" });

      expect(copy.copiedIs("address")).toBe(false);
      expect(copy.copiedIs("dna-hash")).toBe(true);
    });

    it("matches no key when the host's single control confirmed", async () => {
      const host = fakeHost();
      const copy = new CopyController(host as any);

      await copy.copy("payload");

      expect(copy.copied).toBe(true);
      expect(copy.copiedIs("")).toBe(false);
    });
  });

  describe("saying so when nothing reached the clipboard", () => {
    it("raises the message when the clipboard refused the write", async () => {
      copyToClipboardMock.mockResolvedValue(false);
      const host = fakeHost();

      await new CopyController(host as any).copy("payload");

      expect(toastText()).toBe(getCopy("copy-failed"));
      expect((document.querySelector(".sl-toast-stack sl-alert") as any).variant).toBe("danger");
    });

    it("raises the message when the write threw", async () => {
      copyToClipboardMock.mockRejectedValue(new Error("clipboard denied"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const host = fakeHost();

      await new CopyController(host as any).copy("payload");

      expect(toastText()).toBe(getCopy("copy-failed"));
      warn.mockRestore();
    });

    it("raises the message when there was nothing to copy", async () => {
      const host = fakeHost();

      await new CopyController(host as any).copy("");

      expect(toastText()).toBe(getCopy("copy-failed"));
    });

    it("says nothing at all when the clipboard took the text", async () => {
      const host = fakeHost();

      await new CopyController(host as any).copy("payload");

      expect(toastText()).toBe("");
    });

    it("stays quiet for a click a later one superseded", async () => {
      const host = fakeHost();
      const copy = new CopyController(host as any);

      let releaseSlow: (ok: boolean) => void = () => {};
      copyToClipboardMock.mockReturnValueOnce(
        new Promise<boolean>(resolve => {
          releaseSlow = resolve;
        })
      );
      const slow = copy.copy("first");
      await copy.copy("second");
      document.querySelectorAll("sl-alert").forEach(a => a.remove());

      releaseSlow(false);
      await slow;

      // The superseded click's outcome is not the user's answer, so it says nothing.
      expect(toastText()).toBe("");
    });

    it("stays quiet when a confirmation is dropped rather than a copy failing", async () => {
      const host = fakeHost();
      const copy = new CopyController(host as any);
      await copy.copy("payload");

      copy.clear();

      expect(toastText()).toBe("");
    });
  });

  it("refuses empty text rather than wiping the clipboard and calling it a copy", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any);

    await expect(copy.copy("")).resolves.toBe(false);

    expect(copyToClipboardMock).not.toHaveBeenCalled();
    expect(copy.copied).toBe(false);
  });

  it("strands a write still in flight when the host goes away", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any, 2000);

    let releaseSlow: (ok: boolean) => void = () => {};
    copyToClipboardMock.mockReturnValueOnce(
      new Promise<boolean>(resolve => {
        releaseSlow = resolve;
      })
    );
    const slow = copy.copy("payload");

    copy.hostDisconnected();
    const updatesAfterTeardown = host.updates;

    releaseSlow(true);
    await slow;

    // Settling here would re-render a detached host and arm a fresh full-length timer.
    expect(copy.copied).toBe(false);
    expect(host.updates).toBe(updatesAfterTeardown);
    vi.advanceTimersByTime(5000);
    expect(host.updates).toBe(updatesAfterTeardown);
  });

  it("clears a confirmation on demand, for a host reused rather than torn down", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any, 2000);
    await copy.copy("payload");
    expect(copy.copied).toBe(true);

    copy.clear();

    expect(copy.copied).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(copy.copied).toBe(false);
  });

  it("drops its confirmation and its pending timer when the host goes away", async () => {
    const host = fakeHost();
    const copy = new CopyController(host as any, 2000);
    await copy.copy("payload");
    const updatesBefore = host.updates;

    copy.hostDisconnected();
    expect(copy.copied).toBe(false);

    vi.advanceTimersByTime(5000);
    expect(host.updates).toBe(updatesBefore);
  });
});
