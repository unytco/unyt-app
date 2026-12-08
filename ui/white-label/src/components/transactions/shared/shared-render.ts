import { html } from "lit";
import { connectionService } from "../../../services";
// @ts-ignore
import * as pluralize from "pluralize";
import { Transaction } from "../../../types/transactions";
import { TableType } from "../../../utils/general";
import {
  getNoteFromTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  isDetailsVariant,
  isReceiptFromExecutionInstance,
  isRequestTransaction,
  isCreditOrDebit,
  getTransactionType,
  getInteractionType,
  getInteractionCategory,
  getAllParties,
  getSpendersAndReceivers,
  isTransactionEndedForViewer,
  isBridgingTransferInCollectForBadge,
  collectTransactionsInFlowTreeUnion,
  findAgreementTransactionInFlow,
  isBridgingSmartAgreementRawTitle,
  viewerIsBridgingTransferOutWithdrawerInFlow,
  raveBridgingWithdrawTransferOutBadge,
} from "../../../utils/transaction-helpers";
import { getCopy } from "../../../copy/copy";
import { getLocale, type Locale } from "../../../copy/locale-store";
import { UnitDetail } from "../../../types/lane";
import { feeEntries } from "../../../utils/fees";
import {
  formatNumber,
  formatNumberExact,
  getUnitPrecision,
  formatTimeAgoShort,
  unitByIndex,
} from "../../../utils/formatters";
import "../../identicon/identicon-component";

export const renderInteractionTypeStageDirection = (
  tx: Transaction,
  tableType?: TableType,
  useIdenticon?: boolean
) => {
  const { icon, label } = extractBadgeText(tx, tableType);
  const showIdenticon = useIdenticon === true && tx.id != null && tx.id !== "";

  return html`
    <sl-tag class="badge" variant="neutral" title=${label}>
      ${showIdenticon
        ? html`<span style="margin-right: 6px; display: inline-flex;">
            <identicon-component
              .pubkey=${tx.id}
              size="16"
              avatarType="discs"
              shape="diamond"
            ></identicon-component>
          </span>`
        : html`<sl-icon
            name="${icon}"
            library="material"
            style="margin-right: 6px; font-size: 16px;"
          ></sl-icon>`}
      <span class="badge-label">${label}</span>
    </sl-tag>
  `;
};

// export const renderDate = function (timestamp: number) {
//   return html`<date-display .timestamp=${timestamp}></date-display>`;
// };

export const renderDate = function (timestamp: number) {
  if (timestamp == null || isNaN(timestamp)) return html`<span class="null-indicator">—</span>`;
  const date = new Date(Math.floor(timestamp / 1000));
  const now = new Date();
  const locale: Locale = getLocale();

  // If longer than a month ago, show full date
  if (now.getTime() - date.getTime() > 1000 * 60 * 60 * 24 * 30) {
    return html`<sl-format-date
      lang=${locale.split("-")[0]}
      date=${date}
      year="numeric"
      month="short"
      day="numeric"
    >
    </sl-format-date>`;
  }

  // Otherwise show "time ago"
  let timeAgoString = "";
  try {
    timeAgoString = formatTimeAgoShort(date, locale);
  } catch (e) {
    return html`<date-display .timestamp=${timestamp}></date-display>`;
  }
  const day = date.getDate();
  const monthName = date.toLocaleDateString(locale, { month: "long" });
  const year = date.getFullYear();
  const timeString = date.toLocaleTimeString(locale);

  return html`
    <sl-tooltip class="date-tooltip" placement="top" hoist>
      <div slot="content">${monthName} ${day}, ${year}<br />at ${timeString}</div>
      <span>${timeAgoString}</span>
    </sl-tooltip>
  `;
};

export const badge = (tx: any, tableType?: TableType) => {
  const { icon, label } = extractBadgeText(tx, tableType);

  return html`<sl-tag class="badge" title=${label}>
    <sl-icon style="font-size: 16px; margin-right: 6px;" library="material" name=${icon}></sl-icon>
    <span class="badge-label">${label}</span>
  </sl-tag>`;
};

/**
 * Get badge HTML and label text as a tuple
 * Useful when you need both the rendered badge and the label text (e.g., for filtering)
 *
 * @param tx - The transaction to get badge for
 * @returns Tuple of [HTML template, label string]
 */
export const badgeWithLabel = (
  tx: Transaction,
  tableType?: TableType
): [ReturnType<typeof badge>, string] => {
  const { icon, label } = extractBadgeText(tx, tableType);
  const badgeHtml = html`<sl-tag class="badge" title=${label}>
    <sl-icon style="font-size: 16px; margin-right: 6px;" library="material" name=${icon}></sl-icon>
    <span class="badge-label">${label}</span>
  </sl-tag>`;
  return [badgeHtml, label];
};

