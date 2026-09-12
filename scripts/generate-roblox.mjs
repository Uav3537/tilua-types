#!/usr/bin/env node
/**
 * Generates packages/roblox/index.d.luaut — the whole Roblox API — from the
 * definitions luau-lsp generates out of the Roblox API dump.
 *
 *   node scripts/generate-roblox.mjs            # the pinned luau-lsp commit
 *   node scripts/generate-roblox.mjs <file>     # a local globalTypes.d.luau
 *   node scripts/generate-roblox.mjs --commit <sha>
 *
 * luau-lsp's file is written in Luau's definition syntax. This script reads
 * that syntax and writes the same declarations in luaut's:
 *
 *   declare extern type Part extends BasePart with     declare class Part extends BasePart {
 *       Shape: EnumPartType                      ->         Shape: Enum.PartType,
 *       function Resize(self, n: EnumNormalId,             Resize: (self: Part, n: Enum.NormalId,
 *                       d: number): boolean                         d: number) -> boolean,
 *   end                                                }
 *
 * Luau's `T?` becomes `T | nil` (or an optional `name?: T` where a name
 * allows it), `{ T }` becomes `T[]`, and `EnumKeyCode` becomes `Enum.KeyCode`.
 * Deprecated members are left out; deprecated globals (`wait`, `spawn`) stay.
 *
 * luau-lsp resolves `GetService`, `IsA` and `Instance.new` with special cases
 * in its own code. luaut has none, so the same results come from generic
 * signatures over three generated maps: `Services`, `ClassMap` and
 * `CreatableClassMap`.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const LUAU_LSP_COMMIT = "12c95f732f09497d7a5a85e8c448730fd549cebc"
const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(here, "../packages/roblox/index.d.luaut")
// The Lua 5.1 library the output builds on, and the hand-written Luau layer
// copied into the head of the output.
const LUA_LIB = join(here, "../packages/lua/index.d.luaut")
const LUAU_LAYER = join(here, "luau.d.luaut")

// ------------------------------------------------------------
// Input
// ------------------------------------------------------------

const args = process.argv.slice(2)
let commit = LUAU_LSP_COMMIT
let source
if (args[0] === "--commit") commit = args[1]
else if (args[0]) source = readFileSync(args[0], "utf8")
if (source === undefined) {
    const url = `https://raw.githubusercontent.com/JohnnyMorganz/luau-lsp/${commit}/scripts/globalTypes.d.luau`
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    source = await response.text()
}

const metadataLine = source.match(/^--#METADATA#(.*)$/m)
if (!metadataLine) throw new Error("no --#METADATA# line: not a luau-lsp globalTypes file?")
const metadata = JSON.parse(metadataLine[1])
const SERVICES = metadata.SERVICES
const CREATABLE = new Set(metadata.CREATABLE_INSTANCES)

// ------------------------------------------------------------
// Tokens
// ------------------------------------------------------------

function tokenize(text) {
    const tokens = []
    let i = 0
    let line = 1
    const push = (t, v) => tokens.push({ t, v, line })
    while (i < text.length) {
        const c = text[i]
        if (c === "\n") { line++; i++; continue }
        if (c === " " || c === "\t" || c === "\r") { i++; continue }
        if (text.startsWith("--", i)) {
            const end = text.indexOf("\n", i)
            i = end < 0 ? text.length : end
            continue
        }
        if (/[A-Za-z_]/.test(c)) {
            let j = i + 1
            while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++
            push("name", text.slice(i, j))
            i = j
            continue
        }
        if (/[0-9]/.test(c)) {
            let j = i + 1
            while (j < text.length && /[0-9.]/.test(text[j])) j++
            push("number", text.slice(i, j))
            i = j
            continue
        }
        if (c === '"' || c === "'") {
            let j = i + 1
            let value = ""
            while (j < text.length && text[j] !== c) {
                if (text[j] === "\\") { value += text[j + 1]; j += 2; continue }
                value += text[j++]
            }
            push("string", value)
            i = j + 1
            continue
        }
        if (text.startsWith("...", i)) { push("punct", "..."); i += 3; continue }
        if (text.startsWith("->", i)) { push("punct", "->"); i += 2; continue }
        if ("(){}[]<>,:;.?|&=@".includes(c)) { push("punct", c); i++; continue }
        throw new Error(`line ${line}: unexpected character '${c}'`)
    }
    tokens.push({ t: "eof", v: "", line })
    return tokens
}

// ------------------------------------------------------------
// Luau definitions -> a small AST
// ------------------------------------------------------------

class Reader {
    constructor(tokens) {
        this.tokens = tokens
        this.pos = 0
    }
    peek(n = 0) { return this.tokens[this.pos + n] }
    next() { return this.tokens[this.pos++] }
    is(v, n = 0) { const t = this.peek(n); return t.t === "punct" && t.v === v }
    isName(v, n = 0) { const t = this.peek(n); return t.t === "name" && (v === undefined || t.v === v) }
    fail(message) { throw new Error(`line ${this.peek().line}: ${message} (at '${this.peek().v}')`) }
    expect(v) {
        if (!this.is(v)) this.fail(`expected '${v}'`)
        return this.next()
    }
    name() {
        if (!this.isName()) this.fail("expected a name")
        return this.next().v
    }

    /** `@deprecated`, `@[deprecated { use = "x" }]` — only whether one was there matters. */
    attributes() {
        let deprecated = false
        while (this.is("@")) {
            this.next()
            if (this.is("[")) {
                let depth = 0
                do {
                    const t = this.next()
                    if (t.t === "name" && t.v === "deprecated") deprecated = true
                    if (t.t === "punct" && t.v === "[") depth++
                    if (t.t === "punct" && t.v === "]") depth--
                } while (depth > 0)
            } else if (this.name() === "deprecated") {
                deprecated = true
            }
        }
        return deprecated
    }

    /** `<T, U..., V = number, W... = ...any>` */
    generics() {
        const out = []
        if (!this.is("<")) return out
        this.next()
        while (!this.is(">")) {
            const name = this.name()
            const pack = this.is("...") && !!this.next()
            let fallback
            if (this.is("=")) {
                this.next()
                fallback = this.typeOrPack()
            }
            out.push({ name, pack, fallback })
            if (this.is(",")) this.next()
        }
        this.next()
        return out
    }

    type() {
        if (this.is("|")) this.next()
        const parts = [this.intersection()]
        while (this.is("|")) {
            this.next()
            parts.push(this.intersection())
        }
        return parts.length === 1 ? parts[0] : { k: "union", ts: parts }
    }

    intersection() {
        if (this.is("&")) this.next()
        const parts = [this.postfix()]
        while (this.is("&")) {
            this.next()
            parts.push(this.postfix())
        }
        return parts.length === 1 ? parts[0] : { k: "inter", ts: parts }
    }

    postfix() {
        let t = this.primary()
        while (this.is("?")) {
            this.next()
            t = { k: "opt", t }
        }
        return t
    }

    primary() {
        const token = this.peek()
        if (this.is("<")) {
            const generics = this.generics()
            if (!this.is("(")) this.fail("expected '(' after generics")
            const fn = this.parenthesized()
            if (fn.k !== "fn") this.fail("generics on something that is not a function")
            fn.generics = generics
            return fn
        }
        if (this.is("(")) return this.parenthesized()
        if (this.is("{")) return this.table()
        if (this.is("...")) {
            this.next()
            return { k: "variadic", t: this.postfix() }
        }
        if (token.t === "string") {
            this.next()
            return { k: "literal", v: token.v }
        }
        if (token.t === "name") {
            this.next()
            if (token.v === "true" || token.v === "false") return { k: "raw", v: token.v }
            let name = token.v
            while (this.is(".") && this.isName(undefined, 1)) {
                this.next()
                name += "." + this.next().v
            }
            let typeArgs
            if (this.is("<")) {
                this.next()
                typeArgs = []
                while (!this.is(">")) {
                    typeArgs.push(this.typeOrPack())
                    if (this.is(",")) this.next()
                }
                this.next()
            }
            if (this.is("...")) {
                this.next()
                return { k: "genericPack", name }
            }
            return { k: "name", name, typeArgs }
        }
        this.fail("expected a type")
    }

    /** A type argument or return position, where `()` and `(A, B)` are packs. */
    typeOrPack() {
        return this.type()
    }

    /** `(...)`: a function type when `->` follows, a pack when it holds other
     *  than one plain type, otherwise just parentheses. */
    parenthesized() {
        this.expect("(")
        const params = []
        let vararg
        while (!this.is(")")) {
            if (this.is("...")) {
                this.next()
                if (this.is(":")) this.next()
                vararg = this.type()
            } else if (this.isName() && this.is(":", 1)) {
                const name = this.next().v
                this.next()
                params.push({ name, t: this.type() })
            } else {
                params.push({ t: this.type() })
            }
            if (this.is(",")) this.next()
            else break
        }
        this.expect(")")
        if (this.is("->")) {
            this.next()
            return { k: "fn", generics: [], params, vararg, ret: this.type() }
        }
        if (params.length === 1 && !params[0].name && !vararg) return { k: "paren", t: params[0].t }
        return { k: "pack", ts: params.map(p => p.t), vararg }
    }

    table() {
        this.expect("{")
        const props = []
        let indexer
        let array
        while (!this.is("}")) {
            if (this.is("[")) {
                this.next()
                const key = this.type()
                this.expect("]")
                this.expect(":")
                indexer = { key, value: this.type() }
            } else if (this.isName() && this.is(":", 1)) {
                const name = this.next().v
                this.next()
                props.push({ name, t: this.type() })
            } else {
                array = this.type()
            }
            if (this.is(",") || this.is(";")) this.next()
            else break
        }
        this.expect("}")
        if (array && !props.length && !indexer) return { k: "array", t: array }
        return { k: "table", props, indexer }
    }

    /** `(self, a: T, b: U?, ...: V)` of a `function` declaration. */
    params() {
        this.expect("(")
        const params = []
        let vararg
        while (!this.is(")")) {
            if (this.is("...")) {
                this.next()
                vararg = this.is(":") ? (this.next(), this.type()) : { k: "name", name: "any" }
            } else {
                const name = this.name()
                const t = this.is(":") ? (this.next(), this.type()) : undefined
                params.push({ name, t })
            }
            if (this.is(",")) this.next()
            else break
        }
        this.expect(")")
        return { params, vararg }
    }

    /** `function Name<G>(params): R` — the return type is optional. */
    functionDeclaration() {
        const name = this.name()
        const generics = this.generics()
        const { params, vararg } = this.params()
        const ret = this.is(":") ? (this.next(), this.type()) : { k: "pack", ts: [] }
        return { name, fn: { k: "fn", generics, params, vararg, ret } }
    }

    program() {
        const statements = []
        while (this.peek().t !== "eof") {
            const deprecated = this.attributes()
            if (this.isName("export")) this.next()
            if (this.isName("type")) {
                this.next()
                const name = this.name()
                const generics = this.generics()
                this.expect("=")
                statements.push({ k: "alias", name, generics, t: this.type(), deprecated })
            } else if (this.isName("declare")) {
                this.next()
                if (this.isName("extern") && this.isName("type", 1)) {
                    this.next()
                    this.next()
                    statements.push(this.externType(deprecated))
                } else if (this.isName("function")) {
                    this.next()
                    statements.push({ k: "function", ...this.functionDeclaration(), deprecated })
                } else {
                    const name = this.name()
                    this.expect(":")
                    statements.push({ k: "value", name, t: this.type(), deprecated })
                }
            } else {
                this.fail("expected a declaration")
            }
        }
        return statements
    }

    externType(deprecated) {
        const name = this.name()
        const superclass = this.isName("extends") ? (this.next(), this.name()) : undefined
        if (!this.isName("with")) this.fail("expected 'with'")
        this.next()
        const members = []
        while (!this.isName("end")) {
            const memberDeprecated = this.attributes()
            if (this.isName("function")) {
                this.next()
                const { name: memberName, fn } = this.functionDeclaration()
                members.push({ kind: "method", name: memberName, fn, deprecated: memberDeprecated })
            } else if (this.is("[")) {
                this.next()
                const key = this.type()
                this.expect("]")
                this.expect(":")
                members.push({ kind: "indexer", key, value: this.type() })
            } else {
                const memberName = this.name()
                this.expect(":")
                members.push({ kind: "property", name: memberName, t: this.type(), deprecated: memberDeprecated })
            }
        }
        this.next()
        return { k: "class", name, superclass, members, deprecated }
    }
}

