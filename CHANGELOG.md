# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- UI: **On a phone, screens and dialogs fit the screen and keep clear of the status and navigation bars.**
- UI: **On Android, back closes the open dialog or menu, else goes back one page.**
- UI: **Exporting history asks where to save the file, and names the file it saved.**
- UI: **Saving a lane or agreement design to a file asks where to save it, and names the file it saved.**
- UI: **An exported file is named with today's date where you are.**
- UI: **The notice at the top of the screen shows the app's font and its icon.**
- App: **On Android, the screen makes room for the keyboard, so the field you type in and the dialog's buttons stay in view.**
- App: **On Android, the app no longer stops on a white screen at startup.**
- UI: **On Android, tapping a network always opens it, even right after the app starts.**
- App: **On Android, a phone with an outdated WebView shows how to update it.**
- App: **On Android, changing the font size no longer starts the open screen over.**

### Added

- UI: **On a phone, the Swap, Transfer and Pay buttons name themselves, and each action item opens with Review.**

### Changed

## [1.0.3]

### Fixed

- UI: **The Admin page's Upcoming Agreements column shows only a newer version of the enforced agreement.**
- UI: **A trade or a counter proposal sends each amount exactly as the form shows it.**
- UI: **The agreement form keeps the role you picked whatever its inputs are named, and submits amounts exactly as you type them.**
- UI: **The agreement form submits nothing to a one-time agreement that already ran, and says so.**
- App: **Opening a link while you restore an account leaves the restore intact.**

### Added

- App: **Links open Unyt with a form filled in, or with a transaction.**
- UI: **Each network card shows its DNA hash and copies it, and a transaction's details window has a button that copies its ID.**

### Changed

- App: **Export Agent Key saves one small `.unytkey` file that holds your account key under your passphrase, and a restore reads that file.**
- UI: **Text is set in Inter on Linux, Windows and Android, and in the system font on macOS and iOS.**
- UI: **The balances in the agent menu show the headings "Units of exchange" and "Units of measure".**

## [1.0.2]

### Fixed

- App: **The Linux AppImage draws its window on Ubuntu 26.04 and other systems with a newer Mesa.**
- App: **The Windows app starts on machines without the Visual C++ runtime installed.**

### Added

- UI: **Until you save a backup with Export Agent Key, Unyt asks for one.**
- App: **A backup restores your account and its history on a new device, in this or any later release.**
- App: **At every start, Unyt checks that this device holds the latest copy of your account, and a device with an old copy does not open.**

## [1.0.1]

### Changed

- UI: **The MainNet app has no hidden way into developer modes or network creation, and a device that had them unlocked opens in Basic mode.**

## [1.0.0]

First MainNet release of Unyt.

### Added

- CLI: **`unyt_cli progenitor global set-migration` and `set-recovery` take `--until <TIMESTAMP>`, and the network's settings they write run to that moment.**

### Changed

- CLI: **On a network that `unyt_cli progenitor holofuel setup` stands up, an HF spend pays no fee.**

## [0.117.0]

### Fixed

- A blockchain bridge run pays up to 256 withdrawals.
- A release version bump no longer changes `alliance.dna`. Only a change to zome code does.
- DNA: **A notary attests a close only when the agent's own summary holds the state its chain closed on.**
- DNA: **A notary refuses for good a summary the close validator refuses or whose definition the progenitor did not write. An unreadable chain or definition is retried.**
- UI: **A long transaction note wraps inside its box in Interaction Details.**
- After a counter-proposal, or a commitment to one, Available Balance holds back exactly what your open proposals reserve.
- UI: **A quote in an agreement title or contact name stays in its own column in an exported CSV.**

### Added

- UI: **On a device with no network yet, the join screen opens by itself with your network's code filled in.**

### Changed

- A bridging run records only the coupons of the withdrawals it pays.
- UI: **The Vouchers tab lists Type, Balance, then each voucher's short id (`00c..12af`), which opens the voucher's page in your browser.**
- UI: **While you verify your identity, the app shows your agent key's identicon to match against the one on the emailed link's page, and Cancel takes you back to the email form.**
- UI: **The identity check's email form, waiting view and error messages are simpler, left-aligned and no longer red.**
- UI: **A new device no longer greets you with "Welcome back": the first step always shows Your Agent Key, with Continue.**

## [0.116.0]

### Fixed

- UI: **A lane made in the lane wizard runs for thirty days.**

### Added

- CLI: **A `unyt_cli` from a CLI release prints that release's version with `--version`, such as `0.116.0.1`.**
- CLI: **`unyt_cli zome_call collect_fees` collects the fees parked to the network's fee collector and accepts their RAVEs.**
- CLI: **`unyt_cli zome_call voucher_payer` pays HoloFuel voucher claims: it reserves each claim with the voucher worker, then commits to the user's payment request.**

### Changed

- CLI: **`unyt_cli progenitor extend-windows` takes `--until <TIMESTAMP>` in place of `--days`, and runs the network's settings and every lane's to that moment.**
- CLI: **`unyt_cli progenitor holofuel setup` gives both lanes the five-minute window it gives the network's settings.**

## [0.115.2]

### Fixed

- UI: **Reopening the app during an email and identity join picks the join up where it left off.**
- UI: **While you wait for your identity check, a slow or failing joining service shows "Trying again" and both buttons keep working.**
- UI: **A join from a device whose clock is off says to check that its date and time are set automatically.**

### Added

- UI: **The app's log file records what both of its windows write to the console.**

### Changed

- UI: **The identity check screen shows your full agent key, with a Copy button.**

## [0.115.1]

### Fixed

- UI: **A new install that joins with your email and an identity check sends you the verification link.**

### Added

- UI: **The voucher service, migration router and HOT bridge values can be set when the app starts, as the joining service can.**

### Changed

- UI: **The badge on the email join form reads "KYC verification required".**

## [0.115.0]

### Fixed

- UI: **About fits on the screen, with the versions on one line and no network stats.**
- UI: **Interaction Details for the receipt of an executed agreement shows your credit or debit box with its amount.**
- UI: **The Vouchers tab lists your vouchers for the email you joined with.**

### Added

- CLI: **`unyt_cli zome_call credit_limit` prints the credit limit a credit check would grant your agent now.**
- CLI: **`unyt_cli progenitor holofuel setup --no-hot-bridging-agreement` stands up a network whose app offers no HOT bridging.**
- UI: **Joining a network can ask for your email and an identity check, then finish on its own once Didit approves you.**

### Changed

## [0.114.0]

### Fixed
### Added
### Changed

- CLI: **`unyt_cli progenitor holofuel setup` takes each special agent's HF credit and each lane's service infrastructure account as flags.**

## [0.113.0]

### Fixed

- UI: **Saving Special Agents on the Value Networks tab keeps the list of agents who can issue each restricted unit.**
- UI: **Dates and fee percents take the chosen language's own form, and a language switch updates the open page's title and dates at once.**

### Added

- UI: **Settings offers Dutch.**

### Changed

- UI: **The Value Networks tab shows every global and lane definition field, with each unit's fees and issuers, and scrolls as one page.**

## [0.112.0]

### Fixed
### Added

- UI: **On a HoloFuel network, Settings has a Vouchers tab that lists your vouchers and redeems an amount from one with a payment request.**
- DNA: **A lane can name a reserver, whose credit rises by each swap it reserves.**
- CLI: **`unyt_cli zome_call reserver` reserves each HOT to HF swap sent to the HOT reserver, then accepts it, and rejects one it could not reserve within three hours.**

### Changed

- UI: **While a migration is pending, Swap, Transfer In and Transfer Out say App Migration in Progress.**
- UI: **Settings' App Preferences tab is now called Options.**
- CLI: **`unyt_cli progenitor holofuel setup` takes `--hot-reserver` in place of `--hf-swapper`.**
- CLI: **On a network `unyt_cli progenitor holofuel setup` stands up, the HOT reserver's HF credit is the HOT it reserved, and the progenitor holds the special HF credit.**
- CLI: **`unyt_cli progenitor holofuel setup` names no service infrastructure or ops account.**
- UI: **The HOT to HF swap goes to the HOT Reserver, and the admin's special agents editor names it.**
- DNA: **The app runs on Holochain 0.7.1 under a new DNA hash, so it reaches an existing network only by migration.**

### Removed

- DNA and CLI: **The network's settings name no HF swapper, and `automated_hf_swap` is gone.**

## [0.111.0]

### Fixed

- DNA: **A reclaim of a rejected commitment returns its units but not its fee, and the agent can still close its chain.**
- DNA: **An agent with a long chain keeps transacting, running agreements and passing a cool-down.**
- DNA: **A transaction is credited back at most once, and a response or agreement run dated before what it answers or spends is refused.**
- DNA: **A counterparty stops dealing with an agent, and a notary ends its migration, only for a warrant that proves the agent forked its chain. A notary does not approve or attest an agent with any other warrant.**
- DNA: **An agreement run leaves the parked links of an agent that forked its chain unspent, and a run's receipt, a parked spend or an invoice payment is refused when its executor or invoicer forked theirs.**
- DNA: **An entry or agreement run whose object keys cost too much to decode is refused.**
- DNA: **An agent counts as closed, and a notary attests its close, only for a close the agent signed.**
- DNA: **A transaction shows Warrant found, and the network snapshot counts an agent as warranted, only for a warrant that proves the agent forked its chain.**
- CLI: **The HF swapper reconnects after lair restarts, instead of failing every tick until it is restarted.**

### Added

- DNA: **A payment stranded by a counterparty who left the network, or sent to an address no key holds, can be paid back by the network's recovery agent.**

### Changed

- CLI and UI: **The TestNet HOT bridge is on Base Sepolia, `base-sepolia` in place of `sepolia`, and Transfer In and Out name it Base Sepolia Blockchain (TestNet).**
- UI: **The welcome screens call the device's key an Agent Key, and the joining and network texts spell Unyt with a capital U.**
- UI: **While Transfer Out loads its bridging networks, it says the wait can take a few minutes.**
- UI: **The Pay, Request, Trade and Transfer Out modals no longer show a separate Add Contact button, and the add button in every contact field reads Add Contact.**
- UI: **The HOT to HF swap first recommends swapping to HoloFuel only to buy hosting or services in the Decent Marketplace, and its rate line names the swap agent.**

### Removed

- UI: **Pressing Ctrl eight times no longer opens the network setup wizard.**

## [0.110.2]

### Fixed

- App: **On Windows the conductor starts after the password prompt instead of failing with `DataRootPathTooLong`. The app keeps its keystore and network data in `%LOCALAPPDATA%\<app identifier>`.**
- App: **On Windows the main window opens centered and fits the screen's work area. On a scaled display, the bottom of the app is no longer under the taskbar.**

### Added
### Changed

## [0.110.1]

### Fixed

- UI: **While a lane's settings edit is pending, Transfer Out and Transfer In offer the lane's bridge in force, and a transfer out cites the lane's settings in force, not the pending ones the network refuses. A lane with no settings in force yet offers no bridge, and a transfer in request is filed under the lane whose bridge in force it names.**

### Added
### Changed

- UI: **The HoloFuel network's card shows the HoloFuel logo, the header inside a network shows the HoloFuel icon, and the app and CLI spell the name HoloFuel.**

## [0.110.0]

### Fixed

- DNA: **A counterparty stops dealing with an agent, and a notary ends its migration, only for a warrant that proves the agent forked its chain. A notary does not approve or attest an agent with any other warrant.**
- DNA: **An agreement run leaves the parked links of an agent that forked its chain unspent, and a run's receipt, a parked spend or an invoice payment is refused when its executor or invoicer forked theirs.**
- DNA: **An entry or agreement run whose object keys cost too much to decode is refused.**
- DNA: **An agent counts as closed, and a notary attests its close, only for a close the agent signed.**

### Added

- UI: **On a network the app sets up, Transfer In and Transfer Out name the Ethereum network, lock vault and bridge website the app was built for.**

### Changed

- CLI: **`unyt_cli progenitor holofuel setup` publishes the TestNet HOT bridge by default, and the MainNet one with `--eth-network mainnet`, `--hot-lock-vault` and `--hot-bridge-url`.**
- CLI: **`unyt_cli progenitor holofuel setup --carry-forward-from` refuses a lock vault other than the one the predecessor map names.**
- Library: **The HOT bridge and the lane blockchain bridge take their lock vault from their publisher, and stop a run whose carried state does not hold it.**
- UI: **The prototype's HOT Bridge card refuses a bridge template that still holds the library's placeholders.**
- App: **The app updates only from its own releases.**

## [0.109.0]

### Fixed

