# UI: Main Page and Architecture

The primary user interface is the **white-label** app (`ui/white-label/`). It is a web-component-based SPA that connects to the Holochain conductor and renders the transaction dashboard, agreement management, and admin tools.

---

## Tech Stack

| Layer | Choice | Why |
|-------|--------|-----|
| Components | **Lit 3** (`LitElement`, `@customElement`, `html` templates) | Native web components -- no virtual DOM, small bundle, shadow DOM encapsulation |
| Build | **Vite 6**, TypeScript, ES modules | Fast dev server with HMR |
| Design system | **Shoelace** (`@shoelace-style/shoelace`) | Pre-built accessible web components (dialogs, dropdowns, tables, tabs) |
| State | **`@tnesh-stack/signals`** (`Signal.State`, `SignalWatcher`) | Fine-grained reactivity without a global store framework; Lit-native integration |
| Routing | **page.js** with hash-based URLs (`#!/path`) | Lightweight client-side router; hash mode avoids server-side rewrite requirements |
| Holochain | **`@holochain/client`** | Zome calls, signal listeners, app connection |
| Persistence | **Dexie** (IndexedDB), `localStorage` | Offline caching for contacts, agent settings, transfer-in requests; route/locale persistence |
| Tauri bridge | **`@tauri-apps/api`** plugins (dialog, http, shell) | Native features when running inside the Tauri wrapper |

---

## App Shell

The root component is `app-root` (`app-element.ts`). It owns the top-level layout and orchestrates boot, routing, and global UI state.

### Layout structure

```
+--------------------------------------------------+
|  navigation-bar (tabs, sidebar toggle, contacts) |
+--------------------------------------------------+
|                                                  |
|  main-content area (routed view)                 |
|                                                  |
+--------------------------------------------------+
|  footer: network name, auth-status               |
+--------------------------------------------------+
```

### Key responsibilities

- **Boot orchestration** -- in Tauri, waits for conductor readiness via `bootService` and `tauriBridgeService`. In web/Weave mode, connects directly to the conductor port.
- **Route handling** -- listens for `unyt-route-to` custom events dispatched by `router.ts` and renders the matching view via `appRender()`.
- **Global modals** -- settings dialog, contacts panel, agent key backup modal, global init wizard (auto-opens for progenitor on first boot).
- **View modes** -- Tauri has a "home" mode (network dashboard for managing multiple networks) and an "app" mode (the transaction UI). Web/Weave always starts in app mode.

---

## Main Page: Transactions View

When routed to `/transactions`, the app renders `transactions-view`. This is the primary working surface for most users.

### What it displays

- **Action table** -- active/pending transactions merged from three sources: notification-linked transactions from the zome, transfer-in requests from IndexedDB, and claimable items. Each row shows counterparty, amount, status, and available actions (accept, reject, commit, collect, etc.).
- **History table** -- completed and rejected transactions with pagination.
- **Modal flows** -- transfer credits (direct commitment), propose transfer (proposal), transfer in/out (bridging), transaction detail, agreement execution.

### Data sources for the transactions view

1. `UnytStore.transactions` -- fetches from `get_all_notification_links` and `get_actionable_transactions` zome calls
2. `UnytStore.transferInRequests` -- stored in IndexedDB, populated by Holochain signals of type `transfer_in_request`
3. `UnytStore.history` -- fetches from `get_history` zome call with pagination

---

## State Management

The app uses `UnytStore` (`services/client/signal-store/store.ts`) as its central reactive data layer. It avoids Redux-style patterns in favor of fine-grained signals.

### Boot state

`UnytStore.boot` is a `Signal.State<BootState>` holding runtime status, connection state, initialization flags, and progenitor detection. Components read it to decide what to render (loading screen, wizard, or main UI).

### Collection signals

Most data collections use `customSignalGeneric` -- a wrapper that provides:

- **Async fetching** from zome calls or IndexedDB
- **Polling** at configurable intervals (e.g., 60s for contacts, on-demand for transactions)
- **Identity-based merging** so signal updates don't cause unnecessary re-renders
- **Sort functions** for display ordering

Examples: `transactions`, `history`, `ledger`, `globalUnits`, `lanes`, `contacts`, `agentSettings`, `smartAgreements`, `codeTemplates`

### Reactive rendering

Components extend `SignalWatcher(LitElement)` (aliased as `LiveLitElement` in some files). `SignalWatcher` automatically tracks which signals a component reads during `render()` and re-renders when those signals change. No manual subscriptions or lifecycle bookkeeping needed.

---

## Data Flow

Data enters the UI through three paths:

```mermaid
flowchart LR
    subgraph Backend ["Holochain DNA"]
        Zome["Transactor Zome"]
    end

    subgraph EntryPoints ["Data Entry Points"]
        ZomeCalls["Zome Calls"]
        Signals["Holochain Signals"]
        Local["IndexedDB / localStorage"]
    end

    subgraph Store ["UnytStore"]
        SignalState["Signal.State (boot, flags)"]
        Collections["customSignalGeneric (transactions, history, ledger, ...)"]
    end

    Zome -->|"enqueueZomeCall()"| ZomeCalls
    Zome -->|"client.on('signal')"| Signals
    ZomeCalls --> Collections
    Signals --> Collections
    Local --> Collections
    Local --> SignalState
```

1. **Zome calls** -- `ConnectionService.enqueueZomeCall()` wraps `client.callZome()` with queuing (serializes calls to avoid conductor overload) and error handling. Results feed into `customSignalGeneric` fetch functions.

2. **Holochain signals**: the DNA emits signals on `post_commit` (new transaction for counterparty) and on remote signal receipt (transfer-in requests). A transaction signal only makes the action list, history and watch tables poll faster for a while (`signal-hurry.ts`); nothing it carries is shown.

3. **IndexedDB / localStorage** -- Dexie databases store contacts, agent settings, and transfer-in requests. localStorage holds the current route, locale, lane config, and a global units fallback cache.

For a deep dive into the data layer internals (per-transaction-type flows, caching, refresh triggers, and known issues), see [0_data_layer_master.md](./architecture/0_data_layer_master.md).

---

## Routes

All routes use hash-based URLs (e.g., `#!/transactions`). The router dispatches `unyt-route-to` events that `app-root` listens to.

| Route | View Component | Description |
|-------|---------------|-------------|
| `/`, `/apps` | `network-dashboard` (Tauri home) or redirect to `/transactions` (web) | Network picker in Tauri; main dashboard elsewhere |
| `/transactions` | `transactions-view` | Active transactions, actions, transfer modals |
| `/history` | `history-view` | Completed transaction history with pagination |
| `/settings` | `settings-view` | User preferences, agent info |
| `/admin`, `/admin/:tab` | `admin-view` | Network administration (progenitor/admin features) |
| `/admin/new-lane` | `lane-wizard` | Guided lane creation flow |
| `/prototype` | `prototype-view` | Experimental/prototype features |
| `/dev`, `/dev/:tab`, `/dev/:folder/...` | `dev-view` | Code template and agreement development tools |
| `*` | 404 | Catch-all for unknown routes |

Route state is persisted to `localStorage` (`unyt-current-route`, `unyt-route-params`) so refreshing the page returns to the same view.
