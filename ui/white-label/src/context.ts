import { createContext } from "@lit/context";

export interface Logger {
  log: (msg: string) => void;
}

export const loggerContext = createContext<Logger>("logger");

export type Locale = "en" | "es" | "fr" | "de";
export const localeContext = createContext<Locale>("locale");
