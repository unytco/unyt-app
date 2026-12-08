import { build } from "esbuild";
import { readFileSync } from "fs";
import cssImport from "@chialab/esbuild-plugin-css-import";

const pkg = JSON.parse(readFileSync("./package.json", "utf8"));

const config = {
  plugins: [cssImport()],
  entryPoints: ["src/index.ts"],
  bundle: true,
  outdir: "dist",
  minify: process.env.NODE_ENV === "production",
  sourcemap: process.env.NODE_ENV !== "production",
  format: "esm",
  target: ["es2020"],
  platform: "browser",
  conditions: ["browser", "default"],
  loader: {
    ".svg": "text",
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV || "development"),
  },
  // Skip holochain client core browser detection in esbuild
  external: ["@msgpack/msgpack"],
};

build(config).catch(err => {
  process.stderr.write(err.stderr);
  process.exit(1);
});
