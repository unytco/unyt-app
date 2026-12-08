/**
 * Conductor errors as Holochain actually words them, so a classifier is tested against
 * the string it will really meet rather than the phrase it was written to match.
 */

/** `SourceChainError::HeadMoved`: the flush was refused, so nothing was committed. */
export const headMoved = () =>
  new Error(
    "internal_error: Source chain error: Attempted to commit a bundle to the source chain, " +
      "but the source chain head has moved since the bundle began. " +
      "Bundle head: Some(ActionHash(uhCkkAAAA)), Current head: Some(HeadInfo { seq: 42 })"
  );

/** `SourceChainError::ChcHeadMoved`, a different failure wearing similar words: this one
 * needs the chain resynced with the chain head coordinator before anything can proceed. */
export const chcHeadMoved = () =>
  new Error(
    "internal_error: Source chain error: Attempted to commit a bundle to the source chain, " +
      "but the CHC's head has moved since the bundle began. The source chain needs to be " +
      "synced with the CHC before proceeding. Context: SourceChain::flush, " +
      "Original error: InvalidChain(3, ActionHash(uhCkkAAAA))"
  );
