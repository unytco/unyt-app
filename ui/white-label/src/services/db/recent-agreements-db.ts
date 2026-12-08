import { BaseDB } from "./base-db";
import { CodeTemplate } from "../../types/templates";

export interface RecentAgreement {
  agreementId: string;
  lastUsed: number;
  codeTemplate: CodeTemplate;
}

class RecentAgreementsDatabase extends BaseDB {
  recentAgreements: import("dexie").Table<RecentAgreement, string>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `RecentAgreementsDatabase-${version}`;
    super(dbName);

    this.version(1).stores({
      recentAgreements: "agreementId, lastUsed, codeTemplate",
    });
    this.recentAgreements = this.table("recentAgreements");
  }

  async getRecentAgreements(limit?: number): Promise<RecentAgreement[]> {
    const query = this.recentAgreements.orderBy("lastUsed").reverse();
    return limit ? query.limit(limit).toArray() : query.toArray();
  }

  async useAgreement(codeTemplate: CodeTemplate): Promise<string | number> {
    const now = Date.now();
    return this.recentAgreements.put({ agreementId: codeTemplate.id, lastUsed: now, codeTemplate });
  }
}

export const recentAgreementsDB = new RecentAgreementsDatabase();