const statements = new Reader(tokenize(source.replace(/^--#METADATA#.*$/m, ""))).program()

// ------------------------------------------------------------
// What the declarations are
// ------------------------------------------------------------

const classes = new Map(statements.filter(s => s.k === "class").map(s => [s.name, s]))
const enumList = statements.find(s => s.k === "alias" && s.name === "ENUM_LIST")
if (!enumList) throw new Error("no ENUM_LIST")
const enumTable = enumList.t.k === "inter" ? enumList.t.ts[0] : enumList.t
const ENUMS = new Set(enumTable.props.map(p => p.name))

const extendsFrom = (name, ancestor) => {
    for (let c = classes.get(name); c; c = classes.get(c.superclass)) if (c.name === ancestor) return true
    return false
}
const isObjectClass = name => extendsFrom(name, "Object")
const isEnumClass = name => name === "Enum" || name === "EnumItem" || name === "Enums" || enumClassName(name) !== undefined

/** `EnumKeyCode` -> `Enum.KeyCode`, `EnumKeyCode_INTERNAL` -> `Enum.KeyCode_INTERNAL`. */
function enumClassName(name) {
    const m = /^Enum(\w+?)(_INTERNAL)?$/.exec(name)
    return m && ENUMS.has(m[1]) ? `Enum.${m[1]}${m[2] ?? ""}` : undefined
}

// Lua declares these and the Luau layer is written into this same file, so a
// generated declaration of the same name would only repeat them.
const luauLayer = readFileSync(LUAU_LAYER, "utf8")
const alreadyDeclared = readFileSync(LUA_LIB, "utf8") + luauLayer
const LUAU_VALUES = new Set([...alreadyDeclared.matchAll(/^declare (?:function )?([A-Za-z_]\w*)/gm)].map(m => m[1]))
const LUAU_TYPES = new Set([...alreadyDeclared.matchAll(/^type ([A-Za-z_]\w*)/gm)].map(m => m[1]))

// ------------------------------------------------------------
// AST -> luaut
// ------------------------------------------------------------

const PRIMITIVE_NAMES = { userdata: "unknown", vector: "unknown" }

function typeName(name) {
    if (name === "ENUM_LIST") return "Enums"
    return enumClassName(name) ?? PRIMITIVE_NAMES[name] ?? name
}

/** `ctx` says what surrounds the type: "top", "member" (of a union or
 *  intersection), or "atom" (an array element, or before `| nil`). */
function emit(t, ctx = "top") {
    const wrap = (text, needs) => (needs ? `(${text})` : text)
    switch (t.k) {
        case "name": {
            const args = t.typeArgs
            if (!args) return typeName(t.name)
            // `RBXScriptSignal<>` is the empty pack.
            if (!args.length) return `${typeName(t.name)}<()>`
            return `${typeName(t.name)}<${args.map(a => emitPackItem(a)).join(", ")}>`
        }
        case "raw": return t.v
        case "literal": return JSON.stringify(t.v)
        case "opt": {
            if (t.t.k === "opt") return emit(t.t, ctx)
            return wrap(`${emit(t.t, "member")} | nil`, ctx !== "top")
        }
        case "union": return wrap(t.ts.map(x => emit(x, "member")).join(" | "), ctx !== "top")
        case "inter": return wrap(t.ts.map(x => emit(x, "member")).join(" & "), ctx !== "top")
        case "paren": return emit(t.t, ctx)
        case "array": return `${emit(t.t, "atom")}[]`
        case "table": {
            const parts = t.props.map(p => property(p.name, p.t))
            if (t.indexer) parts.push(`[${emit(t.indexer.key)}]: ${emit(t.indexer.value)}`)
            return parts.length ? `{ ${parts.join(", ")} }` : "{}"
        }
        case "fn": return wrap(functionType(t), ctx !== "top")
        case "pack": return emitPack(t)
        case "variadic": return `...${emit(t.t, "atom")}`
        case "genericPack": return `${t.name}...`
    }
    throw new Error(`cannot emit ${JSON.stringify(t)}`)
}

function emitPackItem(t) {
    return t.k === "pack" || t.k === "variadic" || t.k === "genericPack" ? emit(t) : emit(t)
}

function emitPack(t) {
    const items = t.ts.map(x => emit(x))
    if (t.vararg) items.push(`...${emit(t.vararg, "atom")}`)
    return `(${items.join(", ")})`
}

/** Words luaut reserves that Luau does not. A parameter name in a type is only
 *  a label, so one of these gets an underscore. */
const LUAUT_KEYWORDS = new Set(["const", "let", "import", "export", "from", "as"])

/** `name: T`, or `name?: T` for a `T?` — an optional member may be left out. */
function property(rawName, t) {
    const name = LUAUT_KEYWORDS.has(rawName) ? `${rawName}_` : rawName
    return t.k === "opt" ? `${name}?: ${emit(t.t)}` : `${name}: ${emit(t)}`
}

function functionType(fn, self, arrow = " -> ") {
    const generics = fn.generics.length
        ? `<${fn.generics.map(g => `${g.name}${g.pack ? "..." : ""}${g.fallback ? ` = ${emit(g.fallback)}` : ""}`).join(", ")}>`
        : ""
    const params = []
    fn.params.forEach((p, i) => {
        if (p.t?.k === "genericPack") {
            params.push(emit(p.t))
            return
        }
        const name = p.name ?? `arg${i + 1}`
        if (name === "self" && !p.t) {
            params.push(`self: ${self ?? "any"}`)
            return
        }
        params.push(property(name, p.t ?? { k: "name", name: "any" }))
    })
    if (fn.vararg) {
        params.push(fn.vararg.k === "genericPack" ? emit(fn.vararg) : `...${emit(fn.vararg, "atom")}`)
    }
    return `${generics}(${params.join(", ")})${arrow}${returnType(fn.ret)}`
}

function returnType(t) {
    switch (t.k) {
        case "pack":
        case "genericPack":
        case "variadic":
        case "name":
        case "literal":
        case "raw":
        case "array":
        case "table":
            return emit(t)
        default:
            // A union, an intersection or a function, as one returned value.
            return `(${emit(t)})`
    }
}

// ------------------------------------------------------------
// Special members: what luau-lsp does in code, done with the maps
// ------------------------------------------------------------

const CLASS_LOOKUPS = {
    FindFirstChildOfClass: "(self: Instance, className: K) -> ClassMap[K] | nil",
    FindFirstChildWhichIsA: "(self: Instance, className: K, recursive?: boolean) -> ClassMap[K] | nil",
    FindFirstAncestorOfClass: "(self: Instance, className: K) -> ClassMap[K] | nil",
    FindFirstAncestorWhichIsA: "(self: Instance, className: K) -> ClassMap[K] | nil",
}

// A child is looked up by name, and the caller knows what it expects to
// find: `folder:FindFirstChild<Folder>("Sub")`. `Instance` is what it is
// without saying, so code that names no type keeps working.
const CHILD_LOOKUPS = {
    FindFirstChild: ["(self: Instance, name: string, recursive?: boolean) -> T | nil"],
    FindFirstAncestor: ["(self: Instance, name: string) -> T | nil"],
    FindFirstDescendant: ["(self: Instance, name: string) -> T | nil"],
    WaitForChild: [
        "(self: Instance, name: string) -> T",
        "(self: Instance, name: string, timeout: number) -> T | nil",
    ],
}

function memberOverride(className, member) {
    if (member.kind !== "method") return undefined
    if (member.name === "IsA" && className === "Object") {
        return "IsA: <K extends keyof ClassMap>(self: Object, className: K) -> self is ClassMap[K]"
    }
    if (className === "Instance" && CLASS_LOOKUPS[member.name]) {
        return `${member.name}: <K extends keyof ClassMap>${CLASS_LOOKUPS[member.name]}`
    }
    if (className === "Instance" && CHILD_LOOKUPS[member.name]) {
        return CHILD_LOOKUPS[member.name]
            .map(signature => `${member.name}: <T = Instance>${signature}`)
            .join(",\n    ")
    }
    if (className === "ServiceProvider" && member.name === "GetService") {
        return "GetService: <K extends keyof Services>(self: ServiceProvider, className: K) -> Services[K]"
    }
    if (className === "ServiceProvider" && member.name === "FindService") {
        return "FindService: <K extends keyof Services>(self: ServiceProvider, className: K) -> Services[K] | nil"
    }
    return undefined
}

// ------------------------------------------------------------
// Output
// ------------------------------------------------------------

const out = []
const line = text => out.push(text)

line(`-- Roblox type definitions for luaut: every class, enum, data type and global.
--
-- GENERATED by scripts/generate-roblox.mjs — do not edit by hand. Regenerate
-- instead; the generator is where changes belong.
--
-- Source: luau-lsp's globalTypes.d.luau at commit ${commit}
-- (https://github.com/JohnnyMorganz/luau-lsp), itself generated from the
-- Roblox API dump. luau-lsp is MIT licensed, Copyright (c) 2022
-- JohnnyMorganz; the full notice is in THIRD_PARTY_NOTICES.md next to this
-- file.
--
-- Every Roblox type is a \`declare class\`: nominal, the way the engine sees it.
-- A \`Part\` is an \`Instance\` because it extends one, and a table is never a
-- \`Part\`. Classes are not tables, so \`typeof(part)\` is "Instance".
--
-- \`inst:IsA("Model")\`, \`game:GetService("Players")\` and \`Instance.new("Part")\`
-- are generic signatures over the maps at the end of this file: \`K\` infers the
-- string literal that was passed, and the map gives back its class.
--
-- The file opens with what Luau adds to Lua 5.1 (\`typeof\`, \`buffer\`, \`bit32\`,
-- ...), copied from scripts/luau.d.luaut — Luau is Roblox's, so they ship
-- together. The Lua 5.1 standard library underneath is \`@luaut/lua\`.
`)

// The Luau layer, verbatim.
line(luauLayer.trimEnd())
line("")

let skipped = 0
const emitClass = cls => {
    const name = typeName(cls.name)
    const head = `declare class ${name}${cls.superclass ? ` extends ${typeName(cls.superclass)}` : ""}`
    const body = []
    const overridden = new Set()
    // `Enums` is the `Enum` global: the enum list plus `GetEnums`.
    for (const member of cls.members) {
        if (member.deprecated) { skipped++; continue }
        const override = memberOverride(cls.name, member)
        if (override) {
            // A name the dump declares twice (`WaitForChild`) is written once.
            if (!overridden.has(member.name)) {
                overridden.add(member.name)
                body.push(override)
            }
            continue
        }
        if (member.kind === "indexer") body.push(`[${emit(member.key)}]: ${emit(member.value)}`)
        else if (member.kind === "property") body.push(`${member.name}: ${emit(member.t)}`)
        else body.push(`${member.name}: ${functionType(member.fn, name)}`)
    }
    // Scripts reach a service as a child of `game` as often as through
    // `GetService`: `game.ReplicatedStorage`.
    if (cls.name === "DataModel") {
        const taken = new Set(cls.members.map(m => m.name))
        for (const service of SERVICES) {
            if (classes.has(service) && !taken.has(service)) body.push(`${service}: ${service}`)
        }
    }
    line(body.length ? `${head} {\n${body.map(b => `    ${b},`).join("\n")}\n}` : `${head} {}`)
}

for (const statement of statements) {
    switch (statement.k) {
        case "alias": {
            if (statement.name === "ENUM_LIST") {
                const members = enumTable.props.map(p => `    ${p.name}: ${emit(p.t)},`)
                line(`declare class Enums {\n${members.join("\n")}\n    GetEnums: (self: Enums) -> Enum[],\n}`)
                break
            }
            if (LUAU_TYPES.has(statement.name)) break
            const generics = statement.generics.length
                ? `<${statement.generics.map(g => `${g.name}${g.pack ? "..." : ""}${g.fallback ? ` = ${emit(g.fallback)}` : ""}`).join(", ")}>`
                : ""
            line(`type ${statement.name}${generics} = ${emit(statement.t)}`)
            break
        }
        case "class":
            // `Enums` (`GetEnums`) is merged into the enum list above.
            if (statement.name === "Enums") break
            emitClass(statement)
            break
        case "value": {
            if (LUAU_VALUES.has(statement.name)) break
            if (statement.name === "Instance") {
                line(`declare Instance: {
    new: <K extends keyof CreatableClassMap>(className: K, parent?: Instance) -> CreatableClassMap[K],
    fromExisting: <T extends Instance>(existingInstance: T) -> T,
}`)
                break
            }
            line(`declare ${statement.name}: ${emit(statement.t)}`)
            break
        }
        case "function": {
            if (LUAU_VALUES.has(statement.name)) break
            line(`declare function ${statement.name}${functionType(statement.fn, undefined, ": ")}`)
            break
        }
    }
}

// The maps behind `IsA`, `GetService` and `Instance.new`.
const objectClasses = [...classes.keys()].filter(isObjectClass).sort()
const map = (name, keys) => line(`type ${name} = {\n${keys.map(k => `    ${k}: ${k},`).join("\n")}\n}`)
line("\n-- Every class `IsA` and `FindFirstChildWhichIsA` can name.")
map("ClassMap", objectClasses)
line("\n-- The services `GetService` can name.")
map("Services", SERVICES.filter(s => classes.has(s)).sort())
line("\n-- The classes `Instance.new` can create.")
map("CreatableClassMap", [...CREATABLE].filter(c => classes.has(c)).sort())

// `type()` / `typeof()`: every class is userdata; `typeof` names data types.
const dataTypes = [...classes.keys()].filter(n => !isObjectClass(n) && !isEnumClass(n)).sort()
line(`
-- \`type()\` is "userdata" for every Roblox type; \`typeof()\` names the data
-- type, or says "Instance", "EnumItem", ... These add to the overloads in
-- the Luau layer above, and a class is never a table, so none of them is
-- "table".`)
line(`declare function type(value: ${[...dataTypes, "Object", "EnumItem", "Enum", "Enums"].join(" | ")}): "userdata"`)
for (const name of dataTypes) line(`declare function typeof(value: ${name}): ${JSON.stringify(name)}`)
line(`declare function typeof(value: Instance): "Instance"`)
line(`declare function typeof(value: Object): "Object"`)
line(`declare function typeof(value: EnumItem): "EnumItem"`)
line(`declare function typeof(value: Enum): "Enum"`)
line(`declare function typeof(value: Enums): "Enums"`)

writeFileSync(OUT, out.join("\n") + "\n")
console.log(`wrote ${OUT}: ${classes.size} classes (${objectClasses.length} Object classes, ${ENUMS.size} enums, ${dataTypes.length} data types), ${SERVICES.length} services, ${CREATABLE.size} creatable; ${skipped} deprecated members left out`)
