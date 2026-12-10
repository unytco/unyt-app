# App links

An app link opens Unyt on one network, with a pay, request, trade or agreement form filled in, or with one transaction shown. The person who opens it reads the form and submits it. A link never sends anything by itself.

## The link

```
https://<link domain>/<network>/<action>?<parameters>
<scheme>://<network>/<action>?<parameters>
```

| App | Link domain | Scheme |
| -- | -- | -- |
| Unyt, the MainNet app | `link.unyt.co` | `unyt` |
| Unyt Sandbox, the TestNet app | `link.unyt.dev` | `unyt-sandbox` |
| Unyt Dev, built from `src-tauri/tauri.conf.json` alone | none | `unyt-app-dev` |

* The `https` link is the one to share. Its page opens the app, and also offers the download. The scheme link opens the app directly. It suits software on the same device that knows the app is installed.
* A build takes its scheme from `plugins.deep-link.desktop.schemes` in its Tauri config, and opens only links of that scheme, in any letter case.
* `<network>` is the network's DNA hash: `uhC0k` and 48 letters, digits, `-` or `_`, in their exact case. The network's card in Value Networks copies it.
* Each value is UTF-8, percent-encoded. A bare `+` reads as a space.
* Names are exact and lower case. The app ignores a name that the action does not list. If a name that does not repeat appears twice, the app refuses the link.
* A link holds at most 2000 characters, no user, no port and no `#` part.

[`services/deep-link-grammar.ts`](../ui/white-label/src/services/deep-link-grammar.ts) holds every rule of the link's form.

## Actions

| Action | Parameters | Opens | Submits with |
| -- | -- | -- | -- |
| `pay` | `to`, `amount`, `memo`, `price` with `unit` | The Pay form ([`transfer-credits.ts`](../ui/white-label/src/components/transactions/modals/transfer-credits.ts)) | `create_commitment` |
| `request` | as `pay` | The Request form, the same component | `create_proposal` |
| `trade` | `to`, `give`, `get`, `memo`, `give_price` with `give_unit`, `get_price` with `get_unit` | The trade form ([`propose-transfer.ts`](../ui/white-label/src/components/transactions/modals/propose-transfer.ts)), as a new proposal, never a counter proposal | `create_proposal` |
| `view` | `transaction`, required | The transaction's details window ([`transaction-view.ts`](../ui/white-label/src/components/transactions/modals/transaction-view.ts)) | nothing |
| `agreement-pay` | `agreement` and `role`, required, then `amount`, `inputs`, `price` with `unit` | The agreement form ([`act-on-agreement.ts`](../ui/white-label/src/components/transactions/modals/act-on-agreement.ts)) | `create_parked_spend` |
| `agreement-request` | as `agreement-pay` | The agreement form | `create_parked_link` |

| Value | Format |
| -- | -- |
| `to`, and `receiver` in `inputs` | An agent key: `uhCAk` and 48 more characters. |
| `transaction`, `agreement` | An action hash: `uhCkk` and 48 more characters. `agreement` names any version. |
| `amount`, `give`, `get` | A number, one space and a unit symbol, such as `10%20HF`. Digits with an optional fraction, above zero, with no more decimal places than the unit allows. Each can repeat, once for each unit. |
| `price`, `give_price`, `get_price` | A number, one space and a currency code of the network's price table, such as `49%20USD`. It takes the place of the amounts on its side. |
| `unit`, `give_unit`, `get_unit` | The unit symbol that pays the price. |
| `memo`, `role`, and every key and string in `inputs` | Text. The only control character it can hold is the line feed. It holds none of U+061C, U+200E, U+200F, U+2028 and U+2029, and no character from U+202A to U+202E or U+2066 to U+2069. |
| `role` | A `ct_role_id` of the agreement. Never `executor`. |
| `inputs` | A JSON object, percent-encoded: `encodeURIComponent(JSON.stringify(inputs))`. Each key names an input rule that the role provides, other than its allocations and `return_address`, which the person fills in. Each value has that input's type. No object repeats a key. Each number reads back as written, so a number that the form would show as another number, such as `9007199254740993`, `1e999` or `0.10000000000000000001`, is refused. |

An agreement link opens only a public agreement, which is any agreement but a lane, system or example one. The link opens no form when any version has Lane or Global permissions, or when the newest version has a `Lane` or `System` tag or the tag `{"Public": "example"}` ([`utils/agreement-folders.ts`](../ui/white-label/src/utils/agreement-folders.ts)). An agreement with no tag opens, such as a one-time agreement the app creates. Lane and Global permissions mark a lane or system agreement whatever its tags say, as on `_lane_proof_of_service`. They count on any version, since an edit in the app saves the next version without them.

A unit symbol matches exactly, or else the one unit that differs only in letter case. Pay, request and trade take monetary and measurement units. Agreement links take monetary units only. No link takes a rated or nameable unit.

### Examples

The parser test reads these links, so each one keeps parsing.

