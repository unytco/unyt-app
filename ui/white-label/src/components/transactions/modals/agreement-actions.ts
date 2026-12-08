import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { getCopy } from "../../../copy/copy";
// import { laneService } from "../../../services";
import { renderDate } from "../shared/shared-render";
import { connectionService } from "../../../services";
import { SmartAgreement } from "../../../types/agreement";
import { LiveLitElement } from "../../../services/client/signal-store/store";

@customElement("agreement-actions")
export class SelectStructuredTransaction extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: String }) mode: "send" | "collect" | "execute" | null = null;
  @state() private filterChars: string = "";
  @state() private _isConnected: boolean = false;

  get systemAgreementsRes() {
    if (!this._isConnected || !this.isOpen) return { status: "pending" };
    let systemAgreementsRes = connectionService.unytStore?.laneAgreements.get();
    // console.log("System agreements from store:", systemAgreementsRes);
    return systemAgreementsRes;
  }

  get publicAgreementsRes() {
    if (!this._isConnected || !this.isOpen) return { status: "pending" };
    return connectionService.unytStore?.publicAgreements.get();
  }

  get privateAgreementsRes() {
    if (!this._isConnected || !this.isOpen) return { status: "pending" };
    return connectionService.unytStore?.privateAgreements.get();
  }

  private _handleDialogOpen() {}

  private _handleDialogClose() {
    // console.log("Dialog closed from transfer-credits");
    // Dialog closed
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  override connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  static override styles = [
    sharedStyles,
    css`
      sl-dialog {
        border-radius: var(--sl-border-radius-large);
      }

      sl-dialog::part(panel) {
        min-width: 700px;
        max-width: 95vw;
        width: fit-content;
        margin-top: 120px;
        margin-bottom: 100px;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
          margin-top: 0;
          margin-bottom: 0;
        }
      }

      sl-dialog::part(header) {
        border-radius: var(--sl-border-radius-large) var(--sl-border-radius-large) 0 0;
        border-bottom: none;
      }
      sl-dialog::part(footer) {
        border-radius: 0 0 var(--sl-border-radius-large) var(--sl-border-radius-large);
      }
      p {
        font-size: 16px;
        font-weight: 276;
        font-style: italic;
        color: var(--sl-color-neutral-900);
      }
      h1 {
        font-weight: 400;
        font-size: 20px;
        color: var(--sl-color-neutral-900);
      }
      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      ul {
        display: flex;
        flex-direction: column;
        gap: 8px;
        list-style: none;
        padding: 0;
        margin: 0;
      }

      li {
        display: flex;
        justify-content: space-between;
        align-items: center;
        color: var(--sl-color-neutral-500);
      }

      .agreement-title {
        color: var(--sl-color-neutral-900);
      }

      .header-label {
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        padding-right: 2rem;
      }

      #filterInput {
        width: 300px;
      }

      #filterInput::part(suffix) {
        cursor: pointer;
      }

      sl-button[variant="neutral"]::part(base) {
        background-color: var(--sl-color-neutral-0);
      }

      sl-button[variant="neutral"]::part(base):hover {
        background-color: var(--sl-color-neutral-100);
      }

      .dialog-footer {
        display: flex;
        justify-content: flex-end;
        align-items: center;
      }

      .action-column {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .interact-buttons-column {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .fulfilled-agreement {
        opacity: 0.6;
        color: var(--sl-color-neutral-500);
      }

      .fulfilled-agreement .agreement-title {
        color: var(--sl-color-neutral-500);
      }

      sl-button[disabled] {
        opacity: 0.5;
      }
    `,
    customStyles,
  ];

  renderExecuteButton(agreement: SmartAgreement) {
    if (this.mode && this.mode !== "execute") return html``;
    const isAuthorized =
      (agreement.executor_rules as any) === "Any" ||
      (agreement.executor_rules as any)["AuthorizedExecutor"] ==
        (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "");
    if (!isAuthorized) {
      return html``; // Skip rendering button if not authorized
    }
    return html`
      <sl-button
        size="small"
        variant="primary"
        ?disabled=${agreement.fulfilled}
        @click=${() => {
          if (agreement.fulfilled) return; // Prevent action if fulfilled
          // dispatch an event to open the agreement execution dialog
          this.dispatchEvent(
            new CustomEvent("act-on-agreement", {
              bubbles: true,
              composed: true,
              detail: { agreement, role: "executor" },
            })
          );
        }}
      >
        ${getCopy("execute")}
      </sl-button>
    `;
  }
  renderAgreementActions(agreement: any) {
    const sendRoles = ["sender", "spender", "sender_agent", "withdrawer", "oracle"];
    const collectRoles = ["receiver", "payee", "depositor", "receiver_agent"];

    return html`
      ${agreement.roles?.map((role: any) => {
        const roleId = (role.ct_role_id || role.id || "").toLowerCase();
        if (this.mode === "send" && !sendRoles.some(r => roleId.includes(r))) return html``;
        if (this.mode === "collect" && !collectRoles.some(r => roleId.includes(r))) return html``;

        const isAuthorized =
          role.qualification === "Any" ||
          (role.qualification["Authorized"] &&
            role.qualification["Authorized"].includes(
              this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""
            ));
        if (!isAuthorized) {
          return html``; // Skip rendering button if not authorized
        }
        return html`
          <sl-button
            size="small"
            variant="primary"
            ?disabled=${agreement.fulfilled}
            @click=${() => {
              if (agreement.fulfilled) return; // Prevent action if fulfilled
              // dispatch an event to open the agreement execution dialog
              this.dispatchEvent(
                new CustomEvent("act-on-agreement", {
                  bubbles: true,
                  composed: true,
                  detail: { agreement, role },
                })
              );
            }}
          >
            ${agreement.fulfilled
              ? `${role.display_name || role.ct_role_id || role.id || "Unknown Role"} (${getCopy(
                  "fulfilled"
                )})`
              : role.display_name || role.ct_role_id || role.id || "Unknown Role"}
          </sl-button>
        `;
      })}
    `;
  }

  private checkIAmListed = (t: SmartAgreement) => {
    // return any where I am listed in a role
    const allRoles = t?.roles || [];
    let iAmListed = false;
    // check executor rules
    //@ts-ignore
    if (t.executor_rules == "Any") {
      iAmListed = true;
      //@ts-ignore
    } else if (
      (t.executor_rules as any)?.["AuthorizedExecutor"] ==
      (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")
    ) {
      iAmListed = true;
    }
    if (!iAmListed) {
      allRoles.forEach((role: any) => {
        if (role.qualification == "KYC") {
          // update in the future
          iAmListed = false;
        } else if (role.qualification === "Any") {
          iAmListed = true;
        } else if (
          role.qualification["Authorized"].includes(
            this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""
          )
        ) {
          iAmListed = true;
        }
      });
    }
    return iAmListed;
  };

  private isRelevantForMode = (agreement: SmartAgreement) => {
    if (!this.mode) return this.checkIAmListed(agreement);

    if (this.mode === "execute") {
      return (
        (agreement.executor_rules as any) === "Any" ||
        (agreement.executor_rules as any)["AuthorizedExecutor"] ==
          (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")
      );
    }

    const sendRoles = ["sender", "spender", "sender_agent", "withdrawer", "oracle"];
    const collectRoles = ["receiver", "payee", "depositor", "receiver_agent"];
    const relevantRoles = this.mode === "send" ? sendRoles : collectRoles;

    return (
      agreement.roles?.some((role: any) => {
        const roleId = (role.ct_role_id || role.id || "").toLowerCase();
        if (!relevantRoles.some(r => roleId.includes(r))) return false;

        return (
          role.qualification === "Any" ||
          (role.qualification["Authorized"] &&
            role.qualification["Authorized"].includes(
              this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""
            ))
        );
      }) || false
    );
  };

  override render() {
    const res0 =
      this.systemAgreementsRes?.status === "completed"
        ? ((this.systemAgreementsRes as any).value as SmartAgreement[][])
        : [];

    // console.log("System agreements from store for rendering:", res0);

    const res1 =
      this.publicAgreementsRes?.status === "completed"
        ? ((this.publicAgreementsRes as any).value as SmartAgreement[][])
        : [];
    const res2 =
      this.privateAgreementsRes?.status === "completed"
        ? ((this.privateAgreementsRes as any).value as SmartAgreement[][])
        : [];
    // console.log("Public agreements from store:", res1, this.publicAgreementsRes);

    let allFulfilledAgreements: SmartAgreement[] = [];
    let systemAgreements: SmartAgreement[] = res0
      .map((t: any[]) => t[t.length - 1])
      .filter((t: SmartAgreement) => {
        return this.isRelevantForMode(t);
      })
      .filter((t: SmartAgreement) => {
        if (t.fulfilled) allFulfilledAgreements.push(t);
        return !t.fulfilled;
      });
    // console.log(`System agreements after filtering for rendering:`, systemAgreements);

    let publicAgreements: SmartAgreement[] = res1
      .map((t: any[]) => t[t.length - 1])
      .filter((t: SmartAgreement) => {
        return this.isRelevantForMode(t);
      })
      .filter((t: SmartAgreement) => {
        if (t.fulfilled) allFulfilledAgreements.push(t);
        return !t.fulfilled;
      });
    const privateAgreements: SmartAgreement[] = res2
      .map((t: any[]) => t[t.length - 1])
      .filter((t: SmartAgreement) => {
        // with no tags
        if (t.tags.length > 0) return false;
        return this.isRelevantForMode(t);
      })
      .filter((t: SmartAgreement) => {
        if (t.fulfilled) allFulfilledAgreements.push(t);
        return !t.fulfilled;
      });

    // Filter out template agreements and mark them as fulfilled
    const exampleAgreements = publicAgreements
      .filter((agreement: SmartAgreement) =>
        agreement.tags.some(tag => (tag as any).Public === "example")
      )
      .map((agreement: SmartAgreement) => ({ ...agreement, fulfilled: true }));

    // Keep only non-example agreements
    publicAgreements = publicAgreements.filter(
      (agreement: SmartAgreement) => !agreement.tags.some(tag => (tag as any).Public === "example")
    );

    let newSortedAgreements = {
      system: systemAgreements,
      public: publicAgreements,
      private: privateAgreements,
      Examples: exampleAgreements,
      // fulfilled: allFulfilledAgreements,
    };

    const sortedAgreements = newSortedAgreements;
    // console.log("Agreements from store for rendering:", sortedAgreements);

    const getHeaderLabel = () => {
      if (this.mode === "send") return getCopy("send-to-agreement");
      if (this.mode === "collect") return getCopy("collect");
      if (this.mode === "execute") return getCopy("execute");
      return getCopy("agreement-actions-header");
    };

    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
      >
        <div slot="label" class="header-label">
          <span>${getHeaderLabel()}</span>
          <sl-input
            id="filterInput"
            type="text"
            placeholder="${getCopy("search-agreements-placeholder")}"
            size="small"
            pill
            @input=${(e: CustomEvent) => {
              this.filterChars = (e.target as HTMLInputElement).value;
            }}
          >
            <sl-icon slot="prefix" name="search" library="material"></sl-icon>
            <sl-icon
              slot="suffix"
              name="close"
              library="material"
              @click=${() => {
                this.filterChars = "";
                (this.shadowRoot?.getElementById("filterInput") as HTMLInputElement).value = "";
              }}
            ></sl-icon>
          </sl-input>
        </div>
        <div class="dialog-content">
          <div>
            ${Object.keys(sortedAgreements).map(
              (key: string) => html`
                <h1>${getCopy(key, undefined, true)}</h1>
                <table>
                  <thead>
                    <tr>
                      <th>${getCopy("id")}</th>
                      <th>${getCopy("agree")}</th>
                      <th>${getCopy("version")}</th>
                      <th class="created-column">${getCopy("created")}</th>
                      ${this.mode === "execute" || !this.mode
                        ? html`<th>${getCopy("execute")}</th>`
                        : html``}
                      ${this.mode === "send" || this.mode === "collect"
                        ? html`<th>${getCopy("action")}</th>`
                        : !this.mode
                          ? html`<th>${getCopy("interact-as")}</th>`
                          : html``}
                    </tr>
                  </thead>
                  <tbody>
                    ${(sortedAgreements as any)[key].length > 0
                      ? (sortedAgreements as any)[key].map(
                          (agreement: SmartAgreement) => html`
                            ${agreement.title
                              .toLowerCase()
                              .includes(this.filterChars.toLowerCase()) ||
                            agreement.id.includes(this.filterChars)
                              ? html`
                                  <tr>
                                    <td>
                                      <identicon-component
                                        pubkey=${agreement.id}
                                        size="20"
                                        avatarType="discs"
                                        shape="square"
                                      ></identicon-component>
                                    </td>
                                    <td>
                                      <span class="agreement-title">${agreement.title}</span>
                                    </td>
                                    <td>${agreement.version}</td>
                                    <td>${renderDate(agreement.published_at)}</td>
                                    ${this.mode === "execute" || !this.mode
                                      ? html`
                                          <td>
                                            <div class="execute-button-column">
                                              ${this.renderExecuteButton(agreement)}
                                            </div>
                                          </td>
                                        `
                                      : html``}
                                    ${this.mode === "send" || this.mode === "collect"
                                      ? html`
                                          <td>
                                            <div class="interact-buttons-column">
                                              ${this.renderAgreementActions(agreement)}
                                            </div>
                                          </td>
                                        `
                                      : !this.mode
                                        ? html`
                                            <td>
                                              <div class="interact-buttons-column">
                                                ${this.renderAgreementActions(agreement)}
                                              </div>
                                            </td>
                                          `
                                        : html``}
                                  </tr>
                                `
                              : ""}
                          `
                        )
                      : html`<tr>
                          <td
                            colspan="6"
                            style="text-align: center; padding: 2rem; color: var(--sl-color-neutral-500);"
                          >
                            ${getCopy("no")} ${key} ${getCopy("templates-available")}
                          </td>
                        </tr>`}
                  </tbody>
                </table>
              `
            )}
          </div>
        </div>
      </sl-dialog>
    `;
  }
}