- DNA: **A migrated chain opens on the new network only once its notaries have attested that the old chain closed, and no spend or agreement run appended after that close validates on the old network.**
- DNA: **A migrated balance is credited to a chain only once.**
- DNA: **A chain being migrated holds one closing summary.**
- DNA: **An agent's carried-forward units hold only what its receipts brought, so a migration takes only those to the new network.**
- DNA: **A spend's credit limit comes only from the credit limit agreement, and only a lane's bridging agent can raise it through that lane's credit limit adjustment.**
- DNA: **A parked spend is consumed only by the executor it was parked to, and pays out only on the agreement it was parked to.**
- DNA: **A gated Rated or Nameable unit is issued only by the agents the network or lane settings list for it, and an agreement passes one on only as the whole value that was parked.**
- DNA: **Paying an invoice pays the agreement and executor its author set, or is refused with the invoice named.**
- DNA: **A script that holds too much, recurses too deep, calls `sleep` or captures in a closure fails its run, instead of stalling every node that checks it.**
- DNA: **A set of inputs or a data blob is checked against its schema within a fixed amount of work, whatever the schema holds, instead of stalling every node that checks it.**
- DNA: **An agreement template whose input or output schema names a type the check does not know is refused when it is written, instead of refusing every run that reaches that type, and a value its schema types `integer` is refused when it has a fractional part.**
- DNA: **An agreement run is refused when its computed values or a deposit proof do not match its template's schema, and a template or document definition whose schema constrains a value without naming its type is refused when it is written.**
- DNA: **A template or document definition schema enforces `additionalProperties`, `enum`, `const` and `anyOf`, and one holding a keyword nothing enforces is refused when it is written.**
- DNA: **An entry holding an object of more than 2,048 keys is refused, instead of stalling every node that checks it.**
- DNA: **A script makes a bounded number of host calls, answers a repeat read from the first or pays for it, and pays for a large data blob or an agent's chain by its size, instead of stalling every node that checks it.**
- DNA: **The network's shared directories of lanes, conversion sheets, global definitions and units take only the entry each directory is for, and the member registry takes a member's entry only during their own setup.**
- DNA: **Collecting an agreement payout checks the payout itself, instead of re-running the whole agreement on every node that checks the collect.**
- DNA: **A collected agreement payout names the agents that funded it, and nobody else.**
- DNA: **A run records the time its script ran, so a bridge withdrawal's cool-down reaches the same answer on the executor's node and on every node that checks it.**
- DNA: **An agreement run records only the inputs its agreement declares, and the value validation derives for an input in exactly the shape its script was handed; a script cannot call `eval`, and a data blob that will not parse is reported by its size rather than copied into the error.**
- DNA: **A spend's credit limit counts only when the credit check behind it was run under the same network and lane settings the spend is priced under.**
- DNA: **Accepting, rejecting, countering, collecting, reclaiming, committing to a proposal or running an agreement waits until every action it uses is held as part of its author's chain.**
- DNA: **Accepting, rejecting, reclaiming, countering or committing to a counter frees credit only for a proposal or commitment on the agent's own chain.**
- DNA: **Committing to, accepting from, collecting from or reclaiming against a warranted agent is refused, naming the warrant.**
- UI: **A network's Project Web Address opens as a link only when it is an `http` or `https` address; any other address is shown as text.**
- UI: **A joining code whose joining service is not at an `https` address is refused as soon as you paste it, and its preview shows the DNA hash the code names.**
- UI: **The joining screen shows an error with Retry, not a spinner that never ends, when it cannot reach or read the joining service or cannot finish setting up.**
- UI: **The DHT validation status in Interaction Details fills with the validation receipts of a Reject, Reclaim or Receipt you created, and of an interaction whose status cannot be read, instead of loading forever.**
- UI: **A joining screen reloaded while verifying asks for the code again, and Retry after a failed approval check keeps waiting on the same join.**
- UI: **Interacting with an agreement parks each role's link the way its code template declares, and submits nothing when that template cannot be read.**
- UI: **Enter in a note field starts a new line, Enter on a button or a unit picker presses it, and Enter sends nothing from Swap Initiated or while an agreement's Submit is disabled.**
- UI: **Acting on an agreement parks the spend or invoice amount you typed, shown as a debit for a spend and a credit for an invoice.**
- UI: **An agreement action you submit completes even when you close its dialog while it sends.**
- UI: **Saving the network's special agents keeps its pricing oracle.**
- DNA: **The network's settings have one version in force at a time, and so do the settings filed on each lane. A change takes effect when the settings before it expire, and the admin screens say when that is.**
- DNA: **A refused agreement run names only the input that failed, and a log line, or a refusal in validation, quotes at most 4 KiB of any value an author wrote.**
- DNA: **A parked link is the kind its agreement declares for its role, so one filed with the wrong consumed flag cannot stop every later run of that agreement, the bridge's credit limit adjustment included.**
- DNA: **A run of an agreement that pays one spend at a time deletes only the spend it pays, and the others stay parked for a later run.**
- DNA: **A parked link under a role missing from its agreement template's role list is refused when it is parked.**
- DNA: **A node that cannot read a parked link's type tries again, instead of refusing the spend or run that holds the link.**
- DNA: **Proposals and requests from a stranger no longer slow your payment list or the agreements waiting to run, and the network snapshot no longer slows as agents' histories grow.**
- DNA: **The network snapshot and an agent's summary show closed chains, and the snapshot lists an agent it cannot read yet as not validated.**
- DNA: **A payment still being negotiated when a lane's settings are replaced can be countered, committed to and accepted.**
- DNA: **A conversion sheet is accepted only while the network settings it names are in force, and the prices shown come from the newest sheet not dated in the future.**
- DNA: **An agreement run is accepted only while the network settings it names are in force.**
- UI: **The app opens on its loading screen and then its first screen**, instead of an empty window while it starts.
- UI: **A transfer in request shows the date it arrived.**
- UI: **The connection status says when no value network is open, and reads the same in the footer and in the panel it opens.**
- UI: **The Value Networks tab and the screen it opens carry one name, in every language.**
- UI: **The screens a first run meets read in the language you chose**, from the boot screen through keystore, identity and joining a network.
- UI: **Export Agent Key writes one backup file however often you click Export.**
- UI: **A transfer out that never reached the network says so straight away, and one confirmed after a timeout is added to your watch list.**
- UI: **Pay, Request and Submit wait until the recipient you chose, however you chose it, is looked up on the network, and one the network does not hold shows as not found.**
- UI: **A receiver you save as a contact during its lookup stays saved, so an agreement's Submit is enabled once it is found.**
- UI: **A bridging link or a claim link opens in your browser only when it is a web address, and says so when it is not. A claim whose link never opened stays on your list.**
- UI: **The join dialog stays open until a join finishes, says so when one runs long, and still opens the value network when a slow join completes.**
- UI: **The HOT to HF swap uses the swapper the network's settings name, and is hidden on a network that names none.**
- DNA: **No other agent can file a bridge deposit on your node or show you a transfer-in request.**
- Library: **The credit limit adjustment templates admit no oracle until the agreement's publisher names one.**
- Library: **The bridging templates admit no bridging agent until the agreement's publisher names one.**
- CLI: **`unyt_cli progenitor holofuel setup` publishes a HOT bridge that takes deposits only from the HOT bridging agent.**
- DNA: **The DNA never signs raw bytes with your agent key, and the prototype's troubleshooting tools sign JSON only.**
- CLI: **The HF swapper swaps only HOT into the same amount of HF, and rejects any other commitment.**
- UI: **The action list, history and watch list update within seconds when a transaction reaches you.**
- DNA: **A document definition whose schema no data can be checked against, or an agreement naming a role its code template does not declare, is refused when it is written.**
- UI: **An agreement run started just after the network's settings change runs under the new settings instead of failing.**
- UI: **A link to an outside web page opens in your browser instead of replacing the app, and a released app has no web inspector.**
- UI: **The close screen shows notaries checking your closing summary, and says your balance opens in the new version once enough notaries confirm the close.**
- UI: **A network or lane set up or edited in the app takes the deposits that raise credit only from the bridging agent it names.**
- UI: **The bridge of a network or lane set up or edited in the app takes deposits only from the bridging agent it names.**
- DNA: **Only the progenitor adds a lane or changes a lane's special agents, units or agreements, and only the progenitor sees those controls; a lane's editors change its basic info and editors.**
- UI: **Update now installs only a newer version signed with our release key, then restarts the app into it.**
- UI: **Update now installs only the version shown, built for your arc, platform and installer.**
- UI: **The totals shown when you pay invoices or execute an agreement count only what you ticked.**
- UI: **Execute on an agreement runs every link waiting for it, not links from a group you viewed before.**
- DNA: **An agreement run stops reading its query inputs at a fixed budget, and an agreement asking too much of one query is refused when it is published.**
- DNA: **The network's or a lane's settings are refused when they name a credit limit adjustment that does not list the agents who may file deposits to it.**
- UI: **The contact search takes a space, so a saved name like "Rob 104" can be typed in full. The arrow keys move through the contacts it lists, Enter picks one, and Escape closes the list without closing the dialog it sits in.**
- UI: **A code block in the Build tab shows its copy button's icon, which turns into a check once the code is copied.**
- UI: **A published template in the Build tab shows its Copy ID button, which copies the ID of the version on screen and says Copied.**
- UI: **An agreement's or a template's identicon in its Build tab properties and version history, and in the Value Networks tab's agreement chips and picker, copies its ID on every click, without choosing the version, opening the agreement or picking the option. Each version in an agreement's version history shows its own identicon, and an identicon's copied check shows in full for two seconds.**
- UI: **A published template or agreement with a blank title opens in the Build tab with its content, version history and Edit, Copy and Archive, instead of as an empty new one.**
- UI: **Cancel or Dismiss in a claim coupon's Dismiss confirmation closes only the confirmation, not Interaction Details behind it.**
- UI: **In the network graph, agents tagged C1 or C2 show their own traffic to Me, with no group circle on another agent's connection. The tag and their avatar ring are a quiet grey, and the tag says on hover or focus that they run on the same Holochain Conductor.**
- UI: **In the network graph, an agent that shares its conductor's connection says so in its hover card and names the agent whose lines carry it, instead of saying Not connected.**
- UI: **The network graph draws the lines to a peer whose gossip reports errors or timeouts in red, where they were grey.**
- DNA: **Two builds of the same source on one machine give the same DNA hash.**
- App: **No page in the app can change the bootstrap or relay servers it connects to.**
- UI: **Close closes Interaction Details when it has no interaction to show and on a transfer-in request.**
- UI: **After a click in a dialog, Tab shows the focus ring on the control it reaches straight away, the ring is easy to see on a dark dialog, and a white button's border is dark enough to see against the dialog.**

### Added

- CLI: **`unyt_cli zome_call get_latest_global_definition` prints the migration config of the network's newest settings, even a change still waiting for the settings before it to expire.**
- CLI: **`unyt_cli progenitor holofuel setup` names the HF swapper in the network's settings, and `unyt_cli progenitor global get` shows it.**
- CLI: **`unyt_cli progenitor extend-windows` makes the network's settings run at least thirty more days**, so a live network's settings do not expire out from under it.
- UI: **A value network can be removed from its card on the dashboard**, including one that failed to finish setting up.
- UI: **A value network's Core Agreements and the network's settings offer (None) for the credit limit adjustment.**
- UI: **Transfer In's bridging step offers Copy URL beside Proceed, so the bridging link can be opened in the browser of your choice.**

### Changed

- UI: **A claim coupon in the action list offers the same Claim as Interaction Details, in place of Copy Claim URL.**
- UI: **A claim coupon's Dismiss button explains what it does when you point at it, in place of a separate info icon.**
- UI: **A claim coupon leaves the Action List once it is redeemed on Ethereum, and Interaction Details then shows it as redeemed. An expired coupon stays there marked Expired, with Dismiss and no Claim. Claim and Copy Claim URL no longer clear a coupon; only a redemption or Dismiss does, and Dismiss clears it at once.**
- App: **The app is named Unyt. It installs as a new app, next to Unyt Sandbox.**
- CLI: **`unyt_cli progenitor holo-hosting setup` is now `unyt_cli progenitor holofuel setup`.**
- UI: **Interaction details state each unit's fee beside its amount, and every box and trade section states its unit count with the estimated value beside it.**
- Library: **The network's credit check agreement is titled "Global: credit check (Holofuel)".**
- CLI: **`unyt_cli progenitor holofuel setup` gives the Holo Hosting lane the units HOT, Gossip, Storage and DHT-Gets, and puts Wind Tunnel's units at 5 and 6.**
- Library: **The Holo Hosting proof-of-service agreement credits gossip to unit 2 and storage to unit 3.**
- CLI: **`unyt_cli progenitor global set-migration` gives the settings it writes a window as long as the one they replace, at least a day, and takes `--days` to choose another length. Over a lapse, the window runs that long past now.**
- UI: **The DHT validation status in interaction details is a network icon that fills one of its five segments per validation receipt, and all five once the receipts are complete.**
- UI: **Neutral buttons, such as a wizard's Back and an edit dialog's Cancel, have the same rounded corners as every other button.**

### Removed

- UI: **The Activity section of a value network's closing review in Migrate Unyt, which counted its commitments, receipts, proposals and reclaims.**

## [0.108.0]

This release rebuilds v0.107.0 on a new DNA lineage and carries no application change.

## [0.107.0]

### Fixed

- CLI: **`unyt_cli` signs through lair, and stops with the reason against a node that cannot offer it.** Connecting no longer writes a capability grant to the agent's chain: on a chain that has already closed that grant is invalid, peers warrant the agent for it, and its signed close can never be served again. `--allow-cap-grant-signing` asks for that write on purpose, per invocation, for a conductor with no external lair such as a local sandbox. Lair is still used wherever the node has it.

## [0.106.0]

This release rebuilds v0.105.0 on a new DNA lineage and carries no application change.

## [0.105.0]

### Fixed

- UI: **The app finishes starting, or says it could not, instead of sitting on the boot screen or opening onto empty screens.**
- UI: **The app holds its connection instead of dropping it every 30 seconds and cancelling the transaction or edit in flight.**
- UI: **Your balance and credit limit refresh on their own once a dropped connection comes back.**
- UI: **The settings screen shows your full agent key, and an error shows its real text wherever it appears or is copied.**
- UI: **Accept and reject stay disabled while their own action runs, and an item that was already handled says so before it leaves the list.**
- UI: **A transaction interrupted by a dropped connection is sent once, and the app says a request that did not come back may still have gone through.**
- UI: **A transfer out that times out is confirmed only once that same withdrawal is found in your history.**
- UI: **A reclaimed or rejected transaction names its amount, who reclaimed it and what was rejected, and the agreement wizard and Build screen name their own controls.**
- UI: **Error messages read in the language you chose.**
- DNA: **A bridging agent's credit limit is carried in the state its chain closes with**, so it can take a deposit again straight after migrating.
- UI: **The Build screen keeps your unsaved edits when the app reconnects.**
- UI: **The app says when it could not check an agent, rather than reporting the agent as missing.**
- UI: **A payment or save refused because another write was in progress says so, and says to check whether it went through.**
- DNA: **A record read that fails on a validating peer is retried**, where it used to count against the agent who published.
- DNA: **A rate an agreement computes reaches its output as the number it computed**, where every float used to arrive as zero.
- DNA: **An agreement whose cool-down window or script output the DNA cannot total is refused**, where it used to run on an empty one.
- DNA: **A payout whose total overflows the unit's limit is refused**, where the overflow used to read as no payout at all.
- DNA: **A unit defined with an average summary is refused**, where it used to be accepted and then stall validation for whoever first received it.
- DNA: **A record is read as the entry type it was committed under**, where bytes committed as one type could be read as another and set a balance.
- DNA: **A link is refused unless it sits where the entry it points at belongs**, where an agent could attach their own record to an agreement, an anchor or another agent they chose.
- DNA: **An agreement's script can only reject or redact a parked link the execution loaded**, where a redaction deleted any link it named.
- UI: **A transfer out's claim section sits at the top of the interaction details, above the transaction flow.**
- UI: **Every copy button confirms the copy, and says so when the clipboard refused it.**
- UI: **Your balance, credit limit and converted amounts stay on screen when a refresh fails.**
- UI: **A balance the app has not managed to read says so, and appears on its own once it can.**
- UI: **The refresh after an action runs even while the app is in the background.**
- UI: **Each value network shows its own units, and they stay on screen when a refresh fails.**
- DNA: **Every transaction type's validation now checks a transaction's interactions against all transaction types**, not only its own.
- DNA: **An accepted transaction shows the receipt that settled it.**
- DNA: **An entry is tagged and retagged by whoever its permission space lets edit it, and the shared library and tag folder links cannot be removed at all.**
- DNA: **A special agent can edit an agreement or template in their space from a normal client**, where the update used to fail before validation for anyone but the entry's author.
- DNA: **The alliance snapshot counts each agent once**, where an agent holding several join links used to count once per link.
- DNA: **The agreement and template listings keep loading whatever a peer writes into the tag tree**, where one malformed link stopped them for every agent, permanently.
- DNA: **A RAVE is refused unless the agreement it names points at the template it names**, where an executor could run any template's script under any agreement whose roles admitted them.
- DNA: **An item tagged with a dot near the start, such as u.s.a, appears in its folder**, where it was filed under a path no folder listing reads.
- DNA: **A tag added on one update of a data blob, template or agreement can be removed on any later update**, where the removal used to fail with "Link does not exist" and the whole update with it.
- UI: **The balance in the header says when it is showing the base unit instead of your reference currency**, and whether that is a conversion sheet still loading, a missing rate, or a sheet it could not read.
- UI: **A reference currency the conversion sheet does not carry is looked up once a minute at most**, where every screen showing a balance used to ask the rate service again on every render.
- UI: **A converted amount smaller than a cent shows as zero**, where it read NaN.
- UI: **Total Invoiced and Total Spent keep every decimal the network sent**, where a long amount was rounded to a whole unit.
- DNA: **Removing a tag from an entry removes only that tag**, where it used to remove whichever of the entry's tags shared its first three characters.
- DNA: **A network whose DNA properties cannot be read refuses every record on it**, where it used to open the membrane and let any agent act as the progenitor.
- DNA: **A spend is refused when the global definition or a lane it names has expired or is not yet in effect**, where only a fee collection checked the window.
- DNA: **An agreement input the app works out for itself is worked out again by every peer**, where an agent could write in a credit adjustment nobody granted them and spend against the credit limit it produced.
- DNA: **An agreement run refuses a value network that is not in effect**, where a bridging agent could keep the credit its lane granted them after that lane expired.
- UI: **Transfer and Proceed act once however often they are clicked, and the transfer dialogs always close on the X.**
- UI: **A payment or request made while the app is writing something else still goes through**, where the two arriving together could get it refused.
- UI: **A payment the app could not confirm says so**, where a second payment to someone you had already paid could be reported as done without ever being sent.
- UI: **A unit's type reads in the language you chose, wherever the app names it.**


