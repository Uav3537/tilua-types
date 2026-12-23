// @ts-check
/**
 * What tilua lowers for an executor: its namespaces.
 *
 * Every function of the library is in a namespace — `env.getgenv()`,
 * `fs.read(path)` — and no executor has those namespaces as they are
 * written. runtime/sunc.luau builds each from whatever the executor has, under
 * whichever spelling it has, and the compiler reads the namespace from there:
 *
 *     fs.read("a.txt")          ->  tilua_sunc.fs.read("a.txt")
 *     const files = fs          ->  local files = tilua_sunc.fs
 *
 * A function the executor has under none of its spellings is `nil` in its
 * namespace, as it would be in a script looking for it by hand.
 *
 * The runtime's functions also answer several Luau values as tilua has them
 * (`executor.identify()` is one `{ name, version }`), and `http.request(types => ...)` builds
 * a body that holds what a Luau table cannot.
 *
 * And the executor's own globals are out of a script's reach. Each name the
 * runtime reads one by — `readfile`, `getrawmetatable`, `syn` — is `nil`
 * where a script writes it (and reported, nothing declaring it), as if the
 * script began with `local readfile = nil`. The executor's environment itself
 * is not touched: other scripts share it, and `env.getgenv().readfile` is
 * still there for whoever means it.
 *
 * `debug` is Lua's own global, which the library only adds to: it is left as
 * it is.
 *
 * Three things are written into the runtime as it is emitted:
 *
 *   - `__SECRET__`, the project's secret, which names what the project keeps
 *     in the executor (`env.getmain()`, the HTTP cache, its folder and files)
 *     and seals the files. It is the config's `suncSecret` when that is set;
 *     otherwise one made once for the project — the folder of the
 *     `tilua.config.json` at or above where the compiler runs — and kept in
 *     its `.tilua/sunc.secret`, so every build of the project shares what an
 *     earlier one kept. Outside a project it is new each process.
 *   - `__SUNC_NAMES__`, the executor's globals the runtime reads, as a Luau
 *     list: the `genv` component of the fingerprint counts how many of them
 *     `getgenv()` has as functions.
 *   - `__CRYPTO__`, @tilua-types/crypto's runtime — the project's copy of the
 *     peer dependency — as a function that builds it, for the HMACs and
 *     AES-GCM above.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const here = dirname(fileURLToPath(import.meta.url))
const sunc = readFileSync(join(here, "runtime", "sunc.luau"), "utf8")

const NAMESPACES = new Set([...sunc.matchAll(/^__NAME__\.(\w+) = \{/gm)].map(m => m[1]))

/** The executor's globals the runtime reads: every name handed to `pick` (or
 *  to `field`, a table it looks in), taken from the Luau so the two cannot
 *  drift apart. */
const EXECUTOR_GLOBALS = (() => {
    const names = new Set()
    for (const start of sunc.matchAll(/(?<!function )\bpick\(/g)) {
        let depth = 0
        let end = start.index + start[0].length - 1
        for (; end < sunc.length; end++) {
            if (sunc[end] === "(") depth++
            else if (sunc[end] === ")" && --depth === 0) break
        }
        const args = sunc.slice(start.index + start[0].length, end).replace(/"[^"]*"/g, "")
        for (const [name] of args.matchAll(/\b[A-Za-z_]\w*\b/g)) {
            if (name !== "field" && name !== "nil") names.add(name)
        }
    }
    return names
})()

/** @tilua-types/crypto's runtime, from the copy the project installed: it is a
 *  peer dependency, so a project picks its version (or an `npm:` alias of its
 *  own with the same API) and this library uses that one. Read only by a build
 *  that emits the runtime. */
function cryptoRuntime() {
    let file
    try {
        file = createRequire(import.meta.url).resolve("@tilua-types/crypto/runtime/crypto.luau")
    } catch {
        throw new Error("@tilua-types/sunc needs its peer dependency @tilua-types/crypto: npm i -D @tilua-types/crypto")
    }
    return readFileSync(file, "utf8")
}

/** The config's `suncSecret`, as the last site lowered saw it. */
let configured = ""

/** The project the compiler runs in: the nearest folder at or above the
 *  working one with a `tilua.config.json`. */
function projectFolder() {
    for (let folder = process.cwd(); ; folder = dirname(folder)) {
        if (existsSync(join(folder, "tilua.config.json")) || existsSync(join(folder, "tilua.config.jsonc"))) return folder
        if (dirname(folder) === folder) return undefined
    }
}

/** @type {string | undefined} */
let made

function secret() {
    if (configured) return configured
    if (made) return made
    const folder = projectFolder()
    const file = folder && join(folder, ".tilua", "sunc.secret")
    if (file && existsSync(file)) {
        const kept = readFileSync(file, "utf8").trim()
        if (/^[0-9a-f]{64}$/.test(kept)) return (made = kept)
    }
    made = randomBytes(32).toString("hex")
    if (file) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, `${made}\n`)
    }
    return made
}

/** The runtime as it is emitted, asked for only by a build that uses it. */
const runtime = {
    get sunc() {
        return sunc
            .replace("__SECRET__", () => JSON.stringify(secret()))
            .replace("__SUNC_NAMES__", () => `{ ${[...EXECUTOR_GLOBALS].sort().map(name => JSON.stringify(name)).join(", ")} }`)
            .replace("__CRYPTO__", () => `(function()\n${cryptoRuntime()}\nreturn __NAME__\nend)`)
    },
}

/** @type {LoweringPlugin} */
const plugin = {
    runtime,

    globalValue({ name, use, options }) {
        if (typeof options.suncSecret === "string") configured = options.suncSecret
        if (NAMESPACES.has(name)) return `${use("sunc")}.${name}`
        if (EXECUTOR_GLOBALS.has(name)) return "nil"
        return undefined
    },
}

export default plugin
