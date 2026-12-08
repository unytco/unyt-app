import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder under public/ that index.ts resolves each icon library's `<name>.svg` in. */
const LIBRARY_FOLDERS = {
  material: "assets/icons/material/outlined",
  unyt: "assets/icons/unyt",
} as const;

/** Whether `library` has a file for `name`. A name with no file renders nothing at all, which no
 * rendered-DOM assertion sees. */
export function iconExists(
  library: keyof typeof LIBRARY_FOLDERS,
  name: string | null | undefined
): boolean {
  if (!name) return false;
  const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../public");
  return existsSync(resolve(publicDir, LIBRARY_FOLDERS[library], `${name}.svg`));
}
