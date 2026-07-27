// esbuild.js — bundles the extension to out/extension.js
const esbuild = require("esbuild");

const watch = process.argv.includes("--watch");

const ctx = esbuild.context({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "out/extension.js",
  platform: "node",
  target: "node18",
  format: "cjs",
  // vscode is provided by the host at runtime — never bundle it
  external: ["vscode"],
  sourcemap: true,
  minify: process.argv.includes("--minify"),
});

ctx
  .then(async (c) => {
    if (watch) {
      await c.watch();
      console.log("[esbuild] Watching for changes…");
    } else {
      await c.rebuild();
      await c.dispose();
      console.log("[esbuild] Build complete → out/extension.js");
    }
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
