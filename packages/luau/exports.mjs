// @ts-check
/**
 * What the entry exports, written as a Luau type.
 *
 * A bundle that exports is a ModuleScript, and the script that `require`s it
 * reads its type from what it returns. Lowered, that is `G.require(...)` — a
 * table nothing types — so the bundle casts it on the way out:
 *
 *     export type Point = { x: number, y: number }
 *     type DogClass = { new: (name: string) -> Dog, ... }
 *     export type Dog = { name: string, friend: (self: Dog) -> Dog, ... }
 *     return (G.require("src/main") :: any) :: { origin: () -> Point, Dog: DogClass }
 *
 * The cast goes through `any`, so it can never be an error in the bundle
 * itself. Every `export type` of the entry is written as one, so a requirer
 * can name it (`Main.Point`). Any other named type the exports reach — a
 * class, an interface — gets a local alias, which is also what lets a type
 * that reaches itself (`friend(): Dog`) be written at all. A class the host
 * made (a Roblox `Part`) is named as it is: its Luau has that type already —
 * without the type arguments it has here (`NumberValue<0>`), which no host
 * class takes in Luau.
 *
 * It is the reader's view, not a proof: what Luau's types cannot say — a
 * tuple, a conditional, a mapped type — is written as near as Luau comes,
 * and as `any` where nothing comes near.
 */
import { isIdentifier, isLuauName, luauString } from "@tilua/parser"

/** @typedef {import("@tilua/parser").Type} Type */
/** @typedef {import("@tilua/parser").GenericRefType} GenericRefType */
/** @typedef {import("@tilua/parser").ModuleExports} ModuleExports */
/**
 * @typedef {object} Alias
 * @property {string} name
 * @property {Type} type
 * @property {readonly string[]} params
 * @property {string} shape  its property names, to tell two types of one name apart
 * @property {string} [body]
 * @property {boolean} [exported]
 * @property {boolean} [instance]  an instance of a library's generic alias, named by this file
 * @property {boolean} [referenced]  named while its body was being written
 */

/** How deep an unnamed type is written before the rest is `any`. */
const MAX_DEPTH = 12

/** How long an instance of a library's alias may be and still be written
 *  where it is used, rather than named. */
const SHORT = 60

/** The type names Luau will not have declared again. */
const RESERVED = new Set(["any", "unknown", "never", "nil", "boolean", "number", "string", "thread", "buffer", "typeof"])

/** Around each reference to a generic alias while bodies are being written,
 *  for `unloop` to find: `REBOUND` opens one whose arguments name a type
 *  parameter of a function it is inside, not the alias's own of that name.
 *  Neither can be in a string literal, whose control characters are escaped. */
const REF = "\x01"
const REBOUND = "\x02"
const REF_END = "\x03"

/**
 * The type of `exports`' table, and the aliases it names.
 * @param {ModuleExports} exports
 * @returns {{ declarations: string[], type: string }}
 */
export function typedExports(exports) {
    // Which host classes the types name is only known once they are written:
    // where an alias took the name of one, they are written again around it.
    const first = new TypeWriter(new Set())
    const written = writeExports(first, exports)
    return first.shadowsHost() ? writeExports(new TypeWriter(first.hosts), exports) : written
}

/** @param {TypeWriter} writer @param {ModuleExports} exports */
function writeExports(writer, exports) {
    // The module's own `export type`s first: they keep the names they have.
    // `default` is the type of an `export default class`, which the class's
    // own name already says.
    const named = [...exports.types].filter(([name]) => isLuauName(name) && !RESERVED.has(name) && name !== "default")
    for (const [name, exported] of named) writer.reserve(name, exported.type, exported.params)
    /** @type {[string, Type][]} */
    const fields = [...exports.values]
    if (exports.default) fields.push(["default", exports.default])
    const type = writer.table(fields.map(([name, type]) => ({ name, type, optional: false })), undefined, new Set(), new Set(), 0)
    for (const [name, exported] of named) writer.define(name, exported.type, exported.params)
    writer.unloop()
    return { declarations: writer.declarations(), type: plain(type) }
}