export const extractBadgeText = function (tx: Transaction, _tableType?: TableType) {
  const myPubKey = connectionService.client ? (connectionService.myPubKeyB64 ?? "") : "";
  // Lane-bridging Transfer Out: any ParkedSpend withdrawer in the flow beats an older RAVE
  // "Execute Agreement" leg so watch + history match the same label.
  const flowUnion = collectTransactionsInFlowTreeUnion(tx);
  const withdrawerPs = flowUnion.find(
    t =>
      isDetailsVariant(t.details, "ParkedSpend") &&
      t.details.ParkedSpend.ct_role_id === "withdrawer"
  );
  if (withdrawerPs) {
    let rawTitle = getSmartAgreementTitle(withdrawerPs);
    if (!isBridgingSmartAgreementRawTitle(rawTitle)) {
      const agreementTx =
        findAgreementTransactionInFlow(tx) ??
        flowUnion.find(t => getInteractionType(t) === "agreement") ??
        null;
      rawTitle = agreementTx ? getSmartAgreementTitle(agreementTx) : null;
    }
    if (isBridgingSmartAgreementRawTitle(rawTitle)) {
      return { icon: "box-arrow-up-right", label: getCopy("transfer-out") };
    }
  }
  const creditOrDebit = isCreditOrDebit(tx, myPubKey);
  const interactionType = getInteractionType(tx);
  const category = getInteractionCategory(tx);
  const stage = getTransactionType(tx);
  const isTrade = category === "trade";
  const isRave = stage === "RAVE";
  const isRequest = isRequestTransaction(tx);

  let typeLabel = interactionType === "agreement" ? "agreement" : category;
  let directionLabel = isRave
    ? "execute"
    : isTrade && !isRequest
      ? "2-way"
      : creditOrDebit === "credit"
        ? "inbound"
        : "outbound";
  let stageLabel = isRave
    ? "receipt"
    : stage === "Accept"
      ? "acceptance"
      : stage === "Reject"
        ? "reject"
        : stage === "Reclaim"
          ? ""
          : stage === "ParkedSpend"
            ? "parked-spend"
            : stage === "GroupedParked"
              ? "grouped-parked"
              : stage === "Commitment"
                ? "offer"
                : stage
                  ? stage.toLowerCase()
                  : "unknown";

  const isCounterProposal =
    stage === "Proposal" &&
    isDetailsVariant(tx.details, "Proposal") &&
    !!tx.details.Proposal.previous_proposal;

  if (isCounterProposal) {
    stageLabel = "counter-proposal";
  } else if (isRequest) {
    stageLabel = "request";
    if (isTrade) {
      typeLabel = interactionType === "agreement" ? "agreement" : "payment";
    } else {
      typeLabel = "";
    }
  }

  const lifecycleStates = [
    "proposal",
    "counter-proposal",
    "acceptance",
    "reject",
    "offer",
    "receipt",
  ];
  if (lifecycleStates.includes(stageLabel)) {
    stageLabel = "";
  }

  // RAVE + bridging: ParkedSpend withdrawer in union, or RAVE head with withdraw call_method (DNA title is display form).
  if (
    isRave &&
    myPubKey &&
    ((isBridgingSmartAgreementRawTitle(getSmartAgreementTitle(tx)) &&
      viewerIsBridgingTransferOutWithdrawerInFlow(tx, myPubKey)) ||
      raveBridgingWithdrawTransferOutBadge(tx, myPubKey))
  ) {
    return { icon: "box-arrow-up-right", label: getCopy("transfer-out") };
  }

  // RAVE: role-aware badge — show "Collect Agreement" when current user is receiver, "Execute Agreement" when executor
  if (isRave) {
    const isCollectByRequiredAction =
      isDetailsVariant(tx.details, "RAVE") && tx.details.RAVE.required_action === "CollectFromRAVE";
    const { receivers } = getSpendersAndReceivers(tx);
    const isReceiver = myPubKey && receivers.includes(myPubKey);
    const isExecutor = myPubKey && tx.creator === myPubKey;
    // Use required_action when set; otherwise use role so receiver always sees "Collect Agreement"
    const isCollect = isCollectByRequiredAction || (isReceiver && !isExecutor);
    directionLabel = isCollect ? "collect" : "execute";
    typeLabel = "agreement";
    stageLabel = "";
  }

  // GroupedParked: table-aware labels; optionally show "Collect" when user is receiver of an attached RAVE
  if (stage === "GroupedParked") {
    directionLabel = "execute";
    typeLabel = "agreement";
    stageLabel = "";
    const grouped = isDetailsVariant(tx.details, "GroupedParked") && tx.details.GroupedParked;
    if ((grouped as any)?.attached_transactions?.length && myPubKey) {
      const hasRaveWhereIAmReceiver = (grouped as any).attached_transactions.some(
        (att: Transaction) => {
          if (!isDetailsVariant(att.details, "RAVE")) return false;
          const { receivers } = getSpendersAndReceivers(att);
          return receivers.includes(myPubKey);
        }
      );
      if (hasRaveWhereIAmReceiver) directionLabel = "collect";
    }
  }

  /** Synthetic UI rows only; normal `Transaction` objects do not set this. */
  const isTransferIn = (tx as any)._isTransferInRequest;
  const isTransferOut =
    isDetailsVariant(tx.details, "ParkedSpend") &&
    tx.details.ParkedSpend.ct_role_id === "withdrawer";

  const isBridgingTransferInHistory =
    isBridgingTransferInCollectForBadge(tx, myPubKey || undefined) ||
    (!!myPubKey && flowUnion.some(t => isBridgingTransferInCollectForBadge(t, myPubKey)));

  const isBridging = isTransferIn || isTransferOut || isBridgingTransferInHistory;

  const labelParts: string[] = [];
  if (directionLabel && directionLabel !== "inbound" && directionLabel !== "outbound") {
    labelParts.push(getCopy(directionLabel, undefined, true));
  }
  labelParts.push(getCopy(typeLabel, undefined, true));
  if (stageLabel) {
    labelParts.push(getCopy(stageLabel, undefined, true));
  }
  let label = isTransferOut
    ? getCopy("transfer-out")
    : isBridgingTransferInHistory
      ? getCopy("transfer-in")
      : isTransferIn
        ? getCopy("transfer-in-request")
        : labelParts.join(" ");

  const isNonBridgingParkedBadge = !isTransferOut && !isBridgingTransferInHistory && !isTransferIn;
  if (stage === "Parked" && isNonBridgingParkedBadge) {
    label = getCopy("pre-authorized-agreement-badge", undefined, true);
  } else if (stage === "ParkedSpend" && isNonBridgingParkedBadge) {
    label = getCopy("pre-authorized-spend-agreement-badge", undefined, true);
  }

  // Determine icon
  let icon = "send_money";
  if (isTrade && !isRequest) {
    icon = "arrow-left-right";
  } else if (isBridging) {
    icon = isTransferOut ? "box-arrow-up-right" : "box-arrow-in-down-left";
  } else if (interactionType === "agreement") {
    icon = "folder";
  } else if (creditOrDebit === "debit") {
    icon = "box-arrow-right";
  } else {
    icon = "box-arrow-in-left";
  }

  return { icon, label };
};

