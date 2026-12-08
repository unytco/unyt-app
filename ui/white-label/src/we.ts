import { asyncDerived, pipe, sliceAndJoin, toPromise } from "@holochain-open-dev/stores";
import type {
  AppletHash,
  AppletServices,
  AssetInfo,
  WAL,
  RecordInfo,
  WeaveServices,
} from "@theweave/api";
import type { RoleName, ZomeName, AppClient } from "@holochain/client";
import { decode } from "@msgpack/msgpack";
import { connectionService } from "./services/client/connection-service";
import { Transaction } from "./types/transactions";
import { transactionService } from "./services/components/transaction-service";
import { getCopy } from "./copy/copy";

const SEND_MONEY_ICON = `<svg width="16" height="12" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M6.02083 15.4792C4.57639 15.2014 3.45139 14.5278 2.64583 13.4583C1.84028 12.3889 1.4375 11.2361 1.4375 10C1.4375 8.76389 1.83333 7.61111 2.625 6.54167C3.43056 5.45833 4.5625 4.78472 6.02083 4.52083V5.625C4.97917 5.84722 4.13194 6.36805 3.47917 7.1875C2.84028 8.00694 2.52083 8.94444 2.52083 10C2.52083 11.0556 2.84028 11.9931 3.47917 12.8125C4.13194 13.6319 4.97917 14.1528 6.02083 14.375V15.4792ZM12.0208 15.5833C10.4653 15.5833 9.14583 15.0417 8.0625 13.9583C6.97917 12.875 6.4375 11.5556 6.4375 10C6.4375 8.44444 6.97917 7.125 8.0625 6.04167C9.14583 4.95833 10.4653 4.41667 12.0208 4.41667C12.7292 4.41667 13.4167 4.55555 14.0833 4.83333C14.75 5.09722 15.3542 5.47222 15.8958 5.95833L15.125 6.75C14.7083 6.34722 14.2292 6.04167 13.6875 5.83333C13.1597 5.61111 12.6042 5.5 12.0208 5.5C10.7708 5.5 9.70833 5.9375 8.83333 6.8125C7.95833 7.6875 7.52083 8.75 7.52083 10C7.52083 11.25 7.95833 12.3125 8.83333 13.1875C9.70833 14.0625 10.7708 14.5 12.0208 14.5C12.6042 14.5 13.1597 14.3889 13.6875 14.1667C14.2292 13.9444 14.7083 13.6389 15.125 13.25L15.8958 14.0417C15.3542 14.5278 14.75 14.9097 14.0833 15.1875C13.4167 15.4514 12.7292 15.5833 12.0208 15.5833ZM16.8542 12.7083L16.0833 11.9375L17.4792 10.5417H11.3125V9.45833H17.4792L16.0833 8.0625L16.8542 7.29167L19.5625 10L16.8542 12.7083Z" fill="black"/>
</svg>
`;
const TOLL_ICON = `<svg width="16" height="12" viewBox="0 0 16 12" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M10 11.5833C8.44444 11.5833 7.125 11.0417 6.04167 9.95833C4.95833 8.875 4.41667 7.55556 4.41667 6C4.41667 4.44444 4.95833 3.125 6.04167 2.04167C7.125 0.958333 8.44444 0.416666 10 0.416666C11.5556 0.416666 12.875 0.958333 13.9583 2.04167C15.0417 3.125 15.5833 4.44444 15.5833 6C15.5833 7.55556 15.0417 8.875 13.9583 9.95833C12.875 11.0417 11.5556 11.5833 10 11.5833ZM5 11.4792C3.65278 11.2708 2.54861 10.6458 1.6875 9.60417C0.840278 8.5625 0.416667 7.36111 0.416667 6C0.416667 4.63889 0.847222 3.44444 1.70833 2.41667C2.56944 1.375 3.66667 0.743054 5 0.520832V1.625C3.97222 1.86111 3.13194 2.38889 2.47917 3.20833C1.82639 4.02778 1.5 4.96528 1.5 6.02083C1.5 7.0625 1.82639 7.99306 2.47917 8.8125C3.13194 9.61805 3.97222 10.1389 5 10.375V11.4792ZM10 10.5C11.25 10.5 12.3125 10.0625 13.1875 9.1875C14.0625 8.3125 14.5 7.25 14.5 6C14.5 4.75 14.0625 3.6875 13.1875 2.8125C12.3125 1.9375 11.25 1.5 10 1.5C8.75 1.5 7.6875 1.9375 6.8125 2.8125C5.9375 3.6875 5.5 4.75 5.5 6C5.5 7.25 5.9375 8.3125 6.8125 9.1875C7.6875 10.0625 8.75 10.5 10 10.5Z" fill="black"/>
</svg>
`;
const AGREEMENT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="black"><path d="M320-440h320v-80H320v80Zm0 120h320v-80H320v80Zm0 120h200v-80H320v80ZM240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z"/></svg>`;

export const appletServices: AppletServices = {
  // Types of attachment that this Applet offers for other Applets to attach
  creatables: {
    Send: {
      label: getCopy("send-units"),
      icon_src: "data:image/svg+xml;utf8," + SEND_MONEY_ICON,
      height: "large",
    },
    Request: {
      label: getCopy("request-units"),
      icon_src: "data:image/svg+xml;utf8," + TOLL_ICON,
      height: "large",
    },
  },
  blockTypes: {},
  getAssetInfo: async (
    _appletClient: AppClient,
    wal: WAL,
    _recordInfo: RecordInfo | undefined
  ): Promise<AssetInfo | undefined> => {
    const type = getCopy(wal.context?.assetType);
    const icon = wal.context?.assetType === "agreement" ? AGREEMENT_ICON : SEND_MONEY_ICON;
    return {
      icon_src: `data:image/svg+xml;utf8,${icon}`,
      name: wal.context?.title || type,
    };
  },
  search: async (
    _appletClient: AppClient,
    _appletHash: AppletHash,
    _weServices: WeaveServices,
    _searchFilter: string
  ): Promise<Array<WAL>> => {
    return [];
  },
};
