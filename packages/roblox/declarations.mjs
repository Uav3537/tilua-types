// @ts-check
/**
 * The project's instance tree, as types: the declarations this library makes
 * for a project (`tilua.declarations` in package.json).
 *
 * The tree is a Rojo sourcemap — `{ name, className, filePaths?, children? }`
 * all the way down, as `rojo sourcemap` (or tilua-sync) writes it — or a Rojo
 * project (`*.project.json`), read as the tree it builds. `"sourceMap"` in
 * the config names it; left unset, the `default.project.json` beside the
 * config is read, if there is one; `null` reads nothing.
 *
 * Each instance becomes a class extending its Roblox class, with a member per
 * child and `Parent` narrowed to the parent instance. It is still that class —
 * a `Folder` in the tree passes wherever a `Folder` is expected, and is shown
 * as one. From that:
 *
 *   - a `DataModel` root declares `game`, and its `Workspace` child `workspace`;
 *   - a file the tree maps declares `script` as its own instance, so
 *     `script.Parent.Remotes` is typed;
 *   - an instance with children answers `FindFirstChild` and `WaitForChild`
 *     for each of them by name, and as Roblox declares them for any other;
 *   - `game:GetService("ReplicatedStorage")` is the tree's service;
 *   - `Children<T>` is an instance's children by name, every one — a name `.`
 *     cannot reach (`"Big Gun"`) included, and none of its members.
 */
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path"

// Nothing is imported from @tilua/parser: the editor loads this module from
// a project that may have only the types installed.

/** Can `name` be written after a `.`? @param {string} name */
const isIdentifier = name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)

/** How the classes of the tree are named. Each is one node of one place, so
 *  the name has to be unique — and means nothing to a reader: each is shown
 *  as its Roblox class. */
const PREFIX = "SourceMap_"
/** The children of each class of the tree, by its name: what `Children<T>`
 *  looks `ClassName<T>` up in. */
const CHILDREN = "SourceMapChildren"

const INSTANCE_MEMBERS = new Set(["Name", "ClassName", "Parent", "Archivable"])
const SCRIPT_EXTENSIONS = new Set([".tilua", ".luau", ".lua"])

/** @typedef {{ name: string, className: string, filePaths?: string[], children?: SourceMapNode[] }} SourceMapNode */

/** Without a tree, any instance may hold anything.
 *  @type {import("@tilua/parser").DeclarationsAnswer} */
const NO_TREE = { source: "type Children<T> = { [string]: Instance }" }

/** @type {import("@tilua/parser").DeclarationsPlugin} */
const plugin = {
    project({ config, options, host, classes, membersOf, declares }) {
        const option = options.sourceMap
        if (option === null) return NO_TREE
        const named = typeof option === "string"
        // One found by itself is read only where there are instances to type,
        // and what is wrong with it is no one's to fix.
        if (!named && !declares("game")) return NO_TREE
        const tree = treeText(config, named ? resolve(config.directory, option) : undefined, host)
        if (!tree) return NO_TREE
        if ("problem" in tree) return named ? { ...NO_TREE, problems: [{ message: tree.problem, option: "sourceMap" }] } : NO_TREE
        const made = sourceMapTypes(tree.text, tree.path, {
            classes,
            membersOf: className => {
                const members = membersOf(className)
                return members.size ? members : INSTANCE_MEMBERS
            },
        })
        if ("problem" in made) return named ? { ...NO_TREE, problems: [{ message: made.problem, file: tree.path, line: 1, column: 1 }] } : NO_TREE
        return made
    },
}
export default plugin

/**
 * The tree in `text` (a sourcemap at `path`) as declarations.
 *
 * @param {string} text
 * @param {string} path
 * @param {{ classes: ReadonlySet<string>, membersOf: (className: string) => ReadonlySet<string> }} options
 * @returns {import("@tilua/parser").DeclarationsAnswer | { problem: string }}
 */
