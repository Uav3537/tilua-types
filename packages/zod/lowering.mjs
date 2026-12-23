// @ts-check
/**
 * What tilua lowers for `z`: Lua has no such table, so `z.string()` is a call
 * of runtime/schema.luau's `string`, and `z` read as a value is that runtime
 * table. A schema's own methods (`s:min(3)`) are the runtime's too, reached
 * through the schema's metatable, and need nothing here.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const here = dirname(fileURLToPath(import.meta.url))
const schema = readFileSync(join(here, "runtime", "schema.luau"), "utf8")

/** `z.string` is the runtime's `["string"]`: indexed by a string, so a name
 *  Luau keeps for itself would read as well.
 *  @type {(runtime: string, name: string) => string} */
const member = (runtime, name) => `${runtime}[${JSON.stringify(name.slice(2))}]`

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { schema },

    importCall({ name, use }) {
        return name.startsWith("z.") ? { callee: member(use("schema"), name) } : undefined
    },

    importValue({ name, use }) {
        if (name === "z") return use("schema")
        return name.startsWith("z.") ? member(use("schema"), name) : undefined
    },
}

export default plugin
