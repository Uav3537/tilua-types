#!/usr/bin/env node
/**
 * Reports what Luau has that the hand-written layers do not declare.
 *
 *   node scripts/check-luau.mjs                  # Luau's and luau-lsp's main
 *   node scripts/check-luau.mjs --ref <sha|tag>  # a given Luau commit
 *
 * tilua's standard library (built into @tilua/parser) and
 * `packages/luau/index.d.tilua` are written by hand, because their types say
 * what tilua means rather than what Luau does —
 * `pcall` answers an object, several results are one array. So they are not
 * generated. What can drift is which *names* exist, and that this checks:
 *
 * - every function and constant the Luau VM registers (`VM/src/l*lib.cpp`:
 *   each `luaL_Reg` array, and each `lua_setfield(L, -2, "name")` beside it),
 * - and what Roblox adds to those libraries, from the `declare debug: {...}`
 *   style blocks at the head of luau-lsp's globalTypes.d.luau.
 *
 * A name missing from both layers is printed and the exit code is 1. A name
 * the VM has only behind a flag Roblox does not ship goes in PENDING below, so
 * it is listed but does not fail the check.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { STANDARD_LIBRARY_SOURCE } from "@tilua/parser"

const here = dirname(fileURLToPath(import.meta.url))
const LAYERS = [STANDARD_LIBRARY_SOURCE, readFileSync(join(here, "../packages/luau/index.d.tilua"), "utf8")]

// Behind Debug or not-yet-shipped flags in Luau: real, but no Roblox script can
// call them yet. Move a name out of here once it ships.
const PENDING = new Set([
    "coroutine.finally",       // FFlag::DebugLuauCoroutineFinally
    "buffer.readinteger",      // FFlag::LuauIntegerType2 — needs the `integer` type
    "buffer.writeinteger",
    "integer.*",               // the `integer` library, same flag
    "class.*",                 // FFlag::DebugLuauUserDefinedClasses
])

// The library each `luaL_register` name stands for.
const LIBNAMES = {
    _G: "_G",
    LUA_BITLIBNAME: "bit32",
    LUA_BUFFERLIBNAME: "buffer",
    LUA_CLASSLIBNAME: "class",
    LUA_COLIBNAME: "coroutine",
    LUA_DBLIBNAME: "debug",
    LUA_INTLIBNAME: "integer",
    LUA_MATHLIBNAME: "math",
    LUA_OSLIBNAME: "os",
    LUA_STRLIBNAME: "string",
    LUA_TABLIBNAME: "table",
    LUA_UTF8LIBNAME: "utf8",
    LUA_VECLIBNAME: "vector",
}
const VM_FILES = [
    "lbaselib", "lbitlib", "lbuflib", "lclasslib", "lcorolib", "ldblib", "lintlib",
    "lmathlib", "loslib", "lstrlib", "ltablib", "lutf8lib", "lveclib",
]

const args = process.argv.slice(2)
const ref = args[0] === "--ref" ? args[1] : "master"

async function get(url) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    return response.text()
}

/** `lib.name` for everything one VM library file registers. */
function vmNames(source) {
    const out = new Set()
    const lib = LIBNAMES[source.match(/luaL_register\(L,\s*"?(\w+)"?,/)?.[1]]
    if (!lib) return out
    // Every array of `{"name", fn}` entries, whichever flag picks between them.
    for (const [, body] of source.matchAll(/luaL_Reg\s+\w+\[\]\s*=\s*\{([\s\S]*?)\{(?:NULL|nullptr),\s*(?:NULL|nullptr)\}/g)) {
        for (const [, name] of body.matchAll(/\{"(\w+)",/g)) out.add(`${lib}.${name}`)
    }
    // Constants and closures set onto the library table itself.
    for (const [, name] of source.matchAll(/lua_setfield\(L,\s*-2,\s*"(\w+)"\)/g)) {
        if (!name.startsWith("__")) out.add(`${lib}.${name}`)
    }
    // `auxopen(L, "ipairs", ...)`, and the globals set outright.
    for (const [, name] of source.matchAll(/auxopen\(L,\s*"(\w+)"/g)) out.add(`${lib}.${name}`)
    for (const [, name] of source.matchAll(/lua_setglobal\(L,\s*"(\w+)"\)/g)) out.add(`_G.${name}`)
    return out
}

/**
 * The top-level keys of each `declare name: { ... }` table in a definitions
 * file, Luau's syntax or tilua's alike, as `name.key`; and each
 * `declare function name` as `_G.name`, each `declare name: T` as `_G.name`.
 */
function declaredNames(source, only) {
    const out = new Set()
    const text = source.replace(/--[^\n]*/g, "")
    for (const [, name] of text.matchAll(/^declare function (\w+)/gm)) out.add(`_G.${name}`)
    for (const match of text.matchAll(/^declare (\w+)\s*:\s*/gm)) {
        const name = match[1]
        if (only && !only.has(name)) continue
        let i = match.index + match[0].length
        if (text[i] !== "{") { out.add(`_G.${name}`); continue }
        out.add(`_G.${name}`)
        // Walk the table, taking each `key:` at depth 1.
        let depth = 0
        let atKey = true
        for (; i < text.length; i++) {
            const c = text[i]
            if (c === "{" || c === "(" || c === "[" || c === "<") depth++
            else if (c === "}" || c === ")" || c === "]" || c === ">") {
                if (text[i - 1] === "=" || text[i - 1] === "-") continue // `=>`, `->`
                if (--depth === 0) break
            } else if (c === "," && depth === 1) atKey = true
            else if (atKey && depth === 1 && /\w/.test(c)) {
                const key = text.slice(i).match(/^(\w+)\s*\??\s*:/)
                if (key) out.add(`${name}.${key[1]}`)
                atKey = false
            }
        }
    }
    return out
}

const LIBS = new Set(Object.values(LIBNAMES).filter(l => l !== "_G"))
const official = new Map() // name -> where it comes from

const base = `https://raw.githubusercontent.com/luau-lang/luau/${ref}/VM/src`
for (const file of VM_FILES) {
    for (const name of vmNames(await get(`${base}/${file}.cpp`))) official.set(name, `luau ${file}.cpp`)
}
const luauLsp = await get("https://raw.githubusercontent.com/JohnnyMorganz/luau-lsp/main/scripts/globalTypes.d.luau")
for (const name of declaredNames(luauLsp, LIBS)) {
    if (!name.startsWith("_G.") && !official.has(name)) official.set(name, "roblox (luau-lsp)")
}

const declared = new Set()
for (const source of LAYERS) for (const name of declaredNames(source)) declared.add(name)

const isPending = name => PENDING.has(name) || PENDING.has(`${name.split(".")[0]}.*`)
const missing = []
const pending = []
for (const [name, from] of [...official].sort(([a], [b]) => a.localeCompare(b))) {
    if (declared.has(name)) continue
    // A library the layers never declare at all is one line, not one per member.
    const lib = name.split(".")[0]
    if (lib !== "_G" && !declared.has(`_G.${lib}`) && isPending(name)) {
        if (!pending.includes(`${lib}.*`)) pending.push(`${lib}.*`)
        continue
    }
    ;(isPending(name) ? pending : missing).push(`${name.padEnd(28)} ${from}`)
}

console.log(`checked ${official.size} names from Luau ${ref} and luau-lsp main`)
if (pending.length) console.log(`\nnot shipped in Roblox yet (PENDING):\n  ${pending.join("\n  ")}`)
if (missing.length) {
    console.log(`\nmissing from the standard library and packages/luau/index.d.tilua:\n  ${missing.join("\n  ")}`)
    process.exit(1)
}
console.log("\nnothing missing")