## [0.104.0]

### Fixed

- **The bridge transfer's Max amount now leaves room for the fee.** On a network that charges one it offered the whole spendable balance, which the network then refused.
- **A failed read of the network's unit registry no longer reads as an empty one.** It could start a second registry and hand a new unit the base unit's index, and it could show the unit list as a single placeholder unit.
- **A network holds one unit per symbol, and a definition write naming one it already has is refused.** It quietly created a second unit under that symbol and put the write's fee on the copy, so the network charged nothing on the unit people spend while reporting that it charged.
- **A warning banner under the migration banner says a transaction with someone who has already migrated cannot be recovered.**
- **Migration status text is clearer.** A timed-out notary now reads as failed rather than replaced, a close failure states what happened instead of suggesting a connection problem, and a value network's closing review lists every unit it defines, including ones at zero.
- **Warnings show a warning triangle.** The migration banner and the failed-transfer toasts named a glyph the app did not ship, so they rendered no icon at all.
- **A parked link is refused unless its author qualifies for the role it claims.**
- **An agreement input a role provides is refused unless the parked link it names carries that value for that role.**
- **An agreement that declares the same input name twice is refused.**

### Added

- **Every transaction states the fee it was charged**, and the app shows it beside the amounts, estimates it as a send is typed, and states what each unit still owes.

### Changed
- The app moves onto the upstream joining-service contract, and membrane proofs are now enforced by every peer rather than only at the joining node's own self-check. Ships on a new DNA hash, so every agent installs onto it fresh.
- **Transaction fees are charged per unit.** The network names a fee for each unit it charges on: the percent the spender pays, the most one transaction can be charged, and the amount owed at which it is collected. A fee is charged in the unit being spent, never converted, and only on what an agent sends. A unit with no entry carries no fee, and a fee can name any unit the network holds, a lane's included. What is owed accrues per unit, and once any unit reaches its trigger one collection takes everything owed. Only a spend parked against the network's fee collection agreement clears what is owed, and it clears the debt without moving anything else in the ledger.
- **A unit's fee can exempt named agents.** An exempt agent pays nothing on that unit and pays normally on every other. The fee collector pays nothing anywhere, and paying fees is never itself charged a fee. A network created in the app names its creator as the collector, since a network with none would accrue fees nothing could sweep.
- **The Holo Hosting network is set up charging 1% on HoloFuel**, uncapped and collected once an agent owes 100. The HOT bridging agent and the HF-swapper pay nothing on it.
- **Fees are shown per unit wherever the network's configuration is displayed**, and the ledger export names the unit each accrued amount is owed in.
- **Migration and swap/bridge-pause screens now say "value network" instead of "network".**
- **The Monetary Balances sort control and the home dashboard's network list now say "Value Network(s)" instead of "Network(s)"**, translated in every locale.
- **A contact belongs to one value network.** Migrating a value network keeps its contacts, and joining a fresh one starts with none.
- **Contacts saved before this version are removed.** They were not tied to a value network, so there is no way to tell which one each belonged to.

## [0.102.0-dev.1]

### Fixed

- An in-app update keeps you on the arc variant you are running.

### Changed

- The `unyt_cli` binary now follows the workspace version

## [0.101.0]

### Fixed

- Addressing copy feedback on the migration and first-run screens.
- **Contacts and agent settings now survive an app update**, including any left behind by earlier builds.
- **The app now clears out storage left by versions it no longer runs.**
- **The Linux `.deb` now declares all 11 libraries it links, with version floors.** It declared 2, so it could install on a too-old glibc and then fail at exec.

### Added
- **A `ui_ready` log line when the webview mounts.** Nothing user-visible; it lets the release smoke tell a booted backend from a painted window.

### Changed
- **Upgrade to Holochain 0.7.** Everything you can do in the app is unchanged, but **the DNA hash changes and a 0.7 network cannot talk to a 0.6 one** — an existing network is reached only by the usual close/open migration onto the new lineage, never by updating in place.
- **Smart agreements:** the action JSON handed to Rhai now nests its header, so an author moves from `content.author` to `content.header.author` and entry fields move under `data`. No template in the shipped library reads action JSON, but one written against the old shape will not find its fields.
- Re-joining a network you already belong to is now detected via the typed `ConductorError::AppAlreadyInstalled` variant (surfaced through `RuntimeError::Conductor`) rather than a match against the conductor error's `Debug` text, so this benign path can't silently turn into a hard join failure if that error formatting ever changes.
- **The Linux `.deb` no longer declares `libcairo-gobject2` or `libpango-1.0-0`.** The app links neither. Nothing changes about what gets installed — GTK-3 pulls both in anyway, at higher versions than the dropped entries asked for.

## [0.101.0-dev.3]
- No app changes since `0.101.0-dev.2`. A throwaway build that exercises the release pipeline, whose smoke was rewritten this cycle to run on every pull request and whose workflows no longer leave a credential behind in the job's git config.

## [0.101.0-dev.2]
### Changed

- **The Linux `.deb` no longer declares `libcairo-gobject2` or `libpango-1.0-0`.** The app links neither. Nothing changes about what gets installed — GTK-3 pulls both in anyway, at higher versions than the dropped entries asked for.

## [0.101.0-dev.1]
- No app changes since `0.101.0-dev.0`. A throwaway build that exercises the release pipeline, which now gates on the installed app actually opening.

## [0.101.0-dev.0]
### Fixed

- **The Linux `.deb` now declares all 11 libraries it links, with version floors.** It declared 2, so it could install on a too-old glibc and then fail at exec.

### Added

- **A `ui_ready` log line when the webview mounts.** Nothing user-visible; it lets the release smoke tell a booted backend from a painted window.

### Changed

- **Upgrade to Holochain 0.7.** Everything you can do in the app is unchanged, but **the DNA hash changes and a 0.7 network cannot talk to a 0.6 one** — an existing network is reached only by the usual close/open migration onto the new lineage, never by updating in place.
- **Smart agreements:** the action JSON handed to Rhai now nests its header, so an author moves from `content.author` to `content.header.author` and entry fields move under `data`. No template in the shipped library reads action JSON, but one written against the old shape will not find its fields.
- Re-joining a network you already belong to is now detected via the typed `ConductorError::AppAlreadyInstalled` variant (surfaced through `RuntimeError::Conductor`) rather than a match against the conductor error's `Debug` text, so this benign path can't silently turn into a hard join failure if that error formatting ever changes.

### Fixed

- A migration close or open whose global definition is outside its validity window is now rejected as invalid instead of being retried indefinitely.

## [0.100.0]
- No code changes. Actual release to be migrated to.

## [0.99.0]
- No code changes. Release of a version to be migrated to.

## [0.98.0]
- No code changes. Release of a version to be migrated to.

## [0.97.0]
- No code changes. Release of a version to be migrated to.

## [0.96.0]
- Deployment and migration test release

## [0.95.1]

### Changed

- **Swaps and bridge transfers pause while a migration is pending.** The HOT↔HF swap and the bridge's transfer-in / transfer-out need services that are taken offline for the migration window, so starting one would leave you waiting for a collection or transfer that can't happen. While any of your networks has a migration pending, those three show "Paused for migration" with a **Migrate now** button instead of their form. Everything on your own chain — pay, request, propose, structured transactions — keeps working as normal.
- **Clearer wording when migration is blocked.** The "unresolved items" and "clear your Watch list" messages now say what to actually do: resolve what's genuinely in progress, and unwatch everything else — completed items and "Details unavailable" rows included, because those block migration until you unwatch them.

### Fixed

- **A watched item you can't see no longer blocks migration.** The Watch list showed only the items whose id still resolves to a transaction on the network you're in — but the migration gate counts every item you ever watched (the list is shared across networks, so an item watched on another one never resolves here). The result: "you have unresolved items" with an empty-looking Watch list and nothing to clear. Every watched item now gets a row — one whose details can't be read reads "Details unavailable" and keeps its coupon and unwatch actions — and unwatching deletes the stored entry and re-reads the list, so what you see is what is actually saved. A failed unwatch now says so instead of quietly leaving the item behind.
- **Creating a structured transaction no longer leaves an item you can never clear.** Its "add to watched items" switch saved the agreement's id, but the Watch list can only ever resolve transactions — so every structured transaction created added a permanent "Details unavailable" row that blocked migration until it was unwatched by hand. The switch is gone; the transactions the agreement goes on to produce are watchable in their own right.
- **"Start migration" from the app dashboard no longer does nothing.** The migration banner shows on the network dashboard too, but the dashboard isn't connected to any network, so the pre-flight check on your Action and Watch lists never finished and the button appeared dead for minutes. It now asks you into your network first ("Open network") and the migration is started from there.

## [0.95.0]

### Changed

- Version bump to test migration

## [0.94.0]

### Added

