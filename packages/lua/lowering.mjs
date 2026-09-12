// @ts-check
/**
 * How luaut runs the methods this package gives arrays and strings.
 *
 * The types are in index.d.luaut (`ArrayMethods<T>`, `StringMethods`); this is
 * the other half. The compiler knows how to ask and nothing else: for every
 * `receiver:method(...)` it calls `methodCall`, and what comes back says what
 * to call instead. `undefined` leaves an ordinary Luau method call, which is
 * what a string's own `upper` wants — the value already answers to it.
 *
 * Plain JavaScript, shipped as it is written: a type library is data and a
 * little glue, and should not need a build. The `@ts-check` above and the
 * JSDoc below still check it against `LoweringPlugin`, the contract
 * luaut-parser declares, in any editor.
 *
 * `use("array")` hands back the local name the output gave `runtime.array`,
 * emitting that table the first time a call needs it. Nothing is attached to
 * a table or to the string metatable, so these work on any array, including
 * one a Luau library returned.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {import("luaut-parser").LoweringPlugin} LoweringPlugin */
/** @typedef {import("luaut-parser").Type} Type */

const here = dirname(fileURLToPath(import.meta.url))

/** @type {(name: string) => string} */
const read = name => readFileSync(join(here, "runtime", name), "utf8")

/** The methods each table implements, taken from the Luau itself so the two
 *  can never drift apart.
 *  @type {(source: string) => Set<string>} */
const implemented = source => new Set([...source.matchAll(/function __NAME__\.(\w+)/g)].map(m => m[1]))

const array = read("array.luau")
const string = read("string.luau")
const arrayMethods = implemented(array)
const stringMethods = implemented(string)

/** Is this a value with elements — `T[]`, or a tuple? A union of those counts
 *  too, and a `nil` member is ignored: a call on a value that may be nil is
 *  the analyzer's to complain about, not this.
 *  @type {(type: Type | undefined, seen?: Set<Type>) => boolean} */
function isArray(type, seen = new Set()) {
    if (!type || seen.has(type)) return false
    seen.add(type)
    switch (type.kind) {
        case "array":
        case "tuple":
            return true
        case "union":
            return type.types.filter(m => !(m.kind === "primitive" && m.name === "nil")).every(m => isArray(m, seen))
        case "typeParam":
            return isArray(type.constraint, seen)
        default:
            return false
    }
}

/** @type {(type: Type | undefined, seen?: Set<Type>) => boolean} */
function isString(type, seen = new Set()) {
    if (!type || seen.has(type)) return false
    seen.add(type)
    switch (type.kind) {
        case "primitive":
            return type.name === "string"
        case "literal":
            return type.base === "string"
        case "templateLiteral":
            return true
        case "union":
            return type.types.filter(m => !(m.kind === "primitive" && m.name === "nil")).every(m => isString(m, seen))
        case "typeParam":
            return isString(type.constraint, seen)
        default:
            return false
    }
}

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { array, string },

    methodCall({ method, receiver, use }) {
        if (isArray(receiver) && arrayMethods.has(method)) return { callee: `${use("array")}.${method}` }
        if (isString(receiver) && stringMethods.has(method)) return { callee: `${use("string")}.${method}` }
        return undefined
    },
}

export default plugin
