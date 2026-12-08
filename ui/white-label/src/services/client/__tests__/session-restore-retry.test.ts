import { describe, it, expect } from "vitest";
import { shouldRetrySessionRestoreAfterEmptyApps } from "../session-restore-retry";

describe("shouldRetrySessionRestoreAfterEmptyApps", () => {
  it("true when no enabled apps but view mode persisted", () => {
    expect(shouldRetrySessionRestoreAfterEmptyApps(0, "home")).toBe(true);
    expect(shouldRetrySessionRestoreAfterEmptyApps(0, "app:x")).toBe(true);
  });

  it("false when no view mode", () => {
    expect(shouldRetrySessionRestoreAfterEmptyApps(0, null)).toBe(false);
  });

  it("false when apps exist", () => {
    expect(shouldRetrySessionRestoreAfterEmptyApps(1, "home")).toBe(false);
  });
});