export function sourceMapTypes(text, path, options) {
    /** @type {unknown} */
    let root
    try {
        root = JSON.parse(text)
    } catch (error) {
        return { problem: `Invalid sourcemap: ${/** @type {Error} */ (error).message}` }
    }
    if (!isNode(root)) return { problem: "Invalid sourcemap: the root must be an object with 'name' and 'className'" }

    const directory = dirname(resolve(path))
    /** @type {string[]} */
    const lines = []
    /** @type {string[]} */
    const childLines = []
    /** @type {Map<string, string>} */
    const aliasOfFile = new Map()
    /** @type {Set<string>} */
    const used = new Set()
    /** @type {Map<SourceMapNode, string>} */
    const aliasOfNode = new Map()

    /** @param {readonly string[]} segments */
    const aliasFor = segments => {
        const base = `${PREFIX}${segments.map(s => s.replace(/[^A-Za-z0-9_]/g, "_")).join("_")}`
        let alias = base
        for (let n = 2; used.has(alias); n++) alias = `${base}_${n}`
        used.add(alias)
        return alias
    }

    /**
     * @param {SourceMapNode} node
     * @param {readonly string[]} segments
     * @param {string | undefined} parent
     * @returns {string}
     */
    const visit = (node, segments, parent) => {
        const alias = aliasFor(segments)
        aliasOfNode.set(node, alias)
        for (const filePath of node.filePaths ?? []) aliasOfFile.set(fileKey(resolve(directory, filePath)), alias)

        const className = isIdentifier(node.className) && options.classes.has(node.className) ? node.className : "Instance"
        const taken = options.membersOf(className)

        /** @type {string[]} */
        const members = []
        if (parent) members.push(`Parent: ${parent}`)
        /** @type {Set<string>} */
        const named = new Set()
        // Each child by its name, the first of a name as Roblox finds it —
        // then any name, as Roblox declares them.
        /** @type {Map<string, string>} */
        const found = new Map()
        for (const child of node.children ?? []) {
            if (!isNode(child)) continue
            const childAlias = visit(child, [...segments, child.name], alias)
            if (!found.has(child.name)) found.set(child.name, childAlias)
            // Only a name `.` can reach, not already a member, and the first
            // child of that name — `FindFirstChild` returns the first. A
            // service is the exception: `game.ReplicatedStorage` is a member
            // of `DataModel` typed as that very class, and the child is that
            // service, so its tree only narrows what the member already says.
            const service = child.name === child.className && options.classes.has(child.className)
            if (!isIdentifier(child.name) || (taken.has(child.name) && !service) || named.has(child.name)) continue
            named.add(child.name)
            members.push(`${child.name}: ${childAlias}`)
        }
        if (found.size) {
            for (const [name, childAlias] of found) {
                const literal = JSON.stringify(name)
                members.push(`FindFirstChild: (self: Instance, name: ${literal}, recursive?: boolean) => ${childAlias} | nil`)
                members.push(`WaitForChild: (self: Instance, name: ${literal}) => ${childAlias}`)
                members.push(`WaitForChild: (self: Instance, name: ${literal}, timeout: number) => ${childAlias} | nil`)
            }
            members.push("FindFirstChild: <T = Instance>(self: Instance, name: string, recursive?: boolean) => T | nil")
            members.push("WaitForChild: <T = Instance>(self: Instance, name: string) => T")
            members.push("WaitForChild: <T = Instance>(self: Instance, name: string, timeout: number) => T | nil")
        }
        childLines.push(`    ${alias}: { ${[...found].map(([name, childAlias]) => `${JSON.stringify(name)}: ${childAlias}`).join(", ")} },`)
        // `game:GetService("ReplicatedStorage")` is the same instance as
        // `game.ReplicatedStorage`, tree and all — then every other service,
        // as Roblox declares them.
        if (node.className === "DataModel" && options.classes.has("Services")) {
            const services = [...found].filter(([name]) => options.classes.has(name) &&
                (node.children ?? []).some(child => isNode(child) && child.name === name && child.className === name))
            if (services.length) {
                for (const [name, childAlias] of services) {
                    const literal = JSON.stringify(name)
                    members.push(`GetService: (self: Instance, className: ${literal}) => ${childAlias}`)
                    members.push(`FindService: (self: Instance, className: ${literal}) => ${childAlias} | nil`)
                }
                members.push("GetService: <K extends keyof Services>(self: Instance, className: K) => Services[K]")
                members.push("FindService: <K extends keyof Services>(self: Instance, className: K) => Services[K] | nil")
            }
        }

        lines.push(`declare class ${alias} extends ${className} { ${members.join(", ")} }`)
        return alias
    }

    const rootAlias = visit(root, [root.name], undefined)
    if (root.className === "DataModel") {
        lines.push(`declare game: ${rootAlias}`)
        const workspace = (root.children ?? []).find(child => isNode(child) && child.className === "Workspace")
        const workspaceAlias = workspace && aliasOfNode.get(workspace)
        if (workspaceAlias) lines.push(`declare workspace: ${workspaceAlias}`)
    }
    // A class of the tree is looked up by its name; any other instance may
    // hold anything.
    lines.push(`type ${CHILDREN} = {\n${childLines.join("\n")}\n}`)
    lines.push(`type Children<T> = ClassName<T> extends keyof ${CHILDREN} ? ${CHILDREN}[ClassName<T>] : { [string]: Instance }`)

    return {
        source: lines.join("\n"),
        shownAsBase: [...aliasOfNode.values()],
        fileSource: fileSourceOf(aliasOfFile),
    }
}

