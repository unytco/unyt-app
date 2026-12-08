import { defineConfig } from "vite";
import pkg from "./package.json";
import path from "path";
import fs from "fs";
import { createRequire } from "module";
import { BUILD_VALUE_NAMES, bakedValuesIn } from "./src/build-values.ts";

/**
 * `libsodium-wrappers` ships ESM that does `import ... from "./libsodium.mjs"` next to
 * `libsodium-wrappers.mjs`, but the actual file lives in the separate `libsodium` package.
 * Rollup (production build) and esbuild (Vite dev prebundle / optimizeDeps) both fail to
 * resolve that relative path. Resolve to the real `libsodium` ESM entry next to the
 * importing package tree, handling nested node_modules layouts.
 */
function resolveLibsodiumEsmForImporter(importer) {
  try {
    const req = createRequire(importer);
    // `libsodium` does not export package.json; resolve main then swap to ESM build.
    const resolved = req.resolve("libsodium", {
      paths: [path.dirname(importer)],
    });
    const pkgRoot = path.resolve(path.dirname(resolved), "..", "..");
    const esm = path.join(pkgRoot, "dist", "modules-esm", "libsodium.mjs");
    return fs.existsSync(esm) ? esm : null;
  } catch {
    return null;
  }
}

function libsodiumWrappersPeerFix() {
  return {
    name: "libsodium-wrappers-peer-fix",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer) return null;
      const normImporter = importer.replace(/\\/g, "/");
      if (!normImporter.includes("libsodium-wrappers")) return null;
      const base = path.basename(source.replace(/\\/g, "/"));
      if (base !== "libsodium.mjs") return null;
      return resolveLibsodiumEsmForImporter(importer);
    },
  };
}

// Same fix applied inside esbuild (Vite dev optimizeDeps / prebundle).
const libsodiumEsbuildPlugin = {
  name: "libsodium-wrappers-peer-fix-esbuild",
  setup(build) {
    build.onResolve({ filter: /(^|\/)libsodium\.mjs$/ }, args => {
      if (!args.importer) return null;
      const normImporter = args.importer.replace(/\\/g, "/");
      if (!normImporter.includes("libsodium-wrappers")) return null;
      const resolved = resolveLibsodiumEsmForImporter(args.importer);
      return resolved ? { path: resolved } : null;
    });
  },
};

const tauriConfigPath = path.resolve(__dirname, "../../src-tauri/tauri.conf.json");

const HEADER_ONLY_DIRECTIVES = ["frame-ancestors", "report-uri", "sandbox"];
// Moss's applet client dials 127.0.0.1; @holochain/client under the Launcher dials localhost.
const CONDUCTOR_SOCKETS = "ws://localhost:* ws://127.0.0.1:*";

/**
 * Moss and the Launcher inline their bootstrap script straight after `<head>`, ahead of this tag,
 * where a meta policy does not reach. A Tauri build goes without: Tauri sends the policy as a
 * header and adds each page's script hashes and nonces to it, which a second policy in the page
 * would not carry.
 */
function webhappContentSecurityPolicy() {
  return {
    name: "webhapp-content-security-policy",
    apply: (_config, { command }) => command === "build" && !process.env.TAURI_ENV_PLATFORM,
    transformIndexHtml() {
      const csp = JSON.parse(fs.readFileSync(tauriConfigPath, "utf-8")).app?.security?.csp;
      const directives = Object.entries(csp ?? {});
      if (
        typeof csp !== "object" ||
        Array.isArray(csp) ||
        directives.length === 0 ||
        directives.some(([, sources]) => typeof sources !== "string")
      ) {
        throw new Error(
          `${tauriConfigPath}: app.security.csp must map each directive to its sources`
        );
      }
      const policy = directives
        .filter(([directive]) => !HEADER_ONLY_DIRECTIVES.includes(directive))
        .map(([directive, sources]) =>
          directive === "connect-src"
            ? `${directive} ${sources} ${CONDUCTOR_SOCKETS}`
            : `${directive} ${sources}`
        )
        .join("; ");
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: policy },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** `patch` merged over `target` by RFC 7396, as Tauri merges each `--config`. */
function mergePatch(target, patch) {
  if (!isObject(patch)) return patch;
  const merged = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = mergePatch(merged[key], value);
  }
  return merged;
}

/** tauri.conf.json with `overlay` merged over it: the `--config` files `tauri build` was given,
 * which it hands every command it runs as `TAURI_CONFIG`. */
export function tauriConfigWith(overlay) {
  const config = JSON.parse(fs.readFileSync(tauriConfigPath, "utf-8"));
  return overlay ? mergePatch(config, JSON.parse(overlay)) : config;
}

export function deepLinkSchemesIn(config) {
  const schemes = config.plugins?.["deep-link"]?.desktop?.schemes;
  if (
    !Array.isArray(schemes) ||
    schemes.length === 0 ||
    !schemes.every(s => typeof s === "string" && s)
  ) {
    throw new Error(
      "tauri.conf.json, with any --config merged over it: plugins.deep-link.desktop.schemes " +
        "must list the app's URI schemes"
    );
  }
  return schemes;
}

/** `UNYT_RELEASE_REPO`, the GitHub `owner/name` this build updates from, or null when the build
 * names none. */
export function releaseRepoIn(value) {
  if (!value) return null;
  if (!/^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`UNYT_RELEASE_REPO is ${JSON.stringify(value)}, not a GitHub owner/name`);
  }
  return value;
}

