// @ts-check
/**
 * What Luau writes beyond Lua 5.1. The compiler knows only Lua, and writes
 * what Lua 5.1 to 5.4, LuaJIT and Luau all run; this tells it the Lua here is
 * Luau, so the output is written as Luau would be — shorter, and what Luau
 * compiles to faster code:
 *
 *     a += 1                 rather than  a = a + (1)
 *     continue               rather than  a `repeat ... until true` around the body
 *     if c then a else b     rather than  a function called on the spot
 *     for _, v in t          rather than  ipairs(t), or a function doing what Luau does
 *     require("./chunk")     rather than  loadfile, which Luau has none of
 *
 * Luau has types, too: with `typedExports` (on unless the config turns it
 * off), what the bundle's entry exports is cast to its type, so a script that
 * `require`s the bundle knows what it got (see exports.mjs).
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { typedExports } from "./exports.mjs"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const luau = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "runtime", "luau.luau"), "utf8")

/** Luau's globals answering several values, which the runtime makes one. */
const GATHERED = new Set(["string.unpack", "coroutine.close", "utf8.codepoint", "utf8.codes", "utf8.graphemes"])

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { luau },
    globalCall({ name, use }) {
        return GATHERED.has(name) ? { callee: `${use("luau")}.${name.replace(".", "_")}` } : undefined
    },
    globalValue({ name, use }) {
        return GATHERED.has(name) ? `${use("luau")}.${name.replace(".", "_")}` : undefined
    },
    syntax: [
        "compoundAssignment",
        "continue",
        "ifExpression",
        "floorDivision",
        "iteration",
        "attributes",
        "numberLiterals",
        "requireByPath",
    ],
    entryExports({ value, exports, options }) {
        if (options.typedExports === false) return undefined
        const typed = typedExports(exports)
        // Through `any`, so the cast is never an error in the bundle itself.
        return { statements: typed.declarations, value: `(${value} :: any) :: ${typed.type}` }
    },
}

export default plugin
