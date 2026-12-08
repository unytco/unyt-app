// // validation.ts
// import { isAddress } from "viem";
// import { validate as validateBTC } from "bitcoin-address-validation";
// import { PublicKey } from "@solana/web3.js";

// export function validateAddress(address: string, network: "eth" | "btc" | "sol"): boolean {
//   try {
//     switch (network) {
//       case "eth":
//         return isAddress(address); // Includes checksum validation

//       case "btc":
//         return validateBTC(address); // Validates mainnet by default

//       case "sol":
//         const pubkey = new PublicKey(address);
//         return PublicKey.isOnCurve(pubkey.toBytes()); // Ed25519 curve check

//       default:
//         return false;
//     }
//   } catch {
//     return false;
//   }
// }