- **`unyt_cli create_proposal` (alias `cp`), headless payment proposal for a fleet agent.** A `zome_call create_proposal` verb reading a payload JSON (`{counterparty, amount, note?}`, the amount a UnitMap of string ZFuel) that calls the smart-agreement `create_proposal` zome fn, so a credited server agent (the local hf-swapper/progenitor) can propose a payment to another agent headlessly, the counterpart of the in-app propose flow. Used by the local-testnet transact rehearsal (a migrated persona accepts in-app).
- **`unyt_cli progenitor global set-migration`.** A headless counterpart of the in-app migration wizard's GD-apply, for fleet progenitors whose key lives in a server conductor's lair rather than a desktop app (true for the local fleet AND the production droplet fleet). Reads a migration-config JSON (a bare migration object or a full GD with `.migration`, the shape `gd-migration-config.sh` prints and the readiness gate reads), and applies it through the DNA's existing one-channel override (`initialize_global_definition`, top-level `migration` field; the current GD is round-tripped as `global_definition` so its nested config is preserved). Progenitor-only, like every GD write. The emit-side scripts stay print-only, this is the explicit, operator-run apply they always assumed a human would do in the wizard.
- **Local-testnet rehearsal harness.** `tauri-ui-tests/wdio.testnet.conf.ts` + `specs-testnet/` drive a PRODUCTION-SHAPED build against the local stack: persistent per-persona sandboxes under the local testnet's run-state root (state carries across launches, join, transact, take the banner), the task-01 rendezvous overrides, non-interactive lair, and shadow-DOM helpers shared with the mock suite, resilient to direct-mode's one-time boot window replace. Specs cross-check outcomes against fleet artifacts (the recorded DNA hash vs `deploy-result.json`).
- **Local network-endpoint overrides.** A production-shaped build can point peer discovery at a local rendezvous: `UNYT_BOOTSTRAP_URL` and `UNYT_RELAY_URL` are read at runtime in `network_config()` and apply to both open and authenticated network modes; with neither set, behaviour is byte-identical to today (regression-pinned on the full serialized config). A set-but-invalid URL fails loudly at boot naming the variable, never a silent fallback to the production rendezvous. An `http://` relay override also merges `irohTransport.relayAllowPlainText` into the kitsune2 advanced config (production holochain rejects a plain-text relay otherwise; sweettest only tolerates one via `holochain_p2p`'s `test_utils` default, flagged for the architect in the task doc). New `make build-linux-testnet` bakes the local migration-router URL with open network mode and no signing, the rendezvous overrides stay runtime input.
- **Lineage-scoped in-app updater: same-lineage "Update now".** The dismissible build-update notice now offers a real in-app **Update now** instead of only opening the release page: it hands the router-provided release assets (allowlist-filtered) to a Rust command (`download_and_launch_update`) that picks the installer built for this machine's **OS *and* architecture** (releases ship both an `aarch64` and an `x64` macOS dmg, so extension alone would hand half of Mac users an installer that cannot run), downloads it, verifies it against the release's `digest`, and launches it so the OS performs the in-place upgrade, no browser round-trip, no signing pipeline. It refuses an installer labelled for a different architecture rather than launching one that cannot run. The source is the router's `latest_build`, keyed to the running `major.minor`, so it is structurally single-lineage and can NEVER install a migration release (a lineage bump stays the mandatory close/open ceremony). User-initiated only, the 30-minute poll only sets the notice; a download fires on the click. Falls back to opening the release page whenever there is no usable installer or the download/verify/launch fails, so the user is never dead-ended. The lightweight flavor cannot relaunch (the installer replaces a running binary), so it tells the user to quit to finish; relaunch is a signed-flavor property. The Rust command **parses** every URL and re-checks it against the release allowlist (defense in depth, it is the last gate before an executable is launched, so it must not trust the webview that called it). Requires the router's new `latest_build.assets` (migration-service).
- **Two-channel update surface.** The **Check for updates** action now answers two orthogonal questions on two surfaces: the existing mandatory migration banner (a superseded DNA) and a new **dismissible notice** for a newer app build on the running lineage ("Update available: vX" + Download). The app sends its own version (`__APP_VERSION__`) on every check; `migration-update-service` takes the highest `latest_build` across networks and shows the notice only when it is strictly newer, not dismissed, and no migration is pending (a pending migration suppresses it, the banner wins). Dismissal is per version. "You're up to date" is said only when the service returned a build answer that isn't newer; an absent answer reads as "no update information available", never up to date.

### Changed

- **Release-URL allowlist narrowed** from any `github.com/unytco/` repo to `github.com/unytco/unyt-sandbox/releases/` (https only) — the update service now names a download location for an executable, so it is bounded to the release repo. The allowlist also admits our owned single-tenant domains `unyt.co` / `unyt.dev`, each **bounded to its `/releases/` path** rather than any path: the URL still names an executable launched with no signature check and the allowlist is the only bound on what runs, so the exact host says "we serve it" and the `/releases/` prefix says "it's a release" — no other surface on those domains can be handed to the OS as an installer. The redirect-hop download guard (`is_trusted_download_host`) inherits the same `/releases/` bound on those domains, so an owned-domain open-redirect to a non-release path cannot be followed. Covers the notice, the migration banner, and the wizard (shared `isAllowedReleaseUrl`), mirrored byte-for-byte in the Rust updater (`src-tauri/src/updater.rs`).
- **`other_options.json` schema defined once.** The `OtherOptions` struct — the `CodeTemplate` fields a library template carries in `other_options.json` — was duplicated in `unyt_cli::library` and the sweettest library, and had already drifted (the CLI defaulted `tags`/`permissions`, sweettest required them). It now lives once in `rave_engine` (beside `CodeTemplate`) and both loaders import it, so the schema can't drift between the progenitor CLI and the tests.

### Removed

- **The dead auto-updater surface** — the `tauri-plugin-updater` dependency, its boot registration, the `updater` config block (pubkey + endpoints) + `createUpdaterArtifacts`, and the `updater:default` capability. Nothing invoked it and CI emitted no manifest; its endpoints were global across lineages, so a manifest appearing there would have auto-installed a migration release over an unclosed chain. In-lineage updates are the dismissible notice above; a lineage-scoped in-app updater, if ever wanted, is a separate design.
- **The unused outdated-app check** — the `check_outdated_apps` Tauri command + `OutdatedApp` type and the `checkOutdatedApps` client wrapper. Uncalled, and predating the router-based update contract.

### Fixed

- **The pre-install migration check no longer fails open when the migration router is unreachable.** With the first-launch self-defense gate removed, the join-time W8 check is the only migration-open guard — but `fetchMigrationOptions` collapsed every failure (a non-2xx, a transport error, an unparseable or malformed body) into the same `null` the join flow read as "no predecessor", so a carried-forward user joining a successor DNA while the router was down or 500ing silently fresh-installed with no restore and no retry. The options lookup now returns a discriminated result (`predecessor` | `none` | `transient`): only a healthy HTTP 200 with a genuinely empty `options` array is `none` (chain root / detection unconfigured → proceed fresh); router trouble — including a malformed 2xx body, or a non-empty array whose entry isn't a well-formed predecessor — is `transient`, routed to the same retryable fork card the notary-read failure already used ("Couldn't retrieve your migration info."), which installs nothing until the user chooses. An unexpected rejection inside the check (e.g. a locked keystore) now lands on that fork too, instead of stalling on the checking spinner. A build with no router URL configured stays a deliberate off-switch (detection disabled → fresh join), distinct from a configured router failing at runtime.
- **The local-testnet rehearsal specs read the isolated `.testnet` build's data dir.** The testnet build writes its logs + `network_metadata.json` under the `.testnet` bundle id (`co.unyt.unyt.sandbox.testnet`), but the rehearsal specs (`join-network`, `migrate-restore`, `ui-release`, and the boot-key helper) still read the non-`.testnet` `co.unyt.unyt.sandbox` path — so they missed the files or read a co-located default build's stale data, invalidating the DNA/reattach proof. Every reader now shares one `.testnet`-first resolver (`testnetDataDir`), and each DNA proof asserts the resolved root is the `.testnet` dir (`assertTestnetDataDir`), failing loudly rather than validating a DNA against the wrong build.
- **The migration-mode lock no longer carries across an in-place version upgrade, so a migration successor boots unlocked and can complete its open.** The lock's persisted signals (`unyt_migration_started` / `unyt_migration_closed_networks`) lived in the webview's `localStorage` unscoped by lineage. A migration release upgrades a lineage IN PLACE (same app identifier → same webview storage; the lair is carried across by `carry_forward_identity`), so a closed predecessor's lock carried onto the fresh successor and permanently blocked the very join that performs the migration open (`guardAction()` → `_handleJoin` returned early, the W8 restore never ran). This contradicted version-migration's contract that "a fresh install or join on the new version is never locked" and that the lock is "derived, not stored — chain state is authoritative". The signals are now **lineage-scoped** (`migration-lock-keys.ts`): each `major.minor` reads its own keys, so a new lineage starts unlocked; existing `closed` observations are honored only for their own lineage (matched on the app_id's version tag, anchored so a slug can't false-match), and the transient begin-flag is never inherited across a build/lineage transition. A **minor/UI release** (same lineage, no close) is likewise never locked — it just reattaches and runs. The chain-derived boot re-lock (`deriveOnBoot`) is unchanged, so the closing side stays locked exactly as before.
- **The progenitor setup wizard no longer opens at an agent who has already configured the network.** The gate asked the network whether a global definition exists, but a network read cannot distinguish "there is none" from "there is one and it hasn't reached me yet" — and the boot path swallowed a *failed* read into the same `null`, so a progenitor restarting onto a conductor that was still coming up was offered setup for a network they had already set up; submitting it writes a second definition. The decision now comes from the agent's own store (`checkLocalGlobalDefinition`, a `Local` GetStrategy read with no network fallback), where the answer is unambiguous: an agent's own authored entries are always local to it, so "absent" there means "I have not created it". The fact is tri-state — an unanswered read (no cell yet, a dropped socket) is `undefined` and never opens the wizard. Applies to both wizards, including the Moss/Weave one in `connection-status.ts`, which previously had no guard at all. The network read is retained only as a safety net for a joiner that a no-designated-progenitor network flags as progenitor by default.
- **One shared first-screen resolver for onboarding boot.** `setup` (plain boot) and `complete_hc_auth_and_restart` each independently decided "does this agent have a Unyt network → dashboard, else the first-run join page", and had drifted: the hc-auth path counted any prefixed app while `setup` counted only *enabled* ones, so an installed-but-disabled leftover routed the two paths to different screens (the same divergence class as the B78 regression). Both now route through `joining::resolve_first_screen`, which applies the enabled-filter uniformly. It also fixes `has_existing_key` to reflect a carried-forward identity: after an open-mode in-place upgrade `boot::identity` copies the prior lineage's lair, so the device key IS the returning user — the first-run screen now offers "use this account" instead of a clean create/import.
- **One agent-key mint across onboarding.** `generate_agent_key` minted a *random* key (`generate_agent_pub_key`) on a fresh open-mode identity while `setup`/install mint the deterministic, backup-able **device key** — so the two could produce different identities if the persisted-key cache was absent. Both now share one `resolve_agent_key` ladder (hc-auth → persisted → device-key mint), matching the install path.
- **A failed network-enable no longer silently strands the user.** `install_network_app` swallowed an `enable_app` failure as non-fatal, leaving the network installed-but-`Disabled` — which the enabled-filter reads as "no network", routing the user back to first-run with no way to see or repair it. A real enable failure now fails the join loudly (verified against the live app list, so a benign "already enabled" on a re-join still passes); a retry re-installs and re-enables.
- **First-run onboarding is health-monitored and recoverable.** The conductor heartbeat only probed `Ready`/`ConductorDisconnected`, so a crash while a fresh user sat on the `NetworkSetupRequired` join page was silent; it now probes that state too. Crucially, on recovery it restores the **pre-disconnect** status rather than forcing `Ready` — a first-run user lands back on the join page, not jumped to the dashboard (which forcing `Ready` would have done, reintroducing the B78 first-run bug through the heartbeat). And `setup` — which runs once per `LairReady` with nothing to re-emit it — now retries a transient first-screen failure a few times before surfacing `AppInstallationError`, instead of dead-ending the user on an error screen.
- **A not-yet-ready network now fails gracefully during onboarding instead of hanging forever on "Checking…/Starting".** After key generation, installing/joining a network whose local testnet isn't serving it yet could leave the boot screen stuck indefinitely — the install's genesis/init waits for the successor Global Definition (and, for a migration, the notary-signed predecessor close) to become readable from the network, an unbounded await with no status to surface the stall. That await is now bounded (a generous 90s, tunable); on timeout the boot view shows a plain **"Couldn't reach the network — it may not be ready yet."** with a **Retry** that re-resolves the first screen, instead of a silent hang. A user who already has a live network session and is merely adding another is unaffected — that failure stays inline in the join dialog and never tears down their app.
- First-run onboarding lands on the join-a-network page again: a fresh install with no joined networks opens the join-by-code screen instead of the empty dashboard.
- Leaving a network back to the dashboard no longer triggers a spurious connection-error page (that required a reload), and re-entering a network from the dashboard now works reliably.
- Switching between networks (or restoring after a refresh) no longer briefly shows the previous network's sync status.
- The network setup wizard no longer flashes open while the app is connecting or switching networks (a brief flash can still occur on a slow cold restart until the network's configuration loads).

## [0.93.0]

### Added

- `unyt_cli` progenitor surface: `progenitor global get` / `lane list` / `units list` dump a network's applied config as JSON, and `progenitor holo-hosting setup` stands up the Holo Hosting network (two lanes, six units, five agreements, no fee) headlessly from agent-key flags, reading agreement templates from the embedded `smart_agreement_library`; the CLI parser also moves from structopt to clap 4.
- DNA migration: `get_opened_agreement_state` read-only extern — lets a post-open verifier cross-check the committed agreement state against the fetched close package.
- Dev tool `make tauri-run-mock [SCENARIO=<name>]`: launch the **real desktop app** against the mock conductor to experience a mocked UX by hand (no WebdriverIO) — e.g. the migration close ceremony (`migration-close`, the default: update banner → wizard → per-network close → done). Builds the `VITE_MOCK_CONDUCTOR` binary with the scenario baked in and runs it against a stable per-scenario sandbox (`XDG_*`-isolated, `UNYT_PERSISTENT_DEV`), so you onboard once and later launches (`make tauri-launch-mock`, no rebuild) land straight on the dashboard; `make tauri-reset-mock` re-onboards. Reusable for other sections by adding a preset to `mock-scenarios.ts` (imported only by `mock-conductor.ts`, so it is dead-code-eliminated from production alongside the mock — no production runtime code is touched). See `tauri-ui-tests/README.md`.
- Full-mock migration flows, end-to-end: under `UNYT_MOCK_RUNTIME` (no real lair/conductor) the WebdriverIO `mocked-*` specs drive the complete progenitor onboarding wizard **and** both migration sides — the close ceremony (banner → per-network close → migrated) and the join/restore open flow. Adds a **quick-start** that skips the ~8-step onboarding: named scenarios `migration-close` (auto-enter a network + pending update banner → close wizard) and `migration-open` (new-version picker + a restorable predecessor → W8 restore) boot straight into the flow, drivable by hand (`make tauri-run-mock SCENARIO=…`) or as a spec (`make tauri-test-mock-quickstart SCENARIO=…`). The mock keeps an in-memory installed-app registry so an onboarded network is visible to the dashboard + update-detection, and persists the active app across a reload so a mid-migration relaunch auto-resumes. Dev-only; every gate is env-gated / dead-code-eliminated from production.
- Dev tool `yarn dev:attach-installed`: run the working-tree UI in a browser against the **official installed app's live conductor** (real account + network) for testing/debugging — discovers the newest running install's admin port, attaches an app interface **scoped to the dev origin**, issues a **bounded-lifetime** auth token, and hands the UI a ready URL (never auto-opened into a foreign listener). All the wiring is isolated in `src/dev/` (imported from `index.ts` only under `import.meta.env.DEV`, so a production build strips it entirely — the app itself is untouched, reading `?app_port` + `window.__HC_TOKEN__` via its existing hc-spin path). Signing is authorized only after the conductor **accepts** the token (a token-authenticated probe connect, not a shape check), and credentials cache in **sessionStorage** (session-scoped: survives a refresh, not a tab close; one capability-grant per browser session). Dev-only; interface and token die with the app. See TESTING.md.
- Locked funds: an agreement can **hold** conserved funds (`RAVEOutput.locked`) instead of paying them out and release them later — an escrow that drains, or a spend-down over runs — kept whole by the first-law conservation rule and returnable via an `unlock` input. A held lock is **preserved** across a DNA version migration (carried in the signed closing summary); re-establishing or spending a migrated lock on the successor chain is not yet wired, so the balance is held for audit and carry until then and a locking agreement's first post-migration execution is refused rather than silently mis-settled. The `lockbox` proving agreement exercises the in-version lifecycle; `holo_hosting_proof_of_service` adopts the spend-down policy (locks the unspent funding, auto-applies the carried lock next run).
- Holo Hosting network: the lane defines a service unit for every dimension the proof-of-service agreement meters — HOT (bridged), HoloFuel, storage, gossip, gets, and two WindTunnel placeholders — at the unit indices the agreement reads.
- sweettest: `holo_hosting_pos` drives an EdgeNode and a WindTunnel invoice through one proof-of-service agreement with asymmetric per-dimension counts (pinning the unit-index fix); `holo_hosting_production_config` assembles the Holo Hosting production configuration (credit-limit agreement + HF-swapper stand-in + populated special agents + lane units) and confirms the HF-swapper resolves elevated HoloFuel credit while ordinary agents get the base limit. The lump-sum rounds prove a single overpaying park settles a whole invoice round single-source (the deliberate contrast to the split-funding rounds), locks the remainder, covers the next invoice round from the carried lock alone, and returns the leftover on `unlock`.
- `unyt_cli` signs zome calls via lair when available: new `--conductor-config` / `--lair-passphrase-file` flags (env `CONDUCTOR_CONFIG` / `LAIR_PASSPHRASE_FILE`, defaulting to the fleet paths) feed ham's `try_lair_signing_from_node`, so each invocation signs as its own agent key with no capability grant committed; falls back to client signing when lair is unavailable.
- Property-based fuzz tests for the DNA link-validator dispatch.
- DNA migration UI — close-time M-of-N ceremony: update banner → sequential per-network close wizard (crash-resumable) → migrated state.
- Migration mode: once begun, the install is browse-only across all networks (chain writes blocked).
- Migration-aware join: a joining account's predecessor close is checked before install — restore, or a new-vs-migrating choice.
- Progenitor migration-config wizard: a progenitor-only step in the global-init wizard sets this network's migration config — closing notaries + threshold, upgrade targets, and per-predecessor opening trust — validated in-form against the on-chain GlobalDefinition invariants before it is written.
- DNA migration: smart-agreement state carry-forward across the upgrade.
- Agent-key continuity across releases (same agent key after an in-place upgrade).
- First-run identity step: use the detected key, or import a different one.
- Persist the freshly-generated agent key before the first network install.
- Tauri UI tests: mocked-conductor mode plus create-network, persistence, and migration journeys.
- White-label Vitest coverage: app-wide services/components, global-init wizard, migration wrappers.
- `unyt_cli get_current_global_definition` (alias `gpd`) — prints the network's current GlobalDefinition migration config (closing notaries + threshold, upgrade targets, and per-predecessor opening trust) as JSON with base64 agent keys, consumed by the release migration-readiness gate (`automation`'s `check-migration-readiness.sh`) to verify each notary key sits in the right GD list of both the predecessor and successor networks.
- sweettest: invalid-path and migration-guard coverage.
- sweettest: direct v1→v3 version-skip migration — an agent closes bound to v3 (past the intermediate v2) and opens on v3 in one hop, with v2 never installed and the ledger carried across.

### Changed

- **DNA migration opens at `init` from install-time `init_properties`, not a post-install zome call.** *Breaking:* the post-install open extern `migration_init` is removed — a UI/headless restore path that still calls `migration_init` no longer migrates (the agent comes up on v2 without its opened chain) and must be reworked to pass the close package as the `alliance` role's `init_properties` at `install_app`. A too-early install (no successor GlobalDefinition in effect yet) fails at `init` and is retried. Needs Holochain 0.6.2-rc.0, bumped across the app and the Tauri shell (via a matching `android-service-runtime` bump); `unyt_cli` is out of the cargo workspace until its `ham` dependency moves to the 0.6.2-rc.0 `holochain_client`.
- **Restoring your account on a new network version now completes automatically, with a calm "finishing setup" wait instead of a failure toast.** When you join a network you've migrated to, your balance restores as the network installs — no separate restore step. If the new version was just published and hasn't fully propagated, the app shows an unalarming "finishing setup — waiting for the network" state and keeps trying (up to 10 minutes) rather than erroring; only a genuine failure surfaces, as an actionable "rejoin to retry" notice. (Internally: the fetched close package rides `install_app` as the `alliance` role's `init_properties`, so the DNA's `init` opens the migrated chain at genesis — retiring the post-install `migration_init` zome call and its first-call ordering rule; the router pre-install check and the local migrated-cache are unchanged.)
- **DNA migration is now notarised at close with M-of-N signatures** (verified again on open). **Breaking — externs renamed:** `close_unyt_agent`→`close_agent_chain`, `notary_read_predecessor_close`→`read_predecessor_close`; new `prepare_closing_summary` / `request_closing_signature`.
- **Migration can skip directly across versions, bound to one target.** A chain migrates straight to the furthest version it has a proven, progenitor-wired path to — one close + one open, not version-by-version — and each close is cryptographically bound to exactly one successor (it can open on no other version). **Breaking — GD `MigrationConfig` reshaped:** `opening_notaries`/`opening_threshold` → an `opening_predecessors` map (one entry per accepted predecessor), plus new `upgrade_targets`; `prepare_closing_summary` now takes the target version. A non-wizard GlobalDefinition write preserves the existing migration config instead of resetting it.
- Membrane proofs scoped by network seed (fresh proofs per release).
- Every test tier runs as a `make` target from the repo root; CI uses the same targets.
- Testing docs consolidated into a single root `TESTING.md`.
- Tauri test suite renamed `e2e-tauri/` → `tauri-ui-tests/`.
- Mock layers reworked to the close-time ceremony.
- DNA: RAVE validation walks the author's chain once instead of twice (behaviour-identical, half the chain-walk host I/O).
- sweettest: the successor-DNA recipe (bundle + properties + seed) and the post-install topology rewiring each have one shared home (`successor_dna_file`, `TestEnv::rewire_topology`) instead of five and four hand-copies — a test-local recompute can no longer drift from the installed cell's DNA hash (which a close binds to), and a rewire can no longer miss a member (the negative-GD test's block skipped the progenitor, leaving `await_consistency` checking the previous network's lists).
- `cargo` build fails fast when `workdir/unyt.happ` is missing.
- Relative timestamps render compact (`5m ago`) in tables, via one shared helper.
- RAVE validation resolves a lock source's spender in a single record fetch (was two); added short-circuit regression tests for the source-spender and predecessor resolution sites.

### Fixed

- Agent-identity carry-forward now targets the ASR direct-mode **data-root** lair instead of a `keystore/` subdir. On an in-place upgrade the previous version's `store_file` (+ WAL/SHM sidecars), `hc-auth-agent-key`, and a path-rewritten `lair-keystore-config.yaml` are copied into the new version's Holochain dir, so the conductor unlocks the carried keystore — same agent key **and** signable hc-auth key, same password — rather than booting an empty data-root lair. Previously the carry wrote to a `keystore/` subdir the direct-mode conductor never opens, which orphaned the hc-auth key (its private half absent → `sign_by_pub_key` "Lair Error" → authenticated bootstrap `401` → no peers) and silently minted a new agent identity (breaking DNA-migration continuity). A prior version predating this layout (the old websocket runtime, whose lair lived in `keystore/`) is not carried and falls through to a clean fresh onboard.
- UI: the **Networks** tab opens in **Basic** mode again instead of bouncing back to the dashboard. A post-boot access backstop re-gated the public `/admin` (Networks) route as if it were developer-only, redirecting Basic-mode users home on every click; it now re-gates only the developer-only Build route, and the deeper developer-gated `/admin/:tab` sub-routes are unchanged. Build/Prototype modes were unaffected.
- Dev loop for the direct-mode runtime: `make launch-tauri-persist` — a persistent, password-free `tauri dev` launch (`UNYT_PERSISTENT_DEV` + `UNYT_BYPASS_PASSWORD`) — hot-reloads the working-tree UI against the app's own in-process conductor, the supported way to iterate the UI on a live app (direct mode exposes no admin websocket for an external browser to attach to). `yarn dev:attach-installed` (websocket runtime, ≤ v0.92) now exits on a direct-mode install with a pointer to `make launch-tauri` instead of a misleading "no installed app data" error; TESTING.md documents the split.
- DNA: conservation rejects a masked signed pair (a `+150/−50` mint attempt) and any negative `locked` amount; legitimately-signed negative non-conserved units still validate.
- DNA + agreements: a pure hold settles and collects via a name-only (empty-amounts) allocation instead of stranding an uncollectable `{ "0": "0" }` deposit; a no-metered-work lock now settles too.
- DNA: the GD-write extern rejects a migration config written through the ignored nested field (silently dropped before), naming the top-level `migration` override.
- Holo Hosting: a host invoice settles from as many parked sources as needed (split funding no longer refused); a zero-priced invoice emits no payment.
- Agreements (`holo_hosting_proof_of_service`, `lockbox`): numeric reads go through `rave_engine`'s new `to_num` — a number or numeric string is accepted, garbage refuses the run instead of silently pricing at 0.
- Migration wizard: an offline resume no longer stalls on a detection pass that can't succeed offline — the ceremony opens immediately and re-resolves targets in the background; "Reconnect and retry" now actually recovers.
- Onboarding: a fresh progenitor's global-init wizard no longer deadlocks on its first step. The template-library read (`get_code_templates_lib`) was gated behind the enforced boot trio (`whoami`/`get_smart_agreement`/`get_ledger`), which onboarding can never complete — no dashboard mounts before `appReady`, the sync loop parks without a global definition, and the wizard's own `whoami` is a later step. The template reads now bypass the trio **while the wizard is open**, leaving the normal-boot ordering the gate was protecting unchanged; a pure `isZomeCallEligible` unit test pins the contract, since the Tier-2 UI specs that exercise it do not run in CI (which is how the regression shipped).
- Transfers: an over-strict conservation check that could reject a valid agreement whose output issues a non-conserved unit (e.g. a rating, measurement, or credential) not drawn from the spent inputs. Such issuance now validates, while transfers that would create or destroy a conserved (monetary) unit are still rejected.
- Fees: rejecting a proposal/commitment (and reclaiming or filing a receipt) no longer fails for an agent that already owes fees at or above the collection trigger. The fee-trigger gate now applies only to value-moving spends — the same actions that drop fees off — so a non-spending action can no longer wedge an agent with "Fees owed previously is higher than the fee trigger amount".
- White-label: cleared the TypeScript strict baseline (380 → 0) and the latent bugs it masked.
- White-label bugs from the unit-test coverage pass (sync-state race, self-send, history pagination, and more).
- DNA migration: reject duplicate notary keys in `GlobalDefinition`.
- DNA migration: enforce `fees_owed == 0` on the recomputed close-state ledger.
- Progenitor detection for in-session network creates (frontend flag + backend msgpack decode).
- `formatNumberExact(value, 0)` no longer leaves a dangling decimal separator.
- fr-FR `loading` copy ("Fermer" → "Chargement...").
- Close ceremony: `request_closing_signature` runs in parallel (bypasses the sequential queue).

### Removed

- Dead `upgrade_network_app` Tauri command (and its unused UI constant) — upgrading a network is a separate install via the migration flow, never an in-place upgrade, so the always-erroring stub only misled.
- Dead `migrate_app` in-place-update path (superseded by the close-ceremony migration).
- Post-join `/migration-import` gate/route/wizard (the join flow owns restore now).
- Migration banner's Dismiss affordance (migration is mandatory once detected).
- Network disable/enable action + the `enable_network_app`/`disable_network_app` Tauri commands — migration is inherently all-or-nothing (installing the new version replaces the old), so there is no escape to strand a network; the update waits until every network can migrate.

## [0.92.0]

### Fixed

- build: the production Tauri binary no longer compiles holochain with the `sweettest` test feature. `src-tauri` previously inherited `sweettest` from the workspace `holochain` dependency via `holochain.workspace = true`; that feature is now scoped to the `sweettest` crate only. The `unstable-countersigning` feature (which fixes the unit-test `E0046` trait/impl mismatch) is retained, so CI is unaffected.

## [0.91.0]

### Added

- hash-explorer DNA support: read-only, view-scoped externs (`get_alliance_snapshot`, `get_actionable_transactions_for_agent`, `get_smart_agreements_with_versions`, `get_agreement_bundle`) to inspect alliance state an agent does not own; see docs/architecture/features/hash-explorer/
- in-app CodeMirror code editor with syntax highlighting and line-level version diffs for code templates and agreements
- redesigned template & agreement "Build" views with folder-tree navigation and identicon cards
- unit-test harness for DNA validation with mocked HDI host calls
- per-feature architecture docs under docs/architecture/features/, with DNA migration as the first documented feature
- test: parameterise sweettest suite over full/zero arc modes via rstest; add counterparty notification coverage

### Changed

- refactor lane, agreement, and code-template creation wizards onto a shared wizard shell (header / step-nav / footer); lane wizard split into 6 steps with draft migration
- actionable-transactions externs accept an explicit target agent (`handle_get_actionable_transactions_for_agent`); the caller-scoped variant is preserved as a backward-compatible wrapper
- consolidate credit-limit-adjustment Rhai scripts: `unyt_index` is now a Fixed input on both Lane and Global templates, removing the `_infra` duplicate
- speed up sweettest multi-conductor tests by using SweetLocalRendezvous instead of in-process mem_bootstrap
- sweettest: skip implicit consistency wait on read zome calls; remove dead code; collapse ZomeCallManager dispatch boilerplate

### Fixed

- resolve `@codemirror/view`/`@codemirror/lint` version conflict (lint 6.9.6 requires view ^6.42.0) that broke the UI build
- sanitize stale/empty agent pubkeys in agreement drafts so publish no longer fails on Wasm `AgentPubKey` deserialization
- bridging aggregators flatten parked-link `proof_of_deposit` arrays so cross-network deposit RAVEs see proof objects, not nested arrays
- propagate Holochain unresolved-dependency errors through DNA validation instead of warranting peers
- restore green CI by fixing rustfmt drift and clearing clippy warnings; gate clippy on -D warnings
- app survives conductor reboot without manual refresh by invalidating cached app-interface port on heartbeat failure

## [v0.88.0]

### Updates

- improved logging for wasm code
- ability to edit log levels from menu
- removed unnecessary log tracker
- deep-links for pay and request

## [v0.87.0]

### Updates

- RAVE signals are sent with the right amounts to the receives

## [v0.86.0]

### Updates

- update bridging agreement to manage parallel processing

## [v0.85.0]

### Updates

- change default log levels
- update factory reset and disable it
- log rotation and clean up
- reorganize menus options
- fix connection overlay manages restart correctly
- temp warn when watch list increases above 5 tx

### Fixed

- duplicate logs in the files

## [v0.75.0]

### Updates

- Add Contacts blocks you from sending funds to a holochain address when your are expected to transfer out to blockchain

## [v0.74.0]

### Fixed

- unexpected signals loading on the action table
- fix: validation receipts pie chart
- possible fix for spinner on action list buttons
- incorrect balance visible on swap history

### Updated

- claim coupon button more visible for users
- update Tilde(~) to insted be the double tilde

## [v0.73.0]

### Fixed

- improvement for transaction flow manages more complex states

## [v0.72.0]

### Fixed

- claim coupon not redirecting to the browser in tauri
- swap modal decimal precession

### Regression

- added polling on history and watch table
- claim coupon push to action from watched list on watch list load

### Updated

- add credit and debit for details of transfer in and out
- preferred currency does not override to dropdown modal

## [v0.68.0]

### Fixed

- Update restart to have proper auth

## [v0.67.0]

### Changed

- disable relay auth
- swap button deducts the proposed balance
- comma separated balance
- 2 way trade displays latest trade amounts

## [v0.66.0]

### Changed

- get_status: updated for a ParkedLink to only return the rave related to the ParkedLink
- UI: update app name to be case sensitive
- UI: import and export agent key
- measurements always credits the balance for the agent proposing or depositing
- UX: upgrades for swap

## [v0.65.0]

### Changed

- optimize tauri startup to fix large resource consumption
- UI updates
- zome call optimizations
- managed timeouts on actions

## [v0.64.0]

### Changed

- Update remove links to get from network before trying to delete

## [v0.63.0]

### Changed

- DNA: automated_hf_swap zome call for easy automation
- DNA: updated to cache all data from co-ordinator to enable zero-arc process quicker
- UI: disable all create network button options

## [v0.62.0]

### Changed

- tauri updated to support latest joining-service
- work on HOT to HF swap
- update tauri to build and register with hc-auth

## [v0.60.0]

### Changed

- websocket connection reliable reconnection on tauri app [#]()
- restart causes issues when trying to join a new network [#]()

## [v0.59.0]

### Fixed

- hot fix: joining new networks is able to build the right hash

## [v0.57.0 v0.58.0]

- Joining service URL added when creating network

## [v0.56.0]

### Fixed

- DNA migration upgraded for latest workflow [#]

### Changed

- released rave_engine v0.3.2
- BREAKING CHANGE: renamed unit types [#327](https://github.com/unytco/unyt-app-archive/pull/327)
  - speculative to monetary
  - scaled to measurement
  - relational to namable
  - tradable type is removed
- BREAKING CHANGE: update NamableUnit with new properties [#328](https://github.com/unytco/unyt-app-archive/pull/328)
  - added unit issuer and created links for unit types that are not tracked in carry-forward state
  - Manage carry forward state for ranking and nameable units [#330](https://github.com/unytco/unyt-app-archive/pull/330)

### Added

- ability to expect membrane proof and validate it in the DNA [#331](https://github.com/unytco/unyt-app-archive/pull/331)
- check credit while generating proposals
- joining-service client to fetch membrane-proof for install on tauri [#]
- components to manage multiple unyt networks in the same tauri app [#]
- Settings modal includes DNA migration options [#339](https://github.com/unytco/unyt-app-archive/pull/339)

## [v0.55.0]

### Fixed

- UI: Corrected error modal banner so that is layers above all other overlays and is proper width
- UI: Updated contact addition flow in transfer modals to no longer requires the contact to be saved before submitting a transaction and prevents saving a contact whose name matches its public key address
- UI: Corrected responsive column layout in transaction tables — adjusted column widths for tablet viewports, removed redundant media-query overrides and renders correctly for empty/null state rows across action, watch, and history tables
- UI: Corrected erroneous "2-way trade" badge label on request transactions by introducing `isRequestTransaction` helper that checks transaction history for accurate request detection
- UI: Resolved all outstanding missing i18n labels for action buttons
- bug: fee collection
- UI: counter proposal modal responsive
- UI: error toast responsive and updated error text for credit checks

### Added

- UI: Added ellipsis utility that prevents CSS text-overflow from producing unreadable truncated text in transaction tables
- UI: Added network context on contact labels to now show a tooltip with full network name
- DNA: GlobalDefinition expects pricing oracle agent key as a setting
- DNA: Pricing oracle can create conversions tables
- Forex data added to conversion sheet and used in UI and unit selector modal
- UI: Trading modal displays est value of selected units

### Changed

- credit checks applied to only negative values [#315](https://github.com/unytco/unyt-app-archive/pull/315)
- receipt expects to delete the notification link and wont just ignore if it fails [#315](https://github.com/unytco/unyt-app-archive/pull/315)
- reorganize the sweettest to speed up test runs [#315](https://github.com/unytco/unyt-app-archive/pull/315)
- update: moss 0.15.3 and compatibility with unyt wizard [#317](https://github.com/unytco/unyt-app-archive/pull/317)
- Updated all tx entry to use ChainTopOrdering::Strict for strict commit
- Updated checking validity of UnitMap so that we dont carry forward empty units
- [BREAKING CHANGE] zome call name changes
  - counter_proposal -> create_counter_proposal
  - reject_proposal -> create_reject_proposal
  - commit_to_proposal -> create_commit_to_proposal
  - collect_from_rave -> create_collect_from_rave
  - reclaim_balance -> create_reclaim_balance
- UI: updated Network Stats info based on recent spike
- UI: account overview redesign

## [v0.54.0]

### Changed

- counter-proposal need to be between the same units that were in the initial proposal [#309](https://github.com/unytco/unyt-app-archive/pull/309)
- update summary to handle summarization of units that did not have an initial balance set [#309](https://github.com/unytco/unyt-app-archive/pull/309)
- update sweettest to build on the `hc v0.6.1-rc.1` [#309](https://github.com/unytco/unyt-app-archive/pull/309)
- Custom rule GetCreditAdjustment is able to get from GlobalDef as well [#310](https://github.com/unytco/unyt-app-archive/pull/310)
- CodeTemplate: AgreementDefInput has updated ExpectedRoles that can declare parked_link_type [#311](https://github.com/unytco/unyt-app-archive/pull/311)
- CreateParkedLinkInput can take in a new link type [#311](https://github.com/unytco/unyt-app-archive/pull/311)
- Custom rule GetCreditAdjustment only passing output and not the entire RAVE [#311](https://github.com/unytco/unyt-app-archive/pull/311)
- Bug: fix validation to create a receipt from the same agreement [#311](https://github.com/unytco/unyt-app-archive/pull/311)
- UI: Transfer in able to handle units of same index on other networks [#312](https://github.com/unytco/unyt-app-archive/pull/312)
- UI: Transfer Out Custom status [#312](https://github.com/unytco/unyt-app-archive/pull/312)
- UI: optimize watch list table row loading [#312](https://github.com/unytco/unyt-app-archive/pull/312)
- UI: Badges updated to display RAVE status based on request to execute, executed or request to collect [#312](https://github.com/unytco/unyt-app-archive/pull/312)
- Watch List displays the right amount [#313](https://github.com/unytco/unyt-app-archive/pull/313)
- Bug: credit check when specific unit types expect the spend in the negative [#]

## [v0.53.0]

### Added

- setup for blockchain bridging

## [v0.50.0]

### Added

- setup for unyt bridging

## [v0.49.0]

### Added

- UI: Added splashscreen with expicit load steps to show init/load progress[#275](https://github.com/unytco/unyt-app-archive/pull/275)
- DNA: Implement unyt network bridging with custom functions [#]
- UI: Transfer in/out option in transaction that uses bridging supporting unyt network bridging [#]

### Changed

- UI: Enhanced unit configuration with modal-based editing [#276](https://github.com/unytco/unyt-app-archive/pull/276)
- UI: Restructured app-element and app stores to be more modular[#275](https://github.com/unytco/unyt-app-archive/pull/275)
- app update to run on holochain v0.6.1-rc.0 [#281](https://github.com/unytco/unyt-app-archive/pull/281)

## [v0.48.0]

### Changed

- CI: Replaced tryorama test workflow with sweettest workflow for faster and more reliable CI runs
- **Breaking Change:** DNA: Introduced two-phase transaction flow replacing invoice/spend/accept: negotiation phase (propose → counter-proposal → propose/reject) followed by transaction phase (commit → accept/reject → receipt/reclaim), enabling bi-directional transfers and price negotiation [#270](https://github.com/unytco/unyt-app-archive/pull/270)
- UI: Replaced "Propose Unit" and "Commit Unit" buttons with unified "Transaction" dropdown containing three options: Trade (bidirectional), Pay (debit-only), and Request (credit-only) [#271](https://github.com/unytco/unyt-app-archive/pull/271)
- DNA: upgrade get_status to track new entry types [#272](https://github.com/unytco/unyt-app-archive/pull/272)

### Added

- UI: Loading screen now displays connection status information including network stats (active peers, data sent/received) and connection type in a subtle footer at the bottom center, using the same data source as the connection-status modal [#270](https://github.com/unytco/unyt-app-archive/pull/270)
- UI: Auto-complete transactions feature with toggleable setting (default ON) to automatically process Accept (receipt) and Reject (reclaim) transactions when they appear in the action table[#271](https://github.com/unytco/unyt-app-archive/pull/271)
- Tests: Converted remaining tryorama tests to Rust sweettests for better performance and reliability
  - `credit_limits`: Basic spend operations, parked spend operations, and credit limit configuration tests
  - `dynamic_credit_limits`: Dynamic credit limit that increases with transaction activity
  - `fees`: Fee dropoff and collection, transaction fee configuration, and RAVE fee collector changes
  - `unit_types`: Comprehensive test suites for all five unit types:
    - `Tradable`: Inventory items with precision and credit limits
    - `Scaled`: Measurements that transmit without sender deduction
    - `Speculative`: Default fungible currency with credit enforcement
    - `Relational`: Categorical assignments using dictionary mappings
    - `Rated`: Rating and scoring systems with balance accumulation
- Tests: Extended `UnytAgent` with additional helper methods:
  - `initiate_credit_check()`: Initialize credit limit checking
  - `get_my_current_applied_credit_limit()`: Retrieve current credit limit
  - `get_smart_agreement()`: Fetch smart agreement by hash
  - `get_all_my_relational_units()`: Get all relational unit assignments
  - `create_invoice()`: Create invoice transactions

## [0.47.0]

### Added

- DNA: New function "get_history" provides paginated history retrieval from source chain using sequence ranges [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- DNA: Add get_actionable_transaction and get_completed_transaction
- UI: Network diagram connects contacts to network members visually
- UI: Add Moss compatibility and allow sending and receiving transaction using Moss creatables, and agreement interaction as an asset
- UI: Prototype tool wizard for setting global configuration [#258](https://github.com/unytco/unyt-app-archive/pull/258)
- UI: Frontend pagination capacity for history view [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Validation receipts progress bar with copy functionality [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- Moss integration: Added dev moss support, tool-list definition, and weave-tool-curation files [#254](https://github.com/unytco/unyt-app-archive/pull/254)
- DNA: Added UnytTypes system to UnytDefinitions with five distinct unit types for different validation and accounting behaviors [#258](https://github.com/unytco/unyt-app-archive/pull/258)
  - **Speculative**: Normal fungible monetary units with variable precision and credit limits; can bridge to external fungible units (has `is_external` flag)
  - **Tradable**: Embodied units with variable precision and credit limits; supports subtypes and can bridge to inventory systems
  - **Scaled**: Measurable units (like inches, meters, kilograms) with variable precision but NO credit limits; numbers are transmitted, not transferred
  - **Rated**: Units with a value range (min/max) and summary function for state aggregation
  - **Relational**: Units that map values to dictionary entries for categorical data
  - Unit definition type cannot be changed after creation
  - Type-specific validation on spends and spend links:
    - Precision validation: ensures amount precision matches unit definition precision
    - Credit limit checks: Speculative and Tradable types require credit limits; Scaled, Rated, and Relational do not
    - Type-specific summarization: each type has custom `summarize_for_accept` and `summarize_for_spend` methods
    - Precision correction: automatic precision adjustment based on unit type
  - carry forward ledger stores summary based on the unyt type
- DNA: get_history returns created parked links [#263](https://github.com/unytco/unyt-app-archive/pull/263)

### Updated

- UI: Check for existing agent before adding to contacts or using in agent select
- UI: Add status card to transaction modal
- UI: Sort and prioritize zome call queue, enforce connection calls priority [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Complete data sets in chunks of five
- UI: Verify each actionable transaction prior to allowing action
- UI: Disambiguate checkconnection in status component [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Improved history pagination with better chunking and boundary handling [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Added end of history message when pagination reaches the end [#253](https://github.com/unytco/unyt-app-archive/pull/253)
- UI: Removed optional pagination parameter, pagination is now required [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Make warning alert yellow for better visibility [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- UI: Fix getCopy keys in lane wizard [#257](https://github.com/unytco/unyt-app-archive/pull/257)
- DNA: Agent check is removed from the validation and an API check_agent_exists can be used by UI [#248](https://github.com/unytco/unyt-app-archive/pull/248)
- updated credit limit agreement and holo hosting agreement
- DNA: Updated repo to holochain `v0.6.0` [#255](https://github.com/unytco/unyt-app-archive/pull/255)
- DNA: Ability to reference multiple lanes for credit adjustments [#258](https://github.com/unytco/unyt-app-archive/pull/258)
- DNA: Breaking change: removed the `definition` in rave to be global_def or lane_def
- DNA: Breaking change: Zome call APIs now require `lane_definitions` and/or `global_definition` parameters for multi-unit transactions [#258](https://github.com/unytco/unyt-app-archive/pull/258)
  - `create_spend`: Now requires optional `lane_definitions: Vec<ActionHash>` parameter (defaults to empty vec)
  - `accept_transaction`: Now requires optional `lane_definitions: Vec<ActionHash>` parameter (defaults to empty vec)
  - `create_parked_spend`: Now requires optional `lane_definitions: Vec<ActionHash>` parameter (defaults to empty vec)
  - `accept_paying_parked_invoice`: Now requires optional `lane_definitions: Vec<ActionHash>` parameter (defaults to empty vec)
  - `execute_rave`: Now requires `global_definition: ActionHash` (required) and optional `lane_definitions: Vec<ActionHash>` (defaults to empty vec)
  - Internal structs updated: `Spend`, `RAVE`, and `ParkedSpendData` now store `global_definition` and `lane_definitions` for proper unit type validation

## [0.46.0]

### Updated

- updated credit limit agreement and holo hosting agreement
- Updated to use vanilla unyt UI

## [0.45.0]

### Added

- DNA: CodeTemplate, Lane, and SmartAgreement added PermissionSpaces [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - New PermissionSpace enum: Global, Lane, Default
  - Permission validation trait with create/update checks against global and lane definitions
- DNA: DataBlob discoverable using tags and added permissions spaces [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - Breaking change: create_data_blob expects new DataBlob struct with optional doc_def_hash field
  - DataBlob now includes version field (semver::Version) for versioning support
- DNA: DocDef entry type for document schema definitions [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - New APIs: `create_doc_def`, `get_doc_def`, `get_all_my_doc_defs`, `get_data_blobs_for_doc_def`
  - DocDef entries include `json_schema`, `content_schema`, and `tags` for discoverability
  - DataBlobs can reference a DocDef via optional `doc_def_hash` field for validation
  - Automatic linking: DataBlobs are linked to their DocDef on creation (via DocDefToDataBlob link)
  - DocDefs are immutable (cannot be updated after creation)
  - DocDef-to-DataBlob links cannot be deleted (ensures data integrity)
  - New LinkTypes: `PathToDocDef`, `DocDefToDataBlob`
- UI: handles execution error by suggesting a possible options to interact as an other role

### Updated

- UI: Check for existing agent before adding to contacts or using in agent select
- UI: Add status card to transaction modal
- UI: Prioritize zome call queue
- UI: Complete data sets in chunks of five
- UI: Verify each actionable transaction prior to allowing action
- DNA: Struct changes [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - GlobalDef refactored to use LaneDefinition as lane_def
  - LaneDef service_units changed from Vec<UnitIndex> to UnitIndexMap (BTreeMap<u8, ActionHash>)
  - Breaking change API: initialize_global_definition now expects InitializeGlobalDefinition struct
    - Includes global_definition and optional new_unit_definitions fields
    - Automatically creates and maps unit definitions during initialization
- DNA: validate all Input rules [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - New validate_input_rules method in SmartAgreement validates all instruction types (Fixed, Query, ExecutorProvided, ProvidedBy, Custom)
  - Improved RAVE validation with is_credit_check_agreement and is_enforced_agreement methods and removed the need for the `__system` or `_lane`
  - Breaking change: CustomInstructions enum renamed to NonValidatedQuery
- DNA: execution will limit consumable links processed to 256 [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - Prevents excessive link processing during agreement execution
- DNA: Breaking change: Renaming
  - SAVED to RAVE [#239](https://github.com/unytco/unyt-app-archive/pull/239)
  - ServiceNetwork to Lane [#240](https://github.com/unytco/unyt-app-archive/pull/240)
  - update_global_units to update_unit_def [#240](https://github.com/unytco/unyt-app-archive/pull/240)
- DNA: Security review feedback: import rave_engine to coordinator from the integrity zome [#240](https://github.com/unytco/unyt-app-archive/pull/240)
- DNA: Agent check is removed from the validation and an API check_agent_exists can be used by UI [#248](https://github.com/unytco/unyt-app-archive/pull/248)

## [0.44.0]

### Updated

- holochain bumped to v0.6.0-dev32 and advanced network config `tx5Transport:timeoutS` 30sec
- Updated tauri menu options

## [0.43.0]

### Added

- UI: rideshare tauri fetching
- UI: move dna hash from footer to agent settings
- UI: zome calls are sequenced
- DNA: get_all_notification_links that lets you just get links and updated other endpoints to support just loading records [#]
- DNA: Transaction return_type for Accepts returns source [#237](https://github.com/unytco/unyt-app-archive/pull/237)
- DNA: ea_id included in parked link notification links
- UI: code templates and lanes primarily use signal store
- UI: code templates, agreements and lanes never auto-refresh; add user manual refresh
- UI: disable interactions during accept and reject
- UI: add accept all button
- UI: include relevant agreement details in collected history item
- UI: display exclamation mark on credit limit if last call returned error
- UI: handle accept transaction timeout by notifying user and checking twice for illusive success

## [0.42.0]

### Added

- UI: incorporated the domino pips back with colors based on the unit type
- UI: Example agreements that users cannot edit or interact with
- DNA: validation check to not double spend on the same invoice and checks that the spend timestamp is after the invoice [#224](https://github.com/unytco/unyt-app-archive/pull/224)
- UI: Agreements fetch from store
- UI: Contacts modal has unified search and address entry
- UI: Change fetch timers
- DNA: Parked and ParkedSpend now include role_display_name
- UI: Hide notes and action buttons on transactions view if screen is too small
- UI: Use 'ago' for transactions view and history view instead of timestamp
- UI: VITE_IS_RIDESHARE_RELEASE that enables a new modal that helps interaction with a custom rideshare agreements [#231](https://github.com/unytco/unyt-app-archive/pull/231)
- UI: ability to select specific transaction when execute_rave or accept_paying_parked_invoice [#232](https://github.com/unytco/unyt-app-archive/pull/232)

### Updated

- UI: Agent Overview balance and credit modal updated to be appropriately alined
- UI: Agreement and CodeTemplate Copy to create a new modal adds a prefix to title to have it be unique and suggest a change
- DNA: updated GlobalDefinition to have everything that the LaneDefinition contains [#230](https://github.com/unytco/unyt-app-archive/pull/230)
- DNA: get_my_current_applied_credit_limit can be run with GetStrategy [#230](https://github.com/unytco/unyt-app-archive/pull/230)
- UI: rideshare tauri fetching
- UI: rideshare increase auto zoom and added clear button on rideshare-modal

## [0.40.0]

### Added

- UI: Act as executor shows up only when your the executor [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- SmartAgreements lib: clean up naming to prep for release [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- UI: able to handle inputs required for aggregate executable agreements [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- UI: updated error handling from smart agreement executions [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- SmartAgreement lib: Updated logic for aggregate request [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- DNA: Update to holochain v0.6.0-dev.27 [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- UI: Smart Agreement search bar find by ID [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- DNA: get_all_smart_agreement returns status fulfilled [#220](https://github.com/unytco/unyt-app-archive/pull/220)
- UI: Agrement Actions show separate list of fulfilled agrements [#220](https://github.com/unytco/unyt-app-archive/pull/220)

## [0.39.0]

### Added

- UI: Sentry logging updated to only log zome_calls and track specific sucess calls [#216](https://github.com/unytco/unyt-app-archive/pull/216)
- UI updates: [#217](https://github.com/unytco/unyt-app-archive/pull/217)
  - improved error messages
  - watched items do not carry over between versions
- DNA: register agent that joins network for the BlockExplore to find and get_agent_status that will return `AgentStatus`[#218](https://github.com/unytco/unyt-app-archive/pull/219)

## [0.38.0]

### Added

- Add local-first fetch options via ZomeFnInput wrapper to the following functions: [#209](https://github.com/unytco/unyt-app-archive/pull/209)
  - get_code_templates_by_folder
  - search_code_template
  - search_smart_agreement
  - get_all_smart_agreements
- Add local-first fetch options via strategy: Option<GetStrategy> field to the following functions:
  - get_actionable_transactions
  - get_pending_transactions
  - get_incoming_raves
  - get_sorted_requests_to_spend
  - get_requests_to_execute_agreements
  - get_all_lane
- UI: Add initial local-first fetch to applicable signal stores and use VITE_ZERO_ARC=true to disable [#209](https://github.com/unytco/unyt-app-archive/pull/209)
- UI: TroubleShooting tools

### Updated

- UI: loading screen centers any logo
- intergate ui-switcher with the white-lable UI [#211](https://github.com/unytco/unyt-app-archive/pull/211)
- removed agent_details from happ bundle [#213](https://github.com/unytco/unyt-app-archive/pull/213)
- DNA: Allocation needs to return a vec of sources, Now the allocated amounts to the receiver can be from multiple sources(i.e multiple ParkedLinks) [#214](https://github.com/unytco/unyt-app-archive/pull/214)
- Bug: fixed notes not transferring between transaction causing users to not see the initial note that was sent
- App Update to work run on holochain `v0.6.0-dev.23`

## [0.37.0]

### Added

- update pkg to include zero arc release

## [0.36.0]

### Updated

- UI: Transaction model should does not let you create a transaction with multiple of the same unit
- Bug: watch list should show the transaction even if its not able to get the state for it
- UI: excessive contacts, no need to scroll to add
- UI: Sidebar defaults to open on app startup

## [0.35.0]

### Added

- advanced filters for must get query instructions for smaller input values [#208](https://github.com/unytco/unyt-app-archive/pull/208)

### Updated

- optimized dynamic credit limit implementaion [#208](https://github.com/unytco/unyt-app-archive/pull/208)

## [0.34.0]

### Updated

- added workflow for depositor
  - Oracle can create parked invoice
  - bridge agent can credit adjust
  - added carry forwards
  - bridge agreement bridge agent create a spend link, and original client can collect
- fix json validation of schema to appropriately validation required fields, and felids that can be multiple types
- resurrect the Dev UI to be ready to continue prototyping building on
- RAVE output updated to include rejected and redacted links [#]
- Updated endpoint to create Lanes
- remove the need for sales agent and purchase and redemption agreements
- UI: renamed lit-2 to white-label
- UI: updates for v0.33
- DNA: Check that the base unit cannot be negative on a transaction [#203](https://github.com/unytco/unyt-app-archive/pull/203)
- Lib: added new tags that will be used in the UI [#205](https://github.com/unytco/unyt-app-archive/pull/205)
- Update holochain to v0.5.6 [#206](https://github.com/unytco/unyt-app-archive/pull/206)

## [0.33.0]

### Added

- Updated kitsune2

## [0.32.0]

### Added

- Tauri: Fixed the windows release
- Tauri: updater plugin
- Tauri: `iroh` networking stats
- UI: added a loading page for the asyn implementation of the new pkg that fixed windows

## [0.31.0]

### Updated

- UI: Smoother data fetching
- UI: New interaction modal
- UI: Bug fixes & formatting
- UI: Move unytStore to connectionService
- UI: Add sales agent badge to contact-label
- UI: Add agreement title to interaction note

## [0.30.0]

### Updated

- UI: export button for summary page [#197](https://github.com/unytco/unyt-app-archive/pull/197)
- SA: fix circulo smart agreement [#197](https://github.com/unytco/unyt-app-archive/pull/197)
- UI: export returns accrued fee and sa's title [#197](https://github.com/unytco/unyt-app-archive/pull/197)
- UI: update agreement view to show expected inputs per role

## [0.29.0]

### Updated

- DNA: Update `code_templates` to define `one_time_run` and `aggregate_execution` [#192](https://github.com/unytco/unyt-app-archive/pull/192)
- DNA: Added Transformer to the HdiCall [#192](https://github.com/unytco/unyt-app-archive/pull/192)
- UI: Sentry reports package version
- UI: laneService uses connectionService to call zomes
- UI: .env variable VITE_SILENCE_SENTRY silences sentry reporting
- UI: Change color picker to shoelace default
- UI: Modify lane wizard according to feedback
- UI: Get app name from .env variable VITE_APP_NAME https://github.com/unytco/unyt-app-archive/pull/194
- UI: Allow code templates to select one_time_run and aggregate_execution https://github.com/unytco/unyt-app-archive/pull/194
- UI: .env variable VITE_IS_CIRCULO_RELEASE to hide some components and switch default credit limit to dynamic credit [#195](https://github.com/unytco/unyt-app-archive/pull/195)
- UI: export button for summary page [#]
- SA: fix circulo smart agreement [#]
- UI: export returns accrued fee and sa's title [#]

## [0.28.0]

> failed release

## [0.27.0]

### Added

- UI uses Sentry to report errors [#189](https://github.com/unytco/unyt-app-archive/pull/189)

### Updated

- DNA: compatable with holochain v0.5.5 [#190](https://github.com/unytco/unyt-app-archive/pull/190)
- UI: replace titles with tooltips [#189](https://github.com/unytco/unyt-app-archive/pull/189)
- UI: Handle Error messages [#189](https://github.com/unytco/unyt-app-archive/pull/189)

## [0.26.0]

> broken release

## [0.25.0]

### Changed

- validation: updated fee_collection check is not needed when fees is set to 0 [#186](https://github.com/unytco/unyt-app-archive/pull/186)

## [0.24.0]

### Changed

- hash bump

## [0.23.0]

### Changed

- rename app from domino to unyt [#185](https://github.com/unytco/unyt-app-archive/pull/185)

## [0.22.0]

### Changed

- Update `get_sorted_requests_to_spend` and `get_requests_to_execute_agreements` to return just a `Vec<Transaction>` and it includes a new tx_state `GroupedParked` [#183](https://github.com/unytco/unyt-app-archive/pull/183)
- Fixed the ui's ability to create agreement with authorized roles [#183](https://github.com/unytco/unyt-app-archive/pull/183)
- bug fix: accept button shows double [#184](https://github.com/unytco/unyt-app-archive/pull/184)
- UI: init script fee trigger updated to `99999999` [#184](https://github.com/unytco/unyt-app-archive/pull/184)

## [0.21.0]

### Added

- DNA: new endpoint get_smart_agreement_all_versions and get_code_template_all_versions [#180](https://github.com/unytco/unyt-app-archive/pull/180)
- Changed role to pass the amount that they provide as <role_id>\_allocation in the smart agreement [#182](https://github.com/unytco/unyt-app-archive/pull/182)

### Changed

- UI updated to handle and mange views depending on the transaction type [#]()

## [0.20.0]

### Changed

- new hash space, with new UI updates based on team testing

## [0.19.0]

### Added

- **Role-Based Input Rules in SmartAgreements:** `SmartAgreement` input rules now reference roles defined in the `CodeTemplate`, ensuring a clear and verifiable link between the two. This change streamlines validation by delegating role expectation management to the `CodeTemplate`. [#169](https://github.com/unytco/unyt-app-archive/pull/169)
- **Role Definitions in `CodeTemplate`:** The `agreement_definition_input` in `CodeTemplate` now defines roles and their `consumed_link` expectation. This centralizes role management, simplifying `SmartAgreement` validation. [#169](https://github.com/unytco/unyt-app-archive/pull/169)
- **Validation for `hdi_call` Inputs in RAVE:** `RAVE` now validates that inputs using `hdi_call` collect the correct values, improving data integrity and ensuring that `hdi_call` operations are properly validated.
- **Enhanced Validation for `unyt_allocation` in RAVE:** `RAVE` now validates that the source of a `unyt_allocation` is not reused, preventing duplicate spending and ensuring that all allocations are unique.[#169](https://github.com/unytco/unyt-app-archive/pull/169)
- CodeTemplateExt and SmartAgreementExt returns a vec of tags [#171](https://github.com/unytco/unyt-app-archive/pull/171)
- `ignore_notification` zome call to dismiss transaction notifications [#172](https://github.com/unytco/unyt-app-archive/pull/172)
- Simple transaction signaling to use `post_commit` hook, providing more reliable and detailed real-time updates to all parties involved in a transaction. [#173](https://github.com/unytco/unyt-app-archive/pull/173)
- DNA: `get_all_my_smart_agreements` added to get smart_agreements created by this agent itself [#176](https://github.com/unytco/unyt-app-archive/pull/176)
- `SmartAgreementExt` updated to return version [#176](https://github.com/unytco/unyt-app-archive/pull/176)
- DNA: added endpoint to get status of a tx or agreement based on hash [#177](https://github.com/unytco/unyt-app-archive/pull/177)

### Changed

- **Breaking Change:** `SmartAgreement` no longer defines its own role expectations and instead relies on the `CodeTemplate` to manage them. This change simplifies the `SmartAgreement` structure and centralizes role management.[#169](https://github.com/unytco/unyt-app-archive/pull/169)
- **Refined `hdi_call` Support:** `SmartAgreement` input rules now exclusively support `hdi_calls` to ensure all operations can be validated on the DHT. This improves security and data consistency.
- `create_smart_agreement` and `create_code_template` payloads updated to not expect a separate `tag` parameter. The `tags` are now included in the `SmartAgreement` and `CodeTemplate` structs. [#174](https://github.com/unytco/unyt-app-archive/pull/174)
- Tags are now returned as `TagFilter` objects instead of strings, providing more structured data. [#174](https://github.com/unytco/unyt-app-archive/pull/174)
- When updating `CodeTemplate` or `SmartAgreement` tags, old tags are removed and new tags are added, ensuring the entry's tags are always up-to-date. [#174](https://github.com/unytco/unyt-app-archive/pull/174)
- updated get_code_templates_by_tags to get_code_templates_by_folder
- updated get_all_agents_code_templates to get_my_code_templates

## [0.18.0]

### Changed

- new release flow using p2p-shipyard
- Switching holochain networking to use iroh

## [0.17.0]

### Changed

- renaming variables in the code base to match latest naming convention [#165](https://github.com/unytco/unyt-app-archive/pull/165)
  - Pieces > Units
  - Piece > Unit
  - pieces > units
  - piece > unit
  - SwimLane > ServiceNetwork
  - swimLane > serviceNetwork
  - swim_lane > service_network
  - swimlane > servicenetwork
  - pool > global
  - Pool > Global
  - RAVE > RAVE
  - rave_lib > smart_agreement_library
  - executable_agreement > smart_agreement
  - ExecutableAgreement > SmartAgreement
  - SLSpecialAgents > CommonSpecialAgents
  - SLRAVEAgreements > CommonRAVEAgreements
- code-templates tagged [#166](https://github.com/unytco/unyt-app-archive/pull/166)
- prep for shipyard releases [#167](https://github.com/unytco/unyt-app-archive/pull/167)
- compatible with holochain v0.5.4 [#168](https://github.com/unytco/unyt-app-archive/pull/168)

## [0.16.0]

### Changed

- **Breaking Change:** create_smart_agreement payload updated to accept tags [#](https://github.com/unytco/unyt-app-archive/pull/)
  - New endpoints: search_smart_agreement and get_all_smart_agreements
- New Home UI that wraps all the ui skins [#]
- Handle dynamic credit RAVE, hdk::query handled in instructions [#162](https://github.com/unytco/unyt-app-archive/pull/162)
- **Breaking Change:** dna bumped to run on holochain v0.5.3
- piecework_cli updated to unyt_cli for latest work [#164](https://github.com/unytco/unyt-app-archive/pull/164)

## [0.15.0]

### Changed

- New field theme that is expected to be a hex string in LaneBasicProperties [#145](https://github.com/unytco/unyt-app-archive/pull/145)
- Unyt: Data Migration for version updates [#147](https://github.com/unytco/unyt-app-archive/pull/147)
- UI: basic and advanced mode, new request spend modals [#149](https://github.com/unytco/unyt-app-archive/pull/149)
- code-template versioning [#152](https://github.com/unytco/unyt-app-archive/pull/152)
- **Breaking Change:** optimize memory usage by storing units as maps instead of Vec's [#151](https://github.com/unytco/unyt-app-archive/pull/151)
- **Breaking Change:** create_smart_agreement payload updated to accept tags [#](https://github.com/unytco/unyt-app-archive/pull/)

## [0.14.2]

### Fixed

- Fix UI bug on timestamp on completed transaction table

## [0.14.1]

### Changed

- Fix UI bug on Effective start date display correctly

## [0.14.0]

### Changed

- DNA upgraded to run on holochain v0.5.2 [#133](https://github.com/unytco/unyt-app-archive/pull/133)
- DNA: expose endpoitns to be able to create service units on lane gen [#134](https://github.com/unytco/unyt-app-archive/pull/134)
- bug: progenitor created check updated in validate [#134](https://github.com/unytco/unyt-app-archive/pull/134)
- Validation document added [#134](https://github.com/unytco/unyt-app-archive/pull/134)
- updated docs and ui naming updates [#135](https://github.com/unytco/unyt-app-archive/pull/135)
- improved code comments [#136](https://github.com/unytco/unyt-app-archive/pull/136)
- lane endpoints to call progenitor for approval [#144](https://github.com/unytco/unyt-app-archive/pull/144)

## [0.13.0]

### Added

- New common `Transaction` type for improved UI experience and consistency [#129](https://github.com/unytco/unyt-app-archive/pull/129)
  - Introduces standardized transaction states: pending, actionable, and completed
  - Replaces multiple transaction types with a unified interface
- DNA: agent_details for managing personal address book [#130](https://github.com/unytco/unyt-app-archive/pull/130)

### Changed

- Changed API endpoints to use the common `Transaction` type: [#129](https://github.com/unytco/unyt-app-archive/pull/129)
  - `get_sorted_requests_to_spend`: Now returns `Vec<Vec<Transaction>>`
  - `accept_paying_parked_invoice`: Now uses `AcceptPayingInvoices` type
  - `get_requests_to_execute_agreements`: Now uses `ExecutionRequests` type
  - `get_parked_spend`: Now returns `Vec<Transaction>`
  - `get_parked_links`: Now returns `Vec<Transaction>`
  - `get_incoming_raves`: Now returns `Vec<Transaction>`
  - `create_collect_from_rave`: Now returns `Transaction`
  - `get_all_my_executed_raves`: Now returns `Vec<Transaction>`
- Changed Language only on dev-hub [#132](https://github.com/unytco/unyt-app-archive/pull/132)

### Removed

- `RAVEToCollect` type is deprecated in favor of the common `Transaction` type [#129](https://github.com/unytco/unyt-app-archive/pull/129)

### Changed

- ActionTable component for improved transaction management [#129](https://github.com/unytco/unyt-app-archive/pull/129)

## [0.12.0]

### Changed

- Defined common `Transaction` type for all actions[#124](https://github.com/unytco/unyt-app-archive/pull/124)
- Documentation of zome calls[#124](https://github.com/unytco/unyt-app-archive/pull/124)
- Testing: improved tests for credit checks [#125](https://github.com/unytco/unyt-app-archive/pull/125)
- Added possible_actions to the `Transaction` type [#126](https://github.com/unytco/unyt-app-archive/pull/126)
- Testing: improved tests for fees dropoff and collections [#127](https://github.com/unytco/unyt-app-archive/pull/127)
- ui: bug fix on the parked spend form to parse the payload [#127](https://github.com/unytco/unyt-app-archive/pull/127)
- ui: updated interact as button to show descriptions

## [0.11.0]

### Changed

- validation: reviewed validation for links [#118](https://github.com/unytco/unyt-app-archive/pull/118)
- validation: credit check for sales-agent [#118](https://github.com/unytco/unyt-app-archive/pull/118)
- create link from EA to RAVE to collect all the RAVE's that were executed for a EA [#118](https://github.com/unytco/unyt-app-archive/pull/118)
- UI: create custom conversion sheets [#119](https://github.com/unytco/unyt-app-archive/pull/119)
- upgraded UI workspace to maintain multiple UI skins [#121](https://github.com/unytco/unyt-app-archive/pull/121)
- improved rave_engine with tests [#123](https://github.com/unytco/unyt-app-archive/pull/123)

## [0.10.0]

### Changed

- revisiting validations [#112](https://github.com/unytco/unyt-app-archive/pull/112)
- default role_name is always set to lower-case and ui displays as pascal case [#113](https://github.com/unytco/unyt-app-archive/pull/113)
- ui: rave action buttons do not expect an executor if it already provided, and executor button does not show up if you are not the executor [#113](https://github.com/unytco/unyt-app-archive/pull/113)
- data blob: ability to add a record that could be used to reference as an input in the RAVE[#114](https://github.com/unytco/unyt-app-archive/pull/114)
- validate `_lane` RAVE's based on the lane rules [#115](https://github.com/unytco/unyt-app-archive/pull/115)
- ui: clone and edit SmartAgreement [#115](https://github.com/unytco/unyt-app-archive/pull/115)
- sales-agent: specific endpoints for purchase and redemption [#115](https://github.com/unytco/unyt-app-archive/pull/115)
- ui: use custom sales-agent endpoints [#115](https://github.com/unytco/unyt-app-archive/pull/115)
- documentation: added new architecture docs for purchase and redemption [#115](https://github.com/unytco/unyt-app-archive/pull/115)

### Removed

- removed service_fees RAVE from CommonRAVEAgreements [#114](https://github.com/unytco/unyt-app-archive/pull/114)

## [0.9.1]

### Changed

- ui: persist data on rave transaction models [#111](https://github.com/unytco/unyt-app-archive/pull/111)

## [0.9.0]

### Changed

- code-template: update to allow updates [#82](https://github.com/unytco/unyt-app-archive/pull/82)
- exported rave library into a git submodule [#83](https://github.com/unytco/unyt-app-archive/pull/83)
- exported rave engine into a rust crate [#84](https://github.com/unytco/unyt-app-archive/pull/84)
- fee-collection: use aggregate spend rave to collect fees [#86](https://github.com/unytco/unyt-app-archive/pull/86)
- validation: check that fees owed is not higher than the fee trigger amount [#87](https://github.com/unytco/unyt-app-archive/pull/87)
- update aggregate receive rave to \_\_system_transaction_fee_collection [#88](https://github.com/unytco/unyt-app-archive/pull/88)
- ui: update code template table to show a dropdown arrow to expand the code template table [#89](https://github.com/unytco/unyt-app-archive/pull/89)
- ui: add unclaimed balance to the ledger status [#89](https://github.com/unytco/unyt-app-archive/pull/89)
- ux: add a toggle icon to the global display to expand the global display [#90](https://github.com/unytco/unyt-app-archive/pull/90)
- ui: setup common styles for the interface [#90](https://github.com/unytco/unyt-app-archive/pull/90)
- export rave instructions from the rave engine crate [#91](https://github.com/unytco/unyt-app-archive/pull/91)
- create a client for the unyt app called `unyt_cli`
- SmartAgreement: add a new field `title` [#92](https://github.com/unytco/unyt-app-archive/pull/95)
- ui: Persist Content in Agreement Interaction Modal(s) [#96](https://github.com/unytco/unyt-app-archive/pull/96)
- ui: add a new field `title` to the SmartAgreement table [#97](https://github.com/unytco/unyt-app-archive/pull/97)
- validation: credit limit needs to be checked with the appropriate global definition and if it has expired [#98](https://github.com/unytco/unyt-app-archive/pull/98)
- ui: rename rave lib to code lib [#100](https://github.com/unytco/unyt-app-archive/pull/100)
- rename: promise -> spend [#101](https://github.com/unytco/unyt-app-archive/pull/101)
- rename global definition variable system_rave_agreement [#102](https://github.com/unytco/unyt-app-archive/pull/102)
- transaction fees and trigger defined in global definition [#104](https://github.com/unytco/unyt-app-archive/pull/104)
- ui: display current applied credit limit for user [#105](https://github.com/unytco/unyt-app-archive/pull/105)
- rename application to unyt [#106](https://github.com/unytco/unyt-app-archive/pull/106)
- new sn implementation [#107](https://github.com/unytco/unyt-app-archive/pull/107)
- upgrading a new endpoint to get the current global definition [#108](https://github.com/unytco/unyt-app-archive/pull/108)
- update holochain dependencies to use latest versions (v0.4.2) [#109](https://github.com/unytco/unyt-app-archive/pull/109)
- SmartAgreements with roles to specify input rules [#110](https://github.com/unytco/unyt-app-archive/pull/110)

## [0.8.0]

### Changed

- UI: updated to load rave library from rave library dir [#78](https://github.com/unytco/unyt-app-archive/pull/78)
- RAVE library: added conditional forward and aggregate receive raves [#79](https://github.com/unytco/unyt-app-archive/pull/79)
- validations: checks the output amount against the spendd amount [#79](https://github.com/unytco/unyt-app-archive/pull/79)
- RAVE library: conditional forward check units transferred [#80](https://github.com/unytco/unyt-app-archive/pull/80)
- UI: handles amount sign based on the endpoints used [#81](https://github.com/unytco/unyt-app-archive/pull/81)

## [0.7.0]

### Changed

- add rhai helper functions for raves [#74](https://github.com/unytco/unyt-app-archive/pull/74)
- add a Custom RAVE Instructions for inputs [#75](https://github.com/unytco/unyt-app-archive/pull/75)

## [0.6.1]

### Changed

- ui: network sync checks for global definition and code templates required to start transactions [#73](https://github.com/unytco/unyt-app-archive/pull/73)

## [0.6.0]

### Changed

- dna updates for multi unyt support [#65](https://github.com/unytco/unyt-app-archive/pull/65)
- ui updates for multi unyt support [#66](https://github.com/unytco/unyt-app-archive/pull/66)
- ui admin portal to setup global [#67](https://github.com/unytco/unyt-app-archive/pull/67)
- direct transaction upgraded to support multiple unyts [#68](https://github.com/unytco/unyt-app-archive/pull/68)
- endpoints to create an invoice auto updates the reference units to be negative [#70](https://github.com/unytco/unyt-app-archive/pull/70)
- validation: check input and output against code_template schema [#71](https://github.com/unytco/unyt-app-archive/pull/71)
- validation: check parked_spends unyt_allocation against rave outputs unyt_allocation [#72](https://github.com/unytco/unyt-app-archive/pull/72)

## [0.5.0]

- broken release due to build issues in the kangaroo repo

## [0.4.0]

### Changed

- Ability to set a optional list of executors to an SmartAgreement [#50](https://github.com/unytco/unyt-app-archive/pull/50)
- Ability to create a parked spend for multiple parked invoices [#51](https://github.com/unytco/unyt-app-archive/pull/51)
- Update Example Code Templates documents [#51](https://github.com/unytco/unyt-app-archive/pull/51)
- new endpoint to get sorted requests to spend to run aggregate spends [#51](https://github.com/unytco/unyt-app-archive/pull/51)
- add init script to create templates and agreements in the global admin tab [#56](https://github.com/unytco/unyt-app-archive/pull/56)
- update to include all RAVE actions to be triggered from the SmartAgreement Table [#58](https://github.com/unytco/unyt-app-archive/pull/58)
- add/update validation rules [#61](https://github.com/unytco/unyt-app-archive/pull/61)
  - code_template: check titles that can only be commited by the progenitor
  - remove the credit_limit_override from the DNA properties and move that logic based on the progenitor existence
  - accept validates ExecutionInstances
  - raves validates its executed code
- compatible with holochain v0.4.1 [#62](https://github.com/unytco/unyt-app-archive/pull/62)

### Changed/Fixed

- `SendExecutorParkedInvoiceNotification` link to `SendExecutorParkedSpendNotification` [#49](https://github.com/unytco/unyt-app-archive/pull/49)
- ui code template form reorder inputs boxs [#52](https://github.com/unytco/unyt-app-archive/pull/52)
- ui upgrades that enables aggregate spends [#52](https://github.com/unytco/unyt-app-archive/pull/52)
- Ability to execute a rave without a parked spend or parked invoice [#53](https://github.com/unytco/unyt-app-archive/pull/53)
- bug: notification not showing for the request to spend in raves [#54](https://github.com/unytco/unyt-app-archive/pull/54)
- update zfuel to 0.2.1 (type updated to u64) [#57](https://github.com/unytco/unyt-app-archive/pull/57)
- standardization of RAVE outputs [#60](https://github.com/unytco/unyt-app-archive/pull/60)
- ui: Actionable Transactions table for spends and invoices easier to interact with [#63](https://github.com/unytco/unyt-app-archive/pull/63)

## [0.3.0]

### Changed

- build process in kangaroo

## [0.2.0]

### Changed

- bump for hashspace

## [0.1.3]

### Fixed

- credit_limit RAVE expects typo fix `claiming_agent_pubkey` [#46](https://github.com/unytco/unyt-app-archive/pull/46)
- update admin tab to global admin and reorder [#47](https://github.com/unytco/unyt-app-archive/pull/47)
- update Lane tab to update parent about Lanes existence [#47](https://github.com/unytco/unyt-app-archive/pull/47)
- update ui to update counts when tables change [#47](https://github.com/unytco/unyt-app-archive/pull/47)

## [0.1.2]

### Changed

- update app icons and hc-spin/holochain-client library [#44](https://github.com/unytco/unyt-app-archive/pull/44)
- Update RAVE flow that removes parked_invoice and parked_spend dependencies on each other [#45](https://github.com/unytco/unyt-app-archive/pull/45)
- remove parked_invoice_signature from code_template and payload from parked_invoice [#45](https://github.com/unytco/unyt-app-archive/pull/45)

## [0.1.1]

### Changed

- implemented a credit-limit check for spends and parked-spends [#40](https://github.com/unytco/unyt-app-archive/pull/40)
- update payment endpoints to check credit and auto apply credit RAVE [#41](https://github.com/unytco/unyt-app-archive/pull/41)
- parked_invoice: change from Record to Link type && parked_spend uses executor as the target [#42](https://github.com/unytco/unyt-app-archive/pull/42)
- ui credit_check on accept_transaction while accepting an invoice [#43](https://github.com/unytco/unyt-app-archive/pull/43)

## [0.1.0]

### Changed

### Fixed

### Removed
