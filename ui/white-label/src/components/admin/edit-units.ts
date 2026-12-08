import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { getCopy } from "../../copy/copy";
import { adminEditModalStyles } from "./admin-edit-modal.styles";
import { getUnitTypeCopy } from "../../copy/unit-types";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { UnitDetail, getUnytTypeName, UnitConfigModalData } from "../../types/lane";
import { AsyncResult } from "@tnesh-stack/signals";
import { connectionService } from "../../services";
import "../modals/unit-config-modal";

@customElement("edit-units")
export class EditUnits extends LiveLitElement {
  @property({ type: Boolean }) isOpen = false;
  /** When true, load all global units (prototype Global Admin); no add/remove rows; save emits save-global-units. */
  @property({ type: Boolean, attribute: "global-mode" }) globalMode = false;
  @property({ type: Object }) draft: any = {
    definition: {
      service_units: {},
    },
    basic_properties: {},
  };
  @state() private _isConnected: boolean = false;
  @state() private old_service_units: UnitDetail[] = [];
  @state() private new_service_units: UnitDetail[] = [];
  @state() private unitModalOpen: boolean = false;
  @state() private editingUnitIndex: number | null = null;
  @state() private editingUnitIsNew: boolean = false;
  @state() private unitModalData: UnitConfigModalData | null = null;

  get unytStore() {
    return connectionService.unytStore;
  }

  get globalUnitsResult() {
    return this.unytStore?.globalUnits.get();
  }

  override connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  private convertUnitDetailToModalData(unit: UnitDetail): UnitConfigModalData {
    return {
      unit_symbol: unit.unit_symbol || "",
      unit_name: unit.unit_name || "",
      unit_description: unit.unit_description || "",
      unit_color: unit.unit_color || "#02b4b3",
      unit_type: unit.unit_type,
    };
  }

  private convertModalDataToUnitDetail(data: UnitConfigModalData, index?: number): UnitDetail {
    return {
      index: index || 0,
      unit_symbol: data.unit_symbol,
      unit_name: data.unit_name,
      unit_description: data.unit_description,
      unit_color: data.unit_color,
      unit_type: data.unit_type,
    };
  }

  private openAddUnitModal() {
    this.editingUnitIndex = null;
    this.editingUnitIsNew = true;
    this.unitModalData = null;
    this.unitModalOpen = true;
  }

  private openEditUnitModal(index: number, isNew: boolean = false) {
    this.editingUnitIndex = index;
    this.editingUnitIsNew = isNew;
    const units = isNew ? this.new_service_units : this.old_service_units;
    const unit = units[index];
    if (unit) {
      this.unitModalData = this.convertUnitDetailToModalData(unit);
    }
    this.unitModalOpen = true;
  }

  private handleUnitModalSave(e: CustomEvent) {
    const unitData = e.detail.unit as UnitConfigModalData;
    const unitDetail = this.convertModalDataToUnitDetail(
      unitData,
      this.editingUnitIndex !== null && !this.editingUnitIsNew
        ? this.old_service_units[this.editingUnitIndex]?.index
        : undefined
    );

    if (this.editingUnitIsNew) {
      // Adding a new unit
      if (this.editingUnitIndex === null) {
        this.new_service_units = [...this.new_service_units, unitDetail];
      } else {
        const updated = [...this.new_service_units];
        updated[this.editingUnitIndex] = unitDetail;
        this.new_service_units = updated;
      }
    } else {
      // Editing an existing unit
      if (this.editingUnitIndex !== null) {
        const updated = [...this.old_service_units];
        updated[this.editingUnitIndex] = unitDetail;
        this.old_service_units = updated;
      }
    }
  }

  private handleUnitModalClose() {
    this.unitModalOpen = false;
    this.editingUnitIndex = null;
    this.editingUnitIsNew = false;
    this.unitModalData = null;
  }

  private removeServiceUnit(index: number, isNew: boolean = false) {
    if (isNew) {
      this.new_service_units = this.new_service_units.filter((_, i) => i !== index);
    } else {
      // For old units, we could mark them for deletion, but for now just remove from display
      this.old_service_units = this.old_service_units.filter((_, i) => i !== index);
    }
  }

  async _handleDialogOpen() {
    const units =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];
    this.style.setProperty("--sl-panel-background-color", "var(--sl-color-neutral-800)");

    if (this.globalMode) {
      this.old_service_units = units.map(u => ({
        ...u,
        unit_type: structuredClone(u.unit_type),
      }));
      this.new_service_units = [];
      return;
    }

