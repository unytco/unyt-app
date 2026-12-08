declare module "@holo-host/cryptolib" {
  export namespace Codec {
    export namespace AgentId {
      export function encode(bytes: Uint8Array): string;
      export function decode(str: string): Uint8Array;
    }
  }
}

// declare module "@holochain/client" {
//   export class AppWebsocket {
//     static connect(): Promise<AppClient>;
//   }

//   export interface AppClient {
//     appInfo(): Promise<AppInfo>;
//     callZome(params: CallZomeRequest): Promise<any>;
//   }

//   export type ActionHash = Uint8Array;
//   export type AgentPubKey = Uint8Array;
//   export type EntryHash = Uint8Array;

//   export interface CallZomeRequest {
//     cap_secret: null;
//     role_name: string;
//     zome_name: string;
//     fn_name: string;
//     payload: any;
//   }

//   export interface AppInfo {
//     installed_app_id: string;
//     cell_data: Array<{
//       cell_id: [AgentPubKey, DnaHash];
//       role_name: string;
//     }>;
//   }

//   export type DnaHash = Uint8Array;
// }
