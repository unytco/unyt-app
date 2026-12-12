import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../services/db/contacts-db", () => ({
  contactsDB: { getContacts: vi.fn().mockResolvedValue([]) },
}));

const { invokeMock, inApp } = vi.hoisted(() => ({ invokeMock: vi.fn(), inApp: { value: false } }));
vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));
vi.mock("../conts", async importOriginal => ({
  ...(await importOriginal<typeof import("../conts")>()),
  isTauriContext: () => inApp.value,
}));

import { CSVExporter } from "../csv-exporter";
import { contactsDB } from "../../services/db/contacts-db";
import { TransactionType, type Transaction, type Units } from "../../types/transactions";
import type { UnitDetail } from "../../types/lane";

const VIEWER = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);

const UNITS = [
  { index: 0, unit_type: "Unyt", unit_symbol: "ZF", unit_name: "Fuel" },
  { index: 1, unit_type: "Unyt", unit_symbol: "HOT", unit_name: "HoloToken" },
] as unknown as UnitDetail[];

function acceptWithFees(feesOwed: Units): Transaction {
  return {
    id: "uhCkk_accept",
    tx_type: TransactionType.Accept,
    amount: { "0": "-10" },
    fee: {},
    counterparty: ["uhCAk_cp"],
    history: [],
    timestamp: 1_700_000_000_000_000,
    creator: "uhCAk_cp",
    details: {
      Accept: {
        source: { Accept: "uhCkk_source" },
        payload: "None",
        ledger: { balance: { "0": "90" }, fees_owed: feesOwed },
      },
    } as any,
  } as Transaction;
}

// RFC 4180 with every field quoted: a quote that is not doubled fails the parse.
function cells(line: string): string[] {
  const field = /"((?:[^"]|"")*)"(?:,|$)/y;
  const out: string[] = [];
  for (let m; field.lastIndex < line.length && (m = field.exec(line)); ) {
    out.push(m[1]!.replace(/""/g, '"'));
  }
  expect(field.lastIndex, line).toBe(line.length);
  return out;
}

async function accruedFeesCell(feesOwed: Units): Promise<string> {
  const csv = await new CSVExporter({ myPubKey: VIEWER } as any, UNITS, []).convertToCSV(
    [acceptWithFees(feesOwed)],
    {},
    true
  );
  const [header, row] = csv.split("\n").map(cells);
  return row![header!.indexOf("Accrued fees")]!;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ledger CSV: accrued fees", () => {
  it("owing nothing exports as 0", async () => {
    expect(await accruedFeesCell({})).toBe("0");
  });

  it("names the unit each fee is owed in", async () => {
    expect(await accruedFeesCell({ "0": "0.15" })).toBe("ZF 0.15");
  });

  it("carries every unit owed, not just the first", async () => {
    expect(await accruedFeesCell({ "1": "2", "0": "0.15" })).toBe("ZF 0.15; HOT 2");
  });

  it("keeps a fee owed on a unit no column was built for", async () => {
    expect(await accruedFeesCell({ "1": "2" })).toBe("HOT 2");
  });
});

describe("CSV: quotes", () => {
  it("a quote in a title, a contact name or a note stays inside its cell", async () => {
    vi.mocked(contactsDB.getContacts).mockResolvedValueOnce([
      { pubkey: "uhCAk_cp", name: 'Ann "the payer"' },
    ]);
    const parked = {
      id: "uhCkk_parked",
      tx_type: TransactionType.ParkedSpend,
      amount: { "0": "-10" },
      fee: {},
      counterparty: ["uhCAk_cp"],
      history: [],
      timestamp: 1_700_000_000_000_000,
      creator: "uhCAk_cp",
      details: {
        ParkedSpend: {
          smart_agreement_title: 'Pay "rent"',
          ct_role_id: "payer",
          lane_definitions: [],
          new_balance: { "0": "90" },
          fees_owed: {},
          attached_payload: { SimpleNote: 'for "May"' },
        },
      } as any,
    } as Transaction;

    const csv = await new CSVExporter({ myPubKey: VIEWER } as any, UNITS, []).convertToCSV([
      parked,
    ]);
    const [header, row] = csv.split("\n").map(cells);

    expect(row).toHaveLength(header!.length);
    expect(row![header!.indexOf("Smart Agreement")]).toBe('Pay "rent"');
    expect(row![header!.indexOf("Counterparty")]).toBe('Ann "the payer"');
    expect(row![header!.indexOf("Note")]).toBe('for "May"');
  });
});

describe("CSV: saving in the app", () => {
  it("asks where to save through save_text_file, since a WebView drops a download link", async () => {
    inApp.value = true;
    invokeMock.mockResolvedValueOnce({ outcome: "saved", file_name: "history.csv" });
    const exporter = new CSVExporter({ myPubKey: VIEWER } as any, UNITS, []);

    const saved = await exporter.downloadCSV([acceptWithFees({})], { filename: "history.csv" });

    expect(saved).toEqual({ outcome: "saved", file_name: "history.csv" });
    expect(invokeMock).toHaveBeenCalledWith("save_text_file", {
      fileName: "history.csv",
      contents: await exporter.convertToCSV([acceptWithFees({})]),
    });
  });
});

describe("CSV: file names", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const parked = { ...acceptWithFees({}), tx_type: TransactionType.Parked };

  it.each([
    ["transaction-history", (e: CSVExporter) => e.downloadCSV([acceptWithFees({})])],
    ["detailed-history", (e: CSVExporter) => e.downloadDetailedHistory([acceptWithFees({})])],
    [
      "smart-agreement-interactions",
      (e: CSVExporter) => e.downloadASmartAgreementInteraction([parked]),
    ],
  ])(
    "names %s with the day it is where the person is, late in the evening too",
    async (prefix, save) => {
      vi.stubEnv("TZ", "America/Chicago");
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-12T03:30:00Z") });
      inApp.value = true;
      invokeMock.mockResolvedValue({ outcome: "saved", file_name: "" });

      await save(new CSVExporter({ myPubKey: VIEWER } as any, UNITS, []));

      expect(invokeMock).toHaveBeenLastCalledWith(
        "save_text_file",
        expect.objectContaining({ fileName: `${prefix}-2026-12-11.csv` })
      );
    }
  );
});
