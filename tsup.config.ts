import { defineConfig } from "tsup"

// A package's lowering is written in TypeScript, against the `LoweringPlugin`
// luaut-parser declares, and shipped as the `.mjs` its package.json names.
// The `.luau` runtimes it reads are data, and are published as they are.
export default defineConfig({
    entry: { "packages/lua/lowering": "packages/lua/lowering.ts" },
    outDir: ".",
    format: ["esm"],
    outExtension: () => ({ js: ".mjs" }),
    dts: false,
    clean: false,
    sourcemap: false,
    target: "node18",
    platform: "node",
    bundle: false,
})
