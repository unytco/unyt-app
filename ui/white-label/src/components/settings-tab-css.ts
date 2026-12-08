import { css } from "lit";

/** The box a Settings tab shows its content in. */
export const settingsTabStyles = css`
  .tab-content {
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: rgba(0, 0, 0, 0.03);
    border-radius: 12px;
    padding: 12px 24px;
    border: 1px solid rgba(0, 0, 0, 0.06);
  }
`;
