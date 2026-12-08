const STORAGE_PREFIX = "unyt-network-happ-id:";

/**
 * The joining service has no lookup-by-DNA-hash or lookup-by-installed-app
 * endpoint, only `GET /v1/info/:happ_id`, so once a join installs a network,
 * its `happ_id` is unrecoverable from the service itself. This is the only
 * place it survives, so a later share of the same network can carry it
 * forward in a fresh joining code.
 */
export function storeNetworkHappId(installedAppId: string, happId: string): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${installedAppId}`, happId);
  } catch (e) {
    console.warn(
      `[network-happ-id-store] Could not record ${installedAppId}'s happId, storage unavailable:`,
      e
    );
  }
}

export function getStoredNetworkHappId(installedAppId: string): string | undefined {
  try {
    return localStorage.getItem(`${STORAGE_PREFIX}${installedAppId}`) ?? undefined;
  } catch (e) {
    console.warn(
      `[network-happ-id-store] Could not read ${installedAppId}'s happId, storage unavailable:`,
      e
    );
    return undefined;
  }
}

/** Mirrors the Rust side's own `network_metadata.json` cleanup on uninstall
 * (`uninstall_network_app`), so this record doesn't outlive the network it
 * describes. */
export function clearNetworkHappId(installedAppId: string): void {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${installedAppId}`);
  } catch (e) {
    console.warn(
      `[network-happ-id-store] Could not clear ${installedAppId}'s happId, storage unavailable:`,
      e
    );
  }
}
