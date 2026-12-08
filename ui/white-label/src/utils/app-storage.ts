import { sessionManager } from "../services/client/session-manager";

function activePrefix(): string {
  const appId = sessionManager.currentAppId.get();
  return appId ? `[${appId}]` : "";
}

export function appLocalGet(key: string): string | null {
  const prefix = activePrefix();
  return localStorage.getItem(`${prefix}${key}`);
}

export function appLocalSet(key: string, value: string): void {
  const prefix = activePrefix();
  localStorage.setItem(`${prefix}${key}`, value);
}

export function appLocalRemove(key: string): void {
  const prefix = activePrefix();
  localStorage.removeItem(`${prefix}${key}`);
}
