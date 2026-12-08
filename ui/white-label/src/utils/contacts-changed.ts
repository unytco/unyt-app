/**
 * Announced after this device's contacts change, so a component holding a list can reload its own.
 *
 * It carries nothing. A listener re-reads through its own value network scoped read, which is what
 * keeps an announcement from becoming a way for one network's contacts to reach another's screen.
 * Separate from `contact-saved`, which says a particular contact was saved and is what the
 * transfer flows wait on: a deletion is not a save, and they must not hear one.
 */
export const CONTACTS_CHANGED = "contacts-changed";

export function announceContactsChanged(): void {
  document.dispatchEvent(new CustomEvent(CONTACTS_CHANGED));
}
