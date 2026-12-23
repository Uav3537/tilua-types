// @ts-check
/**
 * Where the files of `"output": "files"` end up in the game, read off a Rojo
 * project, and how they reach each other there.
 *
 * A Rojo project maps folders to places in the game — `dist/shared` to
 * `ReplicatedStorage.Shared`, `dist/server` to `ServerScriptService` — so a
 * file's place is its folder's, and its own name below that:
 *
 *     dist/shared/util.luau         ReplicatedStorage.Shared.util      a ModuleScript
 *     dist/server/main.server.luau  ServerScriptService.main           a Script
 *     dist/client/hud.client.luau   StarterPlayer.StarterPlayerScripts.hud   a LocalScript
 *     dist/shared/net/init.luau     ReplicatedStorage.Shared.net       the folder, as a ModuleScript
 *
 * Within one service a file requires another by the path between them
 * (`./util`, `../net`); across services, from the top: `@game/ReplicatedStorage/Shared/util`.
 * The runtime every file requires goes where both the server and the
 * clients can reach it: the folder the project puts in ReplicatedStorage.
 *
 * A script the game runs (`.server`, `.client`) is not a module, so nothing
 * may import one; a LocalScript waits for the game to load before it
 * requires anything, since a `require` by path does not wait for what it
 * names to replicate.
 */
import { readFileSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"

/** `.server.luau` and the rest: a script the game runs, not a module. */
const SCRIPT = /\.(server|client|plugin|local|legacy)\.luau?$/
const CLIENT = /\.client\.luau?$/

/**
 * What heads each script of a "developing" build, and tilua's runtime: such a
 * build leaves out what protects the game (bridge's keys, guard's check), so a
 * live server must not run one. No call of a script's shuts a live server down;
 * with everyone kicked, and whoever joins after, it empties and closes. The
 * error stops the game's own code, so a server on its way out saves nothing.
 */
const STUDIO_ONLY = `do
	if not game:GetService("RunService"):IsStudio() then
		local Players = game:GetService("Players")
		local function leave(player)
			player:Kick("This version of the game is still in development. Please try again later.")
		end
		if game:GetService("RunService"):IsServer() then
			Players.PlayerAdded:Connect(leave)
			for _, player in Players:GetPlayers() do
				leave(player)
			end
		elseif Players.LocalPlayer then
			leave(Players.LocalPlayer)
		end
		error("[tilua] this is a \\"developing\\" build, which only runs in Studio: publish one built with \\"type\\": \\"production\\"", 0)
	end
end`

/** Where the runtime goes, best first: somewhere every client reaches. */
const SHARED_SERVICES = ["ReplicatedStorage", "ReplicatedFirst"]

/**
 * @typedef {{ folder: string, place: string[] }} Mapping
 *   A `$path` of the project — absolute — and the place in the game it fills.
 */

/**
 * The layout of the files of `layout` under the Rojo project `projectPath`
 * (from the config's folder), or `undefined` when there is none to read.
 * @param {import("@tilua/parser").FilesLayout} layout
 * @param {string} projectPath
 * @param {boolean} named whether the config named the project, rather than its default
 * @returns {import("@tilua/parser").FilesAnswer}
 */
export function rojoLayout(layout, projectPath, named) {
    const file = resolve(layout.directory, projectPath)
    /** @type {import("@tilua/parser").FilesAnswer["problems"] & object[]} */
    const problems = []
    const script = (/** @type {string} */ path) => SCRIPT.test(path)
    const developing = layout.type === "developing"
    const prelude = (/** @type {string} */ path) => {
        const parts = [
            developing && SCRIPT.test(path) ? STUDIO_ONLY : undefined,
            CLIENT.test(path) ? "if not game:IsLoaded() then game.Loaded:Wait() end" : undefined,
        ].filter(part => part !== undefined)
        return parts.length ? parts.join("\n") : undefined
    }
    // Luau written by hand can require a module here with no script of ours run
    const runtimePrelude = developing ? () => STUDIO_ONLY : undefined

    let project
    try {
        project = JSON.parse(readFileSync(file, "utf8"))
    } catch (error) {
        // Without a project the files stay where they are written, side by side.
        if (named) problems.push({ message: `Cannot read the Rojo project '${projectPath}': ${/** @type {Error} */ (error).message}` })
        return { script, prelude, runtimePrelude, problems }
    }
    const tree = project && typeof project === "object" ? project.tree : undefined
    if (!tree || typeof tree !== "object") {
        problems.push({ file, message: "The Rojo project has no 'tree'" })
        return { script, prelude, runtimePrelude, problems }
    }

    /** @type {Mapping[]} */
    const mappings = []
    const walk = (/** @type {Record<string, unknown>} */ node, /** @type {string[]} */ place) => {
        const path = typeof node.$path === "string" ? node.$path
            : node.$path && typeof node.$path === "object" ? /** @type {{ optional?: unknown }} */ (node.$path).optional : undefined
        if (typeof path === "string") mappings.push({ folder: resolve(dirname(file), path), place })
        for (const [name, child] of Object.entries(node)) {
            if (!name.startsWith("$") && child && typeof child === "object") walk(/** @type {Record<string, unknown>} */ (child), [...place, name])
        }
    }
    walk(tree, [])
    // The deepest mapping a file is under is the one that places it.
    mappings.sort((a, b) => b.folder.length - a.folder.length)

    // A project none of whose `$path`s is in outDir, or around it,
    // describes some other folder — the sources, or the config's outDir when
    // `--out` builds elsewhere. Every file would be one it has no place for:
    // that is said once, and the files stay where they are written, side by
    // side.
    if (!mappings.some(m => isInside(layout.outDir, m.folder) || isInside(m.folder, layout.outDir))) {
        const shown = (/** @type {string} */ path) => relative(layout.directory, path).replace(/\\/g, "/") || "."
        const named = [...new Set(mappings.map(m => shown(m.folder)))].sort()
        problems.push({
            severity: "warning",
            message: `Nothing in the Rojo project '${projectPath}' reads from outDir (${shown(layout.outDir)})`
                + (named.length ? `: its $paths name ${named.join(", ")}` : "")
                + ", so the files are placed as they are laid out there",
        })
        return { script, prelude, runtimePrelude, problems }
    }

    /** @param {string} path */
    const place = path => {
        for (const mapping of mappings) {
            const below = relative(mapping.folder, path)
            if (below === "") return mapping.place
            if (below.startsWith("..") || resolve(mapping.folder, below) !== resolve(path)) continue
            const parts = below.split(sep)
            const last = parts.pop() ?? ""
            const name = last.replace(SCRIPT, "").replace(/\.luau?$/, "")
            // `init.luau` is the folder it is in.
            return name === "init" ? [...mapping.place, ...parts] : [...mapping.place, ...parts, name]
        }
        return undefined
    }

    for (const path of layout.files) {
        if (!place(path)) {
            problems.push({
                file: path, severity: "warning",
                message: `Nothing in the Rojo project '${projectPath}' puts this file in the game`,
            })
        }
    }

    // The runtime: in the folder the project puts in a service every client
    // reaches, so the server's files and the clients' all require one.
    let runtime
    for (const service of SHARED_SERVICES) {
        const mapping = mappings.find(m => m.place[0] === service && isInside(layout.outDir, m.folder) && !/\.luau?$/.test(m.folder))
        if (mapping) {
            runtime = resolve(mapping.folder, "_tilua.luau")
            break
        }
    }
    if (runtime === undefined) {
        problems.push({
            message: `Nothing in the Rojo project '${projectPath}' puts a folder of outDir in ReplicatedStorage, `
                + "where the runtime every file requires has to be for the server and the clients to reach it",
        })
    }

    // `@game` names the DataModel; a project that is not one is a single tree.
    const root = tree.$className === "DataModel" ? "@game" : undefined
    return { place, root, runtime, script, prelude, runtimePrelude, problems }
}

/** Is `path` `folder`, or under it? */
function isInside(/** @type {string} */ folder, /** @type {string} */ path) {
    const below = relative(folder, path)
    return below === "" || (!below.startsWith("..") && resolve(folder, below) === resolve(path))
}
