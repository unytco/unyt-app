// Against a real Dexie on fake-indexeddb: what each key keeps is the point, and that is what
// the database does on disk.

import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";
import Dexie from "dexie";

const A = "uhC0k-network-a";
const B = "uhC0k-network-b";

async function freshDB() {
  for (const { name } of await indexedDB.databases()) {
    if (name) await Dexie.delete(name);
  }
  const { voucherDB } = await import("../voucher-db");
  return voucherDB;
}

let voucherDB: Awaited<ReturnType<typeof freshDB>>;

beforeEach(async () => {
  voucherDB = await freshDB();
});

describe("voucher-db", () => {
  it("keeps each network's email apart", async () => {
    await voucherDB.saveEmail(A, "ada@example.com");

    expect(await voucherDB.getEmail(A)).toBe("ada@example.com");
    expect(await voucherDB.getEmail(B)).toBeUndefined();

    await voucherDB.saveEmail(B, "bea@example.com");
    expect(await voucherDB.getEmail(A)).toBe("ada@example.com");
    expect(await voucherDB.getEmail(B)).toBe("bea@example.com");
  });

  it("carries a migrated network's email into its successor, once", async () => {
    await voucherDB.saveEmail(A, "ada@example.com");

    expect(await voucherDB.carryForward(A, B)).toBe("carried");
    expect(await voucherDB.getEmail(B)).toBe("ada@example.com");

    await voucherDB.saveEmail(A, "later@example.com");
    await voucherDB.saveEmail(B, "");
    expect(await voucherDB.carryForward(A, B)).toBe("already-carried");
    expect(await voucherDB.getEmail(B)).toBe("");
  });

  it("keeps the latest join's email for its service and agent, and the network it went to", async () => {
    await voucherDB.recordJoinEmail("https://joining.example", "", "uhCAk-ada", "old@example.com");
    await voucherDB.takeJoinEmail("https://joining.example", "net-a", "uhCAk-ada");
    await voucherDB.recordJoinEmail("https://joining.example", "", "uhCAk-ada", "ada@example.com");
    await voucherDB.recordJoinEmail("https://joining.example", "", "uhCAk-bea", "bea@example.com");

    expect(await voucherDB.takeJoinEmail("https://joining.example", "", "uhCAk-ada")).toBe(
      "ada@example.com"
    );
    expect(
      await voucherDB.takeJoinEmail("https://joining.example", "net-b", "uhCAk-ada")
    ).toBeUndefined();
    expect(
      await voucherDB.takeJoinEmail("https://elsewhere.example", "", "uhCAk-ada")
    ).toBeUndefined();
  });

  it("fills a network's email only where it has none, taking the predecessor's over the join's", async () => {
    await voucherDB.fillEmail(A, "join@example.com");
    expect(await voucherDB.getEmail(A)).toBe("join@example.com");

    await voucherDB.saveEmail(A, "typed@example.com");
    await voucherDB.fillEmail(A, "join@example.com");
    expect(await voucherDB.getEmail(A)).toBe("typed@example.com");

    await voucherDB.fillEmail(B, "join@example.com", A);
    expect(await voucherDB.getEmail(B)).toBe("typed@example.com");

    await voucherDB.fillEmail("uhC0k-network-c", "join@example.com", "uhC0k-no-email");
    expect(await voucherDB.getEmail("uhC0k-network-c")).toBe("join@example.com");
  });

  it("opens a store an earlier build left at version 1 with its emails", async () => {
    voucherDB.close({ disableAutoOpen: false });
    const legacy = new Dexie(voucherDB.name);
    legacy.version(1).stores({ emails: "valueNetwork", carries: "valueNetwork" });
    await legacy.table("emails").put({ valueNetwork: A, email: "ada@example.com" });
    legacy.close();

    expect(await voucherDB.getEmail(A)).toBe("ada@example.com");
    await voucherDB.recordJoinEmail("https://joining.example", "", "uhCAk-ada", "ada@example.com");
    expect(await voucherDB.takeJoinEmail("https://joining.example", "", "uhCAk-ada")).toBe(
      "ada@example.com"
    );
  });

  it("keeps the email a successor already has", async () => {
    await voucherDB.saveEmail(A, "old@example.com");
    await voucherDB.saveEmail(B, "new@example.com");

    await voucherDB.carryForward(A, B);

    expect(await voucherDB.getEmail(B)).toBe("new@example.com");
  });
});
