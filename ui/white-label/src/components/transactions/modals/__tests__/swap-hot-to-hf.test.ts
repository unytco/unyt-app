import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { createCommitmentMock, storeStub } = vi.hoisted(() => {
  const monetary = { MonetaryUnit: { precision: 2 } };
  const units = [
    { index: 0, unit_symbol: "HF", unit_name: "HoloFuel", unit_type: monetary },
    { index: 1, unit_symbol: "HOT", unit_name: "HoloToken", unit_type: monetary },
    { index: 2, unit_symbol: "XT", unit_name: "Extra", unit_type: monetary },
  ];
  const ledger = { balance: { "1": "40", "2": "100" }, proposed_balance: {} };
  return {
    createCommitmentMock: vi.fn(),
    storeStub: {
      ledger: { get: () => ({ status: "completed", value: [ledger] }) },
      globalUnits: { get: () => ({ status: "completed", value: units }) },
    },
  };
});

vi.mock("../../../../services/components/transaction-service", () => ({
  TransactionService: class {
    createCommitment = createCommitmentMock;
  },
}));

vi.mock("../../../../services", () => ({
  connectionService: { unytStore: storeStub },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: { watchItem: vi.fn().mockResolvedValue(undefined) },
}));

// Registered before the dialog and input: defined later, as their dependency, happy-dom upgrades
// the icons already rendered and their attribute callbacks throw.
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/icon-button/icon-button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import SlInput from "@shoelace-style/shoelace/dist/components/input/input.js";
import "../swap-hot-to-hf";
import { encodeHashToBase64 } from "@holochain/client";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";
import { truncateHash } from "../../../../utils/formatters";

const agentKey = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(fill)]));
const RESERVER = agentKey(9);
const NEXT_RESERVER = agentKey(8);
const HOT_FOR_HF = { debit_unit_index: "1", credit_unit_index: "0" };

stubCanvasContext();

let swap: unknown = null;

async function settle(el: any) {
  await new Promise(resolve => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function open(): Promise<any> {
  const el: any = document.createElement("swap-hot-to-hf");
  el.swap = swap;
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await settle(el);
  return el;
}

const warning = (el: any) => el.shadowRoot.querySelector(".modal-notice, .swap-warning-footer");
const form = (el: any) => el.shadowRoot.querySelector(".swap-sections");
const amountInput = (el: any) => el.shadowRoot.querySelector(".swap-section.debit sl-input");

async function continueToSwap(el: any) {
  el.shadowRoot.querySelector(".swap-warning-footer sl-button").click();
  await settle(el);
}

beforeEach(() => {
  createCommitmentMock.mockReset().mockResolvedValue({ id: "uhCkk_swap" });
});

afterEach(() => {
  document.body.innerHTML = "";
  swap = null;
});

describe("swap-hot-to-hf", () => {
  it("sends one swap: Enter and Submit on Swap Initiated send nothing more", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();
    el._debitAmount = "10";
    await el.handleSubmit(new Event("submit"));
    await settle(el);
    expect(el.shadowRoot.querySelector(".success-message")).not.toBeNull();

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle(el);
    expect(createCommitmentMock).toHaveBeenCalledOnce();

    await el.handleSubmit(new Event("submit"));
    expect(createCommitmentMock).toHaveBeenCalledOnce();
  });

  it("commits to the HOT Reserve, in the units its adjustment reserves", async () => {
    swap = { reserver: RESERVER, units: { debit_unit_index: "2", credit_unit_index: "0" } };
    const el = await open();
    el._debitAmount = "10";

    await el.handleSubmit(new Event("submit"));

    expect(createCommitmentMock).toHaveBeenCalledWith({ "2": "-10", "0": "10" }, RESERVER);
  });

  it("shows and commits to the HOT Reserve in force when it changes while open", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();
    await continueToSwap(el);
    el.swap = { reserver: NEXT_RESERVER, units: HOT_FOR_HF };
    await el.updateComplete;
    const shown = el.shadowRoot
      .querySelector(".swap-rate-description")
      .textContent.replace(/\s+/g, " ");
    el._debitAmount = "10";

    await el.handleSubmit(new Event("submit"));

    expect(shown).toContain(`HOT Reserve ${truncateHash(NEXT_RESERVER)}`);
    expect(shown).not.toContain(truncateHash(RESERVER));
    expect(createCommitmentMock).toHaveBeenCalledWith({ "1": "-10", "0": "10" }, NEXT_RESERVER);
  });

  it("offers no swap on a network whose swap does not resolve, and commits nothing", async () => {
    swap = null;
    const el = await open();
    el._debitAmount = "10";

    await el.handleSubmit(new Event("submit"));

    expect(el.shadowRoot.querySelector(".unavailable-message")?.textContent).toContain(
      "Swap is not currently activated"
    );
    expect(warning(el)).toBeNull();
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty balance", "0", "1", "No balance available to swap"],
    ["a unit the network does not hold", "1", "7", "Swap is not currently activated"],
  ])("puts no warning in front of %s", async (_, debit_unit_index, credit_unit_index, message) => {
    swap = { reserver: RESERVER, units: { debit_unit_index, credit_unit_index } };
    const el = await open();

    expect(el.shadowRoot.querySelector(".unavailable-message")?.textContent).toContain(message);
    expect(warning(el)).toBeNull();
  });

  it("shows the warning first on every opening, and the form after its button", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();
    expect(warning(el)).not.toBeNull();
    expect(form(el)).toBeNull();

    await continueToSwap(el);
    expect(warning(el)).toBeNull();
    expect(form(el)).not.toBeNull();
    expect(el._debitAmount).toBe("40");

    el.isOpen = false;
    await settle(el);
    el.isOpen = true;
    await settle(el);
    expect(warning(el)).not.toBeNull();
    expect(form(el)).toBeNull();
  });

  it("moves focus to the amount once the warning's button is pressed", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();
    const focus = vi.spyOn(SlInput.prototype, "focus");

    await continueToSwap(el);

    expect(focus.mock.contexts).toEqual([amountInput(el)]);
    focus.mockRestore();
  });

  it("closes from the dialog's X on the warning", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();
    const closed = vi.fn();
    el.addEventListener("close-dialog", closed);
    const dialog = el.shadowRoot.querySelector("sl-dialog");

    dialog.shadowRoot.querySelector('[part~="close-button"]').click();
    await dialog.updateComplete;

    expect(closed).toHaveBeenCalledOnce();
  });

  it("sends nothing on Enter while the warning shows", async () => {
    swap = { reserver: RESERVER, units: HOT_FOR_HF };
    const el = await open();

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle(el);

    expect(createCommitmentMock).not.toHaveBeenCalled();
    expect(warning(el)).not.toBeNull();
  });
});