class TypeWriter {
    /** @param {ReadonlySet<string>} hosts  host classes no alias of ours may be named after */
    constructor(hosts) {
        /** The host classes named so far. */
        this.hosts = new Set(hosts)
        /** @type {Map<Type, Alias>} */
        this.byType = new Map()
        /** @type {Map<string, Alias>} */
        this.byName = new Map()
        /** Aliases by what the program called them, every one of that name.
         *  @type {Map<string, Alias[]>} */
        this.written = new Map()
        /** @type {Alias[]} */
        this.order = []
        /** What each instance of a library's generic alias was written as —
         *  `z.ZodObject<{ ... }>` — by its name and its arguments as written:
         *  the alias that names it, or the text itself where that is short.
         *  @type {Map<string, string>} */
        this.instances = new Map()
    }

    /** Claim `name` for `type` before anything is written, so that the
     *  program's own name is the one it keeps.
     *  @param {string} name @param {Type} type @param {readonly string[]} params */
    reserve(name, type, params) {
        this.add(name, name, type, params).exported = true
    }

    /** Write the body of an alias `reserve` claimed.
     *  @param {string} name @param {Type} type @param {readonly string[]} params */
    define(name, type, params) {
        const alias = this.byName.get(name)
        if (alias && alias.body === undefined) alias.body = this.write(type, new Set(params), new Set(), 0, true)
    }

    /** Did an alias that could have had another name take a host class's? */
    shadowsHost() {
        return [...this.hosts].some(name => this.byName.has(name) && !this.byName.get(name)?.exported)
    }

    /** `given` as a name nothing here has yet.
     *  @param {string} given @param {ReadonlySet<string>} scope */
    fresh(given, scope) {
        const base = luauTypeName(given)
        let name = base
        for (let n = 2; this.byName.has(name) || this.hosts.has(name) || scope.has(name); n++) name = `${base}${n}`
        return name
    }

    /**
     * Luau refuses a generic alias that reaches itself with other arguments
     * than its own parameters (`type Tree<T> = { kids: Tree<{ T }> }`),
     * directly or through other aliases. The reference that closes such a
     * loop becomes `any`.
     */
    unloop() {
        /** @type {Map<string, Set<string>>} */
        const reaches = new Map()
        for (const a of this.order) reaches.set(a.name, this.namedIn(a.body ?? ""))
        /** @param {string} from @param {string} to */
        const leads = (from, to) => {
            const visited = new Set([from])
            for (const at of visited) {
                if (at === to) return true
                for (const next of reaches.get(at) ?? []) visited.add(next)
            }
            return false
        }
        for (const a of this.order) {
            if (!a.body?.includes(REF_END)) continue
            const own = `${a.name}<${a.params.join(", ")}>`
            a.body = mapRefs(a.body, (text, rebound) => {
                const target = text.slice(0, text.indexOf("<"))
                if (!rebound && plain(text) === own) return text
                return leads(target, a.name) ? "any" : text
            })
            reaches.set(a.name, this.namedIn(a.body))
        }
    }

