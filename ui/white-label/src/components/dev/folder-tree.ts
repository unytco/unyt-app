import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

export interface FolderTreeFolder {
  key: string;
  label: string;
  count: number;
  tags: { name: string; count: number }[];
}

@customElement("folder-tree")
export class FolderTree extends LitElement {
  @property({ type: Array }) folders: FolderTreeFolder[] = [];
  @property() selectedFolder = "";
  @property() selectedTag: string | null = null;

  @state() private _expandedFolders = new Set<string>();

  static override styles = css`
    :host {
      display: block;
      height: 100%;
    }

    .tree-view {
      display: flex;
      flex-direction: column;
      padding: 0.75rem 0;
      background: rgba(0, 0, 0, 0.15);
      border-right: 1px solid var(--sl-color-neutral-600, rgba(255, 255, 255, 0.05));
      height: 100%;
      overflow-y: auto;
      user-select: none;
      min-width: 200px;
    }

    @media (max-width: 768px) {
      .tree-view {
        height: auto;
        border-right: none;
        border-bottom: 1px solid var(--sl-color-neutral-600, rgba(255, 255, 255, 0.05));
        min-width: unset;
      }
    }

    .tree-item {
      display: flex;
      flex-direction: column;
    }

    .tree-folder {
      display: flex;
      align-items: center;
      padding: 0.4rem 0.75rem;
      gap: 4px;
      cursor: pointer;
      transition: all 0.15s ease;
      border-left: 3px solid transparent;
    }

    .tree-folder:hover {
      background: rgba(255, 255, 255, 0.05);
    }

    .tree-folder.selected {
      background: rgba(99, 102, 241, 0.15);
      border-left-color: var(--sl-color-success-500, #6366f1);
    }

    .chevron-btn {
      background: transparent;
      border: none;
      padding: 4px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--sl-color-neutral-400, #94a3b8);
      transition: transform 0.2s ease;
    }

    .inline-chevron-btn {
      background: transparent;
      border: none;
      padding: 2px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--sl-color-neutral-400, #94a3b8);
      flex-shrink: 0;
    }

    .chevron {
      display: flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.2s ease;
    }

    .chevron.expanded {
      transform: rotate(90deg);
    }

    .folder-btn {
      background: transparent;
      border: none;
      padding: 0;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1;
      text-align: left;
      color: var(--sl-color-neutral-200, #cbd5e1);
      font-size: 0.85rem;
      font-weight: 500;
      font-family: inherit;
    }

    .tree-folder.selected .folder-btn {
      color: var(--sl-color-success-500, #6366f1);
    }

    .folder-icon {
      display: flex;
      align-items: center;
      font-size: 14px;
    }

    .tree-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      gap: 8px;
    }

    .tree-label-right {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }

    .tree-label-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-transform: capitalize;
    }

    .tree-label-count {
      font-size: 0.7rem;
      background: rgba(255, 255, 255, 0.1);
      color: var(--sl-color-neutral-400, #94a3b8);
      padding: 1px 6px;
      border-radius: 10px;
      min-width: 14px;
      text-align: center;
    }

    .tree-folder.selected .tree-label-count {
      background: var(--sl-color-success-400, #818cf8);
      color: var(--sl-color-neutral-800, #1e293b);
    }

    .tree-children {
      display: flex;
      flex-direction: column;
    }

    .tree-subitem .tree-folder {
      padding-left: 2rem;
    }

    .tree-subitem .folder-icon {
      color: var(--sl-color-neutral-400, #94a3b8);
      font-size: 12px;
    }

    .tree-subitem .tree-folder.selected .folder-icon {
      color: var(--sl-color-success-500, #6366f1);
    }

    .chevron-placeholder {
      width: 20px;
      height: 20px;
    }
  `;

  private _toggleExpand(key: string) {
    const next = new Set(this._expandedFolders);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    this._expandedFolders = next;
  }

  private _selectFolder(key: string) {
    this.dispatchEvent(
      new CustomEvent("folder-select", { detail: key, bubbles: true, composed: true })
    );
  }

  private _selectTag(folder: string, tag: string | null) {
    this.dispatchEvent(
      new CustomEvent("tag-select", {
        detail: { folder, tag },
        bubbles: true,
        composed: true,
      })
    );
  }

  private _isSelected(key: string): boolean {
    return this.selectedFolder === key && !this.selectedTag;
  }

  private _isTagSelected(folder: string, tag: string): boolean {
    return this.selectedTag === tag && this.selectedFolder === folder;
  }

  private _renderChevronSvg() {
    return html`
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="3"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    `;
  }

  override render() {
    return html`
      <div class="tree-view">${this.folders.map(folder => this._renderFolder(folder))}</div>
    `;
  }

  private _renderFolder(folder: FolderTreeFolder) {
    const hasTags = folder.tags.length > 0;
    const isExpanded = this._expandedFolders.has(folder.key);

    return html`
      <div class="tree-item">
        <div class="tree-folder ${this._isSelected(folder.key) ? "selected" : ""}">
          <button
            class="folder-btn"
            @click=${() => {
              this._selectFolder(folder.key);
              if (hasTags && !this._expandedFolders.has(folder.key)) this._toggleExpand(folder.key);
            }}
          >
            <span class="folder-icon">
              <sl-icon
                library="material"
                name=${isExpanded || this._isSelected(folder.key) ? "folder_open" : "folder"}
              ></sl-icon>
            </span>
            <span class="tree-label">
              <span class="tree-label-text">${folder.label}</span>
              <span class="tree-label-right">
                ${hasTags
                  ? html`
                      <button
                        class="inline-chevron-btn"
                        @click=${(e: Event) => {
                          e.stopPropagation();
                          this._toggleExpand(folder.key);
                        }}
                      >
                        <span class="chevron ${isExpanded ? "expanded" : ""}"
                          >${this._renderChevronSvg()}</span
                        >
                      </button>
                    `
                  : nothing}
                <span class="tree-label-count">${folder.count}</span>
              </span>
            </span>
          </button>
        </div>
        ${isExpanded && hasTags ? this._renderTags(folder) : nothing}
      </div>
    `;
  }

  private _renderTags(folder: FolderTreeFolder) {
    return html`
      <div class="tree-children">
        ${folder.tags.map(
          tag => html`
            <div class="tree-item tree-subitem">
              <div
                class="tree-folder ${this._isTagSelected(folder.key, tag.name) ? "selected" : ""}"
              >
                <button
                  class="folder-btn"
                  @click=${() => {
                    if (this._isTagSelected(folder.key, tag.name)) {
                      this._selectTag(folder.key, null);
                    } else {
                      this._selectTag(folder.key, tag.name);
                    }
                  }}
                >
                  <span class="folder-icon">
                    <sl-icon
                      library="material"
                      name=${this._isTagSelected(folder.key, tag.name) ? "folder_open" : "folder"}
                    ></sl-icon>
                  </span>
                  <span class="tree-label">
                    <span class="tree-label-text">${tag.name}</span>
                    <span class="tree-label-count">${tag.count}</span>
                  </span>
                </button>
              </div>
            </div>
          `
        )}
      </div>
    `;
  }
}