    // Load existing service units from the draft
    // service_units is an object/map where keys are unit indices (as strings)
    const serviceUnitsKeys = this.draft?.definition?.service_units
      ? Object.keys(this.draft.definition.service_units)
      : [];

    this.old_service_units = serviceUnitsKeys.map((unitIndexStr: string) => {
      const unitIndex = Number(unitIndexStr);
      const unit = units.find(u => u.index === unitIndex);
      return {
        index: unit?.index || unitIndex,
        unit_type: unit?.unit_type || { MonetaryUnit: { precision: 6, is_external: false } },
        unit_symbol: unit?.unit_symbol || "",
        unit_name: unit?.unit_name || "",
        unit_description: unit?.unit_description || "",
        unit_color: unit?.unit_color || "#02b4b3",
      };
    });
    this.new_service_units = [];

    console.log("Loaded service units:", this.old_service_units);
    console.log("Draft service_units:", this.draft?.definition?.service_units);
  }

  async _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
    this.old_service_units = [];
    this.new_service_units = [];
    this.unitModalOpen = false;
  }

  private handleSave() {
    if (this.globalMode) {
      this.dispatchEvent(
        new CustomEvent("save-global-units", {
          detail: { units: this.old_service_units },
          bubbles: true,
          composed: true,
        })
      );
      return;
    }
    const output = {
      draft: this.draft,
      old_service_units: this.old_service_units,
      new_service_units: this.new_service_units,
    };
    console.log("saving from draft:", this.draft);
    this.dispatchEvent(new CustomEvent("save", { detail: output, bubbles: true, composed: true }));
  }

  override render() {
    const unitsResult = this._isConnected ? connectionService.unytStore?.globalUnits.get() : null;
    const units = unitsResult?.status === "completed" ? (unitsResult.value as UnitDetail[]) : [];

    return html`
      <sl-dialog
        class="admin-edit-modal edit-units-modal"
        ?open="${this.isOpen}"
        @sl-show="${this._handleDialogOpen}"
        @sl-hide="${this._handleDialogClose}"
        label="${getCopy("edit-units")}"
      >
        <div class="dialog-content">
          <div class="units-section">
            <div class="units-header">
              <h3>${getCopy("unit-definitions")}</h3>
              ${this.globalMode
                ? ""
                : html`
                    <sl-button variant="primary" size="medium" @click=${this.openAddUnitModal}>
                      <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                      ${getCopy("add-unit")}
                    </sl-button>
                  `}
            </div>

            ${this.old_service_units.length === 0 && this.new_service_units.length === 0
              ? html`
                  <div class="empty-state">
                    <sl-icon
                      name="box"
                      style="font-size: 3rem; color: var(--sl-color-neutral-400);"
                    ></sl-icon>
                    <p>${getCopy("no-units-added-yet")}</p>
                  </div>
                `
              : html`
                  <div class="units-table">
                    <table>
                      <thead>
                        <tr>
                          <th>${getCopy("symbol")}</th>
                          <th>${getCopy("name")}</th>
                          <th>${getCopy("type")}</th>
                          <th>${getCopy("color")}</th>
                          ${this.globalMode
                            ? ""
                            : html`<th class="actions-col">${getCopy("actions")}</th>`}
                        </tr>
                      </thead>
                      <tbody>
                        ${this.old_service_units.map(
                          (unit, index) => html`
                            <tr
                              class="unit-row"
                              @click=${() => this.openEditUnitModal(index, false)}
                            >
                              <td>
                                <strong
                                  >${unit.unit_symbol || html`<span class="dash">—</span>`}</strong
                                >
                              </td>
                              <td>${unit.unit_name || html`<span class="dash">—</span>`}</td>
                              <td>
                                <span class="type-badge"
                                  >${getUnitTypeCopy(getUnytTypeName(unit.unit_type))}</span
                                >
                              </td>
                              <td>
                                <div
                                  class="color-indicator"
                                  style="background-color: ${unit.unit_color || "#02b4b3"};"
                                ></div>
                              </td>
                              ${this.globalMode
                                ? ""
                                : html`
                                    <td class="actions-cell">
                                      <sl-button
                                        variant="danger"
                                        size="small"
                                        @click=${(e: Event) => {
                                          e.stopPropagation();
                                          this.removeServiceUnit(index, false);
                                        }}
                                      >
                                        <sl-icon library="material" name="trash"></sl-icon>
                                      </sl-button>
                                    </td>
                                  `}
                            </tr>
                          `
                        )}
                        ${this.globalMode
                          ? ""
                          : this.new_service_units.map(
                              (unit, index) => html`
                                <tr
                                  class="unit-row"
                                  @click=${() => this.openEditUnitModal(index, true)}
                                >
                                  <td>
                                    <strong
                                      >${unit.unit_symbol ||
                                      html`<span class="dash">—</span>`}</strong
                                    >
                                  </td>
                                  <td>${unit.unit_name || html`<span class="dash">—</span>`}</td>
                                  <td>
                                    <span class="type-badge"
                                      >${getUnitTypeCopy(getUnytTypeName(unit.unit_type))}</span
                                    >
                                  </td>
                                  <td>
                                    <div
                                      class="color-indicator"
                                      style="background-color: ${unit.unit_color || "#02b4b3"};"
                                    ></div>
                                  </td>
                                  <td class="actions-cell">
                                    <sl-button
                                      variant="danger"
                                      size="small"
                                      @click=${(e: Event) => {
                                        e.stopPropagation();
                                        this.removeServiceUnit(index, true);
                                      }}
                                    >
                                      <sl-icon library="material" name="trash"></sl-icon>
                                    </sl-button>
                                  </td>
                                </tr>
                              `
                            )}
                      </tbody>
                    </table>
                  </div>
                `}
          </div>
          <div class="row-right footer-actions">
            <sl-button variant="neutral" @click=${this._handleDialogClose}
              >${getCopy("cancel")}</sl-button
            >
            <sl-button variant="primary" @click=${this.handleSave}>${getCopy("save")}</sl-button>
          </div>
        </div>
      </sl-dialog>

      <unit-config-modal
        .open=${this.unitModalOpen}
        .mode=${this.editingUnitIndex !== null ? "edit" : "add"}
        .unitData=${this.unitModalData}
        .typeEditable=${this.editingUnitIsNew || this.editingUnitIndex === null}
        @close=${this.handleUnitModalClose}
        @save-unit=${this.handleUnitModalSave}
      ></unit-config-modal>
    `;
  }

  static override styles = [
    sharedStyles,
    adminEditModalStyles,
    css`
      sl-dialog.edit-units-modal {
        --sl-dialog-width: min(800px, 90vw);
      }

      sl-dialog.edit-units-modal::part(panel) {
        min-width: 800px;
        max-width: 90vw;
      }

      sl-dialog.edit-units-modal::part(header) {
        border-bottom: 1px solid var(--sl-color-neutral-600);
      }

      sl-dialog.edit-units-modal::part(body) {
        padding: 2rem;
      }

      sl-dialog.edit-units-modal::part(footer) {
        border-top: 1px solid var(--sl-color-neutral-600);
      }

      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 2rem;
      }

      .units-section {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
      }

      .units-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      .units-header h3 {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .units-table {
        background: transparent;
        border-radius: var(--sl-border-radius-medium);
        overflow: hidden;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
      }

      .units-table th {
        padding: 1rem;
        text-align: left;
        font-weight: 600;
        background-color: var(--sl-color-neutral-700);
        font-size: 0.875rem;
        color: var(--sl-color-neutral-300);
        border-bottom: 2px solid var(--sl-color-neutral-600);
      }

      .unit-row {
        cursor: pointer;
        transition: background-color 0.2s ease;
      }

      .unit-row td {
        padding: 1rem;
        color: var(--sl-color-neutral-700);
        border-bottom: 1px solid var(--sl-color-neutral-700);
        font-size: 0.875rem;
        vertical-align: middle;
      }

      .unit-row:last-child td {
        border-bottom: none;
      }

      .dash {
        color: var(--sl-color-neutral-500);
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
      }

      .color-indicator {
        width: 2rem;
        height: 2rem;
        border-radius: var(--sl-border-radius-small);
        border: 1px solid var(--sl-color-neutral-500);
      }

      .actions-col {
        width: 100px;
        text-align: center;
      }

      .actions-cell {
        text-align: center;
      }

      .empty-state {
        text-align: center;
        color: var(--sl-color-neutral-400);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 3rem 2rem;
        background: var(--sl-color-neutral-900);
        border-radius: var(--sl-border-radius-medium);
        border: 1px dashed var(--sl-color-neutral-600);
      }

      .empty-state p {
        margin-top: 1rem;
        font-size: 0.875rem;
      }

      .footer-actions {
        margin-top: 1rem;
        gap: 1rem;
      }
    `,
    customStyles,
  ];
}