    /** The aliases `body` names.
     *  @param {string} body */
    namedIn(body) {
        const words = plain(body).replace(/"(?:[^"\\]|\\.)*"/g, "").match(/(?<![\w.])[A-Za-z_]\w*(?![\w.:])/g) ?? []
        return new Set(words.filter(word => this.byName.has(word)))
    }

    /** @returns {string[]} */
    declarations() {
        return this.order.filter(a => a.body !== undefined).map(a => {
            const params = a.params.length ? `<${a.params.join(", ")}>` : ""
            return `${a.exported ? "export " : ""}type ${a.name}${params} = ${a.body}`
        })
    }

    /** @param {string} given @param {string} name @param {Type} type @param {readonly string[]} params */
    add(given, name, type, params) {
        /** @type {Alias} */
        const alias = { name, type, params, shape: shapeOf(type) }
        // Two names for one type: the first keeps it.
        if (!this.byType.has(type)) this.byType.set(type, alias)
        this.byName.set(name, alias)
        const same = this.written.get(given) ?? []
        same.push(alias)
        this.written.set(given, same)
        this.order.push(alias)
        return alias
    }

    /** The alias that writes the named type `type` — the program's name for
     *  it, or a fresh one where that is taken by a different type.
     *  @param {string} given @param {Type} type @param {ReadonlySet<string>} scope */
    named(given, type, scope) {
        const known = [this.byType.get(type), ...(this.written.get(given) ?? [])]
            .find(a => a !== undefined && a.params.length === 0 && (a.type === type || a.shape === shapeOf(type)))
        if (known) return known.name
        const name = this.fresh(given, scope)
        const alias = this.add(given, name, type, [])
        // Registered before it is written: a type that reaches itself names
        // the alias on the way back instead of writing itself forever.
        alias.body = this.write(type, new Set(), new Set(), 0, true)
        return name
    }

    /**
     * `type` in Luau. `scope` holds the type parameters that may be named
     * here; `seen`, the unnamed types being written further up. `body` says
     * this is the alias's own body, which is written out, not named.
     * @param {Type} type @param {ReadonlySet<string>} scope @param {ReadonlySet<Type>} seen
     * @param {number} depth @param {boolean} [body]
     * @returns {string}
     */
    write(type, scope, seen, depth, body = false) {
        // A type an alias already writes is named, not written again — even
        // inside its own alias, which is how a type reaches itself.
        const alias = body ? undefined : this.byType.get(type)
        if (alias && alias.params.length === 0) return alias.name
        if (depth > MAX_DEPTH || seen.has(type)) return "any"
        const inner = new Set(seen).add(type)
        /** @param {Type} t @param {ReadonlySet<string>} [s] */
        const next = (t, s = scope) => this.write(t, s, inner, depth + 1)
        switch (type.kind) {
            case "any": return "any"
            case "unknown": return "unknown"
            case "never": return "never"
            case "primitive":
                if (type.name === "void") return "nil"
                return type.name === "object" ? "any" : type.name
            case "literal":
                if (type.base === "string") return luauString(String(type.value))
                return type.base === "boolean" ? String(type.value) : "number"
            case "array": return `{ ${next(type.element)} }`
            case "tuple": {
                // A table of the elements: Luau has no type for each place.
                const members = [...type.elements, ...(type.rest ? [type.rest] : [])]
                return members.length ? `{ ${union(members.map(m => next(m)))} }` : "{}"
            }
            case "object": {
                if (!body) {
                    // `Box<number>`: an instance of a generic alias this file writes.
                    const ref = type.nameRef
                    const generic = ref && this.byName.get(ref.name)
                    if (ref && generic && !generic.instance && generic.params.length === ref.typeArguments.length) {
                        return reference(generic.name, ref.typeArguments.map(a => next(a)))
                    }
                    // A class the host made — a Roblox `Part` — is a type
                    // its Luau already has, by the same name. An instance of
                    // a sourcemap's tree is only a type here: its Luau has
                    // the class it is an instance of.
                    const host = type.class && !type.class.runtime ? hostName(type.class) : undefined
                    if (host) {
                        this.hosts.add(host)
                        // An `export type` of that name hides the class.
                        return this.byName.get(host)?.exported ? "any" : host
                    }
                    if (type.name && !ref) return this.named(type.name, type, scope)
                }
                const properties = [...type.properties]
                    // What only the class itself may read is not the requirer's.
                    .filter(([, p]) => !p.private)
                    // A generic class's `new` answers the class for any
                    // argument, a loop Luau refuses (see `unloop`): cut
                    // here, so that it is not `new` that is.
                    .map(([name, p]) => ({
                        name, optional: p.optional,
                        type: body && scope.size && type.class?.runtime && name === "ClassObject" ? /** @type {Type} */ ({ kind: "any" }) : p.type,
                    }))
                return this.table(properties, type.indexer, scope, inner, depth)
            }
            case "function": {
                const generic = new Set([...scope, ...(type.typeParams ?? [])])
                const params = type.params.map((p, i) => {
                    const written = this.write(p.type, generic, inner, depth + 1)
                    const shown = p.optional ? optional(written) : written
                    // A method's receiver is Luau's `self`.
                    const name = i === 0 && (p.name === "this" || p.name === "self") ? "self" : p.name
                    return name && isLuauName(name) ? `${name}: ${shown}` : shown
                })
                if (type.varargs) {
                    params.push(type.restIsWhole ? "...any" : `...${this.write(type.varargs, generic, inner, depth + 1)}`)
                }
                const generics = type.typeParams?.length ? `<${type.typeParams.join(", ")}>` : ""
                // Nothing, where Luau says so: `-> ()`, not one `nil`.
                const returns = type.returns.kind === "primitive" && (type.returns.name === "void" || type.returns.name === "nil")
                    ? "()" : atom(this.write(type.returns, generic, inner, depth + 1))
                return rebind(`${generics}(${params.join(", ")}) -> ${returns}`, type.typeParams ?? [])
            }
            case "typeParam":
                if (scope.has(type.name)) return type.name
                return type.constraint ? next(type.constraint) : "any"
            case "union": {
                const members = type.types.map(t => next(t))
                const hasNil = type.types.some(t => t.kind === "primitive" && (t.name === "nil" || t.name === "void"))
                const rest = members.filter(m => m !== "nil")
                if (!hasNil) return union(rest)
                if (!rest.length) return "nil"
                return rest.length === 1 ? optional(rest[0]) : `${union(rest)} | nil`
            }
            case "intersection": {
                const members = [...new Set(type.types.map(t => atom(next(t))))]
                return members.includes("any") ? "any" : members.join(" & ")
            }
            case "genericRef": {
                const generic = this.byName.get(type.name)
                if (generic && !generic.instance && generic.params.length === type.typeArguments.length && generic.params.length > 0) {
                    return reference(generic.name, type.typeArguments.map(a => next(a)))
                }
                if (scope.has(type.name) && !type.typeArguments.length) return type.name
                return this.instance(/** @type {GenericRefType} */ (type), scope, inner, depth)
            }
            case "templateLiteral": return "string"
            case "difference": return next(type.base)
            default: return "any"
        }
    }

    /**
     * An alias of a library's applied to its arguments — `z.ZodObject<S>`
     * — written once and named after that wherever it comes back. Each
     * expansion is a new type, so `seen` never meets it again: a schema's
     * methods that answer schemas (`strict`, `partial`, `pick`) would
     * otherwise expand the alias again at every level, each time as costly
     * as the first, until the depth runs out. Two instances are one when
     * their name and their arguments are written the same. Type parameters
     * the arguments name become the alias's own, so it can be written
     * outside the function that has them.
     * @param {GenericRefType} type @param {ReadonlySet<string>} scope @param {ReadonlySet<Type>} seen
     * @param {number} depth
     * @returns {string}
     */
    instance(type, scope, seen, depth) {
        const args = type.typeArguments.map(a => this.write(a, scope, seen, depth + 1))
        // A name in the arguments not part of a longer one, nor after a `.`.
        const names = new Set(args.flatMap(a => a.match(/(?<![\w.])[A-Za-z_]\w*/g) ?? []))
        const free = [...scope].filter(p => names.has(p))
        const key = plain(`${type.name}<${args.join(", ")}>`)
        const known = this.instances.get(key)
        if (known !== undefined) {
            const alias = this.byName.get(plain(known).replace(/<.*$/s, ""))
            if (alias?.instance && alias.body === undefined) alias.referenced = true
            return known
        }
        const expanded = type.origin?.expand(type)
        if (!expanded || expanded === type) return "any"
        const name = this.fresh(type.name.slice(type.name.lastIndexOf(".") + 1), scope)
        const alias = this.add(key, name, expanded, free)
        alias.instance = true
        const named = free.length ? reference(name, free) : name
        // Named before it is written, so an instance that reaches itself
        // names the alias on the way back.
        this.instances.set(key, named)
        const body = this.write(expanded, new Set(free), seen, depth + 1, true)
        // A short one nothing named on the way is written where it is used.
        if (!alias.referenced && plain(body).length <= SHORT) {
            this.byName.delete(name)
            if (this.byType.get(expanded) === alias) this.byType.delete(expanded)
            this.order.splice(this.order.indexOf(alias), 1)
            this.instances.set(key, body)
            return body
        }
        alias.body = body
        return named
    }

    /**
     * A table type: `{ name: T, ["not a name"]: U, [K]: V }`.
     * @param {readonly { name: string, type: Type, optional: boolean }[]} properties
     * @param {{ key: Type, value: Type } | undefined} indexer
     * @param {ReadonlySet<string>} scope @param {ReadonlySet<Type>} seen @param {number} depth
     */
    table(properties, indexer, scope, seen, depth) {
        const fields = properties.map(p => {
            const written = this.write(p.type, scope, seen, depth + 1)
            const key = isLuauName(p.name) ? p.name : `[${luauString(p.name)}]`
            return `${key}: ${p.optional ? optional(written) : written}`
        })
        if (indexer) fields.push(`[${this.write(indexer.key, scope, seen, depth + 1)}]: ${this.write(indexer.value, scope, seen, depth + 1)}`)
        return fields.length ? `{ ${fields.join(", ")} }` : "{}"
    }
}