/**
 * Each file's `script`, from the class of the tree that maps it. Made out
 * here: a function made inside `sourceMapTypes` would keep everything
 * `visit` uses alive with it — the tree and every line of its declarations —
 * for as long as the project does.
 *
 * @param {ReadonlyMap<string, string>} aliasOfFile
 * @returns {NonNullable<import("@tilua/parser").DeclarationsAnswer["fileSource"]>}
 */
function fileSourceOf(aliasOfFile) {
    return ({ output }) => {
        const alias = aliasOfFile.get(fileKey(output))
        return alias ? `declare script: ${alias}` : undefined
    }
}

/** Script files, by what their name ends with, as Rojo makes them. A
 *  `.tilua` is the `.luau` it compiles to.
 *  @type {readonly [RegExp, string][]} */
const SCRIPT_FILES = [
    [/\.(server|legacy|plugin)\.(luau|lua|tilua)$/, "Script"],
    [/\.(client|local)\.(luau|lua|tilua)$/, "LocalScript"],
    [/\.(luau|lua|tilua)$/, "ModuleScript"],
]

/** The instance Rojo makes of a file that is not a script, by its extension.
 *  @type {readonly [RegExp, string][]} */
const OTHER_FILES = [
    [/\.model\.json$/, ""],
    [/\.(rbxm|rbxmx)$/, "Instance"],
    [/\.txt$/, "StringValue"],
    [/\.csv$/, "LocalizationTable"],
    [/\.(json|toml|yaml|yml)$/, "ModuleScript"],
]

/**
 * The tree the Rojo project at `projectFile` builds, as a sourcemap's root:
 * the project's nodes, and under each `$path` what Rojo makes of the files
 * there — a folder a `Folder`, or the script its `init` file is; `.server`
 * a `Script`, `.client` a `LocalScript`, any other script a `ModuleScript`;
 * a `.tilua` as the `.luau` it compiles to. A script's `filePaths` name it in
 * the `$path` folder.
 *
 * `sourceFolder` says where a `$path` folder's files are written, when that
 * is elsewhere — a project that reads what tilua builds into `out` lists the
 * `src` it builds from, so a `.tilua` not built yet is in the tree already.
 *
 * @param {string} projectFile
 * @param {import("@tilua/parser").ProjectHost} host
 * @param {{ sourceFolder?: (folder: string) => string }} [options]
 * @returns {{ root: SourceMapNode } | { problem: string }}
 */
