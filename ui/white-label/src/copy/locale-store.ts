export type Locale = "en-US" | "ru-RU" | "it-IT" | "fr-FR" | "de-DE" | "es-ES" | "tr-TR" | "nl-NL";

const STORAGE_KEY = "app:locale";
//@ts-ignore
const ENV_DEFAULT = import.meta.env.VITE_DEFAULT_LOCALE as Locale | undefined;

let current: Locale =
  (localStorage.getItem(STORAGE_KEY) as Locale | null) || ENV_DEFAULT || "en-US";
document.documentElement.lang = current;

const listeners = new Set<(locale: Locale) => void>();

export function getLocale(): Locale {
  return current;
}

export function setLocale(next: Locale) {
  if (next === current) return;
  current = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  for (const fn of listeners) fn(next);
}

export function subscribe(fn: (l: Locale) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}
