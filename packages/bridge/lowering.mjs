// @ts-check
/**
 * What tilua lowers for `bridge`, and the module it writes.
 *
 * `bridge.send("Buy", item)` is a call of a handle the file holds in a local:
 * `__tilua_bridge.send("Buy", item)`. That local is the first line of every
 * file that calls `bridge`, put there as the host's prelude:
 *
 *     local __tilua_bridge = require(<the bridge module>)("<place>", "<token>")
 *
 * where the token is the HMAC of the file's place under the build's secret. It
 * is a local of the file, so neither the module's exports nor the runtime's
 * table (`G`, which anything can `require`) ever hold it. The bridge module
 * hands a handle to whoever offers a place's token, as often as it is offered:
 * the game can clone any script, and it runs again where it lands.
 *
 * Each build has a new secret, so its tokens and its module go with it: what was
 * read from one update is no use on the next. A watching process keeps one, or
 * every file would change on every save.
 *
 * `bridge` read as a value — kept in a variable, exported, passed along — would
 * carry the handle out of the file, so it does not build. Nor does calling a
 * member a `.client` or `.server` file cannot run.
 *
 * A "developing" build has no secret: the claim is the place alone, the module
 * runtime/bridge.dev.luau, and neither is obfuscated.
 *
 * The layout is the one the libraries before this one answered (`layout.base`)
 * — `@tilua-types/roblox`'s, or one built on it — with the claim added to its
 * prelude and the module beside what it writes.
 */
import { createHmac, randomBytes } from "node:crypto"
import { dirname, join, relative, resolve, sep } from "node:path"
import { luauString } from "@tilua/parser"
import roblox from "@tilua-types/roblox/lowering.mjs"
import { bridgeDevelopingSource, bridgeSource, obfuscateBridge, obfuscateClaim } from "./generate.mjs"

/** @typedef {import("@tilua/parser").LoweringPlugin} LoweringPlugin */

const HANDLE = "__tilua_bridge"
const CLIENT_MEMBERS = new Set(["send", "invoke", "onClient"])
const SERVER_MEMBERS = new Set(["onServer", "onInvoke", "sendTo", "sendAll", "onBreach"])
/** Members taking a handler, which runs on a thread of the module's. */
const HANDLERS = new Set(["onClient", "onServer", "onInvoke", "onBreach"])
export const MODULE_NAME = "_bridge.luau"

/** A handler runs on a thread the module starts, away from the `xpcall` that
 *  reports errors in the project's files: the same guard roblox's `task.spawn`
 *  gives a callback. */
