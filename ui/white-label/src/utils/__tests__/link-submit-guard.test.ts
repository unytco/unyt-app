import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import type { ReactiveControllerHost } from "lit";
import { LinkSubmitGuard } from "../link-submit-guard";

const page = { focused: true, visible: true };

function host(): ReactiveControllerHost {
  return {
    addController: () => {},
    removeController: () => {},
    requestUpdate: vi.fn(),
    updateComplete: Promise.resolve(true),
  };
}

function blur(): void {
  page.focused = false;
  window.dispatchEvent(new Event("blur"));
}

function focus(): void {
  page.focused = true;
  window.dispatchEvent(new Event("focus"));
}

function setVisible(visible: boolean): void {
  page.visible = visible;
  document.dispatchEvent(new Event("visibilitychange"));
}

function press(
  button: HTMLButtonElement,
  key: string,
  init: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  button.dispatchEvent(event);
  return event;
}

let onSubmit: Mock;
let formHost: ReturnType<typeof host>;
let guard: LinkSubmitGuard;
let button: HTMLButtonElement;

beforeEach(() => {
  vi.useFakeTimers();
  page.focused = true;
  page.visible = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => page.focused);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    page.visible ? "visible" : "hidden"
  );
  onSubmit = vi.fn();
  formHost = host();
  guard = new LinkSubmitGuard(formHost, onSubmit);
  button = document.createElement("button");
  button.addEventListener("click", guard.onClick);
  button.addEventListener("keydown", guard.onKeydown);
  document.body.appendChild(button);
});

afterEach(() => {
  guard.stop();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("link submit guard", () => {
  it("arms one second after the form opens in a focused, visible window", () => {
    guard.start();

    vi.advanceTimersByTime(999);
    expect(guard.armed).toBe(false);
    button.click();
    expect(onSubmit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(guard.armed).toBe(true);
    expect(formHost.requestUpdate).toHaveBeenCalled();
    button.click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("disarms on a blur, and arms only a full second after the next focus", () => {
    guard.start();
    vi.advanceTimersByTime(1000);
    expect(guard.armed).toBe(true);

    blur();
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(guard.armed).toBe(false);

    focus();
    vi.advanceTimersByTime(999);
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(guard.armed).toBe(true);
  });

  it("starts the second again when the window loses focus before it ends", () => {
    guard.start();
    vi.advanceTimersByTime(600);
    blur();
    focus();

    vi.advanceTimersByTime(600);
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(400);
    expect(guard.armed).toBe(true);
  });

  it("disarms on a hidden page, and arms only a full second after it shows again", () => {
    guard.start();
    vi.advanceTimersByTime(1000);

    setVisible(false);
    expect(guard.armed).toBe(false);

    setVisible(true);
    vi.advanceTimersByTime(999);
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(guard.armed).toBe(true);
  });

  it("starts the second at the first focus when the window has none at open", () => {
    page.focused = false;
    guard.start();
    vi.advanceTimersByTime(5000);
    expect(guard.armed).toBe(false);

    focus();
    vi.advanceTimersByTime(999);
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(guard.armed).toBe(true);
  });

  it("counts Enter or Space on the focused submit button as a click only once armed", () => {
    guard.start();
    button.focus();

    const early = [press(button, "Enter"), press(button, " ")];
    expect(onSubmit).not.toHaveBeenCalled();
    expect(early.every(e => e.defaultPrevented)).toBe(true);

    vi.advanceTimersByTime(1000);
    press(button, "Enter");
    press(button, " ");
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("takes no Ctrl+Enter and no held key on the submit button as a click", () => {
    guard.start();
    vi.advanceTimersByTime(1000);
    button.focus();

    const modified = press(button, "Enter", { ctrlKey: true });
    const held = press(button, "Enter", { repeat: true });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(modified.defaultPrevented && held.defaultPrevented).toBe(true);
  });

  it("neither arms nor submits out of front when a blur goes missing", () => {
    guard.start();
    vi.advanceTimersByTime(500);
    page.focused = false;
    vi.advanceTimersByTime(500);
    expect(guard.armed).toBe(false);

    focus();
    vi.advanceTimersByTime(1000);
    expect(guard.armed).toBe(true);
    page.focused = false;
    button.click();
    press(button, "Enter");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(guard.armed).toBe(false);
  });

  it("starts the second again when the form comes back on screen", () => {
    guard.start();
    vi.advanceTimersByTime(1000);

    guard.hostDisconnected();
    expect(guard.armed).toBe(false);

    guard.hostConnected();
    vi.advanceTimersByTime(999);
    expect(guard.armed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(guard.armed).toBe(true);
  });

  it("acts on nothing once the form closes", () => {
    guard.start();
    vi.advanceTimersByTime(1000);
    guard.stop();

    button.click();
    focus();
    vi.advanceTimersByTime(1000);
    button.click();

    expect(guard.armed).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
