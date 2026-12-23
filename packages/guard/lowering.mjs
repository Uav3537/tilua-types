// @ts-check
/**
 * What tilua lowers for `guard`, and what it puts in the game's files.
 *
 * With `"output": "files"`, the check (runtime/check.luau) heads every file a
 * client can load — each module and each client script, before anything else
 * in it — and tilua's runtime too. A `.server` script never runs on a client,
 * so it has none. The runtime also requires `_guard.luau` on the server
 * (runtime/guard.luau), which makes the remote the check fires and answers it.
 *
 * `guard.onDetect(handler)` is a call of what `_guard` returns, which the file
 * holds in a local put there as the host's prelude, as bridge does:
 *
 *     local __tilua_guard = require(<the guard module>)
 *
 * The layout is the one the libraries before this one answered (`layout.base`)
 * — `@tilua-types/roblox`'s, or bridge's built on it — with the check and the
 * module added, so guard goes beside bridge in either order.
 *
 * A "developing" build has none of it: no check, no module, and
 * `guard.onDetect` is a call that does nothing.
 *
 * The check and the module are obfuscated once a build (`guardObfuscate`, on by
 * default), and the one result goes in every file, so CoreGui, the remote's name
 * and the rest are not there to read or to grep out. Never the VM or a wrapping
 * function: either adds a stack frame, and the check reads its own caller, so a
 * fair file would look called.
 */
import { readFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { luauString } from "@tilua/parser"
import { obfuscate } from "luau-obfuscator"
import roblox from "@tilua-types/roblox/lowering.mjs"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const here = dirname(fileURLToPath(import.meta.url))
export const MODULE_NAME = "_guard.luau"
const HANDLE = "__tilua_guard"
const DEFAULT_REMOTE = "Remote"

/** The passes the check and the module take: the ones that cost nothing at
 *  runtime — strings and numbers hidden and spread into expressions, constants
 *  tabled, names gone, one line. Not GlobalMapping (it taxes every `game` and
 *  `task` call for no secret), and never Vmify or WrapInFunction (a stack frame
 *  the check would read as a caller). */
const OBFUSCATION = {
    EncryptStrings: { active: true },
    EncryptNumbers: { active: true },
    StringsToExpressions: { active: true },
    NumbersToExpressions: { active: true },
    ExpressionMBA: { active: true },
    ConstantArray: { active: true },
    RenameVariables: { active: true },
    Minify: { active: true },
    InsertJunk: { active: false },
    ControlFlowFlattening: { active: false },
    OpaquePredicates: { active: false },
    GlobalMapping: { active: false },
    Vmify: { active: false },
    WrapInFunction: { active: false },
}

/** The check and the module a build wrote last, by its key: a watch build that
 *  changes neither writes the same bytes, where obfuscating anew would change
 *  the check in every file and send them all again. */
const builds = new Map()

/** A Luau file of runtime/ with the remote's name filled in, its leading
 *  comment left out: it is written into every file the check heads.
 *  @param {string} name @param {string} remote */
function runtimeFile(name, remote) {
    const source = readFileSync(join(here, "runtime", name), "utf8").replace(/__REMOTE__/g, () => luauString(remote))
    return name === "check.luau" ? source.slice(source.search(/^do\r?$/m)) : source
}

/** A handler runs on a thread `_guard` starts, away from the `xpcall` that
 *  reports errors in the project's files: the same guard roblox's `task.spawn`
 *  gives a callback. */
const HANDLER = `local __NAME__ = {}
local fail = __FAIL__

function __NAME__.wrap(callback)
	if fail == nil then
		return callback
	end
	return function(...)
		local results = table.pack(xpcall(callback, fail, ...))
		if not results[1] then
			error(results[2], 0)
		end
		return table.unpack(results, 2, results.n)
	end
end
`

/** The files that called `guard` in this build, as the call sites name them. */
const used = new Set()

/** @param {string} message */
const raise = message => `error(${luauString(message)}, 0)`

/** A script no client runs: the server's, and a plugin's, which runs at more
 *  than the game's permissions by design. */
const NOT_ON_A_CLIENT = /\.(server|legacy|plugin)\.luau?$/
/** A source that becomes a script only a client runs. */
const CLIENT_SOURCE = /\.(client|local)\.tilua$/

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { handler: HANDLER },

    globalCall({ name, at, perFile, type, report, use }) {
        if (name === "guard") {
            report("guard is not a function: call guard.onDetect(...)")
            return { callee: "error" }
        }
        if (!name.startsWith("guard.")) return undefined
        const member = name.slice("guard.".length)
        if (member !== "onDetect") return { callee: `(function() ${raise(`guard has no member '${member}'`)} end)` }
        if (!perFile) report(`guard.${member}: the guard needs "output": "files", where it heads each file`)
        if (at.file !== undefined && CLIENT_SOURCE.test(at.file)) report(`guard.${member} runs on the server, and this is a client script`)
        if (type === "developing") return { callee: "(function(_handler) end)" }
        if (at.file !== undefined) used.add(at.file)
        return { callee: `(function(handler) ${HANDLE}.${member}(${use("handler")}.wrap(handler)) end)` }
    },

    globalValue({ name, report }) {
        if (name === "guard" || name.startsWith("guard.")) {
            report("guard can only be called — guard.onDetect(...) — never kept, passed or exported")
            return "nil"
        }
        return undefined
    },

    files(layout) {
        // A new build: what calls `guard` is gathered again as it lowers
        used.clear()
        if (layout.type === "developing") return layout.base ?? roblox.files?.(layout)
        // roblox, which this loads, answers before it: a compiler that asks
        // only the last library passes nothing, and runs no runtimePrelude
        if (layout.base === undefined) {
            const alone = roblox.files?.(layout) ?? {}
            return {
                ...alone,
                problems: [...(alone.problems ?? []), {
                    message: "guard needs a newer @tilua/compiler: this one does not let a library build on another's layout or head the runtime, so nothing would make the guard's remote",
                }],
            }
        }
        const base = layout.base
        const remote = typeof layout.options.guardRemote === "string" && layout.options.guardRemote !== ""
            ? layout.options.guardRemote
            : DEFAULT_REMOTE
        // Obfuscated once a build, the one result shared by every file
        const obfuscated = layout.options.guardObfuscate !== false
        const key = `${layout.directory}\u0000${remote}\u0000${obfuscated}`
        let build = builds.get(key)
        if (build === undefined) {
            const dress = source => (obfuscated ? obfuscate(source, OBFUSCATION) : source)
            build = { check: dress(runtimeFile("check.luau", remote)), module: dress(runtimeFile("guard.luau", remote)) }
            builds.set(key, build)
        }
        const check = build.check

        // The module sits beside the runtime, where every script reaches it
        const runtimePath = base.runtime ?? layout.runtime
        const modulePath = join(dirname(runtimePath), MODULE_NAME)
        /** @param {string} file */
        const placeOf = file => base.place?.(file) ?? placeInFolder(relative(layout.outDir, file))
        const modulePlace = base.place?.(modulePath)
        /** How `file` reaches the module: by its place from `game` when the
         *  Rojo project puts it there, by the path between them otherwise.
         *  @param {string} file */
        const locate = file => modulePlace
            ? [
                `game:GetService(${luauString(modulePlace[0])})`,
                ...modulePlace.slice(1).map(part => `:WaitForChild(${luauString(part)})`),
            ].join("")
            : luauString(pathBetween(placeOf(file), placeOf(modulePath), base.root))

        /** @param {string} file */
        const callsGuard = file => {
            const written = relative(layout.outDir, file).split(sep).join("/")
            for (const source of used) {
                const output = relative(layout.rootDir, resolve(layout.directory, source)).split(sep).join("/").replace(/\.tilua$/, ".luau")
                if (output === written) return true
            }
            return false
        }

        return {
            ...base,
            prelude(file) {
                const parts = [
                    // First: before the client's wait for the game, and before
                    // anything a library after this one adds
                    NOT_ON_A_CLIENT.test(file) ? undefined : check,
                    base.prelude?.(file),
                    callsGuard(file) ? `local ${HANDLE} = require(${locate(file)})` : undefined,
                ].filter(part => part !== undefined)
                return parts.length ? parts.join("\n") : undefined
            },
            runtimePrelude() {
                return [
                    check,
                    `if game:GetService("RunService"):IsServer() then\n\trequire(${locate(runtimePath)})\nend`,
                    base.runtimePrelude?.(),
                ].filter(part => part !== undefined).join("\n")
            },
            async output() {
                const before = await base.output?.()
                return {
                    files: [...(before?.files ?? []), { file: modulePath, code: build.module }],
                    problems: before?.problems ?? [],
                }
            },
        }
    },
}

/** A file's place from `outDir`, as tilua gives it when no host does: its path
 *  without the extension, and `init.luau` the folder it is in.
 *  @param {string} path */
function placeInFolder(path) {
    const parts = path.split(sep).join("/").replace(/\.luau?$/, "").split("/").filter(part => part !== "")
    if (parts.at(-1) === "init") parts.pop()
    return parts
}

/** What a file at `from` passes to `require` to reach the one at `to`, both as
 *  places: tilua's own rule, so the module is reached as the runtime is.
 *  @param {readonly string[]} from @param {readonly string[]} to @param {string | undefined} root */
function pathBetween(from, to, root) {
    if (root !== undefined && from[0] !== to[0]) return `${root}/${to.join("/")}`
    if (to.length > from.length && from.every((part, i) => to[i] === part)) return `@self/${to.slice(from.length).join("/")}`
    const base = from.slice(0, -1)
    let shared = 0
    while (shared < base.length && shared < to.length - 1 && base[shared] === to[shared]) shared++
    const up = base.length - shared
    return `${up === 0 ? "./" : "../".repeat(up)}${to.slice(shared).join("/")}`
}

export default plugin
