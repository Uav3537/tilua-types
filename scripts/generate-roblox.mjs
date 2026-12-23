#!/usr/bin/env node
/**
 * Generates packages/roblox/index.d.tilua — the whole Roblox API — from the
 * definitions luau-lsp generates out of the Roblox API dump.
 *
 *   node scripts/generate-roblox.mjs            # the pinned luau-lsp commit
 *   node scripts/generate-roblox.mjs <file>     # a local globalTypes.d.luau
 *   node scripts/generate-roblox.mjs --commit <sha>
 *   node scripts/generate-roblox.mjs --docs <file>  # a local api-docs en-us.json
 *
 * The `@desc`, `@param` and `@returns` tags are Roblox's API reference
 * (scripts/roblox-docs.mjs), matched to each declaration by name.
 *
 * luau-lsp's file is written in Luau's definition syntax. This script reads
 * that syntax and writes the same declarations in tilua's:
 *
 *   declare extern type Part extends BasePart with     declare class Part extends BasePart {
 *       Shape: EnumPartType                      ->         Shape: Enum.PartType,
 *       function Resize(self, n: EnumNormalId,             Resize: (self: Part, n: Enum.NormalId,
 *                       d: number): boolean                         d: number) => boolean,
 *   end                                                }
 *
 * Luau's `T?` becomes `T | nil` (or an optional `name?: T` where a name
 * allows it), `{ T }` becomes `T[]`, and `EnumKeyCode` becomes `Enum.KeyCode`.
 *
 * Luau's packs are tilua's arrays. Several results are a tuple — `(A, B)`
 * becomes `[A, B]`, which the package's lowering gathers into the array it is
 * (`runtime/roblox.luau`'s `values`) — or an object, where
 * packages/roblox/results.mjs names them; none is `nil`, and `...any` is one
 * `any`.
 * `...: T` is a rest parameter, `...args: T[]`, and a pack parameter `T...` a
 * tuple type parameter, `T extends unknown[]`, taken as `...args: T`: a
 * `RBXScriptSignal<[BasePart]>` connects a `(part: BasePart) => void`.
 *
 * A deprecated member stays — `Humanoid:LoadAnimation`, `Model:SetPrimaryPartCFrame`
 * and the rest still run, and a script using one should not be told the member
 * does not exist. It is marked `@deprecated`, with what to use instead where the
 * API says. Only the lowercase spellings from Roblox's early API
 * (`findFirstChild`, `isA`, `CFrame.inverse`) are left out: each is another
 * name for a member written the current way. Deprecated globals (`wait`,
 * `spawn`) stay too, marked the same way.
 *
 * luau-lsp resolves `GetService`, `IsA` and `Instance.new` with special cases
 * in its own code. tilua has none, so the same results come from generic
 * signatures over three generated maps: `Services`, `ClassMap` and
 * `CreatableClassMap`.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { STANDARD_LIBRARY_SOURCE } from "@tilua/parser"
import { RESULTS } from "../packages/roblox/results.mjs"
import { createDocs } from "./roblox-docs.mjs"

const LUAU_LSP_COMMIT = "12c95f732f09497d7a5a85e8c448730fd549cebc"
// Roblox-Client-Tracker, engine 0.751.0.7511587.
const API_DOCS_COMMIT = "ddcf74d555ced9240abd534f421ea8d9449a86e2"
const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(here, "../packages/roblox/index.d.tilua")
// The Lua 5.1 library the output builds on, and the hand-written Luau layer
// copied into the head of the output.
const LUAU_LAYER = join(here, "../packages/luau/index.d.tilua")

// ------------------------------------------------------------
// Input
// ------------------------------------------------------------

const args = process.argv.slice(2)
const docsFlag = args.indexOf("--docs")
const docsFile = docsFlag < 0 ? undefined : args.splice(docsFlag, 2)[1]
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

async function apiDocs() {
    if (docsFile) return readFileSync(docsFile, "utf8")
    const url = `https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/${API_DOCS_COMMIT}/api-docs/en-us.json`
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    return response.text()
}
const docs = createDocs(JSON.parse(await apiDocs()))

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

    /** `@deprecated`, `@[deprecated { use = "x" }]`: `undefined`, or what it
     *  says to use. */
    attributes() {
        let deprecated
        while (this.is("@")) {
            this.next()
            if (this.is("[")) {
                let depth = 0
                let use = false
                do {
                    const t = this.next()
                    if (t.t === "name" && t.v === "deprecated") deprecated ??= {}
                    if (t.t === "name" && t.v === "use") use = true
                    else if (use && t.t === "string") deprecated = { use: t.v }
                    if (t.t === "punct" && t.v === "[") depth++
                    if (t.t === "punct" && t.v === "]") depth--
                } while (depth > 0)
            } else if (this.name() === "deprecated") {
                deprecated ??= {}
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
// Aliases whose parameters are a pack: `RBXScriptSignal<T...>`. Their
// arguments are written as the one tuple they are.
const PACK_ALIASES = new Set(statements.filter(s => s.k === "alias" && s.generics.some(g => g.pack)).map(s => s.name))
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

// Lua's standard library and @tilua-types/luau, which this library loads
// first, declare these: a generated declaration of the same name would only
// repeat them.
const luauLayer = readFileSync(LUAU_LAYER, "utf8")
const alreadyDeclared = STANDARD_LIBRARY_SOURCE + luauLayer
const LUAU_VALUES = new Set([...alreadyDeclared.matchAll(/^declare (?:function )?([A-Za-z_]\w*)/gm)].map(m => m[1]))
const LUAU_TYPES = new Set([...alreadyDeclared.matchAll(/^type ([A-Za-z_]\w*)/gm)].map(m => m[1]))

// ------------------------------------------------------------
// AST -> tilua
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
            // A pack parameter's arguments are one tuple: `Signal<A, B>` is
            // `Signal<[A, B]>`, and `Signal<>` is `Signal<[]>`.
            if (PACK_ALIASES.has(t.name)) return `${typeName(t.name)}<${asTuple(args)}>`
            return `${typeName(t.name)}<${args.map(a => emit(a)).join(", ")}>`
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
        case "pack": return asTuple([t])
        case "variadic": return `${emit(t.t, "atom")}[]`
        case "genericPack": return t.name
    }
    throw new Error(`cannot emit ${JSON.stringify(t)}`)
}

/** Luau's pack — written out as `(A, B, ...C)`, as a pack parameter `T...`,
 *  or as the arguments a pack parameter was given — as tilua's tuple. */
function asTuple(items) {
    if (items.length === 1) {
        const [only] = items
        if (only.k === "genericPack") return only.name
        if (only.k === "variadic") return `${emit(only.t, "atom")}[]`
        if (only.k === "pack") {
            const elements = only.ts.map(x => emit(x))
            if (only.vararg) elements.push(`...${emit(only.vararg, "atom")}[]`)
            return `[${elements.join(", ")}]`
        }
    }
    return `[${items.map(x => emit(x)).join(", ")}]`
}

/** A generic parameter: a pack parameter is a tuple type parameter — where
 *  it stands for arguments. One that only ever says what something returns
 *  (`task.spawn`'s `R...`) is any one value, and needs no constraint. */
function generic(g, fn) {
    if (g.pack && (!fn || takesAsArguments(fn, g.name))) {
        return `${g.name} extends unknown[]${g.fallback ? ` = ${asTuple([g.fallback])}` : ""}`
    }
    return `${g.name}${g.fallback ? ` = ${g.pack ? asTuple([g.fallback]) : emit(g.fallback)}` : ""}`
}

/** Is the pack `name` written where arguments go anywhere in `fn` — its own
 *  parameters, or a callback's? */
function takesAsArguments(fn, name) {
    const found = (t, asArguments) => {
        if (!t || typeof t !== "object") return false
        if (t.k === "genericPack") return asArguments && t.name === name
        if (t.k === "fn") {
            return t.params.some(p => found(p.t, true)) || found(t.vararg, true) || found(t.ret, false)
        }
        return Object.values(t).some(v => Array.isArray(v) ? v.some(x => found(x, asArguments)) : found(v, asArguments))
    }
    return found(fn, false)
}

/** `(self, ...: T) -> ...T` — `CFrame:ToWorldSpace` and its kind, which do
 *  one thing to each value given. tilua has one value where Luau has several,
 *  so it is written the way it is nearly always called: one in, one out. */
function mapsEach(fn, self) {
    const [first, ...others] = fn.params
    if (others.length || first?.name !== "self" || !fn.vararg || fn.ret.k !== "variadic") return undefined
    const element = emit(fn.vararg, "atom")
    if (element !== emit(fn.ret.t, "atom")) return undefined
    // `(self, ...: any) -> ...any` passes values through, not maps them:
    // `RemoteFunction:InvokeServer` and `BindableFunction:Invoke` take any
    // number of arguments.
    if (element === "any" || element === "unknown") return undefined
    return `(self: ${self}, value: ${element}) => ${element}`
}

/** Words tilua reserves that Luau does not. A parameter name in a type is only
 *  a label, so one of these gets an underscore. */
const TILUA_KEYWORDS = new Set(["const", "let", "import", "export", "from", "as"])

/** `name: T`, or `name?: T` for a `T?` — an optional member may be left out. */
function property(rawName, t) {
    const name = TILUA_KEYWORDS.has(rawName) ? `${rawName}_` : rawName
    return t.k === "opt" ? `${name}?: ${emit(t.t)}` : `${name}: ${emit(t)}`
}

/** How deep in a function type the one being written is: a function type
 *  inside another — a callback, an iterator a method returns — is called or
 *  answered by Luau itself, with no lowering in between. */
let functionDepth = 0

function functionType(fn, self, arrow = " => ") {
    const several = functionDepth > 0
    functionDepth++
    try {
        return functionTypeText(fn, self, arrow, several)
    } finally {
        functionDepth--
    }
}

function functionTypeText(fn, self, arrow, several) {
    const generics = fn.generics.length ? `<${fn.generics.map(g => generic(g, fn)).join(", ")}>` : ""
    const params = []
    fn.params.forEach((p, i) => {
        // `(A...) -> R`: the pack is the rest of the parameters.
        if (p.t?.k === "genericPack") {
            params.push(`...args: ${p.t.name}`)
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
        params.push(fn.vararg.k === "genericPack" ? `...args: ${fn.vararg.name}` : `...args: ${emit(fn.vararg, "atom")}[]`)
    }
    return `${generics}(${params.join(", ")})${arrow}${several ? severalValues(fn.ret) ?? returnType(fn.ret) : returnType(fn.ret)}`
}

/** Several results of a function Luau calls or answers itself — a
 *  `transformFunction` handed to `UpdateAsync`, the step `__iter` returns —
 *  as several values, `...[A, B?]`: Luau reads them as the values they are,
 *  and an array would be one value to it. The places that may be left out
 *  at the end are optional, so a callback that returns one value fits. */
function severalValues(t) {
    // `task.spawn`'s `(A...) -> R...`: what the callback returns is nobody's,
    // and `R` is any one value (see `generic`).
    if (t.k === "genericPack") return t.name
    if (t.k !== "pack" || t.ts.length + (t.vararg ? 1 : 0) < 2) return undefined
    const elements = t.ts.map(x => emit(x))
    for (let i = t.ts.length - 1; i > 0 && t.ts[i].k === "opt"; i--) elements[i] = `${emit(t.ts[i].t, "atom")}?`
    if (t.vararg) elements.push(`...${emit(t.vararg, "atom")}[]`)
    return `...[${elements.join(", ")}]`
}

/** One value, as tilua returns: nothing is `void`, several a tuple, and a
 *  varying number of `any` one `any` — what a call is almost always used as. */
function returnType(t) {
    if (t.k === "pack" && !t.ts.length && !t.vararg) return "void"
    // The API dump writes a method that returns nothing as `: nil`.
    if (t.k === "name" && t.name === "nil") return "void"
    if (t.k === "variadic") {
        const element = emit(t.t, "atom")
        return element === "any" || element === "unknown" ? element : `[...${element}[]]`
    }
    switch (t.k) {
        // What a signal hands over. One argument is that value: tilua only
        // gathers several, and `...any` is one `any` here too.
        case "genericPack": {
            const pack = emit(t)
            return `${pack} extends [] ? void : ${pack} extends [infer V] ? V : any[] extends ${pack} ? any : ${pack}`
        }
        case "pack":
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
    FindFirstChildOfClass: "(self: Instance, className: K) => ClassMap[K] | nil",
    FindFirstChildWhichIsA: "(self: Instance, className: K, recursive?: boolean) => ClassMap[K] | nil",
    FindFirstAncestorOfClass: "(self: Instance, className: K) => ClassMap[K] | nil",
    FindFirstAncestorWhichIsA: "(self: Instance, className: K) => ClassMap[K] | nil",
}

// A child is looked up by name, and the caller knows what it expects to
// find: `folder:FindFirstChild<Folder>("Sub")`. `Instance` is what it is
// without saying, so code that names no type keeps working.
const CHILD_LOOKUPS = {
    FindFirstChild: ["(self: Instance, name: string, recursive?: boolean) => T | nil"],
    FindFirstAncestor: ["(self: Instance, name: string) => T | nil"],
    FindFirstDescendant: ["(self: Instance, name: string) => T | nil"],
    WaitForChild: [
        "(self: Instance, name: string) => T",
        "(self: Instance, name: string, timeout: number) => T | nil",
    ],
}

// Globals luau-lsp leaves as `any` that have a shape. `shared` is a table
// every script sees, as `_G` is, and is typed as the standard library types `_G`.
const VALUE_OVERRIDES = {
    shared: "{ [string]: unknown }",
}

/** Classes whose members carry a value the program chooses, as generic
 *  classes: what an `ObjectValue` holds, what a `BindableEvent` carries. A
 *  class named without arguments takes the defaults — what the dump says —
 *  so `Instance.new("ObjectValue")` and `IsA` are as before, and
 *  `ObjectValue<Model>` says which. Each parameter only read out of the class
 *  is covariant: an `ObjectValue<Model>` is an `ObjectValue`.
 *
 *  A remote is not one of them. What crosses the network is whatever the
 *  other side sent — an exploiter's table where a number was promised — so
 *  a remote's arguments stay `unknown` (`REMOTE_MEMBERS`), to be checked. */
const literalValue = type => ({
    params: `<T extends ${type} = ${type}>`,
    members: {
        Value: "Value: T",
        Changed: "Changed: RBXScriptSignal<[T]>",
    },
})
const GENERIC_CLASSES = {
    ObjectValue: {
        params: "<T extends Instance = Instance>",
        members: {
            Value: "Value: T | nil",
            Changed: "Changed: RBXScriptSignal<[T | nil]>",
        },
    },
    // `StringValue<"Idle" | "Run">` narrows what it holds to a few literals;
    // the bound keeps it the value's own type, so `StringValue<number>` is an
    // error. The same for the other values a literal can name.
    StringValue: literalValue("string"),
    BoolValue: literalValue("boolean"),
    IntValue: literalValue("number"),
    NumberValue: literalValue("number"),
    BindableEvent: {
        params: "<A extends unknown[] = any[]>",
        members: {
            Event: "Event: RBXScriptSignal<A>",
            Fire: "Fire: (self: BindableEvent<A>, ...args: A) => void",
        },
    },
    BindableFunction: {
        params: "<A extends unknown[] = any[], R = any>",
        members: {
            OnInvoke: "OnInvoke: (...args: A) => R",
            Invoke: "Invoke: (self: BindableFunction<A, R>, ...args: A) => R",
        },
    },
}

/** What a remote hands over is `unknown`: it came from the other side. What
 *  it sends may be anything. */
const REMOTE_EVENT_MEMBERS = self => ({
    OnClientEvent: "OnClientEvent: RBXScriptSignal<unknown[]>",
    OnServerEvent: "OnServerEvent: RBXScriptSignal<[Player, ...unknown[]]>",
    FireAllClients: `FireAllClients: (self: ${self}, ...args: unknown[]) => void`,
    FireClient: `FireClient: (self: ${self}, player: Player, ...args: unknown[]) => void`,
    FireServer: `FireServer: (self: ${self}, ...args: unknown[]) => void`,
})
const REMOTE_MEMBERS = {
    RemoteEvent: REMOTE_EVENT_MEMBERS("RemoteEvent"),
    UnreliableRemoteEvent: REMOTE_EVENT_MEMBERS("UnreliableRemoteEvent"),
    RemoteFunction: {
        OnClientInvoke: "OnClientInvoke: (...args: unknown[]) => unknown",
        OnServerInvoke: "OnServerInvoke: (player: Player, ...args: unknown[]) => unknown",
        RemoteOnInvokeClient: "RemoteOnInvokeClient: RBXScriptSignal<[number, ...unknown[]]>",
        RemoteOnInvokeServer: "RemoteOnInvokeServer: RBXScriptSignal<[number, Player, ...unknown[]]>",
        RemoteOnInvokeSuccess: "RemoteOnInvokeSuccess: RBXScriptSignal<[number, ...unknown[]]>",
        InvokeClient: "InvokeClient: (self: RemoteFunction, player: Player, ...args: unknown[]) => unknown",
        InvokeServer: "InvokeServer: (self: RemoteFunction, ...args: unknown[]) => unknown",
    },
}

function memberOverride(className, member) {
    const fixed = GENERIC_CLASSES[className]?.members[member.name] ?? REMOTE_MEMBERS[className]?.[member.name]
    if (fixed) return fixed
    if (member.kind !== "method") return undefined
    if (member.name === "IsA" && className === "Object") {
        return "IsA: <K extends keyof ClassMap>(self: Object, className: K) => self is ClassMap[K]"
    }
    // A copy is what it was copied from: `module:Clone()` is a `ModuleScript`.
    // `self` is the generic, so the receiver is what binds it.
    if (className === "Instance" && member.name === "Clone") {
        return "Clone: <T extends Instance>(self: T) => T"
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
        return "GetService: <K extends keyof Services>(self: ServiceProvider, className: K) => Services[K]"
    }
    if (className === "ServiceProvider" && member.name === "FindService") {
        return "FindService: <K extends keyof Services>(self: ServiceProvider, className: K) => Services[K] | nil"
    }
    // The properties a tween animates are the instance's own: `Transparency`
    // of a part is a number, and a part has no `Text`.
    // `JSONEncode(function(marker) ...)`: what the function builds, with
    // `marker.null` and `marker.undefined` where a table cannot hold them.
    // The lowering sends both through the language's JSON (runtime/roblox.luau).
    if (className === "HttpService" && (member.name === "JSONEncode" || member.name === "JSONEncodeAsync")) {
        return `${member.name}: (self: HttpService, input: JSONInput | ((marker: JSONMarkers) => unknown)) => string`
    }
    if (className === "TweenService" && member.name === "Create") {
        return "Create: <T extends Instance>(self: TweenService, instance: T, tweenInfo: TweenInfo, propertyTable: TweenProperties<T>) => Tween"
    }
    return undefined
}

/** What this library adds to Roblox's API: written here, not generated. The
 *  runtime that does it is runtime/roblox.luau, reached through the
 *  lowering's `globalValue`. */
const ADDITIONS = `
type JSONNull = { readonly __json: "null" }
type JSONUndefined = { readonly __json: "undefined" }

@desc --[[
    What \`HttpService:JSONEncode(function(marker) ...)\` hands its function: the
    two values JSON has that a table cannot hold, to put where they go.
    \`marker.null\` is written \`null\`. \`marker.undefined\` is JavaScript's: an
    object's key that holds it is left out, and in an array it is \`null\`, so
    what comes after it keeps its place.
]]
type JSONMarkers = { null: JSONNull, undefined: JSONUndefined }

@desc --What \`JSONEncode\` writes: a string, a number, a boolean, nil, or a table.
type JSONInput = string | number | boolean | nil | { [any]: any } | unknown[]
@desc --What a tween can animate: a property of one of these types.
type Tweenable = number | boolean | CFrame | Color3 | Vector3 | Vector2 | Vector2int16 | UDim | UDim2 | Rect

@desc --[[
    The properties of \`T\` a tween can animate, each optional:
    \`TweenService:Create(part, info, { Transparency: 1 })\`.
]]
type TweenProperties<T> = { [K in keyof T as T[K] extends Tweenable ? K : never]?: T[K] }

@desc --A connection to a \`Signal\`.
type SignalConnection = {
    Connected: boolean,
    Disconnect: (self: SignalConnection) => void,
}

@desc --[[
    A signal of the script's own, typed by what it fires. What \`Fire\` is given
    is handed to each listener as it is: a table keeps its identity and its
    metatable, which a BindableEvent's copy loses. Each listener runs on a
    thread of its own, as a Roblox event's does.
]]
type Signal<T = void> = SignalEvent<T> & {
    @desc --A \`Signal<void>\` fires with nothing: \`Fire()\`.
    Fire: (self: Signal<T>, value: T) => void,
    DisconnectAll: (self: Signal<T>) => void,
    Destroy: (self: Signal<T>) => void,
}

@desc --[[
    The half of a \`Signal\` that only listens, to hand out where others may
    connect but not fire: \`readonly Changed: SignalEvent<T>\`. A \`Signal<T>\`
    is one as it is.
]]
type SignalEvent<T = void> = {
    Connect: (self: SignalEvent<T>, callback: (value: T) => void) => SignalConnection,
    Once: (self: SignalEvent<T>, callback: (value: T) => void) => SignalConnection,
    Wait: (self: SignalEvent<T>) => T,
}

type SignalOptions = {
    @desc --[[
        It fires at most once, and a second \`Fire\` is an error. A listener
        connected after that runs right away with what it fired, and \`Wait\`
        answers it without waiting.
    ]]
    Once?: boolean,
}

declare Signal: {
    new: <T = void>(options?: SignalOptions) => Signal<T>,
}

@desc --[[
    What a \`Trove\` can clean up: a connection is disconnected, an instance
    destroyed, a thread cancelled, a function called, and a table with a
    \`Destroy\` or \`Disconnect\` method has it called.
]]
type Trackable = RBXScriptConnection | SignalConnection | Instance | thread | ((...args: any[]) => any)
    | { Destroy: (self: any) => any } | { Disconnect: (self: any) => any }

@desc --[[
    Everything a part of a script made, to clean up at once: \`trove:Clean()\`.
    What was added last is cleaned first.
]]
type Trove = {
    @desc --[[
        Keeps \`item\` and hands it back. \`method\` names the method to clean it
        with, where it is not the usual one.
    ]]
    Add: <T extends Trackable>(self: Trove, item: T, method?: string) => T,
    @desc --Cleans one item now, and forgets it. Whether the trove had it.
    Remove: (self: Trove, item: Trackable) => boolean,
    @desc --[[
        \`signal:Connect(callback)\`, kept.
        A Roblox event, or anything connected to the same way.
    ]]
    Connect: <A extends unknown[]>(self: Trove, signal: { Connect: (self: any, callback: (...args: A) => void) => RBXScriptConnection }, callback: (...args: A) => void) => RBXScriptConnection,
    @desc --A trove inside this one, cleaned with it.
    Extend: (self: Trove) => Trove,
    Clean: (self: Trove) => void,
    Destroy: (self: Trove) => void,
}

declare Trove: {
    new: () => Trove,
}
`

// ------------------------------------------------------------
// Output
// ------------------------------------------------------------

const out = []
const line = text => out.push(text)

line(`-- Roblox type definitions for tilua: every class, enum, data type and global.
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
-- The \`@desc\`, \`@param\` and \`@returns\` text is Roblox's Creator Documentation
-- (CC BY 4.0), read from Roblox-Client-Tracker's api-docs at commit
-- ${API_DOCS_COMMIT}.
--
-- Every Roblox type is a \`declare class\`: nominal, the way the engine sees it.
-- A \`Part\` is an \`Instance\` because it extends one, and a table is never a
-- \`Part\`. Classes are not tables, so \`typeof part\` is "Instance".
--
-- \`inst:IsA("Model")\`, \`game:GetService("Players")\` and \`Instance.new("Part")\`
-- are generic signatures over the maps at the end of this file: \`K\` infers the
-- string literal that was passed, and the map gives back its class.
--
-- What Luau adds to Lua 5.1 (\`buffer\`, \`bit32\`, ...) is @tilua-types/luau,
-- which this library depends on and so loads first: Roblox's Lua is Luau. The
-- Lua standard library underneath is built into tilua.
`)

const isSkipped = member => member.deprecated && /^[a-z]/.test(member.name)

/** Does a class have a member, its own or inherited, that is written here? */
const hasMember = (cls, name) => cls !== undefined &&
    (cls.members.some(m => m.name === name && !isSkipped(m)) || hasMember(classes.get(cls.superclass), name))
const extendsClass = (cls, name) => cls !== undefined && (cls.name === name || extendsClass(classes.get(cls.superclass), name))

// What `@deprecated` may name as a replacement, which the checker holds it to:
// a member beside the deprecated one, a global, or for a type another class.
/** `Class.name()`, `Class:name` or `name`, as its parts. */
const namePath = text => (/^[\w.:]+(\(\))?$/.test(text) ? text.replace(/\(\)$/, "").split(/[.:]/) : [])

const memberNamed = (cls, self) => text => {
    const path = namePath(text)
    const name = path.at(-1)
    const owner = path.at(-2)
    const enumName = /^Enum(\w+?)_INTERNAL$/.exec(cls.name)?.[1]
    const beside = !owner || extendsClass(cls, owner) || owner === enumName
    return name && name !== self && beside && hasMember(cls, name) ? name : undefined
}

const globalValues = new Map(statements.filter(s => s.k === "value" || s.k === "function").map(s => [s.name, s]))
const globalNamed = self => text => {
    const [base, member, ...rest] = namePath(text)
    if (!base || rest.length) return undefined
    const found = globalValues.get(base)
    const path = member ? `${base}.${member}` : base
    if (path === self) return undefined
    if (member) return found?.t?.props?.some(p => p.name === member) ? path : undefined
    return found || LUAU_VALUES.has(base) ? path : undefined
}

const classNamed = self => text => {
    const path = namePath(text)
    const name = path.at(-1)
    return name !== self && classes.has(name) && !isEnumClass(name) ? name : undefined
}

/** What the dump calls `...any`, of the methods RESULTS names. */
const UNTYPED_RESULTS = {
    "DataStore.GetVersionAsync": ["any", "DataStoreKeyInfo"],
    "DataStore.GetVersionAtTimeAsync": ["any", "DataStoreKeyInfo"],
    "TeleportService.ReserveServerAsync": ["string", "string"],
    "WorldRoot.FindPartOnRayWithWhitelist": ["BasePart", "Vector3", "Vector3", "Enum.Material"],
}
const namedResults = new Set()

/** `fn` answering one object, where RESULTS names its results. */
const withNamedResults = (cls, member) => {
    const names = RESULTS[cls.name]?.[member.name]
    if (!names) return member.fn
    const key = `${cls.name}.${member.name}`
    const types = UNTYPED_RESULTS[key]?.map(v => ({ k: "raw", v })) ?? (member.fn.ret.k === "pack" ? member.fn.ret.ts : [])
    if (types.length !== names.length) throw new Error(`${key}: ${types.length} results, and results.mjs names ${names.length}`)
    namedResults.add(key)
    return { ...member.fn, ret: { k: "table", props: names.map((name, i) => ({ name, t: types[i] })) } }
}

/** The names `@param` may give a function: its parameters but `self`, as
 *  `functionTypeText` writes them. */
const paramNames = fn => [
    ...fn.params.flatMap((p, i) => {
        if (p.t?.k === "genericPack") return ["args"]
        if (p.name === "self") return []
        const name = p.name ?? `arg${i + 1}`
        return [TILUA_KEYWORDS.has(name) ? `${name}_` : name]
    }),
    ...(fn.vararg ? ["args"] : []),
]
const isVoid = t => (t.k === "pack" && !t.ts.length && !t.vararg) || (t.k === "name" && t.name === "nil")

/** The documentation of a function written as `text`, its parameters the
 *  ones of `fn` that the text has: an override and each of its overloads
 *  take their own. */
const functionDocs = (key, fn, text, options = {}) => docs.lines(key, {
    ...options,
    params: paramNames(fn).filter(name => new RegExp(`[(,] *(\\.\\.\\.)?${name}\\??:`).test(text)),
    returns: !/=> void$|\): void$/.test(text) && !isVoid(fn.ret),
})

/** A `declare`d table, such as `task` or `Vector3`, each member documented. */
const emitTable = (owner, t) => {
    const members = t.props.map(p => {
        const key = `global/${owner}.${p.name}`
        const text = property(p.name, p.t)
        const options = { pad: "    ", resolve: name => (t.props.some(x => x.name === name && x !== p) ? name : globalNamed()(name)) }
        const tags = p.t.k === "fn" ? functionDocs(key, p.t, text, options) : docs.lines(key, options)
        return tags + text
    })
    if (t.indexer) members.push(`[${emit(t.indexer.key)}]: ${emit(t.indexer.value)}`)
    return members.length ? `{\n${members.map(m => `    ${m},`).join("\n")}\n}` : "{}"
}

let skipped = 0
const emitClass = cls => {
    const name = typeName(cls.name)
    const head = `declare class ${name}${GENERIC_CLASSES[cls.name]?.params ?? ""}${cls.superclass ? ` extends ${typeName(cls.superclass)}` : ""}`
    const body = []
    const overridden = new Set()
    // `Enums` is the `Enum` global: the enum list plus `GetEnums`.
    for (const member of cls.members) {
        if (isSkipped(member)) { skipped++; continue }
        const enumName = /^Enum(\w+?)_INTERNAL$/.exec(cls.name)?.[1]
        // Every enum's methods are the ones `Enum` documents.
        const key = !enumName ? `globaltype/${cls.name}.${member.name}`
            : member.kind === "method" ? `globaltype/Enum.${member.name}` : `enum/${enumName}.${member.name}`
        const options = { pad: "    ", deprecated: member.deprecated, resolve: memberNamed(cls, member.name), resultNames: RESULTS[cls.name]?.[member.name] }
        const tagsFor = text => (member.kind === "method" ? functionDocs(key, member.fn, text, options) : docs.lines(key, options))
        const override = memberOverride(cls.name, member)
        if (override) {
            // A name the dump declares twice (`WaitForChild`) is written once.
            if (!overridden.has(member.name)) {
                overridden.add(member.name)
                body.push(override.split(",\n    ").map(text => tagsFor(text) + text).join(",\n    "))
            }
            continue
        }
        if (member.kind === "indexer") body.push(`[${emit(member.key)}]: ${emit(member.value)}`)
        else if (member.kind === "property") body.push(`${tagsFor("")}${member.name}: ${emit(member.t)}`)
        else {
            const mapped = mapsEach(member.fn, name)
            const text = `${member.name}: ${mapped ?? functionType(withNamedResults(cls, member), name)}`
            const fn = mapped ? { ...member.fn, params: [{ name: "self" }, { name: "value" }], vararg: undefined } : member.fn
            body.push(functionDocs(key, fn, text, options) + text)
        }
    }
    // Scripts reach a service as a child of `game` as often as through
    // `GetService`: `game.ReplicatedStorage`.
    if (cls.name === "DataModel") {
        const taken = new Set(cls.members.map(m => m.name))
        for (const service of SERVICES) {
            if (classes.has(service) && !taken.has(service)) body.push(`${docs.lines(`globaltype/${service}`, { pad: "    ", deprecated: classes.get(service).deprecated })}${service}: ${service}`)
        }
    }
    line(docs.lines(`globaltype/${cls.name}`, { link: true, deprecated: cls.deprecated, resolve: classNamed(cls.name) }) + (body.length ? `${head} {\n${body.map(b => `    ${b},`).join("\n")}\n}` : `${head} {}`))
}

for (const statement of statements) {
    switch (statement.k) {
        case "alias": {
            if (statement.name === "ENUM_LIST") {
                const members = enumTable.props.map(p => `    ${p.name}: ${emit(p.t)},`)
                line(`declare class Enums {\n${members.join("\n")}\n    GetEnums: (self: Enums) => Enum[],\n}`)
                break
            }
            if (LUAU_TYPES.has(statement.name)) break
            const generics = statement.generics.length ? `<${statement.generics.map(g => generic(g)).join(", ")}>` : ""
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
                const fromExisting = docs.lines("global/Instance.fromExisting", { pad: "    ", params: ["existingInstance"], returns: true })
                const create = docs.lines("global/Instance.new", {
                    pad: "    ",
                    params: ["className", "parent"],
                    note: "A class that holds what the program chooses takes it here:\n`Instance.new<\"Idle\" | \"Run\">(\"StringValue\")`.",
                })
                line(`${docs.lines("global/Instance", { link: true })}declare Instance: {
    ${create}new: (<T extends string = string>(className: "StringValue", parent?: Instance) => StringValue<T>)
        & (<T extends boolean = boolean>(className: "BoolValue", parent?: Instance) => BoolValue<T>)
        & (<T extends number = number>(className: "IntValue", parent?: Instance) => IntValue<T>)
        & (<T extends number = number>(className: "NumberValue", parent?: Instance) => NumberValue<T>)
        & (<T extends Instance = Instance>(className: "ObjectValue", parent?: Instance) => ObjectValue<T>)
        & (<A extends unknown[] = any[]>(className: "BindableEvent", parent?: Instance) => BindableEvent<A>)
        & (<A extends unknown[] = any[], R = any>(className: "BindableFunction", parent?: Instance) => BindableFunction<A, R>)
        & (<K extends keyof CreatableClassMap>(className: K, parent?: Instance) => CreatableClassMap[K]),
    ${fromExisting}fromExisting: <T extends Instance>(existingInstance: T) => T,
}`)
                break
            }
            const type = VALUE_OVERRIDES[statement.name]
                ?? (statement.t.k === "table" ? emitTable(statement.name, statement.t) : emit(statement.t))
            const tags = docs.lines(`global/${statement.name}`, { link: true, deprecated: statement.deprecated, resolve: globalNamed(statement.name) })
            line(`${tags}declare ${statement.name}: ${type}`)
            break
        }
        case "function": {
            if (LUAU_VALUES.has(statement.name)) break
            const text = `declare function ${statement.name}${functionType(statement.fn, undefined, ": ")}`
            const options = { link: true, deprecated: statement.deprecated, resolve: globalNamed(statement.name) }
            line(functionDocs(`global/${statement.name}`, statement.fn, text, options) + text)
            break
        }
    }
}

// Deprecated globals luau-lsp does not declare, which still work: the
// capitalized `Workspace` and `ypcall`, a `pcall` from when that could not
// yield.
line("\n@deprecated workspace\ndeclare Workspace: Workspace")
line("@deprecated pcall\ndeclare function ypcall<A extends unknown[], T>(fn: (...args: A) => T, ...args: A): PcallResult<T>")
line(ADDITIONS)

// The maps behind `IsA`, `GetService` and `Instance.new`.
const objectClasses = [...classes.keys()].filter(isObjectClass).sort()
const map = (name, keys) => line(`type ${name} = {\n${keys.map(k => `    ${k}: ${k},`).join("\n")}\n}`)
line("\n@desc --Every class `IsA` and `FindFirstChildWhichIsA` can name.")
map("ClassMap", objectClasses)
line("\n@desc --The services `GetService` can name.")
map("Services", SERVICES.filter(s => classes.has(s)).sort())
line("\n@desc --The classes `Instance.new` can create.")
map("CreatableClassMap", [...CREATABLE].filter(c => classes.has(c)).sort())

// `typeof v`: the language's operator, told here what a Roblox value answers.
const dataTypes = [...classes.keys()].filter(n => !isObjectClass(n) && !isEnumClass(n)).sort()
line(`
@desc --[[
    What \`typeof\` answers for a Roblox value: the data type's own name, or
    "Instance", "EnumItem", ... Each property is the name \`typeof\` gives a
    value of the property's type, and a value several of them fit — a \`Part\`
    is an \`Instance\` and an \`Object\` — is the first one's. A class is never a
    table, so none of these is an "array" or an "object". \`RBXScriptSignal\` is
    a shape, not a class: a value of it is a signal, or a table of the
    program's with its members, which is an "object".
]]`)
map("TypeofNames", [...dataTypes, "Instance", "Object", "EnumItem", "Enum", "Enums", "RBXScriptSignal"])

for (const [cls, methods] of Object.entries(RESULTS)) {
    for (const method of Object.keys(methods)) {
        if (!namedResults.has(`${cls}.${method}`)) throw new Error(`results.mjs names ${cls}.${method}, which the dump does not have`)
    }
}

writeFileSync(OUT, out.join("\n") + "\n")
console.log(`wrote ${OUT}: ${classes.size} classes (${objectClasses.length} Object classes, ${ENUMS.size} enums, ${dataTypes.length} data types), ${SERVICES.length} services, ${CREATABLE.size} creatable; ${skipped} lowercase deprecated spellings left out; documented: ${docs.counts.desc} @desc, ${docs.counts.param} @param, ${docs.counts.returns} @returns, ${docs.counts.deprecated} @deprecated`)
