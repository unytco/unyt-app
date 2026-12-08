import { AppClient } from "@holochain/client";
import { html } from "lit";
import type { Context } from "page";
import page from "page";
import "./components/prototype/prototype-view";
import { UiMode } from "./services/ui-mode";
import { devFeaturesEnabled } from "./services/dev-features";

export type RouteAccess = "public" | "admin" | "dev";

export interface RouteToEventDetail {
  routeKey: string;
  access: RouteAccess;
  context: Context;
  extraRouteParams?: Record<string, any>;
}

interface RouteParams {
  currentRoute: string;
  routeParams: Record<string, any>;
  uiMode: UiMode;
  client?: AppClient | null;
  activeTab?: string;
}

/**
 * Sets up the routes for the app.
 */
export const setupRoutes = () => {
  // Guard to ensure handlers are only registered ONCE globally
  if ((window as any)._unytRouterStarted) {
    return;
  }
  (window as any)._unytRouterStarted = true;

  const dispatchRoute = (
    routeKey: string,
    access: RouteAccess,
    context: Context,
    extraRouteParams?: Record<string, any>
  ) => {
    window.dispatchEvent(
      new CustomEvent<RouteToEventDetail>("unyt-route-to", {
        detail: {
          routeKey,
          access,
          context,
          ...(extraRouteParams !== undefined ? { extraRouteParams } : {}),
        },
      })
    );
  };

  // Public routes
  page("/", (ctx: Context) => {
    // Default route. A window bound to a network (the injected env carries a
    // non-empty INSTALLED_APP_ID) must land on the app view, not the dashboard:
    // dispatching "apps" here would route to _goToHome -> open_dashboard and
    // bounce the freshly-bound network window straight back to the dashboard.
    // The unbound dashboard window has an empty INSTALLED_APP_ID and shows the
    // picker. Leaving a network is the explicit "/apps" route (the home tab).
    if (typeof window !== "undefined" && (window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID) {
      console.debug("🚀 Route: Home (/) — bound network window, routing to app view");
      dispatchRoute("transactions", "public", ctx);
    } else {
      console.debug("🚀 Route: Home (/)");
      dispatchRoute("apps", "public", ctx);
    }
  });

  page("/apps", (ctx: Context) => {
    console.debug("🚀 Route: Apps (dashboard)");
    dispatchRoute("apps", "public", ctx);
  });

  page("/transactions", (ctx: Context) => {
    console.debug("🚀 Route: Transactions");
    dispatchRoute("transactions", "public", ctx);
  });

  page("/history", (ctx: Context) => {
    console.debug("🚀 Route: History");
    dispatchRoute("history", "public", ctx);
  });

  // Settings route
  page("/settings", (ctx: Context) => {
    console.debug("🚀 Route: Settings");
    dispatchRoute("settings", "public", ctx);
  });

  // Admin routes
  page("/admin", (ctx: Context) => {
    console.debug("🚀 Route: Admin");
    dispatchRoute("admin", "public", ctx);
  });

  page("/admin/new-lane", (ctx: Context) => {
    console.debug("🚀 Route: New Lane");
    dispatchRoute("new-lane", "admin", ctx);
  });

  page("/admin/:tab", (ctx: Context) => {
    console.debug("🚀 Route: Admin tab:", ctx.params.tab);
    dispatchRoute("admin", "admin", ctx);
  });

  // Prototype routes
  page("/prototype", (ctx: Context) => {
    console.debug("🚀 Route: Prototype");
    if (!devFeaturesEnabled()) {
      sendTo("/", "Prototype access required");
      return;
    }
    dispatchRoute("prototype", "public", ctx);
  });

  // Dev routes
  page("/dev", (ctx: Context) => {
    console.debug("🚀 Route: Dev");
    dispatchRoute("dev", "dev", ctx);
  });

  page("/dev/:folder/agreements/:id", (ctx: Context) => {
    console.debug("🚀 Route: Dev agreements detail:", ctx.params.id);
    dispatchRoute("dev", "dev", ctx, {
      folder: ctx.params.folder,
      activeTab: "agreements",
      agreementId: ctx.params.id,
    });
  });

  page("/dev/:folder/templates/:id", (ctx: Context) => {
    console.debug("🚀 Route: Dev templates detail:", ctx.params.id);
    dispatchRoute("dev", "dev", ctx, {
      folder: ctx.params.folder,
      activeTab: "templates",
      templateId: ctx.params.id,
    });
  });

  page("/dev/:folder", (ctx: Context) => {
    console.debug("🚀 Route: Dev drafts detail:", ctx.params.id);
    dispatchRoute("dev", "dev", ctx, {
      folder: ctx.params.folder,
    });
  });

  page("/dev/:tab", (ctx: Context) => {
    console.debug("🚀 Route: Dev tab:", ctx.params.tab);
    dispatchRoute("dev", "dev", ctx);
  });

  // 404 route
  page("*", (ctx: Context) => {
    console.warn("❌ Route not found:", ctx.path);

    // Workaround for page.js hashbang+popstate bug: when the browser fires
    // popstate on a hashbang URL like `http://host/?#!/dev/...`, page.js
    // builds the path as `loc.pathname + loc.search + loc.hash` which yields
    // `/` + `""` + `#!/dev/...` = `/#!/dev/...`. The Context constructor
    // then strips only `#!` (not the leading `/`), leaving `//dev/...` —
    // a double-slash path that matches no registered route. Detect the
    // leading `//` and redirect to the single-slash version so the user
    // ends up on the intended detail page instead of the 404 view.
    if (ctx.path.startsWith("//")) {
      const fixed = ctx.path.replace(/^\/+/, "/");
      page.redirect(fixed);
      return;
    }

    dispatchRoute("not-found", "public", ctx);
  });

  console.info("🛠️ Router initialized");
  page.start({ hashbang: true });
};

/**
 * Redirects to a new path with an optional toast message
 */
export const sendTo = (path: string, toastMessage?: string) => {
  if (toastMessage) {
    console.log("Toast message:", toastMessage);
  }
  page.redirect(path);
  return true;
};

/**
 * Renders the appropriate view based on the current route
 */
export const appRender = (params: RouteParams) => {
  const { currentRoute, routeParams, uiMode, client } = params;

  switch (currentRoute) {
    case "transactions":
      return html`<transactions-view .uiMode=${uiMode}></transactions-view>`;
    case "history":
      return html`<history-view></history-view>`;
    case "settings":
      return html`<settings-view .uiMode=${uiMode}></settings-view>`;
    case "admin":
      return html`<admin-view .client=${client} .uiMode=${uiMode}></admin-view>`;
    case "prototype":
      return html`<prototype-view .client=${client} .uiMode=${uiMode}></prototype-view>`;
    case "new-lane":
      return html`
        <lane-wizard
          .client=${client}
          @cancel=${() => page("/admin")}
          @completed=${() => page("/admin")}
        ></lane-wizard>
      `;
    case "dev":
      return html`<dev-view
        .client=${client}
        .uiMode=${uiMode}
        .routeParams=${routeParams}
      ></dev-view>`;
    default:
      return html`<div>404 Not Found</div>`;
  }
};