const GUARD = `local __NAME__ = {}
local fail = __FAIL__

function __NAME__.guard(callback)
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

/** The files that called `bridge` in this build, as the call sites name them. */
const used = new Set()

/** A secret, its module and its files' claims for each project this process
 *  builds, so a watching build writes the same files until something changes
 *  them: obfuscating anew would change every one. */
const projects = new Map()

/** @param {string} message */
const raise = message => `error(${luauString(message)}, 0)`

const REFUSED = "bridge: the module refused this file's claim: it is from another build — see the warnings above"

/** @param {string | undefined} file */
const sideOf = file => (file?.endsWith(".client.tilua") ? "client" : file?.endsWith(".server.tilua") ? "server" : undefined)

/** @param {string} directory */
function projectOf(directory) {
    let project = projects.get(directory)
    if (!project) {
        project = { secret: randomBytes(32).toString("hex"), modules: new Map(), claims: new Map() }
        projects.set(directory, project)
    }
    return project
}

/** @type {LoweringPlugin} */
const plugin = {
    runtime: { guard: GUARD },

    importCall({ name, at, perFile, report, use }) {
        if (name === "bridge") {
            report("bridge is not a function: call one of its members, as bridge.send(...)")
            return { callee: "error" }
        }
        if (!name.startsWith("bridge.")) return undefined
        const member = name.slice("bridge.".length)
        // A member that is not one is the type checker's to say
        if (!CLIENT_MEMBERS.has(member) && !SERVER_MEMBERS.has(member)) return { callee: `(function() ${raise(`bridge has no member '${member}'`)} end)` }
        if (!perFile) report(`bridge.${member}: the bridge needs "output": "files", where each file claims its own handle`)
        const side = sideOf(at.file)
        if (side === "client" && SERVER_MEMBERS.has(member)) report(`bridge.${member} runs on the server, and this is a client script`)
        if (side === "server" && CLIENT_MEMBERS.has(member)) report(`bridge.${member} runs on the client, and this is a server script`)
        if (at.file !== undefined) used.add(at.file)
        const handle = `(${HANDLE} or ${raise(REFUSED)})`
        if (!HANDLERS.has(member)) return { callee: `${handle}.${member}` }
        const guard = `${use("guard")}.guard`
        return {
            callee: member === "onBreach"
                ? `(function(handler) ${handle}.${member}(${guard}(handler)) end)`
                : `(function(name, handler, options) ${handle}.${member}(name, ${guard}(handler), options) end)`,
        }
    },

    importValue({ name, report }) {
        if (name === "bridge" || name.startsWith("bridge.")) {
            report("bridge can only be called — bridge.send(...) — never kept, passed or exported")
            return "nil"
        }
        return undefined
    },

    files(layout) {
        // A new build: what calls `bridge` is gathered again as it lowers
        used.clear()
        // What the libraries before this one answered — roblox's, which this
        // loads, or one built on it — or, from a compiler that passes none,
        // roblox's own
        const base = layout.base ?? roblox.files?.(layout) ?? {}
        const project = projectOf(layout.directory)
        const developing = layout.type === "developing"

        // The module sits beside the runtime, where every script reaches it
        const modulePath = join(dirname(base.runtime ?? layout.runtime), MODULE_NAME)
        // Where a file is in the game: the Rojo project's place for it, or —
        // with no project to say — its path under outDir, as tilua places it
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

        /** Where a source file that calls `bridge` is written, from outDir.
         *  @param {string} source */
        const writtenOf = source => relative(layout.rootDir, resolve(layout.directory, source)).split(sep).join("/").replace(/\.tilua$/, ".luau")
        /** @param {string} file */
        const callsBridge = file => {
            const written = relative(layout.outDir, file).split(sep).join("/")
            for (const source of used) {
                if (writtenOf(source) === written) return true
            }
            return false
        }
        /** A written file's place as its claim names it: its place in the game,
         *  with the kind of script it is (`.server`, `.client`, ...) after it, as
         *  a module and a script of one name share a place.
         *  @param {string} file */
        const whereOf = file => {
            const kind = /\.(server|client|local|legacy|plugin)\.luau?$/.exec(file)?.[1]
            // A place by path still has the kind in its name: once is enough
            const placed = placeOf(file).join("/")
            const inGame = kind && placed.endsWith(`.${kind}`) ? placed.slice(0, -kind.length - 1) : placed
            return `${inGame}${kind ? `.${kind}` : ""}`
        }

        return {
            ...base,
            prelude(file) {
                const before = base.prelude?.(file)
                if (!callsBridge(file)) return before
                const where = whereOf(file)
                if (developing) {
                    const claim = `local ${HANDLE} = require(${locate(file)})(${luauString(where)})`
                    return before === undefined ? claim : `${before}\n${claim}`
                }
                const token = createHmac("sha256", project.secret).update(where).digest("hex")
                const rhs = `require(${locate(file)})(${luauString(where)}, ${luauString(token)})`
                const plain = `local ${HANDLE} = ${rhs}`
                // The token is all a claim needs, so it is not left in the file
                // as written, nor where the module is: the value is compiled
                // into luau-obfuscator's VM, as the module itself is
                let claim = plain
                if (layout.options.bridgeObfuscate !== false) {
                    claim = project.claims.get(plain)
                    if (claim === undefined) {
                        claim = obfuscateClaim(HANDLE, rhs)
                        project.claims.set(plain, claim)
                    }
                }
                return before === undefined ? claim : `${before}\n${claim}`
            },
            async output() {
                const before = await base.output?.()
                const theirs = { files: before?.files ?? [], problems: before?.problems ?? [] }
                if (!used.size) return theirs
                const { bridgeMaxPacket: maxPacket, bridgeRateLimit: rateLimit, bridgeObfuscate } = layout.options
                // Every file that calls `bridge`, by its claim's place: the
                // server's handlers take names `from` some of them, and each
                // client message carries the number of the one that sent it
                const places = [...new Set([...used].map(source => whereOf(join(layout.outDir, writtenOf(source)))))].sort()
                const key = JSON.stringify([developing, maxPacket, rateLimit, bridgeObfuscate, places])
                if (!project.modules.has(key)) {
                    const options = {
                        secret: project.secret,
                        maxPacket: typeof maxPacket === "number" ? maxPacket : undefined,
                        rateLimit: typeof rateLimit === "number" ? rateLimit : undefined,
                        places,
                    }
                    project.modules.set(key, developing ? bridgeDevelopingSource(options)
                        : bridgeObfuscate === false ? bridgeSource(options)
                        : await obfuscateBridge(options))
                }
                const clientOnly = [...used].every(file => sideOf(file) === "client")
                return {
                    files: [...theirs.files, { file: modulePath, code: project.modules.get(key) }],
                    problems: clientOnly
                        ? [...theirs.problems, { severity: /** @type {const} */ ("warning"), message: "Only client scripts call bridge: nothing starts it on the server, so the clients will wait for it" }]
                        : theirs.problems,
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