export const extractNote = function (tx: Transaction): string | null {
  if (!tx) return "";

  // Try to get note from payload first
  const note = getNoteFromTransaction(tx);
  if (note) return note;

  // Fallback to smart agreement title
  const title = getSmartAgreementTitle(tx);
  if (!title) return "";
  const lanesResult = connectionService.unytStore?.lanes.get();
  const lanes = lanesResult?.status === "completed" ? (lanesResult.value as any[]) : undefined;
  return formatAgreementDisplayTitle(title, lanes, getLaneDefsFromTransaction(tx));
};

/** Use fewer chars to avoid text exceeding cell boundary: identicon(20)+gap(8)+padding(~24)+buffer */
const PARTIES_RESERVED_PX = 52;
/** Reserve width for "+N party/ies" suffix so contact name truncates and never overlaps */
const PARTIES_OTHER_PARTIES_RESERVED_PX = 48;
const PARTIES_CHAR_WIDTH = 9; /* wider to avoid cutoff; fonts vary */

export const renderParties = function (
  tx: Transaction,
  mobile: boolean = false,
  compact: boolean = false,
  partiesColWidth: number | null = null
) {
  const myPubKey = connectionService.client ? (connectionService.myPubKeyB64 ?? "") : null;

  const parties = getAllParties(tx);
  let otherParties = Array.from(parties).filter(p => p !== myPubKey);
  const interactionType = getInteractionType(tx);
  if (interactionType === "agreement" && myPubKey) {
    otherParties.push(myPubKey);
  }
  const firstOtherParty = otherParties[0];
  if (!firstOtherParty) {
    console.log("No other parties found");
    return html`<span>-</span>`;
  }
  /* Use fewer chars to avoid text exceeding cell boundary; 0.9 safety for padding/font variance */
  const reservedForSuffix = otherParties.length > 1 ? PARTIES_OTHER_PARTIES_RESERVED_PX : 0;
  const rawChars =
    partiesColWidth != null && partiesColWidth > 0
      ? Math.floor(
          ((partiesColWidth - PARTIES_RESERVED_PX - reservedForSuffix) / PARTIES_CHAR_WIDTH) * 0.9
        )
      : null;
  const identiconOnly = rawChars != null && rawChars <= 4 && window.innerWidth <= 600;
  const showName = !identiconOnly;
  const maxPubkeyChars = rawChars != null ? Math.max(4, rawChars) : null;
  const showPartyWord =
    !mobile && (partiesColWidth == null ? !compact : (maxPubkeyChars ?? 0) >= 12);
  return html`
    <div class="parties${identiconOnly ? " identicon-only" : ""}">
      <contact-label
        pubkey=${firstOtherParty}
        .showName=${showName}
        .compactPubkey=${maxPubkeyChars == null ? compact : false}
        .maxPubkeyChars=${maxPubkeyChars}
      ></contact-label>
      ${otherParties.length > 1
        ? html`
            <span class="other-parties">
              +${otherParties.length - 1}
              ${showPartyWord ? pluralize.default("party", otherParties.length - 1) : ""}
            </span>
          `
        : ""}
    </div>
  `;
};

