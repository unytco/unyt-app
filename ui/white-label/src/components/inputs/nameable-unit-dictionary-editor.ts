import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { getCopy } from "../../copy/copy";
import type { NameableDictionaryEntry } from "../../types/lane";

/** Internal row: key + name + optional badge */
interface DictionaryEntryRow {
  key: string;
  name: string;
  badge: string;
}

/** Normalize value from backend: string (legacy) or { name, badge? } */
function toEntry(value: string | NameableDictionaryEntry): NameableDictionaryEntry {
  if (typeof value === "string") {
    return { name: value };
  }
  if (value && typeof value === "object" && typeof value.name === "string") {
    const badge = value.badge != null && value.badge !== "" ? value.badge : undefined;
    return badge !== undefined ? { name: value.name, badge } : { name: value.name };
  }
  return { name: "" };
}

@customElement("nameable-unit-dictionary-editor")
export class NameableUnitDictionaryEditor extends LitElement {
  @property({ type: Object }) dictionary: Record<string, NameableDictionaryEntry> = {};
  @property({ type: Boolean }) disabled: boolean = false;
  @state() private entries: DictionaryEntryRow[] = [];
  @state() private validationErrors: Map<number, string> = new Map();

  override connectedCallback() {
    super.connectedCallback();
    this.syncEntriesFromDictionary();
  }

  override updated(changedProperties: Map<string, any>) {
    if (changedProperties.has("dictionary")) {
      this.syncEntriesFromDictionary();
    }
  }

  private syncEntriesFromDictionary() {
    const raw = this.dictionary || {};
    this.entries = Object.entries(raw).map(([key, value]) => {
      const entry = toEntry(value);
      return {
        key,
        name: entry.name,
        badge: entry.badge ?? "",
      };
    });

    if (this.entries.length === 0) {
      this.entries = [{ key: "", name: "", badge: "" }];
    }
  }

  private addEntry() {
    this.entries = [...this.entries, { key: "", name: "", badge: "" }];
    this.requestUpdate();
  }

  private removeEntry(index: number) {
    if (this.entries.length <= 1) return;
    this.entries = this.entries.filter((_, i) => i !== index);
    this.validationErrors.delete(index);
    this.emitDictionaryChange();
  }

  private handleKeyChange(index: number, e: CustomEvent) {
    const entry = this.entries[index];
    if (!entry) return;
    entry.key = (e.target as HTMLInputElement).value;
    this.validateEntry(index);
    this.emitDictionaryChange();
  }

  private handleNameChange(index: number, e: CustomEvent) {
    const entry = this.entries[index];
    if (!entry) return;
    entry.name = (e.target as HTMLInputElement).value;
    this.emitDictionaryChange();
  }

  private handleBadgeChange(index: number, e: CustomEvent) {
    const entry = this.entries[index];
    if (!entry) return;
    entry.badge = (e.target as HTMLInputElement).value;
    this.emitDictionaryChange();
  }

  private validateEntry(index: number): boolean {
    const entry = this.entries[index];
    if (!entry) return false;

    if (!entry.key.trim()) {
      this.validationErrors.set(index, getCopy("key-cannot-be-empty"));
      this.requestUpdate();
      return false;
    }

    const keyNum = parseInt(entry.key);
    if (isNaN(keyNum)) {
      this.validationErrors.set(index, getCopy("key-must-be-number"));
      this.requestUpdate();
      return false;
    }

    const duplicateIndex = this.entries.findIndex((e, i) => i !== index && e.key === entry.key);
    if (duplicateIndex !== -1) {
      this.validationErrors.set(index, getCopy("duplicate-key"));
      this.requestUpdate();
      return false;
    }

    this.validationErrors.delete(index);
    this.requestUpdate();
    return true;
  }

