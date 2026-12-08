import { valueNetworkNow } from "../client/current-value-network";
import { contactsDB } from "./contacts-db";
import type { Contact } from "../../types/contacts";

/**
 * A contacts list held between renders, and which value network it came from.
 *
 * A contact belongs to one value network and `contactsDB` only ever answers for the one that is
 * open, but a component keeps the answer, and a switch can land both while the read is in flight
 * and long after it returns. Loading through here rather than calling `contactsDB` directly is
 * what closes both windows: a read lands only if the network it read is still the one open, so
 * rows are never filed under a network they did not come from, and `stale` then tells the caller
 * when to stop showing what it holds.
 *
 * Overlapping reads are not ordered against each other, so the older of two reads of the same
 * network can land second and leave the list one read out of date until the next one corrects it.
 * That is the accepted trade: both answers are true for the network that is open.
 */
export class HeldContactsScope {
  private valueNetwork: string | undefined;
  private holding = false;
  private held: Contact[] = [];

  /** This network's contacts, or what stands when the read answered for a different one. */
  async load(): Promise<Contact[]> {
    const { valueNetwork, contacts } = await contactsDB.readContacts();
    // The app moved while this was in flight, so these rows answer for a network it has left.
    // Handing back what stands keeps them from being filed under the one that is open now.
    if (valueNetwork !== valueNetworkNow()) return this.held;
    this.valueNetwork = valueNetwork;
    this.holding = true;
    this.held = contacts;
    return this.held;
  }

  /** Whether the held list belongs to a value network the app has left. */
  get stale(): boolean {
    return this.holding && this.valueNetwork !== valueNetworkNow();
  }

  /**
   * Whether the held list is this value network's answer. Only then is an empty one a fact about
   * the user's contacts: before a load lands, and after the app has moved on from the one that did,
   * an empty list is a screen that has not been told rather than a network with nobody in it.
   */
  get resolved(): boolean {
    return this.holding && !this.stale;
  }
}
