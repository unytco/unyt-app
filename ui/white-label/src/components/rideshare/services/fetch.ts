import { isTauriContext } from "../../../utils/conts";

const REFERRER = "https://unyt.co/OpenMappingDemo";
const USER_AGENT = "Unyt/OpenMappingDemo/1.0";

// Dynamically import Tauri's fetch only when in Tauri environment
async function getTauriFetch() {
  try {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return tauriFetch;
  } catch (e) {
    return null;
  }
}

export async function fetchJson(url: URL, ref?: boolean): Promise<any> {
  // Check if we're in Tauri environment
  const isTauri = isTauriContext();

  try {
    let res: Response;

    if (isTauri) {
      // Tauri's fetch - build options compatible with Tauri's HTTP plugin
      const tauriFetch = await getTauriFetch();

      if (tauriFetch) {
        const headers: Record<string, string> = {};
        if (ref) {
          headers["Referer"] = REFERRER; // Note: "Referer" not "Referrer" (HTTP header spelling)
          headers["User-Agent"] = USER_AGENT;
        }

        res = await tauriFetch(url.toString(), {
          method: "GET",
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        });
      } else {
        const opt: RequestInit = {};
        if (ref) {
          opt.referrer = REFERRER;
          opt.headers = {
            Referrer: REFERRER,
            "User-Agent": USER_AGENT,
          };
        }
        res = await fetch(url, opt);
      }
    } else {
      // Browser's fetch
      const opt: RequestInit = {};
      if (ref) {
        opt.referrer = REFERRER;
        opt.headers = {
          Referrer: REFERRER,
          "User-Agent": USER_AGENT,
        };
      }
      res = await fetch(url, opt);
    }

    if (res.status >= 400) {
      const msg = await res.text();
      throw new Error(`error(${res.status}): ${msg}`);
    }

    return await res.json();
  } catch (error) {
    throw error;
  }
}
