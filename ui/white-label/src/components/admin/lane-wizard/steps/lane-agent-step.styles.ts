import { css } from "lit";

/** Shared card layout for lane wizard agent-related steps */
export const laneAgentStepSectionStyles = css`
  .lane-agent-step {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .lane-agent-step.step-content {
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

  @media (max-width: 600px) {
    .section {
      padding: 1rem;
    }
  }

  .section-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    border-bottom: 1px solid var(--sl-color-neutral-600);
    padding-bottom: 0.75rem;
    margin-bottom: 0.25rem;
  }

  .section-header h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 500;
    color: var(--sl-color-neutral-200);
    white-space: nowrap;
    flex: 1 0 auto;
  }

  .add-agent-container {
    flex: 1 1 250px;
    max-width: 100%;
  }

  .form-section {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: 100%;
  }

  label {
    font-size: 14px;
    font-weight: 500;
    color: var(--sl-color-neutral-200);
  }

  .required-field label::after {
    content: " *";
    color: var(--sl-color-danger-500);
  }

  .description-text {
    font-size: 13px;
    color: var(--sl-color-neutral-400);
    margin: -0.5rem 0 0 0;
    line-height: 1.4;
  }

  .agent-list {
    min-height: 60px;
  }

  .agents-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 1rem;
  }

  .agent-card {
    display: flex;
    justify-content: space-between;
    align-items: center;
    background: var(--sl-color-neutral-800);
    padding: 0.75rem 1rem;
    border-radius: var(--sl-border-radius-medium);
    border: 1px solid var(--sl-color-neutral-600);
    transition: border-color 0.2s;
  }

  .agent-card:hover {
    border-color: var(--sl-color-primary-500);
  }

  .empty-state {
    padding: 1.5rem;
    text-align: center;
    color: var(--sl-color-neutral-500);
    font-style: italic;
    background: var(--sl-color-neutral-800);
    border: 1px solid var(--sl-color-neutral-600);
    border-radius: var(--sl-border-radius-small);
    font-size: 14px;
  }
`;
