export interface TagFilter {
  key: string;
  value: string;
}

export interface PermissionSpace {
  // Define permission space structure based on your needs
  // For now keeping it flexible
  [key: string]: any;
}

export interface DataBlob {
  version: string;
  data: number[]; // Vec<u8> in Rust
  doc_def_hash: string | null; // Option<ActionHash> in Rust
  tags: TagFilter[];
  permissions: PermissionSpace;
}

export interface DataBlobExt {
  id: string; // ActionHashB64
  timestamp: number; // Timestamp (microseconds)
  author: string; // AgentPubKeyB64
  data: DataBlob; // Nested DataBlob structure
}

export interface DataBlobInput {
  data: number[]; // Vec<u8> - the actual messagepack-encoded data
  doc_def_hash?: string | null; // Optional reference to a DocDef
  tags?: TagFilter[]; // Optional tags for filtering/searching
  permissions?: PermissionSpace; // Optional permissions
}