/** The constants the bundle bakes from the build's environment and Tauri config. */
export function defines(env) {
  const tauriConfig = tauriConfigWith(env.TAURI_CONFIG);
  return {
    __APP_VERSION__: JSON.stringify(env.APP_VERSION || tauriConfig.version || pkg.version),
    __DEEP_LINK_SCHEMES__: JSON.stringify(deepLinkSchemesIn(tauriConfig)),
    __RELEASE_REPO__: JSON.stringify(releaseRepoIn(env.UNYT_RELEASE_REPO)),
    // A webhapp build has no Tauri config of its own, so its screens keep their own name.
    ...(env.TAURI_ENV_PLATFORM && {
      "import.meta.env.VITE_APP_NAME": JSON.stringify(tauriConfig.productName),
    }),
    ...Object.fromEntries(
      Object.entries(bakedValuesIn(env)).map(([name, value]) => [
        `import.meta.env.${name}`,
        JSON.stringify(value),
      ])
    ),
  };
}

/** The defines carry the environment's values, so a `.env` file would be read by nothing. */
export function buildValues(env = process.env) {
  return {
    name: "build-values",
    configResolved(config) {
      for (const name of BUILD_VALUE_NAMES) {
        const fromFile = config.env[name];
        if (fromFile !== undefined && fromFile !== env[name]) {
          throw new Error(`${name} is read from the environment, not a .env file`);
        }
      }
      if (config.command === "build") {
        const { VITE_ETH_NETWORK, VITE_HOT_LOCK_VAULT, VITE_HOT_BRIDGE_URL } = bakedValuesIn(env);
        config.logger.info(
          `HOT bridge: ${VITE_ETH_NETWORK}, vault ${VITE_HOT_LOCK_VAULT}, ${VITE_HOT_BRIDGE_URL}`
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [libsodiumWrappersPeerFix(), webhappContentSecurityPolicy(), buildValues()],
  optimizeDeps: {
    esbuildOptions: {
      // `libsodium` uses top-level `await import(...)`; default target ("es2020") rejects it.
      target: "esnext",
      plugins: [libsodiumEsbuildPlugin],
    },
  },
  publicDir: "public",
  base: "/",
  /**
   * One physical copy of @codemirror/* AND the lezer modules they share —
   * avoids "Unrecognized extension value" / multiple @codemirror/state, and avoids
   * dual `@lezer/highlight` (which makes `tags.keyword` non-identity-equal between
   * parser-produced highlights and our HighlightStyle, dropping all syntax colors).
   */
  resolve: {
    dedupe: [
      "codemirror",
      "@codemirror/state",
      "@codemirror/view",
      "@codemirror/language",
      "@codemirror/autocomplete",
      "@codemirror/commands",
      "@codemirror/lint",
      "@codemirror/search",
      "@codemirror/theme-one-dark",
      "@lezer/highlight",
      "@lezer/common",
      "@lezer/lr",
    ],
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        splashscreen: path.resolve(__dirname, "splashscreen.html"),
      },
    },
  },
  server: {
    watch: {
      ignored: [
        "**/node_modules/**",
        "**/src-tauri/**",
        "**/target/**",
        "**/workdir/**",
        "**/smart_agreement_library/**",
      ],
    },
    fs: {
      allow: [path.resolve(__dirname, "../../smart_agreement_library"), path.resolve(__dirname)],
    },
    // Tauri dev expects port 1420 (matches tauri.conf.json devUrl).
    // hc-spin sets UI_PORT to a dynamic port; when unset we default to 1420.
    port: parseInt(process.env.UI_PORT, 10) || 1420,
    strictPort: true,
    host: "0.0.0.0",
    hmr: process.env.TAURI_DEV_HOST
      ? {
          protocol: "ws",
          host: process.env.TAURI_DEV_HOST,
          port: 1430,
        }
      : undefined,
  },
  define: defines(process.env),
  test: {
    environment: "happy-dom",
    // happy-dom has no Web Animations API, which Shoelace's toast needs.
    setupFiles: ["src/__test-utils__/happy-dom-shims.ts", "src/__test-utils__/build-values.ts"],
    globals: false,
    include: ["src/**/__tests__/**/*.test.ts"],
    // Force @tnesh-stack through Vite's transform pipeline so our
    // libsodiumWrappersPeerFix plugin resolves `./libsodium.mjs`. By default
    // Vitest uses Node's ESM resolver for deps, which has no plugin pipeline.
    server: {
      deps: {
        inline: [/@tnesh-stack\//],
      },
    },
  },
});
