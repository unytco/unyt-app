type TooltipLikeElement = HTMLElement & {
  hide: () => void;
};

let activeStatusTooltip: TooltipLikeElement | null = null;

/**
 * Keep status tooltips mutually exclusive: when one opens, hide the previous.
 */
export function handleStatusTooltipShow(event: Event): void {
  const currentTooltip = event.currentTarget as TooltipLikeElement | null;
  if (!currentTooltip) return;

  if (activeStatusTooltip && activeStatusTooltip !== currentTooltip) {
    try {
      activeStatusTooltip.hide();
    } catch (error) {
      // Ignore stale element/runtime hide errors; next tooltip should still open.
      void error;
    }
  }

  activeStatusTooltip = currentTooltip;
}

export function handleStatusTooltipHide(event: Event): void {
  const currentTooltip = event.currentTarget as TooltipLikeElement | null;
  if (!currentTooltip) return;
  if (activeStatusTooltip === currentTooltip) {
    activeStatusTooltip = null;
  }
}
