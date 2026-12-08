import { css } from "lit";

/** The decision card of the join dialog's migration check, which a restore's question reuses so
 * that one risk reads as one pattern. */
export const migrationCardStyles = css`
  .migration-card {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 8px;
    padding: 16px;
    margin-top: 4px;
  }

  .card-heading {
    font-size: 18px;
    font-weight: 600;
    line-height: 1.35;
    color: #fff;
    margin-bottom: 6px;
  }

  .found-line {
    font-size: 13px;
    font-weight: 400;
    color: rgba(255, 255, 255, 0.65);
    margin-bottom: 12px;
  }
`;
