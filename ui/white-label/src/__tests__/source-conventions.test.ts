import { describe, it, expect } from "vitest";
import { copy } from "../copy/copy";
import { getUnitTypeCopy } from "../copy/unit-types";
import { isReadOnlyZomeCall } from "../services/client/connection-service";
import { BUILD_VALUE_NAMES } from "../build-values";
import { productionSources, sources } from "./production-sources";

/**
 * Conventions that hold across the whole source tree. A hit here names the file that broke
 * it, not the component whose suite happens to hold the check.
 */

function offenders(pattern: RegExp): string[] {
  return productionSources.filter(([, source]) => pattern.test(source)).map(([path]) => path);
}

/** The argument list of one call, counted from just past its open paren to the close paren
 * that matches it, so a nested call inside a ternary condition does not truncate the arms
 * after it. Empty when the source runs out first, which the callers below assert on. */
function argumentList(afterOpenParen: string): string {
  let depth = 0;
  for (let i = 0; i < afterOpenParen.length; i++) {
    const char = afterOpenParen[i]!;
    if (char === "(") depth++;
    else if (char === ")") {
      if (depth === 0) return afterOpenParen.slice(0, i);
      depth--;
    }
  }
  return "";
}

it("the scan reaches the source tree and no suite", () => {
  expect(productionSources.length).toBeGreaterThan(100);
  expect(productionSources.filter(([path]) => path.endsWith(".test.ts"))).toEqual([]);
});

describe("the agent key comes from the accessor that caches it", () => {
  /**
   * `connectionService.client` is null through every reconnect, so reading
   * `client.myPubKey` off it either throws or substitutes a hash that is not the
   * agent's. An empty `Uint8Array` encodes to the single character "u", which
   * `truncateHash` then leaves whole: one character where 53 belong, and an
   * identicon seeded with it. `connectionService.myPubKeyB64` is the accessor that
   * survives an outage.
   */
  it("nothing substitutes an empty hash for a missing key", () => {
    expect(offenders(/myPubKey\s*(\|\||\?\?)\s*new Uint8Array\(\s*\d*\s*\)/)).toEqual([]);
  });

  it("nothing casts a possibly-missing key into one", () => {
    expect(offenders(/client\??\.myPubKey\s+as\s+Uint8Array/)).toEqual([]);
  });
});

it("a build value the app can be started with is read through launchValues", () => {
  const names = `(${BUILD_VALUE_NAMES.join("|")})\\b`;
  const read = new RegExp(
    `import\\.meta\\.env(\\.|\\[["'])${names}|\\{[^}]*\\b${names}[^}]*\\}\\s*=\\s*import\\.meta\\.env\\b`
  );
  expect(offenders(read)).toEqual(["../services/launch-values.ts"]);
  expect(offenders(/__unytLaunchValues/)).toEqual(["../services/launch-values.ts"]);
});

describe("a view reloads on what it shows, not on which client it holds", () => {
  /**
   * A reconnect nulls the client and builds a new one, so a `@lit/task` whose `args` name
   * that object re-runs twice over, and a reload mid-edit tears the Build Panel editors down
   * and re-seeds them from the last saved version. `connectionService.myPubKeyB64` is the key
   * that survives an outage, and `teardown()` clears it, which is the only thing that makes a
   * session change reload: one device key is reused across every installed network, so two
   * networks can present the same agent and the key itself can be identical either side.
   */

  /**
   * The whole `args` property of one `new Task(`, read by counting brackets to the comma
   * that ends it rather than by matching a shape, so key order, line breaks, a block body
   * and a nested array all read the same. An args list this cannot find comes back empty,
   * and the second test fails on it rather than letting it through unscanned.
   */
  function argsProperty(afterTask: string): string {
    const start = afterTask.indexOf("args:");
    if (start === -1) return "";
    let depth = 0;
    for (let i = start; i < afterTask.length; i++) {
      const char = afterTask[i]!;
      if ("([{".includes(char)) depth++;
      else if (")]}".includes(char)) {
        if (depth === 0) return "";
        depth--;
      } else if (char === "," && depth === 0) return afterTask.slice(start, i);
    }
    return "";
  }

  /** One entry per `new Task(` in the source. */
  function taskArgLists(source: string): string[] {
    return source.split("new Task(").slice(1).map(argsProperty);
  }

  it("no task args list names the client object", () => {
    const named = productionSources
      .filter(([, source]) => taskArgLists(source).some(args => /\bthis\.client\b/.test(args)))
      .map(([path]) => path);
    expect(named).toEqual([]);
  });

  it("every task in the tree is scanned", () => {
    const unread = productionSources
      .filter(([, source]) => taskArgLists(source).some(args => args.trim() === ""))
      .map(([path]) => path);
    expect(unread).toEqual([]);
  });
});

