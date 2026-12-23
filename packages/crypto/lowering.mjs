// @ts-check
/**
 * What tilua lowers for `crypto`: Lua has no such table, so
 * `crypto.aesGcm.encrypt(...)` is a call of runtime/crypto.luau's
 * `["aesGcm"]["encrypt"]`, and `crypto` read as a value is that runtime table.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const here = dirname(fileURLToPath(import.meta.url))
const crypto = readFileSync(join(here, "runtime", "crypto.luau"), "utf8")

/** `crypto.hex.encode` is the runtime's `["hex"]["encode"]`: each part indexed
 *  by a string.
 *  @type {(runtime: string, name: string) => string} */
const member = (runtime, name) => runtime + name.split(".").slice(1).map(part => `[${JSON.stringify(part)}]`).join("")

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { crypto },

    importCall({ name, use }) {
        return name.startsWith("crypto.") ? { callee: member(use("crypto"), name) } : undefined
    },

    importValue({ name, use }) {
        if (name === "crypto") return use("crypto")
        return name.startsWith("crypto.") ? member(use("crypto"), name) : undefined
    },
}

export default plugin
