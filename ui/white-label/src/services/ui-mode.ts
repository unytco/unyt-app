export enum UiMode {
  Basic = 0,
  Advanced = 1,
  Developer = 2,
  Prototype = 3,
}

export const UI_MODE_ORDER: UiMode[] = [
  UiMode.Basic,
  UiMode.Advanced,
  UiMode.Developer,
  UiMode.Prototype,
];

export function isAtLeast(current: UiMode, required: UiMode): boolean {
  return current >= required;
}

export function showAdvancedFeatures(mode: UiMode): boolean {
  return isAtLeast(mode, UiMode.Advanced);
}

export function showDeveloperFeatures(mode: UiMode): boolean {
  return isAtLeast(mode, UiMode.Developer);
}

export function showPrototypeFeatures(mode: UiMode): boolean {
  return isAtLeast(mode, UiMode.Prototype);
}
