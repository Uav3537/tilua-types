// @ts-check
/**
 * What tilua lowers for Roblox: callbacks that Roblox runs later, on a thread
 * of their own.
 *
 * The entry of a bundle runs under `xpcall`, which is what reports an error
 * in the project's files instead of in the bundle's lines. A callback given
 * to `task.spawn` or to `signal:Connect` is not under it when it runs, so its
 * callback is wrapped in the same handler first (see runtime/roblox.luau):
 *
 *     part.Touched:Connect(onTouched)   ->  tilua_roblox.Connect(part.Touched, onTouched)
 *     task.spawn(work, 1)               ->  tilua_roblox.task.spawn(work, 1)
 *
 * Only where Roblox starts a thread. A callback run synchronously — a
 * `table.sort` comparator, `names:map(f)` — has its caller's `xpcall` already.
 *
 * `HttpService:JSONEncode(value)` is the language's JSON (the runtime's
 * `JSONEncode`), which knows `[]` from `{}` where Roblox's sees two empty
 * tables; `JSONDecode` reads back the same.
 *
 * And where Luau answers several values, tilua has one. A method results.mjs
 * names the results of (`camera:WorldToScreenPoint(p)`) is called through the
 * runtime's `named`, which answers an object of them; of the rest, an array: one
 * whose type returns a tuple (`cf:ToOrientation()`)
 * is called through the runtime's `values`, which gathers them, and so are the
 * Roblox globals that answer several (`wait`, `Color3.toHSV`); Luau's own are
 * `@tilua-types/luau`'s. A callback Roblox calls itself —
 * `UpdateAsync`'s `transformFunction` — returns several values as Luau has
 * them, `...[A, B?]`: nothing stands between it and Roblox to gather them.
 *
 * `print`, `error` and the console are the compiler's own: Lua's standard
 * library is built into tilua.
 *
 * With `"output": "files"`, where each file ends up in the game is read off
 * the project's Rojo project (`rojo`, `default.project.json` unless set), and
 * the files require each other by the paths the game knows them by (see
 * rojo.mjs).
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { hasMembers, isInstanceOf, luauString, returnsTuple } from "@tilua/parser"
import { RESULTS } from "./results.mjs"
import { rojoLayout } from "./rojo.mjs"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const here = dirname(fileURLToPath(import.meta.url))
const roblox = readFileSync(join(here, "runtime", "roblox.luau"), "utf8")

const SIGNAL_METHODS = new Set(["Connect", "Once", "ConnectParallel"])

/** A service's methods that keep a callback, by the class that has them. */
const SERVICE_METHODS = new Map([
    ["BindToRenderStep", "RunService"],
    ["BindToClose", "DataModel"],
    ["BindAction", "ContextActionService"],
    ["BindActionAtPriority", "ContextActionService"],
])

/** HttpService's JSON, which the runtime writes and reads as tilua's values
 *  are: `[]` an array and `{}` an object, empty or not. */
const JSON_METHODS = new Set(["JSONEncode", "JSONDecode", "JSONEncodeAsync", "JSONDecodeAsync"])

/** `RBXScriptSignal<T...>` is structural once it is resolved: an object that
 *  can be connected to and waited on. */
const SIGNAL_MEMBERS = ["Connect", "Once", "Wait"]

/** Roblox globals answering several values, which the runtime gathers. */
const GATHERED_GLOBALS = new Set(["wait", "Wait", "Color3.toHSV"])

/** RESULTS by method: the classes that have it, and its results' names. */
/** @type {Map<string, { className: string, names: readonly string[] }[]>} */
const NAMED = new Map()
for (const [className, methods] of Object.entries(RESULTS)) {
    for (const [method, names] of Object.entries(methods)) {
        NAMED.set(method, [...(NAMED.get(method) ?? []), { className, names }])
    }
}
/** The most results `named` takes the names of. */
const MOST_NAMED = 4

/** The Rojo project a config that names none has. */
const DEFAULT_PROJECT = "default.project.json"

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { roblox },

    methodCall({ method, receiver, use }) {
        if (SIGNAL_METHODS.has(method) && hasMembers(receiver, SIGNAL_MEMBERS)) return { callee: `${use("roblox")}.${method}` }
        if (JSON_METHODS.has(method) && isInstanceOf(receiver, "HttpService")) return { callee: `${use("roblox")}.${method}` }
        const service = SERVICE_METHODS.get(method)
        if (service !== undefined && isInstanceOf(receiver, service)) return { callee: `${use("roblox")}.${method}` }
        const named = NAMED.get(method)?.find(n => isInstanceOf(receiver, n.className))
        if (named) {
            const names = Array.from({ length: MOST_NAMED }, (_, i) => (i < named.names.length ? luauString(named.names[i]) : "nil"))
            return { callee: `${use("roblox")}.named`, prepend: [...names, luauString(method)] }
        }
        if (returnsTuple(receiver, method)) {
            return { callee: `${use("roblox")}.values`, prepend: [luauString(method)] }
        }
        return undefined
    },

    globalCall({ name, use }) {
        if (GATHERED_GLOBALS.has(name)) return { callee: `${use("roblox")}.globals.${name.replace(".", "_")}` }
        return undefined
    },

    globalValue({ name, use }) {
        if (name === "task") return `${use("roblox")}.task`
        // The script's own signals and troves (runtime/roblox.luau).
        if (name === "Signal" || name === "Trove") return `${use("roblox")}.${name}`
        if (GATHERED_GLOBALS.has(name)) return `${use("roblox")}.globals.${name.replace(".", "_")}`
        return undefined
    },

    files(layout) {
        const project = typeof layout.options.rojo === "string" ? layout.options.rojo : DEFAULT_PROJECT
        return rojoLayout(layout, project, project !== DEFAULT_PROJECT)
    },
}

export default plugin