export function rojoSourceMap(projectFile, host, options = {}) {
    const text = host.readFile(projectFile)
    if (text === undefined) return { problem: `Cannot read the Rojo project ${projectFile}` }
    /** @type {{ name?: unknown, tree?: unknown }} */
    let project
    try {
        project = JSON.parse(text)
    } catch (error) {
        return { problem: `Invalid Rojo project: ${/** @type {Error} */ (error).message}` }
    }
    if (!project || typeof project !== "object" || !project.tree || typeof project.tree !== "object") {
        return { problem: "Invalid Rojo project: it has no 'tree'" }
    }
    const directory = dirname(resolve(projectFile))
    const sourceOf = options.sourceFolder ?? (folder => folder)

    /** The children Rojo makes of the files in `folder` (where they are
     *  read from), named as they are in `mapped` (where the project says).
     *  @type {(folder: string, mapped: string, depth: number) => SourceMapNode[]} */
    const folderChildren = (folder, mapped, depth) => {
        if (depth > 32) return []
        /** @type {SourceMapNode[]} */
        const children = []
        for (const name of host.readDirectory?.(folder) ?? []) {
            if (name.startsWith(".") || name === "node_modules") continue
            children.push(folderNode(join(folder, name), join(mapped, name), name, depth + 1))
        }
        for (const name of host.listFiles?.(folder) ?? []) {
            if (name.startsWith(".") || /^init\./.test(name)) continue
            const child = fileNode(join(folder, name), join(mapped, name), name)
            if (child) children.push(child)
        }
        return children
    }
    /** A folder: a `Folder`, or the script its `init` file is.
     *  @type {(folder: string, mapped: string, name: string, depth: number) => SourceMapNode} */
    const folderNode = (folder, mapped, name, depth) => {
        const files = host.listFiles?.(folder) ?? []
        const init = files.find(file => /^init\./.test(file) && SCRIPT_FILES.some(([pattern]) => pattern.test(file)))
        const className = init
            ? /** @type {[RegExp, string]} */ (SCRIPT_FILES.find(([pattern]) => pattern.test(init)))[1]
            : classOfMeta(join(folder, "init.meta.json")) ?? "Folder"
        return {
            name, className,
            ...(init && { filePaths: [join(mapped, init)] }),
            children: folderChildren(folder, mapped, depth),
        }
    }
    /** A file, or `undefined` for one Rojo makes nothing of.
     *  @type {(file: string, mapped: string, name: string) => SourceMapNode | undefined} */
    const fileNode = (file, mapped, name) => {
        if (name.endsWith(".d.tilua") || name.endsWith(".meta.json") || name.endsWith(".project.json")) return undefined
        for (const [pattern, className] of SCRIPT_FILES) {
            if (pattern.test(name)) return { name: name.replace(pattern, ""), className, filePaths: [mapped] }
        }
        for (const [pattern, className] of OTHER_FILES) {
            if (!pattern.test(name)) continue
            const model = className === "" ? classOfModel(file) : className
            return { name: name.replace(pattern, ""), className: model }
        }
        return undefined
    }
    /** @param {string} file */
    const classOfModel = file => {
        try {
            const model = JSON.parse(host.readFile(file) ?? "{}")
            const className = model.className ?? model.ClassName
            return typeof className === "string" ? className : "Instance"
        } catch {
            return "Instance"
        }
    }
    /** @param {string} file */
    const classOfMeta = file => {
        const meta = host.readFile(file)
        if (meta === undefined) return undefined
        try {
            const className = JSON.parse(meta).className
            return typeof className === "string" ? className : undefined
        } catch {
            return undefined
        }
    }

    /** A node of the project: what its `$path` makes, its `$className`, and
     *  its own children after the ones its `$path` has.
     *  @type {(node: Record<string, unknown>, name: string, parentClass: string | undefined, depth: number) => SourceMapNode} */
    const projectNode = (node, name, parentClass, depth) => {
        const rawPath = node.$path
        const path = typeof rawPath === "string" ? rawPath
            : rawPath && typeof rawPath === "object" ? /** @type {{ optional?: unknown }} */ (rawPath).optional : undefined
        /** @type {SourceMapNode | undefined} */
        let made
        if (typeof path === "string") {
            const mapped = resolve(directory, path)
            const source = sourceOf(mapped)
            const isFolder = host.readDirectory?.(source) !== undefined
            made = isFolder ? folderNode(source, mapped, name, depth) : fileNode(source, mapped, basename(mapped))
            if (made) made.name = name
        }
        // A service under the DataModel is the class of its name, whatever
        // folder its `$path` fills it from.
        const className = typeof node.$className === "string" ? node.$className
            : parentClass === "DataModel" ? name
            : made?.className ?? "Folder"
        const children = [...(made?.children ?? [])]
        for (const [key, child] of Object.entries(node)) {
            if (key.startsWith("$") || !child || typeof child !== "object") continue
            children.push(projectNode(/** @type {Record<string, unknown>} */ (child), key, className, depth + 1))
        }
        return { name, className, ...(made?.filePaths && { filePaths: made.filePaths }), children }
    }

    const name = typeof project.name === "string" ? project.name : basename(directory)
    return { root: projectNode(/** @type {Record<string, unknown>} */ (project.tree), name, undefined, 0) }
}