export const renderSkeletonRows = function (rowCount: number, columnCount: number = 6) {
  return html`
    ${Array.from({ length: rowCount }).map(
      () => html`
        <tr class="skeleton-row">
          ${Array.from({ length: columnCount }).map(
            () => html`
              <td>
                <sl-skeleton
                  class="delayed"
                  effect="pulse"
                  style="width: 100%; height: 20px;"
                ></sl-skeleton>
              </td>
            `
          )}
        </tr>
      `
    )}
  `;
};

/**
 * Format transaction amount for display in tables
 * Inverts signs for Incoming transactions, shows as-is for Outgoing/Unknown.
 * Uses the first unit in the amount record (by unit index order) so that interactions
 * with amounts only in non-base units (e.g. HF) still show in the row.
 *
 * @param tx - The transaction to format
 * @param units - Array or Record of unit details (UnitDetail[] or Record<number, UnitDetail>)
 * @param tableType - Optional table type to determine direction ("action" = Incoming, "history" = Outgoing)
 * @returns HTML template for the formatted amount
 */
export const formatAmount = function (
  tx: Transaction,
  units: UnitDetail[] | Record<number, UnitDetail>,
  _tableType?: TableType
) {
  const myPubKey = connectionService.client?.myPubKey
    ? (connectionService.myPubKeyB64 ?? "")
    : null;

  const unitsArray = Array.isArray(units) ? units : Object.values(units);

  const amountEntries = tx.amount
    ? (Object.entries(tx.amount) as [string, string][]).sort(
        (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
      )
    : [];
  const nonZeroEntries = amountEntries.filter(([, val]) => val && parseFloat(val) !== 0);

  if (nonZeroEntries.length === 0) {
    return html`<div class="amount"><span class="null-indicator">—</span></div>`;
  }

  // Show only the first non-zero unit in the table row.
  const firstEntry = nonZeroEntries[0]!;
  const [firstKey, firstVal] = firstEntry;
  const firstUnitIndex = parseInt(firstKey, 10);
  const firstUnit = unitByIndex(firstUnitIndex, unitsArray);
  const baseSymbol = firstUnit ? firstUnit.unit_symbol : (unitsArray[0]?.unit_symbol ?? "Z");
  let baseAmount = firstVal;

  // Determine direction relative to the user to set the correct sign
  let decorator = "+";
  if (myPubKey) {
    const creditOrDebit = isCreditOrDebit(tx, myPubKey);
    decorator = creditOrDebit === "credit" ? "+" : "-";
  } else {
    const isRawNegative = baseAmount.startsWith("-");
    decorator = isRawNegative ? "-" : "+";

    if (
      isDetailsVariant(tx.details, "ParkedSpend") ||
      isDetailsVariant(tx.details, "GroupedParked")
    ) {
      decorator = isRawNegative ? "+" : "-";
    }
  }

  // Reclaim transactions are always positive.
  if (tx.tx_type === "Reclaim") {
    decorator = "+";
  }

  // Invert direction for Reject transactions, as they are the inverse of the original direction.
  if (tx.tx_type === "Reject") {
    decorator = decorator === "+" ? "-" : "+";
  }

  // Strip any existing sign for rendering
  if (baseAmount.startsWith("-") || baseAmount.startsWith("+")) {
    baseAmount = baseAmount.slice(1);
  }

  const isZero = parseFloat(baseAmount) === 0;
  const sign = isZero ? "" : decorator;
  const precision = getUnitPrecision(firstUnit);
  const formattedAmount = isZero ? baseAmount : formatNumberExact(baseAmount, precision);
  const extraUnits = nonZeroEntries.length - 1;

  const isTrade = getInteractionCategory(tx) === "trade";
  if (isTrade && extraUnits > 0) {
    const invertSign =
      isDetailsVariant(tx.details, "ParkedSpend") || isDetailsVariant(tx.details, "GroupedParked");
    const isReject = tx.tx_type === "Reject";
    const isReclaim = tx.tx_type === "Reclaim";

    let debitEntries: [string, string][] = [];
    let creditEntries: [string, string][] = [];
    for (const [key, val] of nonZeroEntries) {
      let rawNeg = val.startsWith("-");
      if (invertSign) rawNeg = !rawNeg;
      if (isReject) rawNeg = !rawNeg;
      const isNeg = isReclaim ? false : rawNeg;
      (isNeg ? debitEntries : creditEntries).push([key, val]);
    }

    if (myPubKey && tx.creator !== myPubKey && tx.counterparty?.includes(myPubKey)) {
      [debitEntries, creditEntries] = [creditEntries, debitEntries];
    }

    const renderGroup = (entries: [string, string][], groupIsNeg: boolean) => {
      const [firstKey, firstVal] = entries[0]!;
      const unit = unitByIndex(firstKey, unitsArray);
      const symbol = unit ? unit.unit_symbol : (unitsArray[0]?.unit_symbol ?? "Z");
      const absVal = firstVal.replace(/^[-+]/, "");
      const formatted = formatNumberExact(absVal, getUnitPrecision(unit));
      const entrySign = groupIsNeg ? "-" : "";
      const extra = entries.length - 1;
      return html`<span class="amount-text"
          >${entrySign}${formatted} <span class="unit-symbol">${symbol}</span></span
        >${extra > 0 ? html`<span class="other-amounts">+${extra}</span>` : ""}`;
    };

    return html`<div class="amount trade">
      ${debitEntries.length > 0 ? renderGroup(debitEntries, true) : ""}
      ${debitEntries.length > 0 && creditEntries.length > 0
        ? html`<sl-icon
            class="trade-separator"
            library="material"
            name="arrow-left-right"
          ></sl-icon>`
        : ""}
      ${creditEntries.length > 0 ? renderGroup(creditEntries, false) : ""}
    </div>`;
  }

  return html`<div class="amount">
    ${isZero
      ? html`<span class="null-indicator">—</span>`
      : html`
          <span class="amount-text"
            >${sign}${formattedAmount} <span class="unit-symbol">${baseSymbol}</span></span
          >
          ${extraUnits > 0
            ? html`<span class="other-amounts"
                >+${extraUnits} ${getCopy(extraUnits === 1 ? "unit" : "units")?.toLowerCase()}</span
              >`
            : ""}
        `}
  </div>`;
};

/** A fee is always a charge, so it carries no direction and no sign. */
export const formatFee = function (
  tx: Transaction,
  units: UnitDetail[] | Record<number, UnitDetail>
) {
  const unitsArray = Array.isArray(units) ? units : Object.values(units);
  const entries = feeEntries(tx.fee);

  if (entries.length === 0) {
    return html`<div class="amount"><span class="null-indicator">—</span></div>`;
  }

  const [firstKey, firstVal] = entries[0]!;
  const unit = unitByIndex(firstKey, unitsArray);
  // A unit the list does not hold is named, not borrowed: a charge under another
  // unit's symbol reads as money in a currency it is not.
  const symbol = unit ? unit.unit_symbol : `Unit ${firstKey}`;
  const formatted = formatNumberExact(firstVal.replace(/^[-+]/, ""), getUnitPrecision(unit));
  const extraUnits = entries.length - 1;

  return html`<div class="amount">
    <span class="amount-text">${formatted} <span class="unit-symbol">${symbol}</span></span>
    ${extraUnits > 0
      ? html`<span class="other-amounts"
          >+${extraUnits} ${getCopy(extraUnits === 1 ? "unit" : "units")?.toLowerCase()}</span
        >`
      : ""}
  </div>`;
};

/**
 * Return the first non-zero amount entry (sorted by unit index), falling
 * back to the first entry. Returns [unitIndexKey, amountValue] or undefined
 * when the transaction has no amount entries at all.
 */
export function getDisplayAmountEntry(tx: Transaction): [string, string] | undefined {
  const entries = tx.amount
    ? (Object.entries(tx.amount) as [string, string][]).sort(
        (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
      )
    : [];
  return entries.find(([, val]) => val && parseFloat(val) !== 0) ?? entries[0];
}

/**
 * Return the unit index that formatAmount would display for this transaction.
 * Picks the first non-zero unit (sorted by index), falling back to the first entry.
 */
export function getDisplayUnitIndex(tx: Transaction): string | undefined {
  return getDisplayAmountEntry(tx)?.[0];
}

/**
 * Ledger balance map used by {@link formatBalance}, or `null` when the UI would show "—".
 * Keeps history-table gating in sync with balance rendering (same rules, no HTML).
 */
export function getLedgerBalanceDataForDisplay(
  tx: Transaction,
  displayUnitIndex?: string
): Record<string, string> | null {
  // ParkedSpend withdrawer (bridging transfer out): post-spend balance is new_balance, not ledger.*
  if (
    isDetailsVariant(tx.details, "ParkedSpend") &&
    tx.details.ParkedSpend.ct_role_id === "withdrawer"
  ) {
    const nb = tx.details.ParkedSpend.new_balance;
    if (nb && typeof nb === "object") {
      const balanceData = nb as Record<string, string>;
      const entries = (Object.entries(balanceData) as [string, string][]).sort(
        (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
      );
      const hasUsableBalance =
        entries.length > 0 && entries.some(([, v]) => v != null && String(v).trim() !== "");
      if (hasUsableBalance) {
        return balanceData;
      }
    }
    return null;
  }

  if (getInteractionType(tx) === "agreement") {
    return null;
  }

  const viewerPubKeyB64 = connectionService.client
    ? (connectionService.myPubKeyB64 ?? "")
    : undefined;
  if (!isTransactionEndedForViewer(tx, viewerPubKeyB64, { applyAuthoredRules: true })) {
    const category = getInteractionCategory(tx);
    const showBalanceAtCommitment =
      tx.tx_type === "Commitment" && (category === "trade" || category === "payment");
    if (!showBalanceAtCommitment) {
      return null;
    }
  }

  let balanceData: Record<string, string> | null =
    (isDetailsVariant(tx.details, "Accept") ? tx.details.Accept.ledger.balance : null) ||
    (isDetailsVariant(tx.details, "Commitment") ? tx.details.Commitment.ledger.balance : null) ||
    (isDetailsVariant(tx.details, "Proposal") ? tx.details.Proposal.ledger.balance : null) ||
    (isDetailsVariant(tx.details, "Reclaim") ? tx.details.Reclaim.ledger.balance : null) ||
    (isDetailsVariant(tx.details, "Receipt") ? tx.details.Receipt.ledger.balance : null) ||
    (isDetailsVariant(tx.details, "Reject") ? tx.details.Reject.ledger.balance : null) ||
    null;

  const acceptNoBalance =
    (!balanceData ||
      Object.keys(balanceData).length === 0 ||
      !Object.values(balanceData).some(v => v != null && String(v).trim() !== "")) &&
    isDetailsVariant(tx.details, "Accept");
  const historyLen = tx.history?.length ?? 0;
  if (acceptNoBalance && historyLen > 0) {
    const myPubKey = connectionService.client ? (connectionService.myPubKeyB64 ?? "") : "";
    const isDebtor = myPubKey && isCreditOrDebit(tx, myPubKey) === "debit";
    if (isDebtor) {
      const commitmentInHistory = tx.history!.find(
        h => h.tx_type === "Commitment" && isDetailsVariant(h.details, "Commitment")
      );
      const commitmentBalance = commitmentInHistory?.details?.Commitment?.ledger?.balance;
      const commitmentHasBalance =
        commitmentBalance &&
        typeof commitmentBalance === "object" &&
        Object.keys(commitmentBalance).length > 0;
      if (commitmentHasBalance) {
        balanceData = commitmentBalance as Record<string, string>;
      } else if (commitmentInHistory) {
        const derivedUnit =
          Object.keys(tx.amount || {})
            .map(k => parseInt(k, 10))
            .sort((a, b) => a - b)[0]
            ?.toString() ?? "0";
        balanceData = { [displayUnitIndex ?? derivedUnit]: "0" };
      }
    }
    if (!balanceData || Object.keys(balanceData).length === 0) {
      const derivedUnit =
        Object.keys(tx.amount || {})
          .map(k => parseInt(k, 10))
          .sort((a, b) => a - b)[0]
          ?.toString() ?? "0";
      balanceData = { [displayUnitIndex ?? derivedUnit]: "0" };
    }
  }

  if (
    balanceData &&
    Object.keys(balanceData).length > 0 &&
    tx.tx_type === "Commitment" &&
    getInteractionCategory(tx) === "trade"
  ) {
    const debitKeys = Object.entries(tx.amount || {})
      .filter(([, v]) => v && parseFloat(v) < 0)
      .map(([k]) => k);
    const missingDebitKeys = debitKeys.filter(k => !(k in balanceData!));
    if (missingDebitKeys.length > 0) {
      balanceData = { ...balanceData };
      for (const k of missingDebitKeys) {
        balanceData[k] = "0";
      }
    }
  }

  const noUsableBalance =
    !balanceData ||
    Object.keys(balanceData).length === 0 ||
    !Object.values(balanceData).some(v => v != null && String(v).trim() !== "");
  if (
    noUsableBalance &&
    !isDetailsVariant(tx.details, "Accept") &&
    (isTransactionEndedForViewer(tx, viewerPubKeyB64, { applyAuthoredRules: true }) ||
      tx.tx_type === "Commitment")
  ) {
    const tradeDebitKeys =
      tx.tx_type === "Commitment" && getInteractionCategory(tx) === "trade"
        ? Object.entries(tx.amount || {})
            .filter(([, v]) => v && parseFloat(v) < 0)
            .map(([k]) => k)
        : [];

    if (tradeDebitKeys.length > 0) {
      balanceData = Object.fromEntries(tradeDebitKeys.map(k => [k, "0"]));
    } else {
      const derivedUnit =
        Object.keys(tx.amount || {})
          .map(k => parseInt(k, 10))
          .sort((a, b) => a - b)[0]
          ?.toString() ?? "0";
      balanceData = { [displayUnitIndex ?? derivedUnit]: "0" };
    }
  }

  if (!balanceData) {
    return null;
  }

  const entries = (Object.entries(balanceData) as [string, string][]).sort(
    (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
  );

  const hasUsableBalance =
    entries.length > 0 && entries.some(([, v]) => v != null && String(v).trim() !== "");
  if (!hasUsableBalance) {
    return null;
  }

  return balanceData;
}

/**
 * For trade legs (Receipt / Commitment), return only the units that this leg
 * settles: positive-amount units for Receipts (credit), negative for
 * Commitments (debit). Returns `null` for non-trade transactions so callers
 * fall back to the generic "all non-zero units" filter.
 */
function getTradeLegUnits(tx: Transaction): Set<string> | null {
  if (getInteractionCategory(tx) !== "trade") return null;
  if (tx.tx_type === "Receipt") {
    const positiveUnits = Object.entries(tx.amount || {})
      .filter(([, v]) => v && parseFloat(v) > 0)
      .map(([k]) => k);
    return positiveUnits.length > 0 ? new Set(positiveUnits) : null;
  }
  if (tx.tx_type === "Commitment") {
    const negativeUnits = Object.entries(tx.amount || {})
      .filter(([, v]) => v && parseFloat(v) < 0)
      .map(([k]) => k);
    return negativeUnits.length > 0 ? new Set(negativeUnits) : null;
  }
  return null;
}

/** True when {@link formatBalance} would render a numeric balance (not "—"). */
export function transactionHasDisplayableLedgerBalance(
  tx: Transaction,
  displayUnitIndex?: string
): boolean {
  const balanceData = getLedgerBalanceDataForDisplay(tx, displayUnitIndex);
  if (!balanceData) return false;
  return true;
}

/**
 * Show the ending ledger balance after a transaction.
 * Agreements (Parked, RAVE, GroupedParked, non-withdrawer ParkedSpend) display a null dash.
 * ParkedSpend withdrawer uses `new_balance`; Reclaim uses `details.Reclaim.ledger.balance` when present.
 * When displayUnitIndex is provided, shows the balance for that specific unit
 * (guaranteeing alignment with the Amounts column).
 */
export const formatBalance = function (
  tx: Transaction,
  units: UnitDetail[] | Record<number, UnitDetail>,
  displayUnitIndex?: string
) {
  const nullDash = html`<span class="null-indicator">—</span>`;

  const balanceData = getLedgerBalanceDataForDisplay(tx, displayUnitIndex);
  if (!balanceData) {
    return html`<div class="amount">${nullDash}</div>`;
  }

  const unitsArray = Array.isArray(units) ? units : Object.values(units);

  const tradeLeg = getTradeLegUnits(tx);
  const affectedUnits =
    tradeLeg ??
    new Set(
      Object.entries(tx.amount || {})
        .filter(([, v]) => v && parseFloat(v) !== 0)
        .map(([k]) => k)
    );

  const allEntries = (Object.entries(balanceData) as [string, string][]).sort(
    (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
  );
  const entries =
    affectedUnits.size > 0 ? allEntries.filter(([k]) => affectedUnits.has(k)) : allEntries;
  if (entries.length === 0) {
    return html`<div class="amount">${nullDash}</div>`;
  }

  const targetEntry =
    displayUnitIndex !== undefined
      ? entries.find(([k]) => k === displayUnitIndex) || entries[0]!
      : entries[0]!;

  const renderEntry = (key: string, val: string) => {
    const unit = unitByIndex(key, unitsArray);
    if (!unit?.unit_symbol) return html`<span class="null-indicator">—</span>`;
    const sym = unit.unit_symbol;
    const neg = val.startsWith("-");
    const explicit = val.startsWith("-") || val.startsWith("+");
    const raw = explicit ? val.slice(1) : val;
    // String-based formatting to avoid parseFloat precision artifacts; capped to unit's configured decimal places.
    const fmt = formatNumberExact(raw, getUnitPrecision(unit));
    const signed = neg ? `-${fmt}` : val.startsWith("+") ? `+${fmt}` : fmt;
    return html`<span class="amount-text">${signed} <span class="unit-symbol">${sym}</span></span>`;
  };

  const [targetKey] = targetEntry;
  const secondaryEntries = entries.filter(([k]) => k !== targetKey);

  if (secondaryEntries.length === 0) {
    return html`<div class="amount">${renderEntry(targetEntry[0], targetEntry[1])}</div>`;
  }

  return html`<div class="balance-units">
    <div class="amount">${renderEntry(targetEntry[0], targetEntry[1])}</div>
    ${secondaryEntries.map(
      ([k, v]) => html`<div class="amount balance-secondary">${renderEntry(k, v)}</div>`
    )}
  </div>`;
};

/**
 * Format transfer-in request amount for display in tables
 * Transfer-in request amounts are stored as Record<string, string> where keys are unit indices
 *
 * @param amount - The amount record from TransferInRequest
 * @param units - Array or Record of unit details (UnitDetail[] or Record<number, UnitDetail>)
 * @returns HTML template for the formatted amount
 */
export const formatTransferInRequestAmount = function (
  amount: Record<string, string>,
  units: UnitDetail[] | Record<number, UnitDetail>
) {
  const unitsArray = Array.isArray(units) ? units : Object.values(units);

  // Get the first amount entry (typically there's only one)
  const amountEntries = Object.entries(amount);
  const firstEntry = amountEntries[0];
  if (!firstEntry) {
    return html`<div class="amount"><span class="null-indicator">—</span></div>`;
  }

  const [firstKey, firstValue] = firstEntry;
  const unit = unitByIndex(firstKey, unitsArray);
  const base_symbol = unit?.unit_symbol || "Z";

  // Format the amount (remove any existing sign, we'll add our own)
  let base_amount = firstValue || "0";
  let decorator = "+"; // Transfer-in requests are incoming, so positive

  // Strip the sign from base_amount if it exists for rendering
  if (base_amount.startsWith("-")) {
    base_amount = base_amount.slice(1);
  } else if (base_amount.startsWith("+")) {
    base_amount = base_amount.slice(1);
  }

  const isZero = parseFloat(base_amount) === 0;
  const sign = isZero ? "" : decorator;
  const formattedAmount = isZero
    ? base_amount
    : formatNumberExact(base_amount, getUnitPrecision(unit));

  return html`<div class="amount">
    ${isZero
      ? html`<span class="null-indicator">—</span>`
      : html`
          <span class="amount-text"
            >${sign}${formattedAmount} <span class="unit-symbol">${base_symbol}</span></span
          >
        `}
  </div>`;
};

let _measureCtx: CanvasRenderingContext2D | null = null;

/**
 * Prevents CSS text-overflow: ellipsis from producing truncated text that is
 * wider than the original (eg: "2…" insead of "2h"). Adds .smart-clip to cells
 * where the hidden overflow is narrower than the "…" character itself.
 * NB: *Must be called after* each render (e.g. from updated()).
 */
export function adjustSmartEllipsis(root: ShadowRoot | HTMLElement): void {
  const cells = root.querySelectorAll<HTMLElement>(
    ".transactions-table td:not(.c_note) .cell-content"
  );
  if (!cells.length) return;

  if (!_measureCtx) _measureCtx = document.createElement("canvas").getContext("2d");
  const ctx = _measureCtx!;

  for (const el of cells) {
    el.classList.remove("smart-clip");

    const overflow = el.scrollWidth - el.clientWidth;
    if (overflow <= 0) continue;

    ctx.font = getComputedStyle(el).font;
    const ellipsisWidth = ctx.measureText("\u2026").width;

    if (overflow <= ellipsisWidth) {
      el.classList.add("smart-clip");
    }
  }
}