```
https://link.unyt.co/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/pay?to=uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC&amount=25%20HF&memo=Order%201042
unyt://uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/request?amount=12.50%20HF&memo=Table%204
https://link.unyt.co/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/trade?to=uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC&give=30625%20HF&get=100%20HOT
https://link.unyt.dev/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/view?transaction=uhCkkp2noIic3fywIvGEEe9u5a1jT0l4MYZKckIlkwhySDsfXSpaY
https://link.unyt.dev/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/agreement-pay?agreement=uhCkkRiIkoTiKc0Kg-trjRBeW0X7Kl3CgW-J2QzCmWbtcUeIYzJUq&role=spender&amount=100%20HF&inputs=%7B%22receiver%22%3A%22uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC%22%7D
https://link.unyt.dev/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/agreement-request?agreement=uhCkk_2grdkNtdWcuaSZIBDBmThXJOM7ve3-vMOP5xo5HgohHrOIq&role=requestor&amount=25%20HF&inputs=%7B%22receiver%22%3A%22uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC%22%7D
https://link.unyt.co/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/pay?to=uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC&price=49%20USD&unit=HF&memo=Membership%20order%201042
```

## How a link reaches the form

1. **Worker.** A link to the link domain reaches the Cloudflare Worker in [`deploy/deep-link-redirect/worker.js`](../deploy/deep-link-redirect/worker.js). It first redirects an `http` link to `https`. For a path of a DNA hash and an action, it answers with a page. The page's Open Unyt button holds the scheme link, with the path and query unchanged. Any other path gets a 404.
2. **System.** The system opens the app that holds the scheme. On Linux and Windows, the link is the only argument of the new process. There, the app registers its scheme at each start, so a build that no installer set up still gets links. On macOS, the app bundle declares the scheme. A link to a running app reaches that app. On Linux and Windows, the single-instance plugin hands it over, and the second process quits. An instance started with `AGENT_ID` set, as `make launch-tauri` starts one, has no single-instance plugin, so a link starts a second app.
3. **Hold.** [`src-tauri/src/deep_link.rs`](../src-tauri/src/deep_link.rs) puts the start link from `get_current()` in a hold, and each later link from `on_open_url`. The hold keeps arrival order and one copy of each text. A later link also brings the window forward and emits `unyt://deep-link`, with no payload.
4. **Take.** `take_open_links` returns the hold and empties it. Only the main window holds the permission (`capabilities/main.json`). A link the window took does not come back after a reload. Every restart starts the new process with the app's arguments less any link: `deep_link::restart` serves the menu, the account restore and the `restart_app` command, and the updater's installer gets the same arguments.
5. **Dispatch.** [`services/deep-link-service.ts`](../ui/white-label/src/services/deep-link-service.ts) starts on the app root's first update. It listens for `unyt://deep-link`, then takes the links that wait, and takes again on each event. For each link, in this order:
   * If a link has the text of the link that is opening, it drops the link without a message. It does the same with the text of the link whose form or transaction still shows.
   * While another link opens, or while a form on the Transactions page is open, the link opens nothing and says why.
   * The parser reads it.
   * It waits for the view the app root shows: at the account gate, the boot and loading views and the migration wizard, with no time limit. It goes on at the dashboard and in a network. At an error view it says it cannot open the link.
   * It finds the joined network with the link's DNA hash, which must be enabled. Migration mode stops every action but `view`, with its own notice. An agreement link needs the Agreements menu ([`utils/agreements-menu.ts`](../ui/white-label/src/utils/agreements-menu.ts)).
   * It goes to Transactions and switches to the network.
   * It reads what the action needs from that network:
     * the units, and the latest price table for a price ([`deep-link-amounts.ts`](../ui/white-label/src/services/deep-link-amounts.ts))
     * the transaction, for `view`
     * every version of an agreement, and the code template and status of the newest version ([`deep-link-agreement.ts`](../ui/white-label/src/services/deep-link-agreement.ts))
   * It hands the result to `transactions-view` through `LinkHost.openLink`, which sets the form's prefill and opens it in the same update.

## The forms

* The submit button acts only on a click or tap, or on Enter or Space while it has the focus. Enter and Ctrl+Enter elsewhere submit nothing. The form opens with the focus off the button.
* The button acts only after the form stays in front for one unbroken second, in a focused and visible window. Focus or visibility that comes back starts the second again ([`utils/link-submit-guard.ts`](../ui/white-label/src/utils/link-submit-guard.ts)).
* Each agent key from the link shows in full. Under a key that is not saved, the form says "Not in your contacts". No key has to be saved before submit.
* The person can change every field the link fills in, and add or remove amount rows. An agreement link fixes the agreement and the role.
* The form says "Filled in from a link. Check the details before you submit."
* Next to an amount from a price, the form shows the price, the rate and the time of the price table. The line shows while the row keeps that amount in that unit.
* The agreement form opens on the newest version. When the link names an older one, the form says so, and names a changed code template or changed executor rules. The inputs stay apart from the agreement, the role and the amounts, so no input changes which agreement, role or amount the form submits. Amounts submit as exact decimal text. A link to a one-time agreement that already ran opens no form, and the form checks again at submit.
* The transaction view that a link opens has no control that acts on the transaction. Copying its ID stays. A person who is not a party first reads "You are not a party to this transaction". Under it, the view says whether the transaction is complete, or names the stage it waits at.

