import { it, expect, vi } from "vitest";

vi.mock("../../../services/dev-features", () => ({
  // SHA-256 of "open sesame", so the suite never needs the real password.
  PROTOTYPE_PASSWORD_SHA256: "41ef4bb0b23661e66301aac36066912dac037827b4ae63a7b1165a5aa93ed4eb",
}));

import "../prototype-password-modal";

it.each([
  ["open sesame", true],
  ["open sesam", false],
])("the password %j unlocks Prototype access: %j", async (password, unlocks) => {
  const el: any = document.createElement("prototype-password-modal");
  const granted = vi.fn();
  el.addEventListener("prototype-access-granted", granted);
  el.isOpen = true;
  el.password = password;
  document.body.appendChild(el);
  await el.updateComplete;

  el.shadowRoot.querySelector('sl-button[variant="primary"]').click();

  await vi.waitFor(() => expect(el.isLoading || el.errorMessage).toBeTruthy());
  expect(granted).toHaveBeenCalledTimes(unlocks ? 1 : 0);
  el.remove();
});
