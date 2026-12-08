# unyt-cli

A Client to interact with a unyt application running on holochain

## Usage (outdated)

```bash
unyt_cli 0.1.x
An interface for the Unyt app.

USAGE:
    unyt_cli [OPTIONS] <SUBCOMMAND>

FLAGS:
    -h, --help       Prints help information
    -V, --version    Prints version information

OPTIONS:
        --admin-port <admin-port>     [env: ADMIN_PORT=]  [default: 8800]
        --app-id <app-id>             [env: APP_ID=]  [default: unyt-progenitor]
        --app-port <app-port>         [env: APP_PORT=]  [default: 30000]

SUBCOMMANDS:
    dashboard     Display your dashboard
    help          Prints this message or the help of the given subcommand(s)
    progenitor    Call a progenitor function, Note: If your not a progenitor most of these commands will fail for
                  your agent
    zome_call     Call most zome functions provided by the Unyt app. Use at your own risk

```

## Network setup

`unyt_cli progenitor holofuel setup` stands up TestNet or MainNet from the same code. Besides the agent key flags, it takes the HOT bridge's three values on Ethereum. With none of them it stands up TestNet. With `--eth-network mainnet`, the vault and the website are required, and the setup refuses without them.

| Flag | Takes | On `base-sepolia`, without the flag |
| --- | --- | --- |
| `--eth-network` | `base-sepolia` or `mainnet` | `base-sepolia` |
| `--hot-lock-vault` | the HoloLockVault the bridge orchestrator watches, as `0x` and 40 hex digits. A mixed case address must pass its EIP-55 checksum. | `0xf9ca23d23e92c3d7bd08afced901df2ddb173937` |
| `--hot-bridge-url` | the bridge website's origin: `https`, or plain `http` on `localhost` or `127.0.0.1`, with no path, query, fragment or credentials. The app's Transfer In opens its `/lock` page. | `https://hot-bridge.unyt.dev` |

- `unyt_cli progenitor active-agreements`, run on the predecessor's progenitor, prints the agreements active there as the map `--carry-forward-from` reads to stdout, with its warnings on stderr.
- The setup lower-cases the vault. It cannot check the vault on Ethereum: with a vault that is not the orchestrator's, every bridge run that holds a deposit fails, and no withdrawal is paid.
- With `--carry-forward-from`, the vault must be the one the carried bridge holds: with any other vault, every run of the new bridge stops. A TestNet bridge carried from Sepolia holds `0xe3e064e3c2eef66cb93da8d8114f5084e92f48d6`, not the `base-sepolia` default.
  - When the predecessor map names that vault in its top-level `hot_lock_vault`, the setup compares the two in lower case and refuses a different one before publishing anything.
  - When the map names none, `--hot-lock-vault` is the operator's statement of the carried vault, and the setup cannot check it.

## Paying voucher claims

`unyt_cli zome_call voucher_payer` pays HoloFuel voucher claims. Each tick reads the agent's inbound payment requests. For each request whose note is a payload signed by the voucher worker, it reserves the claim with the worker and commits to the request. Nothing is kept on disk: each tick works out what to do from the ledger and the worker alone, and a reservation is never given back. A claim this request reserved is committed as long as the request is open, and a commit that landed closes the request. A request with no note is left alone. A request whose note is not a valid worker payload, or does not match its claim, is rejected. An error on one request is logged and leaves that request for the next tick.

```bash
unyt_cli --app-id <id> --app-port <port> zome_call voucher_payer \
  --worker-url https://<worker host> \
  --worker-pubkey-hex "$(curl -s https://<worker host>/v1/public-key | jq -r .public_key_hex)" \
  --run-interval-sec 60
```

| Flag | Env | Default | Takes |
| --- | --- | --- | --- |
| `--worker-url` | `VOUCHER_WORKER_URL` | | the voucher worker's origin, `https://` (`http://` for localhost only). Redirects are not followed. |
| `--worker-pubkey-hex` | `VOUCHER_WORKER_PUBKEY_HEX` | | the worker's Ed25519 public key, 64 hex digits, as `GET /v1/public-key` serves it in `public_key_hex` |
| `--dna-hash` | `VOUCHER_DNA_HASH` | | optional. The HoloFuel DNA hash the worker issues claims for. The command uses the app cell's DNA hash, and refuses to start when this flag differs from it. |
| `--unit-index` | | `0` | the unit the claims are paid in |
| `--run-interval-sec` | | | run as a daemon, one tick every N seconds (at least 1). Without it, runs one tick and exits. |

- The command signs its requests to the worker with the agent's key through lair. The node's conductor must run an external `lair_server`, given with `--conductor-config` (and `--lair-passphrase-file`). With only `--allow-cap-grant-signing`, the command refuses.
- Run one instance per agent. Two instances would act on the same requests.
- The fee comes from the network's global definition (its `compute_transaction_fee` terms for the unit), read each tick. A claim is paid only when the balance covers its amount plus that fee. Otherwise the tick reports the shortfall to the worker (`low-balance`), which mails the operator.
- The worker's public key is pinned by `--worker-pubkey-hex`. At start, the command reads `GET /v1/public-key` from the worker and refuses to start when the key differs. A wrong key would make the payer reject every proposal, and the app does not send a rejected payload again. A payload the pinned key does not verify is rejected only after the worker confirms it still serves the pinned key: if the key changed, the tick stops instead. A payload for another unit than `--unit-index` also stops the tick, since that is a configuration mistake and not the user's.
- Logs go to stderr at `info` for the payer (`RUST_LOG` overrides the filter).
- Run the daemon under a supervisor that restarts it, such as systemd with `Restart=always`. After 5 failed ticks in a row, the daemon exits with an error. When lair signing fails, the daemon connects to lair again before the next tick. When the conductor reconnects with a different cell or agent key, the daemon exits with an error.
