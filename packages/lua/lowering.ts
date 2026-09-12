/**
 * How luaut runs the methods this package gives arrays and strings.
 *
 * The types are in index.d.luaut (`ArrayMethods<T>`, `StringMethods`); this is
 * the other half. The compiler knows how to ask and nothing else: for every
 * `receiver:method(...)` it calls `methodCall`, and what comes back says what
 * to call instead. `undefined` leaves an ordinary Luau method call, which is
 * what a string's own `upper` wants — the value already answers to it.
 *
 * Written in TypeScript against `LoweringPlugin`, which luaut-parser declares
 * — the contract, without a dependency on the compiler that calls it.
 *
 * `use("array")` hands back the local name the output gave `runtime.array`,
 * emitting that table the first time a call needs it. Nothing is attached to
 * a table or to the string metatable, so these work on any array, including
 * one a Luau library returned.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { LoweringPlugin, Type } from "luaut-parser"

const here = dirname(fileURLToPath(import.meta.url))
const read = (name: string): string => readFileSync(join(here, "runtime", name), "utf8")

/** The methods each table implements, taken from the Luau itself so the two
 *  can never drift apart. */
const implemented = (source: string): Set<string> =>
    new Set([...source.matchAll(/function __NAME__\.(\w+)/g)].map(m => m[1]))

const array = read("array.luau")
const string = read("string.luau")
const arrayMethods = implemented(array)
const stringMethods = implemented(string)

/** Is this a value with elements — `T[]`, or a tuple? A union of those counts
 *  too, and a `nil` member is ignored: a call on a value that may be nil is
 *  the analyzer's to complain about, not this. */
function isArray(type: Type | undefined, seen = new Set<Type>()): boolean {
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

function isString(type: Type | undefined, seen = new Set<Type>()): boolean {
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

const plugin: LoweringPlugin = {
    runtime: { array, string },

    methodCall({ method, receiver, use }) {
        if (isArray(receiver) && arrayMethods.has(method)) return { callee: `${use("array")}.${method}` }
        if (isString(receiver) && stringMethods.has(method)) return { callee: `${use("string")}.${method}` }
        return undefined
    },
}

export default plugin
