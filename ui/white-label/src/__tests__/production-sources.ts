/** Every `.ts` file under `src/`, keyed by its path from this directory. */
export const sources = (import.meta as any).glob("../**/*.ts", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

// Vite keys the suites beside this file `./`, so `../` leaves them out. `__test` rather than
// `__tests__`: it also excludes `__test-utils__`, whose fixtures would otherwise answer the
// suites' rules as production code.
export const productionSources = Object.entries(sources).filter(
  ([path]) => path.startsWith("../") && !path.includes("__test")
);