## Prices

* `amount = price / (currency rate * unit price)`, rounded up to the unit's decimal places, so the payee gets at least the price.
* The unit price and the rate come only from the network's latest price table, the conversion sheet that `get_latest_conversion_sheet` returns. No rate from `services/fx-rates-service.ts` reaches a form that a link fills.
* A price table older than `MAX_SHEET_AGE_HOURS` (3) opens no form.
* The currency code is letters only, in any case. The rate is 1 for the table's own currency.

## What the person sees when a link does not open

Each refusal is a toast. A message quotes at most 40 characters of a value, then an ellipsis, and shows each control, direction or line separator character as U+FFFD ([`services/deep-link-messages.ts`](../ui/white-label/src/services/deep-link-messages.ts)).

| When | The message |
| -- | -- |
| The link breaks a rule of its form | "This link is not valid", with the parameter, or the 2000 character limit |
| A form is open | "Finish or close the open form, then open the link again." |
| Another link is opening | "Another link is still opening. Open this link again when it is done." |
| The app shows an error | It cannot open the link while the error shows |
| No joined network has the DNA hash | "You have not joined the network this link is for." |
| The network is disabled, or the switch fails | The network is unavailable, or did not open |
| Migration mode, for any action but `view` | The migration notice |
| An agreement link in a build without the Agreements menu | "Agreement links are not available in this app." |
| An agreement link in Basic mode, in a build with the menu | Switch to Advanced mode, then open the link again |
| The network has no such transaction | It does not have the transaction yet, so open the link again later |
| A value the network cannot use: a unit, an amount, a price, an agreement, a role or an input | The message names the value, or the parameter `amount` or `price` that the role cannot take |
| An agreement that is not public | Agreement links open only public agreements, and the named one is not |
| `return_address` in `inputs` | A link cannot fill that input |
| A one-time agreement that already ran | It runs only once, and it already ran |
| The price table is too old | Its age, and the 3 hour limit |
| A read fails | Unyt did not read what the link needs, so open the link again |

## Logs

* The core logs "Holding a link to `<action>` on `<network>`" for each link. A part that is not a known action or a well-formed DNA hash shows as "an unknown action" or "an unknown network".
* The service logs the action and the network of a link that parsed, and the rule and parameter name of one that did not.
* Above the debug log level, no log line holds a link, a parameter value or a message that quotes one. At the debug level, the data services log what they read, such as the transaction that a view link opens.

## Limits

* A link cannot send anything, fix a value, join a network or run an agreement. Swap, transfer in and transfer out have no links.
* A link opens only its own app. A Sandbox link never opens Unyt, and a Unyt link never opens Unyt Sandbox.
* A link names one DNA. When a network moves to a new DNA, its links need the new hash.
* After a rejection, a `view` link does not find the payer's reclaim: `get_status_of_reject` stops at the rejection.
* The network stores an agreement link's role, amounts and inputs in one record of at most 1000 bytes, and refuses a larger one at submit.
* The app finds the network by the DNA hash's exact bytes, so a hash whose letter case changed on the way opens nothing.
* Anyone can change a link before it is opened, so a link proves nothing about who sent it.
* An agreement link can name an agreement that any agent published, and the form does not show who published it.
* Once a person lets a link site open Unyt from the browser, any site can bring Unyt to the front with a filled form, without a tap. Nothing is sent until the person uses the guarded submit button.
* A long string input can scroll out of view in the agreement form.

## Tests

| What | Test |
| -- | -- |
| The link's form | `ui/white-label/src/services/__tests__/deep-link-grammar.test.ts` |
| Amounts and prices | `ui/white-label/src/services/__tests__/deep-link-amounts.test.ts` |
| The agreement check | `ui/white-label/src/services/__tests__/deep-link-agreement.test.ts` |
| Dispatch and its messages | `ui/white-label/src/services/__tests__/deep-link-service.test.ts`, `ui/white-label/src/components/transactions/__tests__/transactions-view.test.ts` |
| The forms and the view | each form's test under `ui/white-label/src/components/transactions/modals/__tests__/`, and `link-submit-guard.test.ts` and `link-agent-key.test.ts` |
| The Worker | `ui/white-label/src/__tests__/deep-link-redirect.test.ts` |
| The hold, the restart and the permissions | `src-tauri/src/deep_link.rs` and `src-tauri/tests/window_permissions.rs` |
| A link that starts the app, a link a second launch hands over, and a restart | `tauri-ui-tests/specs/mocked-app-links.test.ts` |

The app test starts the built app with a link as its only argument, then gives each later link to a second launch. It runs its own D-Bus session bus, so the single-instance plugin finds only the app under test, and it runs on Linux only. Every mock network has the DNA hash `uhC0kAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB`.

A change to the Worker page's script or style changes its hash. The Worker test then fails and shows the header the page needs.

To try a link on Linux or Windows, give it as the only argument of a Unyt Dev binary. It opens as a start link, or reaches the instance that already runs:

```bash
target/debug/unyt-app-dev 'unyt-app-dev://<network>/pay?amount=1%20HF'
```