  private emitDictionaryChange() {
    const newDictionary: Record<string, NameableDictionaryEntry> = {};

    this.entries.forEach(entry => {
      if (!entry) return;
      if (entry.key.trim() && entry.name.trim()) {
        const keyNum = parseInt(entry.key);
        if (!isNaN(keyNum)) {
          const out: NameableDictionaryEntry = { name: entry.name.trim() };
          if (entry.badge.trim()) out.badge = entry.badge.trim();
          newDictionary[entry.key] = out;
        }
      }
    });

    this.dispatchEvent(
      new CustomEvent("dictionary-changed", {
        detail: { dictionary: newDictionary },
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    return html`
      <div class="dictionary-editor">
        <div class="editor-header">
          <label>${getCopy("dictionary-mappings")}</label>
          <sl-button size="small" variant="text" @click=${this.addEntry} ?disabled=${this.disabled}>
            <sl-icon slot="prefix" name="plus-circle"></sl-icon>
            ${getCopy("add-mapping")}
          </sl-button>
        </div>

        <div class="entries-container">
          <div class="entries-header">
            <div class="header-key">${getCopy("key-placeholder")}</div>
            <div class="header-name">${getCopy("value-placeholder")}</div>
            <div class="header-badge">${getCopy("badge-optional")}</div>
            <div class="header-actions"></div>
          </div>

          ${this.entries.map(
            (entry, index) => html`
              <div class="entry-row ${this.validationErrors.has(index) ? "error" : ""}">
                <div class="entry-key">
                  <sl-input
                    type="number"
                    .value=${entry.key}
                    placeholder=${getCopy("key-placeholder")}
                    @sl-input=${(e: CustomEvent) => this.handleKeyChange(index, e)}
                    @sl-blur=${() => this.validateEntry(index)}
                    ?disabled=${this.disabled}
                    size="small"
                  ></sl-input>
                  ${this.validationErrors.has(index)
                    ? html`<div class="error-message">${this.validationErrors.get(index)}</div>`
                    : ""}
                </div>
                <div class="entry-name">
                  <sl-input
                    .value=${entry.name}
                    placeholder=${getCopy("value-placeholder")}
                    @sl-input=${(e: CustomEvent) => this.handleNameChange(index, e)}
                    ?disabled=${this.disabled}
                    size="small"
                  ></sl-input>
                </div>
                <div class="entry-badge">
                  <sl-input
                    .value=${entry.badge}
                    placeholder=${getCopy("badge-placeholder")}
                    @sl-input=${(e: CustomEvent) => this.handleBadgeChange(index, e)}
                    ?disabled=${this.disabled}
                    size="small"
                  ></sl-input>
                </div>
                <div class="entry-actions">
                  <sl-icon-button
                    name="trash"
                    label=${getCopy("delete")}
                    @click=${() => this.removeEntry(index)}
                    ?disabled=${this.disabled || this.entries.length <= 1}
                  ></sl-icon-button>
                </div>
              </div>
            `
          )}
        </div>

        <div class="help-text">${getCopy("nameable_unit-dictionary-description")}</div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }

      .dictionary-editor {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }

      .editor-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      label {
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
      }

      .entries-container {
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-medium);
        overflow: hidden;
      }

      .entries-header {
        display: grid;
        grid-template-columns: 1fr 2fr 1.5fr auto;
        gap: 0.5rem;
        padding: 0.5rem;
        background: var(--sl-color-neutral-800);
        border-bottom: 1px solid var(--sl-color-neutral-600);
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--sl-color-neutral-200);
      }

      .header-actions {
        width: 2.5rem;
      }

      .entry-row {
        display: grid;
        grid-template-columns: 1fr 2fr 1.5fr auto;
        gap: 0.5rem;
        padding: 0.5rem;
        border-bottom: 1px solid var(--sl-color-neutral-700);
        align-items: start;
      }

      .entry-row:last-child {
        border-bottom: none;
      }

      .entry-row.error {
        background: var(--sl-color-danger-900);
      }

      .entry-key,
      .entry-name,
      .entry-badge {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .entry-actions {
        display: flex;
        align-items: center;
        justify-content: center;
        padding-top: 0.25rem;
      }

      .error-message {
        font-size: 0.75rem;
        color: var(--sl-color-danger-400);
      }

      .help-text {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-300);
        font-style: italic;
      }

      sl-input {
        width: 100%;
      }
    `,
  ];
}
