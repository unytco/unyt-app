import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { CurrencyItem, LaneDraft, UnytTypeUI } from "../../../../services/db/lane-db";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { getCopy } from "../../../../copy/copy";
import { getUnitTypeCopy } from "../../../../copy/unit-types";
import type { UnitConfigModalData } from "../../../../types/lane";
import { KeyboardSubmitController } from "../../../../utils/keyboard-submit-controller";

import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "../../../modals/unit-config-modal";

@customElement("lane-wizard-unit-definitions")
export class LaneWizardUnitDefinitions extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private unitModalOpen: boolean = false;
  @state() private editingUnitIndex: number | null = null;
  @state() private unitModalData: UnitConfigModalData | null = null;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => true,
    onSubmit: () => this.handleSubmit(),
  });

  private handleSubmit(): void {
    if (this.draft.serviceUnits.length > 0) {
      this.dispatchEvent(new CustomEvent("next-step"));
    }
  }

  private convertToBackendUnitType(unitType: UnytTypeUI): any {
    switch (unitType.type) {
      case "MonetaryUnit":
        return {
          MonetaryUnit: { precision: unitType.precision, is_external: unitType.is_external },
        };
      case "MeasurementUnit":
        return { MeasurementUnit: { precision: unitType.precision } };
      case "RatedUnit":
        return {
          RatedUnit: { range: unitType.range || null, summary_function: unitType.summary_function },
        };
      case "NameableUnit":
        return {
          NameableUnit: {
            dictionary: unitType.dictionary,
            carry_forward: unitType.carry_forward,
            ...(unitType.expiration_duration != null
              ? { expiration_duration: unitType.expiration_duration }
              : {}),
          },
        };
      default:
        return { MonetaryUnit: { precision: 6, is_external: false } };
    }
  }

  private convertToUIUnitType(backendType: any): UnytTypeUI {
    const typeName = Object.keys(backendType)[0];
    if (!typeName) {
      return { type: "MonetaryUnit", precision: 6, is_external: false };
    }

    const props = backendType[typeName];

    switch (typeName) {
      case "MonetaryUnit":
        return { type: "MonetaryUnit", precision: props.precision, is_external: props.is_external };
      case "MeasurementUnit":
        return { type: "MeasurementUnit", precision: props.precision };
      case "RatedUnit":
        return { type: "RatedUnit", range: props.range, summary_function: props.summary_function };
      case "NameableUnit": {
        const dict = props.dictionary ?? {};
        const dictionary: Record<string, { name: string; badge?: string }> = {};
        for (const [k, v] of Object.entries(dict)) {
          if (typeof v === "string") {
            dictionary[k] = { name: v };
          } else if (v && typeof v === "object" && "name" in (v as object)) {
            const entry = v as { name: string; badge?: string };
            dictionary[k] = {
              name: entry.name,
              ...(entry.badge ? { badge: entry.badge } : {}),
            };
          }
        }
        return {
          type: "NameableUnit",
          dictionary,
          carry_forward: props.carry_forward !== false,
          ...(props.expiration_duration != null
            ? { expiration_duration: props.expiration_duration }
            : {}),
        };
      }
      default:
        return { type: "MonetaryUnit", precision: 6, is_external: false };
    }
  }

  private openAddUnitModal() {
    this.editingUnitIndex = null;
    this.unitModalData = {
      unit_symbol: "USD",
      unit_name: "US Dollar",
      unit_description: "United States Dollar",
      unit_color: "#b2d680",
      unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
    };
    this.unitModalOpen = true;
  }

  private openEditUnitModal(index: number) {
    const unit = this.draft.serviceUnits[index];
    if (!unit) return;

    this.editingUnitIndex = index;
    this.unitModalData = {
      unit_symbol: unit.shortCode,
      unit_name: unit.name,
      unit_description: unit.description || "",
      unit_color: unit.unit_color || "#02b4b3",
      unit_type: this.convertToBackendUnitType(unit.unit_type),
    };
    this.unitModalOpen = true;
  }

  private handleUnitModalClose() {
    this.unitModalOpen = false;
    this.editingUnitIndex = null;
    this.unitModalData = null;
  }

  private handleSaveUnitFromModal(e: CustomEvent) {
    const unitData = e.detail.unit as UnitConfigModalData;

    const currencyItem: CurrencyItem = {
      shortCode: unitData.unit_symbol,
      name: unitData.unit_name,
      description: unitData.unit_description,
      unit_color: unitData.unit_color,
      unit_type: this.convertToUIUnitType(unitData.unit_type),
    };

    let updatedUnits;
    if (this.editingUnitIndex !== null) {
      updatedUnits = this.draft.serviceUnits.map((u, i) =>
        i === this.editingUnitIndex ? currencyItem : u
      );
    } else {
      updatedUnits = [...this.draft.serviceUnits, currencyItem];
    }

    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: {
          ...this.draft,
          serviceUnits: updatedUnits,
        },
      })
    );

    this.handleUnitModalClose();
  }

  private removeServiceUnit(index: number): void {
    const updatedUnits = [...this.draft.serviceUnits];
    updatedUnits.splice(index, 1);

    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: {
          ...this.draft,
          serviceUnits: updatedUnits,
        },
      })
    );
  }

  override render() {
    return html`
      <div class="unit-definitions step-content">
        <div class="section units-section">
          <div class="section-header">
            <h3>${getCopy("unit-definitions")}</h3>
            <sl-button variant="primary" size="medium" @click=${this.openAddUnitModal}>
              <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
              ${getCopy("add-unit")}
            </sl-button>
          </div>
          <div class="units-table-container">
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Color</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${this.draft.serviceUnits.map(
                  (unit, index) => html`
                    <tr class="unit-row" @click=${() => this.openEditUnitModal(index)}>
                      <td>
                        <strong>${unit.shortCode || "—"}</strong>
                      </td>
                      <td>${unit.name || "—"}</td>
                      <td>
                        <span class="type-badge">${getUnitTypeCopy(unit.unit_type.type)}</span>
                      </td>
                      <td>
                        <div
                          class="color-indicator"
                          style="background-color: ${unit.unit_color || "#02b4b3"};"
                        ></div>
                      </td>
                      <td class="actions-cell">
                        ${index > 0
                          ? html`
                              <sl-button
                                variant="danger"
                                size="small"
                                @click=${(e: Event) => {
                                  e.stopPropagation();
                                  this.removeServiceUnit(index);
                                }}
                              >
                                <sl-icon library="material" name="trash"></sl-icon>
                              </sl-button>
                            `
                          : html`<div
                              style="text-align: center; width: 100%; color: var(--sl-color-neutral-500); padding-right: 12px;"
                            >
                              --
                            </div>`}
                      </td>
                    </tr>
                  `
                )}
              </tbody>
            </table>
            ${this.draft.serviceUnits.length === 0
              ? html`
                  <div class="empty-state">
                    <sl-icon
                      name="box"
                      style="font-size: 3rem; color: var(--sl-color-neutral-400);"
                    ></sl-icon>
                    <p>${getCopy("no-service-units-added")}</p>
                  </div>
                `
              : ""}
          </div>
        </div>
      </div>

      <unit-config-modal
        .open=${this.unitModalOpen}
        .unitData=${this.unitModalData}
        .mode=${this.editingUnitIndex !== null ? "edit" : "add"}
        .typeEditable=${true}
        @close=${this.handleUnitModalClose}
        @save-unit=${this.handleSaveUnitFromModal}
      ></unit-config-modal>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .unit-definitions {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
      }

      .unit-definitions.step-content {
        flex: 1;
        min-height: 100%;
      }

      .section {
        background: var(--sl-color-neutral-700);
        border-radius: var(--sl-border-radius-medium);
        padding: 1.25rem;
        margin: 1rem 0;
        border: 1px solid var(--sl-color-neutral-600);
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .section-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 1rem;
        border-bottom: 1px solid var(--sl-color-neutral-600);
        padding-bottom: 0.75rem;
        margin-bottom: 0.25rem;
      }

      .section-header h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 500;
        color: var(--sl-color-neutral-200);
      }

      .units-table-container {
        border-radius: var(--sl-border-radius-medium);
        overflow-x: auto;
        background: var(--unyt-table-bg);
      }

      table {
        width: 100%;
        border-collapse: collapse;
        margin-bottom: 0;
      }

      thead {
        background: var(--sl-color-neutral-700);
      }

      th {
        padding: 1rem;
        text-align: left;
        font-weight: 600;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-900);
        border-bottom: 2px solid var(--sl-color-neutral-600);
      }

      .unit-row {
        cursor: pointer;
        transition: background-color 0.2s ease;
      }

      .unit-row:hover {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
      }

      td {
        padding: 1rem;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-900);
        border-bottom: 1px solid var(--sl-color-neutral-700);
      }

      .unit-row:last-child td {
        border-bottom: none;
      }

      .type-badge {
        display: inline-block;
        padding: 0.25rem 0.75rem;
        background: var(--unyt-primary-badge-bg);
        border: 1px solid var(--sl-color-primary-600);
        color: white;
        border-radius: var(--sl-border-radius-small);
        font-size: 0.75rem;
        font-weight: 500;
        text-transform: uppercase;
      }

      .color-indicator {
        width: 1.5rem;
        height: 1.5rem;
        border-radius: var(--sl-border-radius-small);
        border: 1px solid var(--sl-color-neutral-500);
      }

      .actions-cell {
        width: 50px;
        text-align: right;
      }

      .actions-cell sl-button::part(base) {
        border: 1px solid var(--sl-color-danger-600);
        background: transparent;
        color: var(--sl-color-danger-600);
      }

      .actions-cell sl-button:hover::part(base) {
        background: var(--sl-color-danger-50);
      }

      .empty-state {
        padding: 2rem;
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.75rem;
        color: var(--sl-color-neutral-500);
        font-style: italic;
        font-size: 14px;
      }
    `,
    customStyles,
  ];
}
