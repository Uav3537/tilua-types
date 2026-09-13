/**
 * What the packages here actually do at runtime.
 *
 * A definitions file is checked by whoever loads it, but `@luaut/lua` also
 * ships code: the methods it gives arrays and strings, and the lowering that
 * turns `names:filter(f)` into a call on them. That is worth running.
 *
 * Each case is a luaut file bundled as a project that has the package
 * installed, then run. Set LUAU to a Luau interpreter to compare the output —
 *
 *     LUAU=/path/to/luau npm test
 *
 * without one the bundle is still built and checked, and the comparison is
 * skipped.
 */
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { bundle } from "luaut-build"

const here = dirname(fileURLToPath(import.meta.url))
const luau = process.env.LUAU
let passed = 0
let skipped = 0
const failures = []

/** A project with `@luaut/lua` installed, as a user's would be. */
function project(source) {
    const root = mkdtempSync(join(tmpdir(), "luaut-types-"))
    mkdirSync(join(root, "node_modules", "@luaut"), { recursive: true })
    cpSync(join(here, "..", "packages", "lua"), join(root, "node_modules", "@luaut", "lua"), { recursive: true })
    writeFileSync(join(root, "main.luaut"), source)
    return root
}

/** Bundle and run `source`, and check what it printed. */
async function runs(name, source, expected) {
    const root = project(source)
    const result = await bundle({ entry: join(root, "main.luaut"), config: { types: ["lua"] } })
    if (result.code === undefined || result.diagnostics.length) {
        const said = result.diagnostics.map(d => `${d.line}:${d.column} ${d.message}`).join("\n    ")
        failures.push(`${name}\n    ${said || "no bundle"}`)
        return
    }
    if (!luau) {
        skipped++
        return
    }
    const file = join(mkdtempSync(join(tmpdir(), "luaut-run-")), "bundle.luau")
    writeFileSync(file, result.code)
    let output
    try {
        output = execFileSync(luau, [file], { encoding: "utf8" }).trim().split(/\r?\n/)
    } catch (error) {
        failures.push(`${name}\n    the bundle failed: ${error.stderr ?? error}`)
        return
    }
    check(name, output, expected)
}

function check(name, actual, expected) {
    const a = JSON.stringify(actual)
    const b = JSON.stringify(expected)
    if (a === b) { passed++; return }
    failures.push(`${name}\n    expected ${b}\n    actual   ${a}`)
}

// --- the array methods -----------------------------------------------------
await runs("@luaut/lua: the array methods", [
    `const names = ["bb", "a", "ccc"]`,
    `print(names:filter(function(v) { return #v > 1 }):join(","))`,
    `print(names:map(function(v) { return #v }):join(","))`,
    `print(names:find(function(v) { return #v == 1 }), names:findIndex(function(v) { return #v == 1 }))`,
    `print(names:join("-"), names:includes("a"), names:indexOf("ccc"), names:indexOf("nope"))`,
    `print(names:some(function(v) { return #v == 3 }), names:every(function(v) { return #v == 3 }))`,
    `print(names:slice(2):join(","), names:slice(1, 2):join(","), names:slice(-2):join(","))`,
    `const copy = names:slice()`,
    `print(copy:sort():join(","), names:join(","))`,
    `print(copy:reverse():join(","))`,
    `print(names:concat(["d"], ["e", "f"]):join(","))`,
    `print(([[1, 2], [3]]):flat():join(","))`,
    `print(([1, 2, 3]):reduce(function(sum, v) { return sum + v }, 0))`,
    `const stack = [1, 2]`,
    `print(stack:push(3), stack:join(","), stack:pop(), stack:join(","))`,
    `print(stack:shift(), stack:join(","), stack:unshift(9, 8), stack:join(","))`,
    `let seen = ""`,
    `names:forEach(function(v, i) { seen = seen .. i .. v })`,
    `print(seen)`,
].join("\n"), [
    "bb,ccc",
    "2,1,3",
    "a\t2",
    "bb-a-ccc\ttrue\t3\tnil",
    "true\tfalse",
    "a,ccc\tbb,a\ta,ccc",
    "a,bb,ccc\tbb,a,ccc",
    "ccc,bb,a",
    "bb,a,ccc,d,e,f",
    "1,2,3",
    "6",
    "3\t1,2,3\t3\t1,2",
    "1\t2\t3\t9,8,2",
    "1bb2a3ccc",
])

// --- the string methods ----------------------------------------------------
await runs("@luaut/lua: the string methods", [
    `print(("  hi  "):trim() .. "|", ("  hi"):trimStart() .. "|", ("hi  "):trimEnd() .. "|")`,
    `print(("hello"):startsWith("he"), ("hello"):endsWith("lo"), ("hello"):includes("ell"))`,
    `print(("hello"):indexOf("l"), ("hello"):indexOf("z"))`,
    `print(("hello"):slice(2, 3), ("hello"):slice(-2))`,
    `print(("a.b.c"):replace(".", "-"), ("a.b.c"):replaceAll(".", "-"))`,
    `print(("7"):padStart(3, "0"), ("7"):padEnd(3, "."), ("abc"):padStart(2, "0"))`,
    `print(("x"):upper(), ("Y"):lower())`,
].join("\n"), [
    "hi|\thi|\thi|",
    "true\ttrue\ttrue",
    "3\tnil",
    "el\tlo",
    "a-b.c\ta-b-c",
    "007\t7..\tabc",
    "X\ty",
])

// --- and what is Lua's own is left alone -----------------------------------
{
    const root = project(`declare text: string\nprint(text:upper(), text:trim())\n`)
    const result = await bundle({ entry: join(root, "main.luaut"), config: { types: ["lua"] } })
    const code = result.code ?? ""
    check("@luaut/lua: a string's own Lua methods stay method calls",
        [code.includes("text:upper()"), code.includes("luaut_string.trim(text)")], [true, true])
}

for (const failure of failures) console.error(`FAIL ${failure}`)
const tail = skipped ? ` (${skipped} runs skipped: no Luau interpreter; set LUAU to run them)` : ""
console.log(`\n${passed} passed, ${failures.length} failed${tail}`)
process.exit(failures.length ? 1 : 0)