/** What Luau calls a class the host made, where it can name it: a Roblox
 *  `Part`, or `Enum.Material` for an enum's items.
 *  @param {import("@tilua/parser").ClassInfo} info */
function hostName(info) {
    const name = info.shown ?? info.name
    if (isLuauName(name)) return name
    // `Enum.Material` the value is `Enum.Material_INTERNAL`, a name only the
    // definitions have.
    return /^Enum\.\w+$/.test(name) && !name.endsWith("_INTERNAL") ? name : undefined
}

/** A generic alias applied to `args`.
 *  @param {string} name @param {readonly string[]} args */
function reference(name, args) {
    return `${REF}${name}<${args.join(", ")}>${REF_END}`
}

/** `text` with each reference in it, inner ones first, as `write` answers.
 *  @param {string} text @param {(text: string, rebound: boolean) => string} write */
function mapRefs(text, write) {
    /** @type {{ rebound: boolean, text: string }[]} */
    const open = [{ rebound: false, text: "" }]
    for (const part of text.split(/([\x01-\x03])/)) {
        if (part === REF || part === REBOUND) open.push({ rebound: part === REBOUND, text: "" })
        else if (part === REF_END) {
            const ref = /** @type {{ rebound: boolean, text: string }} */ (open.pop())
            open[open.length - 1].text += write(ref.text, ref.rebound)
        } else open[open.length - 1].text += part
    }
    return open[0].text
}