/**
 * The tree's text: the sourcemap `path` names; or the Rojo project it names
 * (`*.project.json`), read as the tree it builds; or, when it names neither,
 * the `default.project.json` beside the config. `undefined` when there is
 * none.
 *
 * @param {import("@tilua/parser").TiluaConfig} config
 * @param {string | undefined} named
 * @param {import("@tilua/parser").ProjectHost} host
 * @returns {{ path: string, text: string } | { path: string, problem: string } | undefined}
 */
function treeText(config, named, host) {
    const path = named ?? join(config.directory, "default.project.json")
    if (!named && host.readFile(path) === undefined) return undefined
    if (!path.endsWith(".project.json")) {
        const text = host.readFile(path)
        return text === undefined ? { path, problem: `Cannot find the sourceMap file ${path}` } : { path, text }
    }
    // A project that reads what tilua builds into its own `outDir` is listed
    // from `rootDir`, which that is built from.
    const mirrored = config.output === "files" && resolve(config.outDir) !== resolve(config.rootDir)
    /** @param {string} folder */
    const sourceFolder = folder => {
        if (!mirrored) return folder
        const below = relative(config.outDir, folder)
        return below.startsWith("..") || isAbsolute(below) ? folder : join(config.rootDir, below)
    }
    const built = rojoSourceMap(path, host, { sourceFolder })
    return "root" in built ? { path, text: JSON.stringify(built.root) } : { path, problem: built.problem }
}

/**
 * @param {unknown} value
 * @returns {value is SourceMapNode}
 */
function isNode(value) {
    if (!value || typeof value !== "object") return false
    const node = /** @type {Record<string, unknown>} */ (value)
    return typeof node.name === "string" && typeof node.className === "string"
}

/** A script file without its extension — the part a `.tilua` file and the
 *  Luau file synced for it share.
 *  @param {string} path */
function fileKey(path) {
    const extension = extname(path)
    const bare = SCRIPT_EXTENSIONS.has(extension) ? path.slice(0, -extension.length) : path
    const normalized = resolve(bare)
    return process.platform === "win32" ? normalized.toLowerCase() : normalized
}