describe("an action control disables on any action, not the other one", () => {
  /**
   * Shoelace's button honours `disabled` alone: `loading` adds a spinner and a
   * `cursor: wait` and does not block a click. Accept and Reject each used to
   * disable only while the OTHER operation ran, so each stayed live through its own.
   * The predicates named here are the ones that produced that; `this._busy` (and any
   * expression naming neither) is fine.
   */
  const ACTION_VIEWS = [
    "../components/transactions/transactions-view.ts",
    "../components/transactions/modals/transaction-view.ts",
  ];

  it.each(ACTION_VIEWS)("%s never disables on one half of the state", path => {
    const source = sources[path];
    expect(source).toBeTruthy();
    const bindings = [...source!.matchAll(/\??\.?disabled=\$\{([^}]*)\}/g)].map(m => m[1]!.trim());
    expect(bindings.length).toBeGreaterThan(0);

    const halfHearted = bindings.filter(
      binding => /_processing|_deleting/.test(binding) && binding !== "this._busy"
    );
    expect(halfHearted).toEqual([]);
  });
});

describe("a control that spins for an action also disables on it", () => {
  /**
   * Same rule as above, caught the other way round. Both transfer modals bound
   * `?loading` to `isLoading` and `?disabled` to a list naming `isLoadingAgreement`,
   * a different property whose name merely contains the first, so the submit stayed
   * live for the whole four second call and a second click parked a second spend.
   * Matching whole identifiers is the point: substring matching is what hid it.
   *
   * A spot check on the files named here, not a rule for the tree. The identifier test is
   * a proxy for "the disable predicate is at least as wide as the loading one", and it
   * rejects correct code that answers with a single wider flag, which is exactly what
   * the describe above blesses as the fix for `_processing` / `_busy`. Turned on the whole
   * tree it fails most of the spinning buttons in it, so a file joins this list when its
   * buttons have been read.
   */
  const SPOT_CHECKED = [
    "../components/agent-key-backup-modal.ts",
    "../components/transactions/modals/transfer-in.ts",
    "../components/transactions/modals/transfer-out.ts",
  ];

  const propertyNames = (expression: string) =>
    (expression.match(/[A-Za-z_$][\w$]*/g) ?? []).filter(name => name !== "this");

  /**
   * The attributes of every `sl-button` open tag, each cut at the `>` that closes that
   * tag rather than at any `>` inside a bound expression. Per element, because these
   * files also disable their inputs and selects on `isLoading`: a check that pooled the
   * file's bindings would read those as covering the submit button.
   */
  const OPEN_TAG = /<sl-button[\s>]/g;

  const buttonTags = (source: string): string[] => {
    const tags: string[] = [];
    for (const match of source.matchAll(OPEN_TAG)) {
      const start = match.index!;
      let depth = 0;
      for (let i = start; i < source.length; i++) {
        const char = source[i];
        if (char === "{") depth++;
        else if (char === "}") depth--;
        else if (char === ">" && depth === 0) {
          tags.push(source.slice(start, i));
          break;
        }
      }
    }
    return tags;
  };

  const bound = (tag: string, attribute: string): string | null =>
    tag.match(new RegExp(`\\?${attribute}=\\$\\{([^}]*)\\}`))?.[1] ?? null;

  /**
   * The companion the two scanners above each carry. A button that leaves the scan early
   * leaves it without a verdict, and silently: it is simply not counted as a spinner.
   * An unbalanced brace drops a tag entirely, which the count catches. A `>` inside a
   * plain quoted attribute cuts one short, which lands mid-string and so leaves an odd
   * number of quotes behind.
   */
  it.each(SPOT_CHECKED)("%s has every one of its buttons read whole", path => {
    const source = sources[path]!;
    const tags = buttonTags(source);

    expect(tags).toHaveLength([...source.matchAll(OPEN_TAG)].length);
    expect(tags.filter(tag => (tag.match(/"/g) ?? []).length % 2 !== 0)).toEqual([]);
  });

  it.each(SPOT_CHECKED)("%s disables on whatever it spins for", path => {
    const source = sources[path];
    expect(source).toBeTruthy();
    const spinners = buttonTags(source!).filter(tag => bound(tag, "loading") !== null);
    expect(spinners.length).toBeGreaterThan(0);

    const unguarded = spinners.filter(tag => {
      const disabling = new Set(propertyNames(bound(tag, "disabled") ?? ""));
      return propertyNames(bound(tag, "loading")!).some(name => !disabling.has(name));
    });
    expect(unguarded).toEqual([]);
  });
});

describe("a copy key the source names is a key the table holds", () => {
  /**
   * `getCopy` answers an absent key with "---", which is both what the user sees and,
   * being truthy, what makes `getCopy(k) || "…"` unreachable.
   */

  /** Declares every key in the table without rendering any of them. */
  const ACCESSOR_MODULE = "../copy/copy.ts";

  function afterEachCall(source: string, accessor: string): string[] {
    return source.split(accessor).slice(1);
  }

  /** One entry per literal key named in a call to `accessor`, ternary arms included.
   * Keys built at runtime are not statically knowable and are not covered. */
  function namedKeys(source: string, accessor: string): string[] {
    return afterEachCall(source, accessor).flatMap(after =>
      [...argumentList(after).matchAll(/"([^"\n]+)"/g)].map(m => m[1]!)
    );
  }

  /** `fillCopy` reaches `getCopy` with the same key, so a key named through it is held
   * to the same rule as one named directly. */
  const KEY_ACCESSORS = ["getCopy(", "fillCopy("];

  it("every key named in the source is in the table", () => {
    const absent = productionSources.flatMap(([path, source]) =>
      KEY_ACCESSORS.flatMap(accessor => namedKeys(source, accessor))
        .filter(key => !(key in copy))
        .map(key => `${key} (${path})`)
    );

    expect(absent).toEqual([]);
  });

  /** The unit type resolver answers an absent key with the key itself, so a miss renders as
   * `monetary_unit` on the badge instead of as the placeholder above. Only the literal keys
   * are reachable here; the ones built from a unit type are held by the resolver's own suite. */
  it("every unit type key named in the source resolves to copy, not to its own name", () => {
    const absent = productionSources.flatMap(([path, source]) =>
      namedKeys(source, "getUnitTypeCopy(")
        .filter(key => getUnitTypeCopy(key, "en-US") === key)
        .map(key => `${key} (${path})`)
    );

    expect(absent).toEqual([]);
  });

  it("every getCopy call in the tree is scanned", () => {
    const unread = productionSources
      .filter(([, source]) =>
        KEY_ACCESSORS.some(accessor =>
          afterEachCall(source, accessor).some(after => argumentList(after) === "")
        )
      )
      .map(([path]) => path);

    expect(unread).toEqual([]);
  });

  it("nothing defaults an unreachable value after getCopy", () => {
    const defaulted = productionSources
      .filter(([, source]) =>
        KEY_ACCESSORS.some(accessor =>
          afterEachCall(source, accessor).some(after => {
            const args = argumentList(after);
            return /^\s*(\|\||\?\?)/.test(after.slice(args.length + 1));
          })
        )
      )
      .map(([path]) => path);

    expect(defaulted).toEqual([]);
  });

  /**
   * A quoted occurrence anywhere in a file's code counts, not only one inside a `getCopy(`
   * argument list, because a key reaches the accessor through a ternary arm, a `Record`
   * value, an argument to another function or a component property as often as it does
   * directly. So does the lower case of one, for the callers that lowercase a transaction
   * type or a flow label. Anything narrower would delete a key the app renders.
   */
  const KEY_SHAPED = /["']([A-Za-z0-9][A-Za-z0-9_. -]*)["']/g;
  /** The table declares every key it holds, so leaving it in makes the check vacuous. */
  const namingSources = productionSources.filter(([path]) => path !== ACCESSOR_MODULE);

  /** Prose names a key without rendering it: a JSDoc `code span`, a sentence quoting a
   * label. Losing a real key to a `//` inside a string would fail this loudly, naming it. */
  const withoutComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

  it("reads the source without the table itself", () => {
    expect(namingSources).toHaveLength(productionSources.length - 1);
  });

  it("every key the table holds is named by a production file", () => {
    const named = new Set(
      namingSources.flatMap(([, source]) =>
        [...withoutComments(source).matchAll(KEY_SHAPED)].flatMap(m => [m[1]!, m[1]!.toLowerCase()])
      )
    );

    // The `unit-type.` scope is built from a unit type name, so nothing names it. Its own
    // suite holds it against the four unit types.
    const unnamed = Object.keys(copy).filter(
      key => !key.startsWith("unit-type.") && !named.has(key)
    );

    expect(unnamed).toEqual([]);
  });

  /** Handed to `getCopy` by a variable, so no argument list names one and the check that a
   * named key exists cannot see it go. */
  const REACHED_BY_VARIABLE: Record<string, string> = {
    "status-reclaimed": "shared-status, by the Reclaim viewer's role",
    "status-cancelled": "shared-status, by the Reclaim viewer's role",
    "awaiting-collection": "transaction-view, by _terminalStatusKey",
    "no-recent": "history-table-v2, by the emptyMessageKey property's default",
    "grouped-parked": "shared-render, by the transaction's stage",
    "parked-spend": "shared-render, by the transaction's stage",
    measurement: "account-overview-cards, by the balance card's title argument",
    "migration-locked-swap-body": "migration-paused, by the paused agent",
    "migration-locked-bridge-body": "migration-paused, by the paused agent",
    "migration-locked-voucher-body": "migration-paused, by the paused agent",
    "internal-contacts-bridge-link": "select-contact, by the transaction mode",
    "internal-contacts-bridge-link-request": "select-contact, by the transaction mode",
    "json-schema": "code-template, by the editor's language argument",
    "input-signature": "code-template, by the editor's title argument",
    "code-to-execute": "code-template, by the editor's title argument",
    "definitions-and-roles": "code-template, by the editor's title argument",
  };

  it("every key reached only by a variable is still in the table", () => {
    const absent = Object.entries(REACHED_BY_VARIABLE)
      .filter(([key]) => !(key in copy))
      .map(([key, reached]) => `${key} (${reached})`);

    expect(absent).toEqual([]);
  });

  it("no key listed as reached by a variable is named by an argument list after all", () => {
    const literal = new Set(
      productionSources.flatMap(([, source]) =>
        KEY_ACCESSORS.flatMap(accessor => namedKeys(source, accessor))
      )
    );

    expect(Object.keys(REACHED_BY_VARIABLE).filter(key => literal.has(key))).toEqual([]);
  });

  /** A built key is invisible to every scan here, so each caller declares what it builds one
   * from. A file missing from this list means the two checks above stopped covering the
   * table, not that the file is wrong. */
  const BUILDS_A_KEY: Record<string, string> = {
    "../components/admin/edit-units.ts": "a unit's type",
    "../components/admin/lane-wizard/steps/unit-definitions.ts": "a unit's type",
    "../components/agent-dropdown.ts": "a unit's type",
    "../components/dev/code-template.ts": "the editor's title and language",
    "../components/dev/dev-view.ts": "a Build Panel breadcrumb segment, lowercased",
    "../components/dropdowns/select-contact.ts": "the transaction mode",
    "../components/modals/unit-config-modal.ts": "a unit's type",
    "../components/prototype/global-init-wizard.ts": "a unit's type",
    "../components/prototype/service-unit-card.ts": "a unit's type",
    "../components/runtime/joining-view.ts": "an auth method's name",
    "../components/transactions/account-overview-cards.ts": "the balance card being drawn",
    "../components/transactions/modals/agreement-actions.ts": "an agreement group's name",
    "../components/transactions/modals/transaction-view.ts": "the interaction's end state",
    "../components/transactions/shared/history-table-v2.ts": "a transaction type, lowercased",
    "../components/transactions/shared/migration-paused.ts": "the paused agent",
    "../components/transactions/shared/shared-render.ts": "the transaction's stage",
    "../components/transactions/shared/shared-status.ts": "the Reclaim viewer's role",
    "../components/transactions/shared/transaction-flow-tree.ts": "a flow label, lowercased",
    "../copy/unit-types.ts": "the unit-type scope, the one key built by interpolation",
    "../we.ts": "a Moss asset's type",
  };

  it("only the files named here build a copy key rather than naming one", () => {
    const builders = namingSources
      .filter(([, source]) =>
        [...KEY_ACCESSORS, "getUnitTypeCopy("].some(accessor =>
          afterEachCall(source, accessor).some(after => {
            const args = argumentList(after);
            return args !== "" && !/"[^"\n]+"/.test(args);
          })
        )
      )
      .map(([path]) => path)
      .sort();

    expect(builders).toEqual(Object.keys(BUILDS_A_KEY).sort());
  });
});

describe("a zome call the app makes is classified before it is trusted", () => {
  /**
   * `isReadOnlyZomeCall` decides which calls may be reissued over a fresh connection
   * after the connection drops under them. A write it mistook for a read would be
   * reissued and could commit twice, so every read it recognises is named here: a new
   * fn_name that happens to start `get_` or `check_` fails this until someone confirms
   * it writes nothing.
   */
  const READ_ONLY_CALLS = [
    "check_agent_exists",
    "check_validation_receipts",
    "get_actionable_transactions",
    "get_all_lane",
    "get_all_my_data_blobs",
    "get_all_my_smart_agreements",
    "get_all_notification_links",
    "get_all_smart_agreements",
    "get_code_template",
    "get_code_template_all_versions",
    "get_code_templates_by_folder",
    "get_code_templates_lib",
    "get_code_templates_lib_all",
    "get_completed_transactions",
    "get_current_global_definition",
    "get_global_units_details",
    "get_history",
    "get_incoming_raves",
    "get_lane_definitions_in_force",
    "get_latest_conversion_sheet",
    "get_latest_global_definition",
    "get_ledger",
    "get_migration_close_state",
    "get_my_code_templates",
    "get_my_current_applied_credit_limit",
    "get_requests_to_execute_agreements",
    "get_smart_agreement",
    "get_smart_agreement_all_versions",
    "get_smart_agreements_for_code_template",
    "get_sorted_requests_to_spend",
    "get_status",
    "get_transaction",
    "preview_migration_state",
    "search_smart_agreement",
    "verify_if_migrated",
    "whoami",
  ];

  /** Every `fn_name: "…"` the app asks a conductor for. */
  const calledFunctions = [
    ...new Set(
      productionSources.flatMap(([, source]) =>
        [...source.matchAll(/fn_name:\s*"([a-z_0-9]+)"/g)].map(m => m[1]!)
      )
    ),
  ].sort();

  it("finds the calls to classify", () => {
    expect(calledFunctions.length).toBeGreaterThan(30);
  });

  it("classifies exactly the calls named here as reads", () => {
    expect(calledFunctions.filter(isReadOnlyZomeCall)).toEqual(READ_ONLY_CALLS);
  });
});

describe("a copy control confirms only what the clipboard took", () => {
  /**
   * `CopyController` owns the flag, the timer and the reset for every copy control, so
   * a control cannot claim a copy the clipboard refused and cannot copy in silence.
   * `network-graph` paints its confirmation onto a cytoscape node rather than into a Lit
   * template, so a host update cannot drive it and it keeps its own equivalent timer.
   */
  const CONTROLLER = "../utils/copy-controller.ts";
  const DIRECT_CLIPBOARD_CALLERS = ["../components/network-graph.ts", CONTROLLER];

  it("nothing but the controller reaches the clipboard helper", () => {
    expect(offenders(/["']\.{1,2}(?:\/\.\.)*\/*(?:utils\/)?clipboard["']/).sort()).toEqual(
      DIRECT_CLIPBOARD_CALLERS
    );
  });

  /** Every file that builds a controller, less the controller, whose usage block names it. */
  const hosts = productionSources.filter(
    ([path, source]) => source.includes("new CopyController(") && path !== CONTROLLER
  );

  it("every host that copies also renders a confirmation", () => {
    const silent = hosts
      .filter(([, source]) => !/_copy\.copied\b|_copy\.copiedIs\(/.test(source))
      .map(([path]) => path);

    expect(silent).toEqual([]);
  });

  it("holds every copy control the app has", () => {
    expect(hosts).toHaveLength(14);
  });
});

describe("a toast outranks everything it reports on", () => {
  /**
   * A toast is how the app says an action did not happen, so an overlay covering one turns
   * that back into silence. Shoelace's own scale puts toast below the app's hand-rolled
   * overlays, which reach 10006, so the token is raised past them: this holds that line
   * against the next overlay someone adds.
   */
  const toastLayer = Number(
    /--sl-z-index-toast:\s*(\d+)/.exec(sources["../styles/global-vars.ts"] ?? "")?.[1]
  );

  it("reads the toast layer from the stylesheet", () => {
    expect(toastLayer).toBeGreaterThan(0);
  });

  it("no z-index in the app is at or above the toast layer", () => {
    const overlays = productionSources.flatMap(([path, source]) =>
      [...source.matchAll(/z-index:\s*(\d+)/g)]
        .map(match => Number(match[1]))
        .filter(value => value >= toastLayer)
        .map(value => `${path} (${value})`)
    );

    expect(overlays).toEqual([]);
  });

  it("no inline zIndex in the app is at or above the toast layer", () => {
    const overlays = productionSources.flatMap(([path, source]) =>
      [...source.matchAll(/zIndex:\s*"(\d+)"/g)]
        .map(match => Number(match[1]))
        .filter(value => value >= toastLayer)
        .map(value => `${path} (${value})`)
    );

    expect(overlays).toEqual([]);
  });
});

describe("a fallback exchange rate is asked for one guarded way", () => {
  /**
   * The request is made during a render and its answer drives the next render, so a caller holding
   * its own guard asks again as fast as the API answers. Four components each carried a copy, and
   * three of them requested api.frankfurter.dev continuously for as long as they were on screen.
   * `requestFallbackRate` is the guarded way in, and it lives beside the fetch it guards.
   */
  const RATE_SERVICE = "../services/fx-rates-service.ts";

  it("nothing outside the rate service fetches a rate itself", () => {
    expect(offenders(/\bfetchFxRate\s*\(/).filter(path => path !== RATE_SERVICE)).toEqual([]);
  });

  it("the rate service is in the scan, so the exemption is not the whole answer", () => {
    expect(offenders(/\bfetchFxRate\s*\(/)).toContain(RATE_SERVICE);
  });

  /**
   * Copying the one component that calls the guard directly, and adding a guard of its own beside
   * it, is the original defect written again. Every other caller goes through the sheet entry
   * point, so this names the two files entitled to the guard itself.
   */
  const GUARD_CALLERS = [RATE_SERVICE, "../constants/fiat-currencies.ts"];

  it("only the sheet entry point and the component holding its own sheet read call the guard", () => {
    const entitled = [...GUARD_CALLERS, "../components/ledger-status.ts"];
    expect(offenders(/\brequestFallbackRate\s*\(/).filter(p => !entitled.includes(p))).toEqual([]);
  });

  it("nothing outside the rate service names the FX host, guard or no guard", () => {
    expect(offenders(/frankfurter/).filter(path => path !== RATE_SERVICE)).toEqual([]);
  });
});

describe("a zome call the app dispatches for itself", () => {
  /**
   * `enqueueZomeCall` runs one call at a time, and that is the only thing keeping two writes
   * to this agent's source chain from overlapping: every DNA commit is
   * ChainTopOrdering::Strict, so the conductor refuses the loser with HeadMoved and nothing
   * retries it. `create_proposal` and `create_commitment` each dispatched their own call for
   * months with every test green, which is why the rule is read off the tree rather than
   * asserted at the call sites someone wrote a scenario for.
   */

  /** A `.callZome(` on anything but the class that owns one. The receiver's name is not read,
   * so renaming it changes nothing; a destructured or bracket-indexed `callZome` is past what
   * this can see. */
  const SEAM = /(?<!\bthis)\.\s*callZome\s*[(<]/;

  const FN_NAME = /fn_name:\s*"([a-z_0-9]+)"/;

  /** The queue's own dispatcher forwards whatever was queued, so its call names nothing. */
  const THE_DISPATCHER = "../services/client/connection-service.ts";

  /** Every other file that dispatches for itself, and the calls it may make that way. */
  const DIRECT: Record<string, string[]> = {
    // Neither whoami nor sign commits.
    "../components/prototype/holo-hosting-host-view.ts": ["sign", "whoami"],
    // The closing ceremony's notary requests, which are remote-bound and concurrent by
    // design: queueing them would park the ceremony behind one slow notary. The close
    // itself commits, and goes through the queue.
    "../services/migration-close-service.ts": ["request_close_check"],
  };

  /** The arguments of every call one file dispatches for itself. */
  function seamArguments(source: string): string[] {
    return [...source.matchAll(new RegExp(SEAM.source, "g"))].map(seam => {
      const open = source.indexOf("(", seam.index);
      return open === -1 ? "" : argumentList(source.slice(open + 1));
    });
  }

  it("happens only in the files named here", () => {
    expect(offenders(SEAM).sort()).toEqual([...Object.keys(DIRECT), THE_DISPATCHER].sort());
  });

  /** Naming the call inline is what makes the pin below readable: params built into a
   *  variable first would add a call to a listed file without changing what it asks for. */
  it("names the call it is making, everywhere but the dispatcher", () => {
    const unnamed = productionSources
      .filter(([path]) => path !== THE_DISPATCHER)
      .filter(([, source]) => seamArguments(source).some(args => !FN_NAME.test(args)))
      .map(([path]) => path);

    expect(unnamed).toEqual([]);
  });

  it("asks only for the calls named against its file", () => {
    const asked = Object.fromEntries(
      Object.keys(DIRECT).map(path => [
        path,
        [
          ...new Set(
            seamArguments(sources[path]!).flatMap(args =>
              [...args.matchAll(new RegExp(FN_NAME.source, "g"))].map(match => match[1]!)
            )
          ),
        ].sort(),
      ])
    );

    expect(asked).toEqual(DIRECT);
  });
});

describe("a signal subscription outlives the client it was taken on", () => {
  /**
   * A client does not survive a reconnect and a signal handler must: `UnytStore`
   * captures its client once at construction, so `client.on("signal", …)` goes on
   * listening to a transport the app has already replaced, and keeps appearing to
   * work only while that transport is still leaking signals. `signalBus` is the one
   * subscription the connection service re-points, so every handler in the tree is
   * registered there.
   */
  const THE_BUS = "../services/client/signal-bus.ts";

  it("only the bus subscribes on a client", () => {
    const subscribers = productionSources
      .filter(([path]) => path !== THE_BUS)
      .filter(([, source]) => /\.on\(\s*(["'])signal\1/.test(source))
      .map(([path]) => path);

    expect(subscribers).toEqual([]);
  });

  it("the bus is in the tree being read", () => {
    expect(sources[THE_BUS]).toBeTruthy();
  });
});

describe("a page the app opens gets no handle on the app", () => {
  /** A page opened without `noopener` can reach the app's own window through `window.opener`. */
  const NEW_WINDOW_LINK = /target=["']_blank["']/;
  const WINDOW_OPEN = /\bwindow\.open\(/;

  it("every link that opens a new window says rel=noopener", () => {
    const bare = productionSources.flatMap(([path, source]) =>
      [...source.matchAll(new RegExp(NEW_WINDOW_LINK.source, "g"))]
        .map(m => source.slice(source.lastIndexOf("<", m.index), source.indexOf(">", m.index) + 1))
        .filter(tag => !/\brel=["'][^"']*\bnoopener\b/.test(tag))
        .map(tag => `${path}: ${tag}`)
    );

    expect(bare).toEqual([]);
  });

  it("every window.open says noopener", () => {
    const bare = productionSources.flatMap(([path, source]) =>
      source
        .split(WINDOW_OPEN)
        .slice(1)
        .map(argumentList)
        .filter(args => !/\bnoopener\b/.test(args))
        .map(args => `${path}: window.open(${args})`)
    );

    expect(bare).toEqual([]);
  });

  it("finds the sites it checks", () => {
    expect(offenders(NEW_WINDOW_LINK).length).toBeGreaterThan(0);
    expect(offenders(WINDOW_OPEN).length).toBeGreaterThan(0);
  });
});

describe("the rideshare map loads only in the rideshare release", () => {
  /** A static import from outside the rideshare folder makes every build load Leaflet and the map. */
  const STATIC_IMPORT = /^\s*import(?!\s*\()[^;]*?["'][^"']*\/rideshare\/[^"']*["']/m;

  it("nothing outside the rideshare folder imports it statically", () => {
    expect(
      offenders(STATIC_IMPORT).filter(path => !path.startsWith("../components/rideshare/"))
    ).toEqual([]);
  });
});

it("a style keeps clear of the system bars through the app's values, since Android's env() leaves out the navigation bar", () => {
  expect(offenders(/env\(\s*safe-area-inset/)).toEqual([]);
});

describe("nothing the app ships is fetched from unpkg", () => {
  const shipped = {
    ...Object.fromEntries(productionSources),
    ...((import.meta as any).glob(["../**/*.css", "../../*.html"], {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>),
  };

  it("reads the styles and pages as well as the code", () => {
    expect(Object.keys(shipped)).toEqual(
      expect.arrayContaining(["../../index.html", "../components/rideshare/leaflet.css"])
    );
  });

  it("no source names unpkg.com", () => {
    const named = Object.entries(shipped)
      .filter(([path, source]) => !path.includes("__test") && /unpkg\.com/.test(source))
      .map(([path]) => path);

    expect(named).toEqual([]);
  });
});

describe("the swap counterparty comes only from the network's settings", () => {
  /**
   * A config host is unsigned, so whoever controls it or its DNS picks every swap's
   * counterparty. The progenitor names the HOT Reserve in the global definition instead.
   */
  it("nothing reads a config host", () => {
    expect(
      offenders(/config\.unyt\.dev|centralized-config|CENTRALIZED_CONFIG|swap_counterparty_key/)
    ).toEqual([]);
  });
});
