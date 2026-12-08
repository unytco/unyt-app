export interface Contact {
  pubkey: string;
  name: string;
  notes?: string;
  avatarType?: string;
  avatarFile?: File | Blob | null;
  /** The external chain this address lives on. Absent for an agent on the value network, and a
   * contact is bridged exactly when it is set. */
  chain?: string;
  createdAt?: number;
  updatedAt?: number;
}

/**
 * A contact as it is stored: inside one value network's partition, named by that network's base64
 * alliance DNA hash. The store puts it there, so a caller never supplies one.
 */
export interface StoredContact extends Contact {
  valueNetwork: string;
}

/** The `open-contacts-modal` payload: which address to open the contact form on, and on which chain. */
export interface OpenContactsModalDetail {
  pubkey: string | null;
  chain?: string | null;
}