/** `text` without the marks around its references.
 *  @param {string} text */
function plain(text) {
    return text.replace(/[\x01-\x03]/g, "")
}

/** `text`, a function's type, with the references naming one of its own type
 *  parameters marked so.
 *  @param {string} text @param {readonly string[]} params */
function rebind(text, params) {
    if (!params.length || !text.includes(REF_END)) return text
    const named = new RegExp(`(?<![\\w.])(?:${params.join("|")})(?!\\w)`)
    return mapRefs(text, (ref, rebound) => `${rebound || named.test(ref) ? REBOUND : REF}${ref}${REF_END}`)
}

/** @param {readonly string[]} members */
function union(members) {
    const unique = [...new Set(members)]
    if (unique.includes("any")) return "any"
    // `true | false` is how the analyzer holds a `boolean`.
    if (unique.includes("true") && unique.includes("false")) {
        unique.splice(unique.indexOf("true"), 1, "boolean")
        unique.splice(unique.indexOf("false"), 1)
    }
    return unique.length ? unique.map(atom).join(" | ") : "never"
}

/** `T?`, with `T` in parentheses where `?` would bind to less of it.
 *  @param {string} written */
function optional(written) {
    if (written === "any" || written === "unknown" || written === "nil" || written.endsWith("?")) return written
    if (written.endsWith(" | nil")) return written
    return `${atom(written)}?`
}

/** `written` in parentheses where it is a function, a union or an
 *  intersection: an operand of `|`, `&` or `?`, or a function's result.
 *  @param {string} written */
function atom(written) {
    return isCompound(written) ? `(${written})` : written
}

/** Does `written` have `->`, `|` or `&` outside every bracket?
 *  @param {string} written */
function isCompound(written) {
    let depth = 0
    let quoted = false
    for (let i = 0; i < written.length; i++) {
        const c = written[i]
        if (quoted) {
            if (c === "\\") i++
            else if (c === "\"") quoted = false
            continue
        }
        if (c === "\"") quoted = true
        else if (c === "(" || c === "{" || c === "<") depth++
        else if (c === ")" || c === "}" || (c === ">" && written[i - 1] !== "-")) depth--
        else if (depth === 0 && (c === "|" || c === "&" || (c === "-" && written[i + 1] === ">"))) return true
    }
    return false
}

/** A type's property names: two types the program gave one name are one
 *  type only if they have the same members.
 *  @param {Type} type */
function shapeOf(type) {
    return type.kind === "object" ? [...type.properties.keys()].sort().join(",") : type.kind
}

/** A name the program gave a type, as a Luau type name: `typeof Dog` — the
 *  class table — is `DogClass`.
 *  @param {string} given */
function luauTypeName(given) {
    const name = given.startsWith("typeof ") ? `${given.slice("typeof ".length)}Class` : given
    const cleaned = name.replace(/[^A-Za-z0-9_]/g, "_")
    return isIdentifier(cleaned) && isLuauName(cleaned) && !RESERVED.has(cleaned) ? cleaned : `T_${cleaned}`
}
