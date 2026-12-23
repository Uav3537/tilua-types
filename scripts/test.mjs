/**
 * What the packages here actually do at runtime.
 *
 * A definitions file is checked by whoever loads it, but the libraries also
 * ship code — lowerings and the runtimes they emit — and the standard library
 * built into tilua gives arrays and strings methods that turn `names:filter(f)`
 * into a call. That is worth running.
 *
 * Each case is a tilua file bundled as a project that has the package
 * installed, then run. With `luau` on PATH, or LUAU naming an interpreter, the
 * output is compared —
 *
 *     LUAU=/path/to/luau npm test
 *
 * without one the bundle is still built and checked, and the comparison is
 * skipped. TILUA_COMPILER names a compiler to use instead of the installed one:
 * a checkout's `dist/index.js`.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { createHmac } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const { bundle } = await import(process.env.TILUA_COMPILER ? pathToFileURL(resolve(process.env.TILUA_COMPILER)).href : "@tilua/compiler")

const here = dirname(fileURLToPath(import.meta.url))
// LUAU names the interpreter; failing that, a `luau` on PATH is used.
const luau = process.env.LUAU || (spawnSync("luau", ["--help"]).error ? undefined : "luau")
let passed = 0
let skipped = 0
const failures = []

/** A project with the type libraries installed, as a user's would be.
 *  `@tilua-types/lua` is deprecated — the standard library is built in — and
 *  is not among them. */
function project(source) {
    const root = mkdtempSync(join(tmpdir(), "tilua-types-"))
    mkdirSync(join(root, "node_modules", "@tilua-types"), { recursive: true })
    for (const name of ["luau", "roblox", "sunc", "zod", "crypto", "bridge"]) {
        cpSync(join(here, "..", "packages", name), join(root, "node_modules", "@tilua-types", name), {
            recursive: true,
            filter: path => !path.includes("node_modules"),
        })
    }
    // The lowerings import their helpers from the parser, which a real project
    // has installed beside the compiler.
    mkdirSync(join(root, "node_modules", "@tilua"), { recursive: true })
    symlinkSync(realpathSync(join(here, "..", "node_modules", "@tilua", "parser")), join(root, "node_modules", "@tilua", "parser"), "junction")
    symlinkSync(realpathSync(join(here, "..", "node_modules", "luau-obfuscator")), join(root, "node_modules", "luau-obfuscator"), "junction")
    writeFileSync(join(root, "main.tilua"), source)
    return root
}

/** Bundle and run `source`, and check what it printed. Unless `located`,
 *  the place `print` puts in front of each line is left out of the
 *  comparison: most cases are about what was printed, not where. */
async function runs(name, source, expected, { located = false, stderr: expectedStderr, types = [], prelude = "" } = {}) {
    const root = project(source)
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types } })
    if (result.code === undefined || result.diagnostics.length) {
        const said = result.diagnostics.map(d => `${d.line}:${d.column} ${d.message}`).join("\n    ")
        failures.push(`${name}\n    ${said || "no bundle"}`)
        return
    }
    if (!luau) {
        skipped++
        return
    }
    const file = join(mkdtempSync(join(tmpdir(), "tilua-run-")), "bundle.luau")
    // A prelude goes in front of the bundle's first line, not on a line of its
    // own: every line after it keeps the number the line map gave it.
    writeFileSync(file, prelude + result.code)
    let output
    try {
        // Only the final newline goes: a `print()` of nothing is a line too.
        output = execFileSync(luau, [file], { encoding: "utf8", stdio: "pipe" }).replace(/\r?\n$/, "").split(/\r?\n/)
        if (expectedStderr) {
            failures.push(`${name}\n    expected the bundle to fail`)
            return
        }
    } catch (error) {
        if (!expectedStderr) {
            failures.push(`${name}\n    the bundle failed: ${error.stderr ?? error}`)
            return
        }
        output = String(error.stdout ?? "").trim().split(/\r?\n/).filter(Boolean)
        check(`${name} (stderr)`, String(error.stderr).split(/\r?\n/).slice(0, expectedStderr.length), expectedStderr)
    }
    if (!located) output = output.map(line => line.replace(/^\[main:\d+\]:\t/, ""))
    check(name, output, expected)
}

function check(name, actual, expected) {
    const a = JSON.stringify(actual)
    const b = JSON.stringify(expected)
    if (a === b) { passed++; return }
    failures.push(`${name}\n    expected ${b}\n    actual   ${a}`)
}

await runs("the standard library: the array methods", [
    `const names = ["bb", "a", "ccc"]`,
    `print(names:filter(function(v) { return v.length > 1 }):join(","))`,
    `print(names:map(function(v) { return v.length }):join(","))`,
    `print(names:find(function(v) { return v.length == 1 }), names:findIndex(function(v) { return v.length == 1 }))`,
    `print(names:join("-"), names:includes("a"), names:indexOf("ccc"), names:indexOf("nope"))`,
    `print(names:some(function(v) { return v.length == 3 }), names:every(function(v) { return v.length == 3 }))`,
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
    `names:forEach(function(v, i) { seen = seen + i + v })`,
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

await runs("the standard library: the string methods", [
    `print(("  hi  "):trim() + "|", ("  hi"):trimStart() + "|", ("hi  "):trimEnd() + "|")`,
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

// A tuple, in the order the type wrote the keys — whatever order `pairs` has.
await runs("the standard library: the object methods", [
    `const point = { x: 1, y: "up", z: true }`,
    `print(point:keys():join(","))`,
    `const [x, y, z] = point:values()`,
    `print(x, y, z)`,
    `for (const [key, value] of ipairs(point:entries())) { print(value[1], value[2]) }`,
    `print(({ b: 2, a: 1 }):keys():join(","))`,
    `const scores: { [string]: number } = { amy: 3 }`,
    `print(scores:keys():join(","), scores:values()[1])`,
    `const own = { keys: function() { return "own" } }`,
    `print(own.keys())`,
].join("\n"), [
    "x,y,z",
    "1\tup\ttrue",
    "x\t1",
    "y\tup",
    "z\ttrue",
    "b,a",
    "amy\t3",
    "own",
])

// The console names the place that called it, the way a browser console does;
// `print` and `warn` are left as written. The Luau CLI's `print` joins with a
// tab where Roblox's joins with a space.
await runs("the standard library: print is left as written", [
    `print("a", 1)`,
    `const p = print`,
    `function viaValue() {`,
    `    p("b")`,
    `}`,
    `viaValue()`,
    `print()`,
].join("\n"), [
    "a\t1",
    "b",
    "",
], { located: true })

// `print` and `warn` are the real functions, called or read, and need no runtime.
{
    const root = project(`print("a", 1)\nconst w = warn\n`)
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: [] } })
    const code = result.code ?? ""
    check("the standard library: print and warn are untouched, with no runtime",
        [code.includes(`print("a", 1)`), /\bw = warn;/.test(code), code.includes("tilua_console")],
        [true, true, false])
}

await runs("the standard library: console:log expands tables and describes functions", [
    `const double = (x: number) => x * 2`,
    `console:log({ b: [1, 2], a: "x" }, double)`,
].join("\n"), [
    `[main:2]:\t{`,
    `  a = "x",`,
    `  b = [`,
    `    1,`,
    `    2`,
    `  ]`,
    `} (x: number) => number  (x: number) => x * 2`,
], { located: true })

// `error` still raises, so `pcall` still catches — with the position already
// in the project's files. Level 2 blames the caller, as in Lua.
await runs("the standard library: error is raised with the place it names", [
    `function check(n: number) {`,
    `    if (n < 0) { error("negative", 2) }`,
    `}`,
    `const { success: ok, error: message } = pcall(function() { error("plain") })`,
    `print(ok, message)`,
    `const { success: ok2, error: message2 } = pcall(function() {`,
    `    check(-1)`,
    `})`,
    `print(ok2, message2)`,
    `const { success: ok3, error: value } = pcall(function() { error({ code: 1 }) })`,
    `print(ok3, typeof value)`,
    `const raise = error`,
    `const { success: ok4, error: message4 } = pcall(function() { raise("by value") })`,
    `print(ok4, message4)`,
].join("\n"), [
    "false\tmain.tilua:4: plain",
    "false\tmain.tilua:7: negative",
    "false\tobject",
    "false\tmain.tilua:13: by value",
])

// Nothing caught it: the bundle reports it, with how it got there, and fails.
await runs("the standard library: an uncaught error names the project's files", [
    `function fail() {`,
    `    error("boom")`,
    `}`,
    `print("before")`,
    `fail()`,
].join("\n"), ["before"], {
    stderr: [
        "main.tilua:2: boom",
        "    at main.tilua:2 (fail)",
        "    at main.tilua:5 (load)",
    ],
})

// The compiler writes Lua any Lua runs; Luau's own syntax is the library's to
// ask for, and `roblox` loads it.
{
    const source = [
        `let n = 1`,
        `n += 1`,
        `for (i = 1, 3) { if (i == 2) { continue }; n += i }`,
        `const v = n > 3 ? "big" : "small"`,
        `print(v, buffer.len(buffer.create(n)))`,
    ].join("\n") + "\n"
    const built = {}
    for (const types of [[], ["luau"], ["roblox"]]) {
        const result = await bundle({ entry: join(project(source), "main.tilua"), config: { types } })
        built[types.join() || "none"] = { code: result.code ?? "", problems: result.diagnostics.map(d => d.message) }
    }
    check("@tilua-types/luau: the output is Lua unless a library says its Lua is Luau", [
        built.none.code.includes("n = n + (1)"), built.none.code.includes("continue"), built.none.problems,
        built.luau.code.includes("n += 1"), built.luau.code.includes("continue;"), built.luau.problems,
        built.roblox.code.includes("n += 1"), built.roblox.problems,
    ], [true, false, ["Cannot find name 'buffer'", "Cannot find name 'buffer'"], true, true, [], true, []])
}
await runs("@tilua-types/luau: the same program, as Luau", [
    `let n = 1`,
    `n += 1`,
    `for (i = 1, 3) { if (i == 2) { continue }; n += i }`,
    `print(n > 3 ? "big" : "small", n // 2)`,
].join("\n"), ["big\t3"], { types: ["luau"] })

// The same with `luau` alone as with `roblox`, which loads it.
for (const types of [["luau"], ["roblox"]]) {
    await runs(`@tilua-types/${types[0]}: Luau's globals of several values answer one`, [
        `print(string.unpack("<BB", "ab"):join(","), utf8.codepoint("ab", 1, 2):join(","))`,
        `for (const [at, code] of utf8.codes("ab")) { print(at, code) }`,
        `const fine = coroutine.close(coroutine.create(() => 1))`,
        `print(fine.success, fine.error)`,
        `const broken = coroutine.create(() => { error("oops") })`,
        `coroutine.resume(broken)`,
        `const close = coroutine.close`,
        `const closed = close(broken)`,
        `print(closed.success, typeof closed.error)`,
    ].join("\n"), ["97,98,3\t97,98", "1\t97", "2\t98", "true\tnil", "false\tstring"], { types })
}

// The Luau CLI has no `task` and no signals, so the prelude stands in for
// Roblox's: `task.spawn` runs the callback on a new coroutine, and reports
// what it raised the way Roblox's output would, as "[thread] ...".
const ROBLOX_PRELUDE = [
    `task = { spawn = function(f, ...) local co = coroutine.create(f) local ok, e = coroutine.resume(co, ...) if not ok then print("[thread] " .. tostring(e)) end return co end,`,
    ` defer = function(f, ...) return task.spawn(f, ...) end, delay = function(_, f, ...) return task.spawn(f, ...) end, wait = function() return 0 end }`,
    ` local listeners = {}`,
    ` signal = { Connect = function(self, f) table.insert(listeners, f) return {} end, Once = function(self, f) return self:Connect(f) end, Wait = function() end }`,
    ` fire = function(value) for _, f in listeners do task.spawn(f, value) end end;`,
    ` warn = function(...) print("WARN", ...) end; `,
].join("")

await runs("@tilua-types/roblox: an error in a callback names the project's files", [
    `declare signal: RBXScriptSignal<[string]>`,
    `declare fire: (value: string) => nil`,
    `function touched(value: string) {`,
    `    const part: any = nil`,
    `    print(part.Name)`,
    `}`,
    `signal:Connect(function(value) { touched(value) })`,
    `fire("x")`,
    `task.spawn(function() { error("spawned") })`,
    `const spawn = task.spawn`,
    `spawn(function(n: number) { print(n) }, 7)`,
    `print(task.wait())`,
    `warn("careful")`,
].join("\n"), [
    "[thread] main.tilua:5: attempt to index nil with 'Name'",
    "    at main.tilua:5 (touched)",
    "    at main.tilua:7",
    "[thread] main.tilua:9: spawned",
    "    at main.tilua:9",
    "7",
    "0",
    "WARN\tcareful",
], { types: ["roblox"], prelude: ROBLOX_PRELUDE })

// Several results: Roblox's globals that answer them are one array, and a
// callback Roblox calls itself hands back several values, as Luau has them.
await runs("@tilua-types/roblox: several results", [
    `--@tilua-expect-warning
const [dt, gt] = wait(1)`,
    `print(dt, gt)`,
    `const [h, s, v] = Color3.toHSV(Color3.new(1, 0, 0))`,
    `print(h, s, v)`,
    `const store = game:GetService("DataStoreService"):GetDataStore("x")`,
    `store:UpdateAsync("k", (old: any, info: DataStoreKeyInfo) => ...[old + 1, [7]])`,
    `store:UpdateAsync("k", (old: any, info: DataStoreKeyInfo) => old + 1)`,
].join("\n"), [
    "1\t2",
    "0\t1\t1",
    "2\t2\t7",
    "2\t1\t0",
], {
    types: ["roblox"],
    prelude: ` wait = function(n) return n, 2 end; Color3 = { new = function(r, g, b) return { r, g, b } end, toHSV = function(c) return 0, 1, 1 end };`
        + ` game = { GetService = function() return { GetDataStore = function() return { UpdateAsync = function(self, key, f) local v, ids = f(1, {}) print(v, select("#", f(1, {})), ids and ids[1] or 0) return v, {} end } end } end }; `,
})

await runs("@tilua-types/roblox: several results with names are one object", [
    `const camera = workspace.CurrentCamera as Camera`,
    `const { Position, OnScreen } = camera:WorldToScreenPoint(Vector3.new(1, 2, 3))`,
    `const on: boolean = OnScreen`,
    `print(Position, on)`,
    `const place = game:GetService("TeleportService"):GetPlayerPlaceInstanceAsync(7)`,
    `print(place.CurrentInstance, place.Error, place.PlaceId + 1, place.InstanceId)`,
    `const ordered = game:GetService("DataStoreService"):GetOrderedDataStore("x")`,
    `const { Value, KeyInfo } = ordered:GetAsync("k")`,
    `print(Value ?? 0, KeyInfo == nil)`,
    // Another class's method of the same name answers one value, as ever.
    `print(game:GetService("HttpService"):GetAsync("u", false, {}))`,
    `const [x, y, z] = CFrame.new(1, 2, 3):ToOrientation()`,
    `print(x, y, z)`,
].join("\n"), ["at\ttrue", "false\tnone\t8\tjob", "5\tfalse", "body", "1\t2\t3"], {
    types: ["roblox"],
    prelude: ` Vector3 = { new = function() return "at" end }; workspace = { CurrentCamera = { WorldToScreenPoint = function(self, p) return p, true end } };`
        + ` CFrame = { new = function(a, b, c) return { ToOrientation = function() return a, b, c end } end };`
        + ` game = { GetService = function() return { GetPlayerPlaceInstanceAsync = function(self, id) return false, "none", id, "job" end, GetAsync = function() return "body", "extra" end,`
        + ` GetOrderedDataStore = function() return { GetAsync = function() return 5, {} end } end } end }; `,
})

{
    const root = project([
        `declare signal: RBXScriptSignal<[string]>`,
        `signal:Connect(function(value) {})`,
        `game:GetService("RunService"):BindToRenderStep("step", 1, function(dt) {})`,
        `const sorted = table.sort([2, 1], function(a, b) { return a < b })`,
        `coroutine.wrap(function() {})()`,
    ].join("\n"))
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] } })
    const code = result.code ?? ""
    check("@tilua-types/roblox: only what starts a thread is guarded", [
        code.includes("tilua_roblox.Connect(signal, function(value)"),
        code.includes(`tilua_roblox.BindToRenderStep(game:GetService("RunService"), "step", 1, function(dt)`),
        code.includes("table.sort("),
        code.includes("coroutine.wrap("),
    ], [true, true, true, true])
}

// A copy is what it was copied from, not just an `Instance`.
{
    const root = project([
        `declare module: ModuleScript`,
        `const copy: ModuleScript = module:Clone()`,
        `const part: Part = Instance.new("Part"):Clone():Clone()`,
        `const wrong: Part = module:Clone()`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] } })
    check("@tilua-types/roblox: Clone answers the class it was called on",
        result.diagnostics.map(d => `${d.line}: ${d.message.split(",")[0]}`),
        ["4: Type 'ModuleScript' is not assignable to 'Part'"])
}

{
    const root = project([
        `const s = Signal.new<{ result: number }>()`,
        `s:Fire({ result: "x" })`,
        `s:Connect(function(e) { const n: string = e.result })`,
        `const ping = Signal.new()`,
        `ping:Fire()`,
        `const part = Instance.new("Part")`,
        `const tweens = game:GetService("TweenService")`,
        `tweens:Create(part, TweenInfo.new(1), { Transparency: 1, Position: Vector3.new(0, 0, 0), Anchored: true })`,
        `tweens:Create(part, TweenInfo.new(1), { Transparency: "1" })`,
        `const trove = Trove.new()`,
        `const kept: Part = trove:Add(part)`,
        `trove:Add(5)`,
        `trove:Add(s)`,
        `trove:Connect(part.Touched, function(hit) { const p: string = hit })`,
        `const w: number = Signal.new<number>({ Once: true }):Wait()`,
        `function CreateValue<T>(initial: T) {`,
        `    let current = initial`,
        `    const changed = Signal.new<T>()`,
        `    const set = (next: T) => { current = next; changed:Fire(next) }`,
        `    const event: SignalEvent<T> = changed`,
        `    return { set, Changed: event }`,
        `}`,
        `const health = CreateValue(100)`,
        `health.Changed:Connect(function(v) { const n: number = v })`,
        `health.Changed:Fire(0)`,
        `Signal.new<number>():Fire()`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] } })
    check("@tilua-types/roblox: Signal, Trove and tweens are typed",
        result.diagnostics.map(d => `${d.line}: ${d.message.split(",")[0]}`),
        [
            "2: Argument of type '{ result: string }' is not assignable to parameter of type '{ result: number }'",
            "3: Type 'number' is not assignable to 'string'",
            "9: Argument of type '{ Transparency: \"1\" }' is not assignable to parameter of type '{ Archivable",
            "12: Argument of type '5' is not assignable to parameter of type 'RBXScriptConnection | SignalConnection | Instance | thread | ((...args: any[]) => any) | { Destroy: (self: any) => any }...'",
            "14: Type 'BasePart' is not assignable to 'string'",
            "25: Property 'Fire' does not exist on type 'SignalEvent<number>'",
            "26: Expected 1 argument",
        ])
}

// The Luau CLI has no `task`: this one runs a function or resumes a thread
// right away, as Roblox's `task.spawn` does, and cancels by closing.
const THREAD_PRELUDE = [
    `task = { spawn = function(f, ...) local co = type(f) == "thread" and f or coroutine.create(f)`,
    ` local ok, e = coroutine.resume(co, ...) if not ok then print("[thread] " .. tostring(e)) end return co end,`,
    ` defer = function(f, ...) return task.spawn(f, ...) end, cancel = function(co) coroutine.close(co) end, wait = function() return 0 end };`,
].join("")

await runs("@tilua-types/roblox: a Signal hands over what it fires, and a Trove cleans up", [
    `const s = Signal.new<{ result: number }>()`,
    `const c = s:Connect(function(e) { print("a", e.result) })`,
    `s:Once(function(e) { print("once", e.result) })`,
    `s:Fire({ result: 1 })`,
    `s:Fire({ result: 2 })`,
    `c:Disconnect()`,
    `print(c.Connected)`,
    `s:Fire({ result: 3 })`,
    `const sent = setmetatable({ result: 4 }, { __index: { kind: "kept" } })`,
    `s:Connect(function(e) { print(e == sent, getmetatable(e) == getmetatable(sent)) })`,
    `s:Fire(sent)`,
    `const done = Signal.new<number>({ Once: true })`,
    `task.spawn(function() { print("waited", done:Wait()) })`,
    `done:Fire(7)`,
    `done:Connect(function(n) { print("late", n) })`,
    `print(done:Wait())`,
    `print(pcall(function() { done:Fire(8) }).success)`,
    `const ping = Signal.new()`,
    `ping:Connect(function() { print("ping") })`,
    `ping:Fire()`,
    `const trove = Trove.new()`,
    `trove:Add(function() { print("fn") })`,
    `trove:Add(s)`,
    `const inner = trove:Extend()`,
    `inner:Add(function() { print("inner") })`,
    `trove:Add(ping:Connect(function() { print("never") }))`,
    `const thread = coroutine.create(function() {})`,
    `trove:Add(thread)`,
    `trove:Clean()`,
    `print(coroutine.status(thread))`,
    `ping:Fire()`,
    `s:Fire({ result: 5 })`,
    `print("end")`,
].join("\n"), [
    "a\t1",
    "once\t1",
    "a\t2",
    "false",
    "true\ttrue",
    "waited\t7",
    "late\t7",
    "7",
    "false",
    "ping",
    "inner",
    "fn",
    "dead",
    "ping",
    "end",
], { types: ["roblox"], prelude: THREAD_PRELUDE })

// Every function is in a namespace, and none of them is a global: the
// namespaces are the runtime's, built from what the executor has.
{
    const root = project([
        `declare module: ModuleScript`,
        `let source = ""`,
        `if (scripts.decompile) source = scripts.decompile(module)`,
        `const info = debug.getinfo(print)`,
        `const lines: number = info.currentline`,
        `let name = ""`,
        `let version = ""`,
        `if (executor.identify) { ;{ name, version } = executor.identify() }`,
        `let body = ""`,
        `if (http.request) body = http.request({ Url: "https://example.com" }).Body`,
        `if (instance.save) instance.save({ noscripts: true })`,
        `if (input.keypress) input.keypress(0x57)`,
        `if (teleport.queue) teleport.queue(source + name + version + body + lines)`,
        `const files = fs`,
        `if (files.write and files.read) files.write("a.txt", files.read("b.txt"))`,
        `-- A function that may be missing is not one that can be called`,
        `fs.read("x")`,
        `queueteleport("x")`,
        `readfile("x")`,
        `fs.readfile("x")`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["sunc"] } })
    const code = result.code ?? ""
    check("@tilua-types/sunc: namespaces, read from the runtime",
        [result.diagnostics.map(d => d.message.split(",")[0]), code.includes("tilua_sunc.scripts.decompile(module)"),
            code.includes("tilua_sunc.executor.identify()"), code.includes("files = tilua_sunc.fs;"), code.includes("debug.getinfo(print)")],
        [["Cannot find name 'queueteleport'", "Cannot find name 'readfile'", "'fs.read' is possibly nil. Check it first", "Property 'readfile' does not exist on type '{ read"], true, true, true, true])
}

{
    const root = project([
        `const state = Instance.new<"Idle" | "Run">("StringValue")`,
        `const kept: StringValue<"Idle" | "Run"> = state`,
        `const level: IntValue<1 | 2> = Instance.new<1 | 2>("IntValue")`,
        `const ref: ObjectValue<Model> = Instance.new<Model>("ObjectValue")`,
        `const ev = Instance.new<[number, string]>("BindableEvent")`,
        `ev.Event:Connect((n, s) => print(n + 1, s:upper()))`,
        `const fn: BindableFunction<[number], string> = Instance.new<[number], string>("BindableFunction", workspace)`,
        `const part: Part = Instance.new("Part", workspace)`,
        `const plain: StringValue = Instance.new("StringValue")`,
        `function make(name: "Part" | "Folder"): Part | Folder { return Instance.new(name) }`,
        `state.Value = "Fly"`,
        `const bad = Instance.new<5>("StringValue")`,
        `const none = Instance.new("Nope")`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] } })
    check("@tilua-types/roblox: Instance.new takes what a generic class holds",
        result.diagnostics.map(d => `${d.line}: ${d.message.split(" to ")[0]}`), [
            "11: Type '\"Fly\"' is not assignable",
            "12: Type '5' does not satisfy the constraint 'string'",
            "13: Argument of type '\"Nope\"' is not assignable",
        ])
}

// `ObjectValue<T>`, `StringValue<T>`, `BindableEvent<A>` and `BindableFunction<A, R>` carry what
// the program chooses, the bare name taking the defaults; a remote's arguments
// came from the other side, and are `unknown` until checked.
{
    const root = project([
        `const ref = Instance.new("ObjectValue") as ObjectValue<Model>`,
        `const target = ref.Value`,
        `if (target) print(target.PrimaryPart)`,
        `const plain: ObjectValue = ref`,
        `const made = Instance.new("ObjectValue")`,
        `made.Value = workspace`,
        `const thing = workspace:FindFirstChild("Ref")`,
        `if (thing and thing:IsA("ObjectValue")) print(thing.Value?.Name)`,
        `const ev = Instance.new("BindableEvent") as BindableEvent<[number, string]>`,
        `ev.Event:Connect((n, s) => print(n + 1, s:upper()))`,
        `ev:Fire(1, "a")`,
        `const anyEvent: BindableEvent = ev`,
        `const fn = Instance.new("BindableFunction") as BindableFunction<[number], string>`,
        `fn.OnInvoke = n => tostring(n)`,
        `const back: string = fn:Invoke(2)`,
        `const remote = Instance.new("RemoteEvent")`,
        `remote.OnServerEvent:Connect((player, amount) => {`,
        `    if (typeof amount == "number") print(player.Name, amount + 1)`,
        `})`,
        `ev:Fire("x", 1)`,
        `const wrong: ObjectValue<Model> = made`,
        `remote.OnServerEvent:Connect((player, amount) => print(amount + 1))`,
        `const state = Instance.new("StringValue") as StringValue<"Idle" | "Run">`,
        `state.Value = "Run"`,
        `state.Changed:Connect(v => { const s: "Idle" | "Run" = v; print(s) })`,
        `const plainState: StringValue = state`,
        `const text: string = Instance.new("StringValue").Value`,
        `state.Value = "Fly"`,
        `const bad = Instance.new("StringValue") as StringValue<number>`,
        `const flag = Instance.new("BoolValue") as BoolValue<true>`,
        `const yes: true = flag.Value`,
        `const level = Instance.new("IntValue") as IntValue<1 | 2 | 3>`,
        `level.Value = 2`,
        `const plainFlag: BoolValue = flag`,
        `flag.Value = false`,
        `level.Value = 4`,
        `const badFlag = Instance.new("BoolValue") as BoolValue<"yes">`,
        `const badNumber = Instance.new("NumberValue") as NumberValue<string>`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] } })
    check("@tilua-types/roblox: generic classes, and remotes' unknown",
        result.diagnostics.map(d => `${d.line}: ${d.message.split(",")[0]}`), [
            "20: Argument of type '\"x\"' is not assignable to parameter of type 'number'",
            "21: Type 'ObjectValue<Instance>' is not assignable to 'ObjectValue<Model>'",
            "22: Operator '+' cannot be applied to types 'unknown' and '1'",
            "28: Type '\"Fly\"' is not assignable to '\"Idle\" | \"Run\"'",
            "29: Type 'number' does not satisfy the constraint 'string'",
            "35: Type 'false' is not assignable to 'true'",
            "36: Type '4' is not assignable to '1 | 2 | 3'",
            "37: Type '\"yes\"' does not satisfy the constraint 'boolean'",
            "38: Type 'string' does not satisfy the constraint 'number'",
        ])
}

// An executor has one spelling of each, and the program is written with the
// one name; `http.request(types => ...)` writes what a Luau table cannot hold.
const EXECUTOR_PRELUDE = [
    `http_request = function(o) print(o.Method, o.Url, o.Headers and o.Headers["Content-Type"], o.Body) return { Body = "ok", StatusCode = 200, StatusMessage = "OK", Success = true, Headers = {} } end;`,
    ` queueonteleport = function(code) print("queued", code) end;`,
    ` getexecutorname = function() return "Exec", "1.0" end;`,
    ` readfile = function(path) return "read " .. path end;`,
    // `HttpService:JSONEncode` is the language's: the service itself is
    // only asked for.
    ` game = { GetService = function() return {} end }; `,
].join("")

await runs("@tilua-types/sunc: one name for each spelling, and a body built by a function", [
    `const identify = executor.identify`,
    `const queue = teleport.queue`,
    `const send = http.request`,
    `if (not identify or not queue or not send or not fs.read) error("missing")`,
    `const { name, version } = identify()`,
    `queue(\`print("\${name} \${version}")\`)`,
    `print(send({ Url: "https://a", Body: "raw" }).Body)`,
    `send(types => ({`,
    `    Url: "https://b",`,
    `    Method: "POST",`,
    `    Body: { name: "x", team: types.null, gone: types.undefined, tags: [], meta: {}, list: [1, types.undefined, "q\\"\\t"] },`,
    `}))`,
    `send(types => ({ Url: "https://c", Method: "POST", Headers: { ["content-type"]: "text/json" }, Body: [types.null] }))`,
    `const json = game:GetService("HttpService")`,
    `send(types => ({ Url: "https://d", Body: json:JSONEncode({ a: types.null, b: [1] }) }))`,
    `print(fs.read("a.txt"))`,
    // The executor's own globals are out of reach: a name the runtime reads
    // one by is nil where the script writes it.
    `--@tilua-expect-error`,
    `const raw: any = readfile`,
    `--@tilua-expect-error`,
    `print(raw, getrawmetatable)`,
    `print(typeof env.getgenv, typeof identity)`,
    // A name the script declares is the script's own, whatever it is called.
    `do {`,
    `    function getgenv() { return "mine" }`,
    `    const readfile = (path: string) => \`own \${path}\``,
    `    const fs = "shadow"`,
    `    print(getgenv(), readfile("x"), fs)`,
    `}`,
    `print(clipboard.set == nil, fs.write == nil, drawing.new == nil)`,
].join("\n"), [
    "queued\tprint(\"Exec 1.0\")",
    "nil\thttps://a\tnil\traw",
    "ok",
    "POST\thttps://b\tapplication/json\t{\"list\":[1,null,\"q\\\"\\t\"],\"meta\":{},\"name\":\"x\",\"tags\":[],\"team\":null}",
    "POST\thttps://c\tnil\t[null]",
    "nil\thttps://d\tnil\t{\"a\":null,\"b\":[1]}",
    "read a.txt",
    "nil\tnil",
    "nil\tobject",
    "mine\town x\tshadow",
    "true\ttrue\ttrue",
], { types: ["sunc"], prelude: EXECUTOR_PRELUDE })

await runs("@tilua-types/sunc: several values are one object", [
    `if (not executor.identify or not crypt.encrypt or not instance.gethidden or not fs.loadfile) error("missing")`,
    `const { name, version } = executor.identify()`,
    `const { ciphertext, iv } = crypt.encrypt("text", "key")`,
    `const { value, hidden } = instance.gethidden(workspace, "Secret")`,
    `const good = fs.loadfile("good")`,
    `const bad = fs.loadfile("bad")`,
    `print(name, version, ciphertext, iv, value, hidden)`,
    `if (good.success) print(good.data())`,
    `print(bad.success, bad.error, bad.data)`,
].join("\n"), ["Exec\t1.0\tsealed text\tiv\tnil\ttrue", "7", "false\tno such file\tnil"], { types: ["sunc"], prelude: EXECUTOR_PRELUDE + [
    `crypt = { encrypt = function(data) return "sealed " .. data, "iv" end };`,
    ` gethiddenproperty = function() return nil, true end;`,
    ` loadfile = function(path) if path == "good" then return function() return 7 end end return nil, "no such file" end; `,
].join("") })

// What the project keeps in the executor, and `http.to`: an immutable
// builder whose GETs are cached as a browser's are, in memory and sealed on
// disk. The prelude is the executor: a clock the test moves, a filesystem in
// a table, and a server that says how long each answer is good for.
const KEEPING_PRELUDE = [
    `NOW = 1796000000; os = setmetatable({ time = function() return NOW end }, { __index = os });`,
    ` advance = function(n) NOW = NOW + n end;`,
    ` GENV = { hookfunction = function() end, readfile = function() end, mine = function() end, cache = {} }; FILES = {};`,
    ` getgenv = function() return GENV end; gethwid = function() return "HW-1" end;`,
    ` wipe = function() for k in pairs(GENV) do GENV[k] = nil end end;`,
    ` genvKeys = function() local out = {} for k, v in pairs(GENV) do if type(v) == "table" and k ~= "cache" then out[#out + 1] = #k .. ":" .. tostring(string.match(k, "^%x+$") ~= nil) end end return table.concat(out, ",") end;`,
    ` diskSummary = function() local files, plain = 0, false for p, v in pairs(FILES) do if type(v) == "string" then files = files + 1 if string.find(v, "n", 1, true) and string.find(v, '"n":1', 1, true) then plain = true end end end return files .. " files, plain " .. tostring(plain) end;`,
    ` readfile = function(p) return FILES[p] end; writefile = function(p, d) FILES[p] = d end;`,
    ` isfile = function(p) return type(FILES[p]) == "string" end; isfolder = function(p) return FILES[p] == true end;`,
    ` makefolder = function(p) FILES[p] = true end; delfile = function(p) FILES[p] = nil end;`,
    ` delfolder = function(f) for p in pairs(FILES) do if p == f or string.sub(p, 1, #f + 1) == f .. "/" then FILES[p] = nil end end end;`,
    ` local function answer(status, headers, body) return { StatusCode = status, StatusMessage = status == 200 and "OK" or "Other", Success = status < 400, Headers = headers, Body = body } end;`,
    ` request = function(o) local h = o.Headers or {}; print("net", o.Method, o.Url, h["If-None-Match"] or "-");`,
    ` if o.Url == "https://api/a?x=1" then if h["If-None-Match"] == '"v1"' then return answer(304, {}, "") end return answer(200, { ["Cache-Control"] = "max-age=60", ETag = '"v1"' }, '{"n":1}') end;`,
    ` if o.Url == "https://api/nostore" then return answer(200, { ["Cache-Control"] = "no-store, max-age=60" }, "ns") end;`,
    ` if o.Url == "https://api/p" then return answer(o.Method == "GET" and 200 or 201, { ["Cache-Control"] = "max-age=60" }, o.Method .. ":" .. tostring(o.Body)) end;`,
    ` if o.Url == "https://api/auth" then return answer(200, { ["cache-control"] = "max-age=60" }, h.Authorization) end;`,
    ` if o.Url == "https://api/old" then return answer(200, { Date = "Sun, 06 Nov 1994 08:49:37 GMT", Expires = "Sun, 06 Nov 1994 08:50:37 GMT" }, "old") end;`,
    ` return answer(404, {}, "") end;`,
].join("")

await runs("@tilua-types/sunc: env.getmain, executor.fingerprint and http.to", [
    `declare function advance(seconds: number): void`,
    `declare function wipe(): void`,
    `declare function genvKeys(): string`,
    `declare function diskSummary(): string`,
    `const fingerprint = executor.fingerprint()`,
    `print(fingerprint.length, fingerprint == executor.fingerprint(), fingerprint ~= executor.fingerprint("other"))`,
    `-- What the executor cannot read (no game here, no identifyexecutor) is left out`,
    `const parts = executor.components()`,
    `const names: string[] = []`,
    `for (const [name] of pairs(parts)) names:push(name)`,
    `print(names:sort():join(","), parts.hwid, parts.timezone, parts.genv)`,
    `const main = env.getmain()`,
    `main.score = 5`,
    `print(env.getmain() == main, env.getmain().score, genvKeys())`,
    `const to = http.to`,
    `if (not to) error("no builder")`,
    `const headersOf = (b: HttpBuilder) => b:build().Headers ?? {}`,
    `const base = to("https://api"):header("X-A", "1")`,
    `const other = base:header("x-a", "2"):header("X-B", "b")`,
    `print(headersOf(base)["X-A"], headersOf(other)["x-a"], headersOf(other)["X-B"], headersOf(base)["X-B"])`,
    `print(base:path("/v1/"):path("users"):query({ b: 2, a: "x y" }):query("c", true):build().Url)`,
    `const a = to("https://api/a"):query("x", 1)`,
    `const first = a:get()`,
    `const data = first:json() as { n: number }`,
    `print(first.status, first.ok, first.fromCache, data.n)`,
    `print(a:get().fromCache, a:get().headers.age)`,
    `advance(30)`,
    `print(a:get().headers.age)`,
    `advance(40)`,
    `const revalidated = a:get()`,
    `print(revalidated.status, revalidated.fromCache, revalidated.body)`,
    `print(a:get().fromCache)`,
    `print(a:cache("reload"):get().fromCache)`,
    `print(a:cache("no-cache"):get().fromCache)`,
    `print(a:cache("no-store"):get().fromCache)`,
    `-- Another script, with nothing in memory: the sealed file answers`,
    `wipe()`,
    `print(a:get().fromCache, diskSummary())`,
    `print(env.getmain().score)`,
    `print(to("https://api/nostore"):get().fromCache, to("https://api/nostore"):get().fromCache)`,
    `const missing = to("https://api/never"):cache("only-if-cached"):get()`,
    `print(missing.status, missing.ok)`,
    `const p = to("https://api/p")`,
    `print(p:get().body, p:get().fromCache)`,
    `print(p:json(types => ({ a: types.null })):post().body)`,
    `print(p:get().fromCache)`,
    `const auth = to("https://api/auth")`,
    `print(auth:header("Authorization", "t1"):get().body, auth:header("Authorization", "t1"):get().fromCache, auth:header("Authorization", "t2"):get().body)`,
    `-- Expired before it was asked: nothing to revalidate with, so asked again`,
    `print(to("https://api/old"):get().fromCache, to("https://api/old"):get().fromCache, to("https://api/old"):cache("force-cache"):get().fromCache)`,
    `http.clearcache()`,
    `print(a:get().fromCache, diskSummary())`,
].join("\n"), [
    "64\ttrue\ttrue",
    "capabilities,genv,hwid,math,quirks,timezone\tHW-1\t0/0\t2",
    "true\t5\t24:true",
    "1\t2\tb\tnil",
    "https://api/v1/users?a=x%20y&b=2&c=true",
    "net\tGET\thttps://api/a?x=1\t-",
    "200\ttrue\tfalse\t1",
    "true\t0",
    "30",
    "net\tGET\thttps://api/a?x=1\t\"v1\"",
    "200\ttrue\t{\"n\":1}",
    "true",
    "net\tGET\thttps://api/a?x=1\t-",
    "false",
    "net\tGET\thttps://api/a?x=1\t\"v1\"",
    "true",
    "net\tGET\thttps://api/a?x=1\t-",
    "false",
    "true\t1 files, plain false",
    "nil",
    "net\tGET\thttps://api/nostore\t-",
    "net\tGET\thttps://api/nostore\t-",
    "false\tfalse",
    "504\tfalse",
    "net\tGET\thttps://api/p\t-",
    "GET:nil\ttrue",
    "net\tPOST\thttps://api/p\t-",
    "POST:{\"a\":null}",
    "net\tGET\thttps://api/p\t-",
    "false",
    "net\tGET\thttps://api/auth\t-",
    "net\tGET\thttps://api/auth\t-",
    "t1\ttrue\tt2",
    "net\tGET\thttps://api/old\t-",
    "net\tGET\thttps://api/old\t-",
    "net\tGET\thttps://api/old\t-",
    "false\tfalse\tfalse",
    "net\tGET\thttps://api/a?x=1\t-",
    "false\t1 files, plain false",
], { types: ["sunc"], prelude: KEEPING_PRELUDE })

// `websocket.open`: a socket whose handlers outlive its connections. The
// prelude is the executor: a scheduler whose clock the test moves, and a
// `WebSocket.connect` that can be told to fail, to drop, and to answer.
const SOCKET_PRELUDE = [
    `NOW = 0; QUEUE = {}; FAILS = 0;`,
    ` task = { spawn = function(f, ...) local co = type(f) == "thread" and f or coroutine.create(f)`,
    ` local ok, e = coroutine.resume(co, ...) if not ok then print("[thread] " .. tostring(e)) end return co end,`,
    ` defer = function(f, ...) table.insert(QUEUE, { at = NOW, f = f, args = table.pack(...) }) end,`,
    ` wait = function(n) print("wait", n) table.insert(QUEUE, { at = NOW + n, f = coroutine.running(), args = table.pack() }) coroutine.yield() return n end };`,
    ` step = function(n) NOW = NOW + (n or 0) while true do local i = nil for k, j in QUEUE do if j.at <= NOW and (i == nil or j.at < QUEUE[i].at) then i = k end end`,
    ` if i == nil then break end local j = table.remove(QUEUE, i) task.spawn(j.f, table.unpack(j.args, 1, j.args.n)) end end;`,
    ` local function signal() local s = { list = {} } function s:Connect(f) table.insert(s.list, f)`,
    ` return { Disconnect = function() local i = table.find(s.list, f) if i then table.remove(s.list, i) end end } end`,
    ` function s:Fire(...) for _, f in table.clone(s.list) do f(...) end end return s end;`,
    ` WebSocket = { connect = function(url) if FAILS > 0 then FAILS -= 1 print("connect fails") error("refused", 0) end print("connect", url)`,
    ` local c = { OnMessage = signal(), OnClose = signal() } function c:Send(m) print("server got", m) end`,
    ` function c:Close() print("client closed") c.OnClose:Fire() end LAST = c return c end };`,
    ` serverSend = function(m) LAST.OnMessage:Fire(m) end; drop = function() print("dropped") LAST.OnClose:Fire() end; failNext = function(n) FAILS = n end;`,
].join("")

await runs("@tilua-types/sunc: websocket.open keeps its handlers through reconnects", [
    `declare function step(seconds?: number): void`,
    `declare function serverSend(message: string): void`,
    `declare function drop(): void`,
    `declare function failNext(count: number): void`,
    `const open = websocket.open`,
    `if (not open) error("no open")`,
    `const ws = open("wss://feed", { reconnect: { delay: 1, maxDelay: 3 }, json: true })`,
    `print(ws.state)`,
    `ws:onOpen(() => {`,
    `    print("open", ws.state)`,
    `    ws:send({ type: "sub" })`,
    `})`,
    `ws:onMessage(message => print("message", (message as { n: number }).n))`,
    `ws:onClose(reconnecting => print("close", reconnecting, ws.state))`,
    `ws:onError(problem => print("error", problem))`,
    `ws:send(types => ({ early: true, gone: types.null }))`,
    `step()`,
    `serverSend('{"n":1}')`,
    `serverSend("nope")`,
    `-- Dropped, then two refusals: 1 s, 1 s, 2 s, and opened again`,
    `failNext(2)`,
    `drop()`,
    `ws:send([1])`,
    `step(1)`,
    `step(1)`,
    `print(ws.state)`,
    `step(2)`,
    `serverSend('{"n":2}')`,
    `ws:close()`,
    `const late = pcall(() => ws:send("late"))`,
    `print(ws.state, late.success)`,
    `step(10)`,
    `-- Plain strings, no reconnect, and a handler taken away`,
    `const plain = open("wss://plain")`,
    `const off = plain:onMessage(message => print("plain", message))`,
    `plain:onClose(reconnecting => print("plain close", reconnecting, plain.state))`,
    `step()`,
    `serverSend("a")`,
    `off()`,
    `serverSend("b")`,
    `drop()`,
    `-- Refused, with a limit on attempts: gives up`,
    `failNext(5)`,
    `const limited = open("wss://limited", { reconnect: { delay: 2, attempts: 2 } })`,
    `limited:onError(problem => print("limited error", problem))`,
    `limited:onClose(reconnecting => print("limited close", reconnecting, limited.state))`,
    `step()`,
    `step(2)`,
    `failNext(0)`,
    `-- Without json, only strings`,
    `--@tilua-expect-error`,
    `const never = () => plain:send(5)`,
].join("\n"), [
    "connecting",
    "connect\twss://feed",
    "server got\t{\"early\":true,\"gone\":null}",
    "open\topen",
    "server got\t{\"type\":\"sub\"}",
    "message\t1",
    "error\twebsocket: a message that is not JSON: nope",
    "dropped",
    "close\ttrue\treconnecting",
    "wait\t1",
    "connect fails",
    "error\trefused",
    "wait\t1",
    "connect fails",
    "error\trefused",
    "wait\t2",
    "reconnecting",
    "connect\twss://feed",
    "server got\t[1]",
    "open\topen",
    "server got\t{\"type\":\"sub\"}",
    "message\t2",
    "client closed",
    "close\tfalse\tclosed",
    "closed\tfalse",
    "connect\twss://plain",
    "plain\ta",
    "dropped",
    "plain close\tfalse\tclosed",
    "connect fails",
    "limited error\trefused",
    "wait\t2",
    "connect fails",
    "limited error\trefused",
    "limited close\tfalse\tclosed",
], { types: ["sunc"], prelude: SOCKET_PRELUDE })

// `HttpService:JSONEncode` and `JSONDecode` are the language's JSON: `[]` is
// an array and `{}` an object, empty or not, both ways.
await runs("@tilua-types/roblox: JSON knows [] from {}", [
    `const http = game:GetService("HttpService")`,
    `print(http:JSONEncode({ list: [], map: {}, n: 1.5, s: "a\\"b", nested: [{}, [true, false]] }))`,
    `const back = http:JSONDecode(\`{"list":[],"map":{},"xs":[1,2],"u":"\\\\u00e9","gone":null}\`)`,
    `print(typeof back.list, typeof back.map, back.xs.length, back.u, back.gone)`,
    `print(http:JSONEncode(back))`,
    `const bad = pcall(() => http:JSONDecode("[1,"))`,
    `print(bad.success, bad.error)`,
].join("\n"), [
    `{"list":[],"map":{},"n":1.5,"nested":[{},[true,false]],"s":"a\\"b"}`,
    "array\tobject\t2\té\tnil",
    `{"list":[],"map":{},"u":"é","xs":[1,2]}`,
    "false\tInvalid JSON at line 1: nothing where a value belongs",
], { types: ["roblox"], prelude: ` game = { GetService = function() return {} end }; ` })

await runs("@tilua-types/roblox: JSONEncode of a function writes what it builds, null and undefined where it puts them", [
    `const http = game:GetService("HttpService")`,
    `print(http:JSONEncode(function(marker) { return { a: marker.null, b: marker.undefined, list: [1, marker.undefined, marker.null, 2] } }))`,
    `print(http:JSONEncodeAsync(function(marker) { return marker.null }))`,
].join("\n"), [
    `{"a":null,"list":[1,null,null,2]}`,
    "null",
], { types: ["roblox"], prelude: ` game = { GetService = function() return {} end }; ` })

// `pairs`, `ipairs` and `gmatch` answer arrays, like everything else here,
// so a loop walks what their type says it walks.
await runs("the standard library: pairs, ipairs and gmatch walk arrays", [
    `const names = ["a", "b"]`,
    `for (const [i, name] of ipairs(names)) { print(i, name) }`,
    `const scores: { [string]: number } = { only: 1 }`,
    `for (const [key, score] of pairs(scores)) { print(key, score) }`,
    `for (const [word] of ("a b"):gmatch("%a+")) { print(word) }`,
    `for (const [k, v] of pairs(["x"])) { print(k, v) }`,
].join("\n"), [
    "1	a",
    "2	b",
    "only	1",
    "a",
    "b",
    "1	x",
])

{
    const root = project([
        `const names = ["a"]`,
        `for (const [i, name] of ipairs(names)) { print(i, name) }`,
    ].join("\n") + "\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: [] } })
    const code = result.code ?? ""
    // Taken apart in the loop, the pair is never a table: Lua's own `ipairs`.
    check("the standard library: a loop that takes the pair apart is Lua's own",
        code.includes("for i, name in ipairs(names) do"), true)
}

{
    const root = project(`declare text: string\nprint(text:upper(), text:trim())\n`)
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: [] } })
    const code = result.code ?? ""
    check("the standard library: a string's own Lua methods stay method calls",
        [code.includes("text:upper()"), code.includes("tilua_string.trim(text)")], [true, true])
}

await runs("zod: parses, reports each issue with its path, and strips unknown keys", [
    "import { z } from \"zod\"",
    "const User = z.object({",
    "    name: z.string():trim():min(2),",
    "    age: z.number():int():nonnegative():optional(),",
    "    role: z.enum([\"admin\", \"user\"]):default(\"user\"),",
    "    tags: z.array(z.string()):max(2),",
    "})",
    "type User = z.infer<typeof User>",
    "const ok: User = User:parse({ name: \"  ann \", tags: [\"a\"], extra: 1 })",
    "print(ok.name, ok.role, ok.age, rawget(ok, \"extra\"), ok.tags.length, typeof ok.tags)",
    "const bad = User:safeParse({ name: \"a\", age: 1.5, tags: [\"a\", 2, \"c\"] })",
    "if (not bad.success) { print(bad.error.message) }",
    "print(User:is({ name: \"bob\", tags: [] }), User:is(5))",
    "const thrown = pcall(() => z.number():parse(\"x\"))",
    "print(thrown.success)",
    "const Point = z.tuple([z.number(), z.number()]):transform(p => p[1] + p[2])",
    "print(Point:parse([1, 2]), z.union([z.string(), z.number()]):is(true))",
    "const Scores = z.record(z.string(), z.number():positive())",
    "print(Scores:safeParse({ a: 1, b: -1 }).error?.message)",
    "const Strict = User:pick(\"name\"):strict()",
    "print(Strict:safeParse({ name: \"xx\", other: 1 }).error?.message)",
    "print(User:partial():is({}), z.string():pattern(\"^%d+$\"):is(\"12\"), z.literal(3):is(4))",
    "const custom = z.custom<string>(v => v == \"yes\", \"say yes\")",
    "print(custom:safeParse(\"no\").error?.message)",
    "const schemas = z",
    "print(schemas.string():is(\"s\"))",
].join("\n"), [
    "ann\tuser\tnil\tnil\t1\tarray",
    "age: Number must be an integer",
    "name: String must contain at least 2 character(s)",
    "tags[2]: Expected string, received number",
    "tags: Array must contain at most 2 element(s)",
    "true\tfalse",
    "false",
    "3\tfalse",
    "b: Number must be greater than 0",
    "Unrecognized key(s) in object: 'other'",
    "true\ttrue\tfalse",
    "say yes",
    "true",
], { types: [] })

// A union that takes nothing says what was wrong with the option the value
// was meant to be: the one its discriminant names, or else the one that
// took it for its kind of thing.
await runs("zod: a union reports the option the value was meant to be", [
    "import { z } from \"zod\"",
    "const Cmd = z.object({ type: z.literal(\"cmd\"), name: z.string() })",
    "const Msg = z.object({ type: z.literal(\"msg\"), text: z.string(), team: z.number() })",
    "const Event = z.union([Cmd, Msg])",
    "type Event = z.infer<typeof Event>",
    "const e: Event = Event:parse({ type: \"msg\", text: \"hi\", team: 2 })",
    "if (e.type == \"msg\") { print(e.team + 1) }",
    "print(Event:safeParse({ type: \"msg\", text: \"hi\", team: \"red\" }).error?.message)",
    "print(Event:safeParse({ type: \"nope\" }).error?.message)",
    "const Loose = z.union([z.object({ id: z.number() }), z.string()])",
    "print(Loose:safeParse({ id: \"x\" }).error?.message)",
    "print(Loose:safeParse(true).error?.message)",
].join("\n"), [
    "3",
    "team: Expected number, received string",
    "type: Expected \"cmd\" | \"msg\", received \"nope\"",
    "id: Expected number, received string",
    "Invalid input: it matches none of the union's 2 options, received boolean",
], { types: [] })

// Without an import `z` is no more than any other global nothing declared:
// left as written, and none of the runtime comes along.
{
    const root = project(`const s = z.string()
`)
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: [] } })
    const code = result.code ?? ""
    check("zod: `z` is the library's, not the language's",
        [code.includes("z.string()"), code.includes("received")], [true, false])
}

// What the entry exports is cast to its Luau type, so a script that
// `require`s the bundle knows what it got — and `luau-analyze`, where there
// is one, checks such a script against it.
{
    const source = [
        `import { origin } from "./shape"`,
        `import type { Point } from "./shape"`,
        `export { origin }`,
        `export type { Point }`,
        `export type Box<T> = { value: T, next?: Box<T> }`,
        `export class Dog {`,
        `    name: string`,
        `    private secret = 1`,
        `    constructor(name: string) { this.name = name }`,
        `    function friend(): Dog { return this }`,
        `}`,
        `export function boxed(n: number): Box<number> { return { value: n } }`,
        `export function id<T>(v: T): T { return v }`,
        `export const tag: "a" | "b" = "a"`,
        `export const maybe: ((x: number) => string) | nil = nil`,
        `export const odd = { "b c": true, "end": 1 }`,
        `export default function () {}`,
        `print(boxed(2).value)`,
    ].join("\n")
    const build = async (config, lineMap = false) => {
        const root = project(source)
        writeFileSync(join(root, "shape.tilua"), "export interface Point { x: number; y: number }\nexport function origin(): Point { return { x: 0, y: 0 } }\n")
        return bundle({ entry: join(root, "main.tilua"), config, lineMap })
    }
    const typed = await build({ types: ["luau"] })
    const code = typed.code ?? ""
    const tail = code.slice(code.indexOf("export type"))
    check("@tilua-types/luau: typed exports — the entry's export types, and the cast through any", [
        typed.diagnostics.map(d => d.message),
        tail.includes("export type Point = { x: number, y: number };"),
        tail.includes("export type Box<T> = { value: T, next: Box<T>? };"),
        tail.includes("export type Dog = { name: string, friend: (self: Dog) -> Dog, ClassObject: DogClass };"),
        /\ntype DogClass = \{ new: \(name: string\) -> Dog, /.test(tail),
        tail.includes("return (G.require(\"main\") :: any) :: { origin: () -> Point, Dog: DogClass, "
            + "boxed: (n: number) -> Box<number>, id: <T>(v: T) -> T, tag: \"a\" | \"b\", maybe: ((x: number) -> string)?, "
            + "odd: { [\"b c\"]: boolean, [\"end\"]: number }, default: () -> () };"),
    ], [[], true, true, true, true, true])
    const mapped = await build({ types: ["luau"] }, true)
    check("@tilua-types/luau: typed exports — with the line map, what xpcall answered is cast",
        /\nreturn \(result :: any\) :: \{ origin: /.test(mapped.code ?? ""), true)
    const off = await build({ types: ["luau"], typedExports: false })
    check("@tilua-types/luau: typed exports — off in the config", [
        off.diagnostics.map(d => d.message), /::|export type/.test(off.code ?? "::"),
    ], [[], false])
    const lua = await build({ types: [] })
    check("@tilua-types/luau: typed exports — plain Lua has no types", /::|export type/.test(lua.code ?? "::"), false)

    const analyzer = process.env.LUAU_ANALYZE || (spawnSync("luau-analyze", ["--help"]).error ? undefined : "luau-analyze")
    if (luau && analyzer && typed.code !== undefined) {
        const folder = mkdtempSync(join(tmpdir(), "tilua-typed-"))
        writeFileSync(join(folder, "main.luau"), typed.code)
        const ran = spawnSync(luau, [join(folder, "main.luau")], { encoding: "utf8" })
        check("@tilua-types/luau: typed exports — the typed bundle runs", ran.stdout.trim().split(/\r?\n/).pop(), "2")
        writeFileSync(join(folder, "consumer.luau"), [
            "--!strict",
            "local M = require(\"./main\")",
            "local d: M.Dog = M.Dog.new(\"rex\"):friend()",
            "local p: M.Point = M.origin()",
            "local b: M.Box<number> = M.boxed(1)",
            "local n: number = b.value",
            "local wrong: string = M.boxed(1).value",
            "print(d, p, n, wrong)",
        ].join("\n"))
        const analyzed = spawnSync(analyzer, ["consumer.luau"], { cwd: folder, encoding: "utf8" })
        const errors = `${analyzed.stdout}\n${analyzed.stderr}`.split(/\r?\n/)
            .flatMap(line => /consumer\.luau\((\d+),\d+\): TypeError/.exec(line)?.[1] ?? [])
        check("@tilua-types/luau: typed exports — luau-analyze reads the types through require", errors, ["7"])
    } else skipped++
}

// A schema's methods answer schemas (`strict`, `partial`, `pick`), each an
// instance of a library's generic alias: one is named once and named again
// where it comes back, rather than expanded anew at every level until the
// depth runs out — which took seconds for an object of four fields.
{
    const root = project(`import { z } from "zod"\nexport const Link = z.object({ a: z.number(), b: z.enum(["x", "y"]), c: z.string(), d: z.array(z.number()) })\n`)
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["luau"] }, lineMap: false })
    const code = result.code ?? ""
    check("@tilua-types/luau: typed exports — an instance of a library's alias is named, not expanded again", [
        result.diagnostics.map(d => d.message),
        /\ntype ZodObject\d* = \{ _output: /.test(code),
        /strict: \(self: z_ZodTypeAny\) -> ZodObject\d*[,} ]/.test(code),
        code.length < 100_000,
    ], [[], true, true, true])
}

// Only what Luau can say: no type arguments on a host class, no alias over a
// host class's name or a builtin's, and no generic alias reaching itself with
// other arguments than its own.
{
    const root = project([
        `import { make } from "./shape"`,
        `export { make }`,
        `export type Tree<T> = { v: T, kids: Tree<T[]>[] }`,
        `export type List<T> = { v: T, next?: List<T>, map: <T>(v: T) => List<T> }`,
        `export type string = { odd: boolean }`,
        `export class Box<T> { v: T; constructor(v: T) { this.v = v } }`,
        `export const zero: NumberValue<0> | nil = nil`,
        `export const event = Instance.new<[number]>("BindableEvent")`,
        `export const part = Instance.new("Part")`,
        `export const material: Enum.Material = Enum.Material.Plastic`,
    ].join("\n"))
    writeFileSync(join(root, "shape.tilua"), "export interface Part { mine: number }\nexport function make(): Part { return { mine: 1 } }\n")
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: ["roblox"] }, lineMap: false })
    const code = result.code ?? ""
    const lines = code.slice(code.search(/^export type /m)).trim().split(/\r?\n/)
    check("@tilua-types/luau: typed exports — only types Luau has", [result.diagnostics.map(d => d.message), lines], [[], [
        "export type Tree<T> = { v: T, kids: { [number]: any } };",
        "export type List<T> = { v: T, next: List<T>?, map: <T>(v: T) -> any };",
        "export type Box<T> = { v: T, ClassObject: any };",
        "type Part2 = { mine: number };",
        "type BoxClass = { new: <T>(v: T) -> Box<T>, ParentClass: nil, name: \"Box\" };",
        "return (G.require(\"main\") :: any) :: { make: () -> Part2, Box: BoxClass, zero: NumberValue?, event: BindableEvent, "
            + "part: Part, material: Enum.Material };",
    ]])
}

// With `"output": "files"` every file is one a script can require, and each
// casts what it returns to its own exports' type.
{
    const root = project("")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    write("tilua.config.json", JSON.stringify({ types: ["luau"], output: "files", rootDir: "src", outDir: "dist" }))
    write("src/shape.tilua", "export interface Point { x: number; y: number }\nexport function origin(): Point { return { x: 0, y: 0 } }\n")
    write("src/util/counter.tilua", "export let count = 0\nexport function tick() { count = count + 1 }\n")
    write("src/main.tilua", [
        `import { origin } from "./shape"`,
        `import type { Point } from "./shape"`,
        `import { tick } from "./util/counter"`,
        `export type { Point }`,
        `export function make(): Point { tick(); return origin() }`,
    ].join("\n"))
    const result = await bundle({ root })
    const file = path => result.files.find(f => f.path === path)?.code ?? ""
    check("@tilua-types/luau: typed exports — each file of \"files\" casts its own exports", [
        result.diagnostics.map(d => d.message),
        file("shape.luau").includes("return (G.run(\"src/shape\") :: any) :: { origin: () -> Point };"),
        file("util/counter.luau").includes("return (G.run(\"src/util/counter\") :: any) :: { count: number, tick: () -> () };"),
        file("main.luau").includes("export type Point = { x: number, y: number };"),
    ], [[], true, true, true])

    const analyzer = process.env.LUAU_ANALYZE || (spawnSync("luau-analyze", ["--help"]).error ? undefined : "luau-analyze")
    if (luau && analyzer) {
        const out = mkdtempSync(join(tmpdir(), "tilua-typed-files-"))
        for (const f of result.files) {
            mkdirSync(dirname(join(out, f.path)), { recursive: true })
            writeFileSync(join(out, f.path), f.code)
        }
        writeFileSync(join(out, "consumer.luau"), [
            "--!strict",
            "local Main = require(\"./main\")",
            "local Counter = require(\"./util/counter\")",
            "local p: Main.Point = Main.make()",
            "print(p.x, Counter.count)",
            "local wrong: string = Counter.count",
        ].join("\n"))
        const ran = spawnSync(luau, ["consumer.luau"], { cwd: out, encoding: "utf8" })
        check("@tilua-types/luau: typed exports — the files run", ran.stdout.trim(), "0\t1")
        const analyzed = spawnSync(analyzer, ["consumer.luau"], { cwd: out, encoding: "utf8" })
        const errors = `${analyzed.stdout}\n${analyzed.stderr}`.split(/\r?\n/)
            .flatMap(line => /consumer\.luau\((\d+),\d+\): TypeError/.exec(line)?.[1] ?? [])
        check("@tilua-types/luau: typed exports — luau-analyze reads each file's types", errors, ["6"])
    } else skipped++
}

// `signal:Wait()` is what the signal hands over: gathered only when several.
{
    const root = project("")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    write("tilua.config.json", JSON.stringify({ types: ["luau", "roblox"], output: "files", rootDir: "src", outDir: "dist" }))
    write("src/waits.tilua", [
        "export function waits(player: Player, part: Instance, run: RunService, any_: RBXScriptSignal, none: RBXScriptSignal<[]>) {",
        "    const name: string = player.CharacterAdded:Wait().Name",
        "    const dt: number = run.Heartbeat:Wait()",
        "    const [child, parent] = part.AncestryChanged:Wait()",
        "    const first: string = any_:Wait()",
        "    none:Wait()",
        "    return [name, dt, child, parent, first]",
        "}",
    ].join("\n"))
    const result = await bundle({ root })
    const code = result.files.find(f => f.path === "waits.luau")?.code ?? ""
    check("@tilua-types/roblox: `Wait` — one value is that value, several an array", [
        result.diagnostics.map(d => d.message),
        code.includes("player.CharacterAdded:Wait().Name"),
        code.includes("run.Heartbeat:Wait()"),
        code.includes("values(\"Wait\", part.AncestryChanged)"),
    ], [[], true, true, true])
}

// An instance of a sourcemap's tree is only a type to tilua: the Luau written
// names the class it is an instance of.
{
    const root = project("")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    write("tilua.config.json", JSON.stringify({ types: ["luau", "roblox"], output: "files", rootDir: "src", outDir: "dist", sourceMap: "sourcemap.json" }))
    write("sourcemap.json", JSON.stringify({ name: "Place", className: "DataModel", children: [
        { name: "ReplicatedStorage", className: "ReplicatedStorage", children: [{ name: "Idle", className: "Animation" }] },
    ] }))
    write("src/anims.tilua", `export const Idle = game:GetService("ReplicatedStorage"):WaitForChild("Idle")
`)
    const result = await bundle({ root })
    check("@tilua-types/luau: a node of the tree is written as its Roblox class", [
        result.diagnostics.map(d => d.message),
        result.files.find(f => f.path === "anims.luau")?.code.includes(":: { Idle: Animation };"),
    ], [[], true])
}

// Where each file goes in the game is read off the Rojo project: within a
// service a file requires another by the path between them, across services
// from `@game`, and the runtime goes where the server and the clients both
// reach it. Scripts the game runs are not modules.
{
    const root = project("")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    const rojo = {
        name: "game",
        tree: {
            $className: "DataModel",
            ReplicatedStorage: { Shared: { $path: "dist/shared" } },
            ServerScriptService: { Server: { $path: "dist/server" } },
            StarterPlayer: { StarterPlayerScripts: { Client: { $path: "dist/client" } } },
        },
    }
    write("default.project.json", JSON.stringify(rojo))
    write("tilua.config.json", JSON.stringify({ types: ["roblox"], output: "files", rootDir: "src", outDir: "dist" }))
    write("src/shared/util.tilua", "export function twice(n: number): number { return n * 2 }\n")
    write("src/shared/net/init.tilua", `import { twice } from "../util"\nimport { send } from "./remote"\nexport function fire(n: number) { send(twice(n)) }\n`)
    write("src/shared/net/remote.tilua", "export function send(n: number) { print(n) }\n")
    write("src/server/data.tilua", "export const coins = 10\n")
    write("src/server/main.server.tilua", `import { coins } from "./data"\nimport { fire } from "../shared/net"\nfire(coins)\n`)
    write("src/client/hud.client.tilua", `import { twice } from "../shared/util"\nprint(twice(2))\n`)
    const result = await bundle({ root })
    const file = path => result.files.find(f => f.path === path)?.code ?? ""
    const requires = path => [...file(path).matchAll(/require\("([^"]+)"\)/g)].map(m => m[1])
    check("@tilua-types/roblox: files through Rojo — where each goes, and what each requires", [
        result.diagnostics.map(d => d.message),
        result.files.map(f => f.path),
        requires("server/main.server.luau"),
        requires("client/hud.client.luau"),
        requires("shared/net/init.luau"),
        requires("shared/net/remote.luau"),
    ], [
        [],
        ["client/hud.client.luau", "server/data.luau", "server/main.server.luau", "shared/net/init.luau", "shared/net/remote.luau", "shared/util.luau", "shared/_tilua.luau"],
        ["@game/ReplicatedStorage/Shared/_tilua", "./data", "@game/ReplicatedStorage/Shared/net"],
        ["@game/ReplicatedStorage/Shared/_tilua", "@game/ReplicatedStorage/Shared/util"],
        ["./_tilua", "./util", "@self/remote"],
        ["../_tilua"],
    ])
    check("@tilua-types/roblox: files through Rojo — a LocalScript waits for the game, and a script's return is not typed", [
        file("client/hud.client.luau").startsWith("if not game:IsLoaded() then\ngame.Loaded:Wait();\nend;\nlocal G"),
        file("server/main.server.luau").startsWith("local G"),
        /:: any\) ::/.test(file("server/main.server.luau")),
        /:: any\) ::/.test(file("shared/util.luau")),
    ], [true, true, false, true])

    write("src/shared/uses.tilua", `import "../server/main.server"\n`)
    write("src/tools/build.tilua", "print(1)\n")
    const wrong = await bundle({ root })
    check("@tilua-types/roblox: files through Rojo — a script imported, and a file the game has no place for", wrong.diagnostics.map(d => `${d.severity ?? d.category}: ${d.message}`), [
        "warning: Nothing in the Rojo project 'default.project.json' puts this file in the game",
        "module: '../server/main.server' is a script the game runs, which nothing can import: move what it shares into a module of its own",
    ])

    // Built somewhere the project does not read from (`--out` to a scratch
    // folder), every file has no place in it: said once, not for each file.
    write("src/tools/build.tilua", "")
    write("src/shared/uses.tilua", "")
    const elsewhere = await bundle({ root, outDir: join(root, "scratch") })
    check("@tilua-types/roblox: files through Rojo — built where the project does not read, said once",
        elsewhere.diagnostics.map(d => `${d.severity ?? d.category}: ${d.message}`), [
            "warning: Nothing in the Rojo project 'default.project.json' reads from outDir (scratch): "
                + "its $paths name dist/client, dist/server, dist/shared, so the files are placed as they are laid out there",
        ])

    write("default.project.json", JSON.stringify({ name: "game", tree: { $className: "DataModel", ServerScriptService: { $path: "dist" } } }))
    const noShared = await bundle({ root })
    check("@tilua-types/roblox: files through Rojo — the runtime needs a place every client reaches",
        noShared.diagnostics.some(d => d.message.includes("puts a folder of outDir in ReplicatedStorage")), true)
}

{
    const { createCipheriv, createHash, createHmac, generateKeyPairSync, sign } = await import("node:crypto")
    // Bytes that are the same every run, so a failure can be run again
    const bytes = (length, seed) => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + seed * 7 + 3) % 256))
    const literal = buffer => `crypto.hex.decode("${buffer.toString("hex")}")`
    const lines = [
        "import { crypto } from \"crypto\"",
        "function gcm(key: string, iv: string, plaintext: string, aad: string) {",
        "    const sealed = crypto.aesGcm.encrypt(key, plaintext, { iv: iv, aad: aad })",
        "    print(crypto.hex.encode(sealed.ciphertext), crypto.hex.encode(sealed.tag), crypto.aesGcm.decrypt(key, sealed, aad) == plaintext)",
        "}",
        "function gcmContext(key: string, iv: string, plaintext: string, aad: string) {",
        "    const context = crypto.aesGcm.context(key)",
        "    const sealed = context.encrypt(plaintext, { iv: iv, aad: aad })",
        "    print(crypto.hex.encode(sealed.ciphertext), crypto.hex.encode(sealed.tag), context.decrypt(sealed, aad) == plaintext, context.decrypt(sealed, \"x\") == nil)",
        "}",
    ]
    const expected = []

    // SHA-256 at the lengths around the end of a block, where the padding moves
    for (const length of [0, 3, 55, 56, 63, 64, 65, 200, 1000]) {
        const data = bytes(length, 1)
        lines.push(`print(crypto.sha256(${literal(data)}).hex)`)
        expected.push(createHash("sha256").update(data).digest("hex"))
    }
    lines.push(`const abc = crypto.sha256("abc")`, `print(abc.base64, abc.bytes.length)`)
    expected.push(`${createHash("sha256").update("abc").digest("base64")}\t32`)

    // SHA-512 around the end of its 128-byte block, where the padding moves
    for (const length of [0, 3, 111, 112, 127, 128, 129, 1000]) {
        const data = bytes(length, 4)
        lines.push(`print(crypto.sha512(${literal(data)}).hex)`)
        expected.push(createHash("sha512").update(data).digest("hex"))
    }

    // Ed25519: Node's signatures, RFC 8032's first two vectors, and each with a
    // bit of the signature, the message or the key changed
    {
        const flip = (buffer, at) => { const copy = Buffer.from(buffer); copy[at % copy.length] ^= 1 << (at % 8); return copy }
        const vectors = [
            ["d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "", "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"],
            ["3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72", "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"],
        ].map(([key, message, signature]) => [Buffer.from(key, "hex"), Buffer.from(message, "hex"), Buffer.from(signature, "hex")])
        for (const length of [0, 40, 200]) {
            const { publicKey, privateKey } = generateKeyPairSync("ed25519")
            const message = bytes(length, 5)
            vectors.push([publicKey.export({ format: "der", type: "spki" }).subarray(-32), message, sign(null, message, privateKey)])
        }
        const check = (key, message, signature) => `crypto.ed25519.verify(${literal(key)}, ${literal(message)}, ${literal(signature)})`
        for (const [index, [key, message, signature]] of vectors.entries()) {
            lines.push(`print(${check(key, message, signature)}, ${check(key, message, flip(signature, index * 13 + 1))}, ${check(key, Buffer.concat([message, Buffer.from([1])]), signature)}, ${check(flip(key, index + 2), message, signature)})`)
            expected.push("true\tfalse\tfalse\tfalse")
        }
        const [key, message, signature] = vectors[0]
        lines.push(`print(${check(key, message, signature.subarray(0, 63))}, pcall(() => crypto.ed25519.verify("short", "", "")).success)`)
        expected.push("false\tfalse")
    }

    // HMAC: a key shorter than a block, a block long, and longer, which is hashed first
    for (const keyLength of [20, 64, 131]) {
        const key = bytes(keyLength, 2)
        const data = bytes(50, 3)
        lines.push(`print(crypto.hmacSha256(${literal(key)}, ${literal(data)}).hex)`)
        expected.push(createHmac("sha256", key).update(data).digest("hex"))
    }

    // AES-GCM: every key size, the 12-byte IV and the ones GHASH has to derive a
    // counter from, and lengths around a block
    for (const keyLength of [16, 24, 32]) {
        for (const ivLength of [12, 8, 16]) {
            for (const length of [0, 1, 16, 17, 100, 1500]) {
                const key = bytes(keyLength, length + ivLength)
                const iv = bytes(ivLength, length + 5)
                const plaintext = bytes(length, 9)
                const aad = length % 2 ? bytes(length % 40 + 3, 4) : Buffer.alloc(0)
                lines.push(`gcm(${literal(key)}, ${literal(iv)}, ${literal(plaintext)}, ${literal(aad)})`)
                const cipher = createCipheriv(`aes-${keyLength * 8}-gcm`, key, iv)
                cipher.setAAD(aad)
                const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
                expected.push(`${ciphertext.toString("hex")}\t${cipher.getAuthTag().toString("hex")}\ttrue`)
            }
        }
    }

    // A context: what encrypt and decrypt make with the key each time, set up once
    for (const length of [0, 17, 300]) {
        const key = bytes(32, length + 1)
        const iv = bytes(12, length + 2)
        const plaintext = bytes(length, 8)
        const aad = bytes(length % 7, 5)
        lines.push(`gcmContext(${literal(key)}, ${literal(iv)}, ${literal(plaintext)}, ${literal(aad)})`)
        const cipher = createCipheriv("aes-256-gcm", key, iv)
        cipher.setAAD(aad)
        const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
        expected.push(`${ciphertext.toString("hex")}	${cipher.getAuthTag().toString("hex")}	true	true`)
    }

    // The universal hash against the same polynomials worked out in BigInt
    {
        const P = 67108859n
        const lanes = (key, data) => {
            const k = [0, 4, 8, 12].map(at => BigInt(key.readUInt32BE(at)) % (P - 1n) + 1n)
            const h = [0n, 0n, 0n, 0n]
            const step = x => { for (let j = 0; j < 4; j++) h[j] = (h[j] * k[j] + BigInt(x)) % P }
            const whole = data.length - data.length % 3
            for (let i = 0; i < whole; i += 3) step(data[i] * 65536 + data[i + 1] * 256 + data[i + 2])
            if (whole < data.length) step(data[whole] * 65536 + (data[whole + 1] ?? 0) * 256)
            return h.map((value, j) => (value * k[j] + BigInt(data.length) % P) % P)
        }
        const words = values => {
            const out = Buffer.alloc(16)
            values.forEach((value, j) => out.writeUInt32BE(Number(value), j * 4))
            return out.toString("hex")
        }
        const universal = (key, data) => words(lanes(key, data))
        // The MAC: each lane plus a word of AES-128 of the nonce, mod p
        const mac = (key, nonce, data) => {
            const cipher = createCipheriv("aes-128-ecb", key.subarray(0, 16), null)
            cipher.setAutoPadding(false)
            const mask = Buffer.concat([cipher.update(nonce), cipher.final()])
            return words(lanes(key.subarray(16, 32), data).map((value, j) => (value + BigInt(mask.readUInt32BE(j * 4)) % P) % P))
        }
        for (const length of [0, 2, 3, 100]) {
            const key = bytes(32, length + 7)
            const nonce = bytes(16, length + 9)
            const data = bytes(length, 13)
            lines.push(
                `print(crypto.hex.encode(crypto.universalMac.context(${literal(key)}).tag(${literal(nonce)}, ${literal(data)})))`,
            )
            expected.push(mac(key, nonce, data))
        }
        {
            const key = bytes(32, 2)
            const nonce = bytes(16, 3)
            lines.push(
                `const macContext = crypto.universalMac.context(${literal(key)})`,
                `const macTag = macContext.tag(${literal(nonce)}, "data")`,
                `print(macContext.verify(${literal(nonce)}, "data", macTag), macContext.verify(${literal(nonce)}, "datb", macTag), macContext.verify(${literal(bytes(16, 4))}, "data", macTag), macContext.verify(${literal(nonce)}, "data", "short"))`,
                `print(pcall(() => crypto.universalMac.context("short")).success, pcall(() => macContext.tag("short", "x")).success)`,
            )
            expected.push("true\tfalse\tfalse\tfalse", "false\tfalse")
        }
        for (const length of [0, 1, 2, 3, 4, 5, 64, 1000]) {
            const key = bytes(16, length + 3)
            const data = bytes(length, 11)
            lines.push(`print(crypto.hex.encode(crypto.universalHash(${literal(key)}, ${literal(data)})))`)
            expected.push(universal(key, data))
        }
        // A byte changed, or one more zero, is another hash
        const key = bytes(16, 1)
        lines.push(`print(crypto.universalHash(${literal(key)}, "abc") == crypto.universalHash(${literal(key)}, "abd"), crypto.universalHash(${literal(key)}, "ab") == crypto.universalHash(${literal(key)}, "ab\0"), pcall(() => crypto.universalHash("short", "x")).success)`)
        expected.push("false	false	false")
    }

    // base64 against Node's, both ways, at each padding
    for (const length of [0, 1, 2, 3, 4, 5, 33]) {
        const data = bytes(length, 6)
        lines.push(`print(crypto.base64.encode(${literal(data)}), crypto.hex.encode(crypto.base64.decode("${data.toString("base64")}")))`)
        expected.push(`${data.toString("base64")}\t${data.toString("hex")}`)
    }

    lines.push(
        // A tag that does not match is nil: the AAD, the key, or the tag itself
        `const key = crypto.randomBytes(32)`,
        `const sealed = crypto.aesGcm.encrypt(key, "hello", { aad: "head" })`,
        `print(sealed.iv.length, sealed.tag.length, crypto.aesGcm.decrypt(key, sealed, "head"))`,
        `print(crypto.aesGcm.decrypt(key, sealed, "other"), crypto.aesGcm.decrypt(crypto.randomBytes(32), sealed, "head"))`,
        `print(crypto.aesGcm.decrypt(key, { iv: sealed.iv, ciphertext: sealed.ciphertext, tag: crypto.randomBytes(16) }, "head"))`,
        `print(crypto.aesGcm.encrypt(key, "x").iv == crypto.aesGcm.encrypt(key, "x").iv)`,
        `print(pcall(() => crypto.aesGcm.encrypt("short", "x")).success)`,
        // Random: lengths, a charset kept to, and no two alike
        `const random = crypto.randomBytes(40)`,
        `print(random.length, crypto.randomBytes(0).length, random == crypto.randomBytes(40))`,
        `const text = crypto.randomString(500, "ab")`,
        `print(text.length, string.find(text, "[^ab]") == nil, crypto.randomString(10).length, string.find(crypto.randomString(200), "[^%w]") == nil)`,
        `const hash = crypto.randomHash()`,
        `print(hash.hex.length, hash.bytes.length, hash.hex == crypto.randomHash().hex)`,
        `print(crypto.base64.decode(crypto.base64.encode(random)) == random, crypto.hex.decode(crypto.hex.encode(random)) == random)`,
        // `crypto` read as a value is the runtime table
        `const library = crypto`,
        `print(library.sha256("").hex == crypto.sha256("").hex)`,
    )
    expected.push(
        "12\t16\thello",
        "nil\tnil",
        "nil",
        "false",
        "false",
        "40\t0\tfalse",
        "500\ttrue\t10\ttrue",
        "64\t32\tfalse",
        "true\ttrue",
        "true",
    )
    await runs("crypto: SHA-256, SHA-512, HMAC, Ed25519, AES-GCM and base64 agree with Node's, and decrypt and verify refuse what was changed",
        lines.join("\n"), expected, { types: [] })

    // The runtime is Lua 5.1, and picks its bit operations from what each Lua
    // has: bit32 (Luau, 5.2), LuaJIT's bit, 5.3's operators, or tables in a
    // 5.1 with none. Each other Lua installed runs the same bundle.
    const others = ["lua", "lua5.1", "lua51", "lua5.4", "lua54", "lua55", "luajit"]
        .map(command => ({ command, said: spawnSync(command, ["-v"], { encoding: "utf8" }) }))
        .filter(({ said }) => !said.error && said.status === 0)
    const seen = new Set()
    const root = project(lines.join("\n"))
    const result = await bundle({ entry: join(root, "main.tilua"), config: { types: [] } })
    const file = join(mkdtempSync(join(tmpdir(), "tilua-run-")), "bundle.lua")
    writeFileSync(file, result.code ?? "")
    for (const { command, said } of others) {
        const version = `${said.stdout}${said.stderr}`.split(/\r?\n/)[0].split("  ")[0].trim()
        if (seen.has(version)) continue
        seen.add(version)
        let output
        try {
            output = execFileSync(command, [file], { encoding: "utf8", stdio: "pipe" }).replace(/\r?\n$/, "").split(/\r?\n/)
        } catch (error) {
            failures.push(`crypto on ${version}\n    the bundle failed: ${error.stderr ?? error}`)
            continue
        }
        check(`crypto on ${version}`, output.map(line => line.replace(/^\[main:\d+\]:\t/, "")), expected)
    }
}

{
    const root = project("")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    write("default.project.json", JSON.stringify({
        name: "game",
        tree: {
            $className: "DataModel",
            ReplicatedStorage: { Shared: { $path: "src/shared" }, Other: { $path: "src/other" } },
            ServerScriptService: { Server: { $path: "src/server" } },
            StarterPlayer: { StarterPlayerScripts: { Client: { $path: "src/client" } } },
            StarterGui: { $path: "src/gui" },
        },
    }))
    write("tilua.config.json", JSON.stringify({ types: ["roblox"], output: "files", rootDir: "src", bridgeObfuscate: false, bridgeMaxPacket: 1000, bridgeRateLimit: 7 }))
    write("src/shared/util.tilua", "export function twice(n: number): number { return n * 2 }\n")
    write("src/shared/Shop.tilua", `import { bridge } from "bridge"\nexport function buy(item: string) { bridge.send("Buy", item) }\n`)
    write("src/client/Main.client.tilua", `import { buy } from "../shared/Shop"\nimport { bridge } from "bridge"\nbridge.onClient("Toast", (text: string) => { print(text) })\nbuy("sword")\n`)
    write("src/server/Main.server.tilua", `import { bridge } from "bridge"\nbridge.onServer("Buy", (player: Player, item: string) => { bridge.sendTo(player, "Toast", "bought " + item) }, { rateLimit: 5, maxPacket: 200 })\nbridge.onInvoke("Price", (player: Player, item: string) => { return 100 })\n`)
    write("src/gui/Hud.client.tilua", `import { bridge } from "bridge"\nbridge.send("Hud")\nconst price = bridge.invoke("Price", "sword")\nprint(price)\n`)
    write("src/other/shared/Shop.tilua", `export const plain = 1\n`)
    const result = await bundle({ root })
    const file = path => result.files.find(f => f.path === path)?.code ?? ""
    const claims = path => file(path).split("\n").filter(line => line.startsWith("local __tilua_bridge = require(")).length
    const secret = /local SECRET = "(\w+)"/.exec(file("shared/_bridge.luau"))?.[1] ?? ""
    const token = place => createHmac("sha256", secret).update(place).digest("hex")
    check("bridge: a claim heads each file that calls it — after the client's wait — and no other", [
        result.diagnostics.map(d => d.message),
        claims("shared/Shop.luau"), claims("server/Main.server.luau"), claims("client/Main.client.luau"),
        claims("shared/util.luau"), claims("other/shared/Shop.luau"),
        file("client/Main.client.luau").split("\n")[3].startsWith("local __tilua_bridge"),
        file("shared/Shop.luau").includes(`("ReplicatedStorage/Shared/Shop", "${token("ReplicatedStorage/Shared/Shop")}")`),
        file("client/Main.client.luau").includes(`("StarterPlayer/StarterPlayerScripts/Client/Main.client", "`),
    ], [[], 1, 1, 1, 0, 0, true, true, true])
    check("bridge: the module lists every file that calls it, by its claim's place, for a handler's from",
        file("shared/_bridge.luau").includes('local PLACES = { "ReplicatedStorage/Shared/Shop", "ServerScriptService/Server/Main.server", "StarterGui/Hud.client", "StarterPlayer/StarterPlayerScripts/Client/Main.client" }'), true)
    check("bridge: the handle is in no runtime or export", [
        file("shared/_tilua.luau").includes("__tilua_bridge"),
        result.files.some(f => /(exports|G)\.\w+\s*=\s*__tilua_bridge/.test(f.code)),
    ], [false, false])
    check("bridge: the config's limits reach the module, and a handler is guarded, its options passed on", [
        file("shared/_bridge.luau").includes("local MAX_PACKET = 1000"),
        file("shared/_bridge.luau").includes("local RATE_LIMIT = 7"),
        /\.guard\(handler\)/.test(file("client/Main.client.luau")),
        /\.guard\(handler\), options\)/.test(file("server/Main.server.luau")),
        /rateLimit = 5/.test(file("server/Main.server.luau")),
        /\.onInvoke\(name, .*\.guard\(handler\), options\)/.test(file("server/Main.server.luau")),
        /\.invoke\("Price", "sword"\)/.test(file("gui/Hud.client.luau")),
    ], [true, true, true, true, true, true, true])
    // The same project, for Studio: no secret, and nothing that runs live
    const developing = await bundle({ root, type: "developing" })
    check("the @tilua/compiler tested against knows build types (an old copy in node_modules does not)", developing.type, "developing")
    const dev = path => developing.files.find(f => f.path === path)?.code ?? ""
    const studioOnly = path => dev(path).includes(":IsStudio() then")
    check("bridge, developing: the claim is the place alone, and the module has no secret or decoy", [
        developing.diagnostics.map(d => d.message),
        /local __tilua_bridge = require\([^\n]*\)\("ReplicatedStorage\/Shared\/Shop"\)/.test(dev("shared/Shop.luau")),
        /SECRET|DECOYS|BanAsync/.test(dev("shared/_bridge.luau")),
        dev("shared/_bridge.luau").includes("local MAX_PACKET = 1000"),
        developing.files.some(f => /__tilua_bridge = [^\n]*"[0-9a-f]{64}"/.test(f.code)),
    ], [[], true, false, true, false])
    check("@tilua-types/roblox, developing: each script and the runtime refuse to run outside Studio", [
        ["server/Main.server.luau", "client/Main.client.luau", "gui/Hud.client.luau", "shared/_tilua.luau"].map(studioOnly),
        ["shared/util.luau", "shared/Shop.luau"].map(studioOnly),
        dev("client/Main.client.luau").indexOf(":IsStudio()") < dev("client/Main.client.luau").indexOf("game:IsLoaded()"),
        result.files.some(f => f.path !== "shared/_bridge.luau" && f.code.includes("IsStudio")),
    ], [[true, true, true, true], [false, false], true, false])
    if (luau) {
        // The block that heads the server's script, run on a live server and in Studio
        const code = dev("server/Main.server.luau")
        const head = code.slice(0, code.indexOf("\nlocal __tilua_bridge"))
        const play = (studio, server) => {
            const script = join(root, "studio-only.luau")
            writeFileSync(script, `local kicked, joined = {}, nil
local function player(name) return { Kick = function() table.insert(kicked, name) end } end
local services = {
	RunService = { IsStudio = function() return ${studio} end, IsServer = function() return ${server} end },
	Players = {
		LocalPlayer = ${server ? "nil" : 'player("me")'},
		PlayerAdded = { Connect = function(_, f) joined = f end },
		GetPlayers = function() return { player("a"), player("b") } end,
	},
}
local game = { GetService = function(_, name) return services[name] end }
local ok, why = pcall(function()
${head}
end)
if joined then joined(player("late")) end
print(ok, table.concat(kicked, ","), ok or string.find(why, "production", 1, true) ~= nil)
`)
            return execFileSync(luau, [script], { encoding: "utf8" }).trim()
        }
        check("@tilua-types/roblox, developing: a live server kicks who is there and who joins, and stops; Studio goes on",
            [play(false, true), play(false, false), play(true, true)], ["false\ta,b,late\ttrue", "false\tme\ttrue", "true\t\ttrue"])
    }
    check("bridge: a watching process builds the same files", (await bundle({ root })).files.find(f => f.path === "shared/_bridge.luau")?.code, file("shared/_bridge.luau"))

    // What cannot run does not build
    const refused = async (path, source) => {
        const previous = readFileSync(join(root, path), "utf8")
        write(path, source)
        const built = await bundle({ root })
        write(path, previous)
        return [built.code === undefined, built.diagnostics.map(d => d.message)]
    }
    check("bridge: read as a value, it does not build", await refused("src/shared/Shop.tilua", `import { bridge } from "bridge"\nexport const buy = bridge.send\n`),
        [true, ["bridge can only be called — bridge.send(...) — never kept, passed or exported"]])
    check("bridge: the wrong side's member does not build", await refused("src/client/Main.client.tilua", `import { bridge } from "bridge"\nbridge.sendAll("x")\n`),
        [true, ["bridge.sendAll runs on the server, and this is a client script"]])
    check("bridge: the other side's script does not build either", await refused("src/server/Main.server.tilua", `import { bridge } from "bridge"\nbridge.send("x")\n`),
        [true, ["bridge.send runs on the client, and this is a server script"]])
    const single = await bundle({ entry: join(root, "src/shared/Shop.tilua"), config: { types: ["roblox"] } })
    check("bridge: a bundle does not build", single.diagnostics.map(d => d.message),
        ['bridge.send: the bridge needs "output": "files", where each file claims its own handle'])
    const onlyClient = await refused("src/server/Main.server.tilua", `export const nothing = 1\n`)
    check("bridge: a build with no server side still builds", onlyClient[0], false)
    // A table in place of the name says how that one send goes; allowPlain is a
    // server handler's option
    check("bridge: a send's options and allowPlain type-check", [
        await refused("src/gui/Hud.client.tilua",
            `import { bridge } from "bridge"\nbridge.send({ name: "Hud", plain: true }, 1)\nconst price = bridge.invoke({ name: "Price", plain: true, encrypt: true }, "sword")\nprint(price)\n`),
        await refused("src/server/Main.server.tilua",
            `import { bridge } from "bridge"\nbridge.onServer("Buy", (player: Player, item: string) => { bridge.sendTo(player, { name: "Toast", encrypt: true }, item) }, { allowPlain: true, rateLimit: 5 })\nbridge.sendAll({ name: "Toast", encrypt: false })\nbridge.onInvoke("Price", (player: Player) => { return 1 }, { allowPlain: true })\n`),
        await refused("src/server/Main.server.tilua",
            `import { bridge } from "bridge"\nbridge.onServer("Buy", (player: Player, item: string) => { print(item) }, { allowFrom: ["ReplicatedStorage/Shared/Shop", game:GetService("ReplicatedStorage")] })\nbridge.onInvoke("Price", (player: Player) => { return 1 }, { allowFrom: ["StarterGui/Hud"] })\n`),
    ], [[false, []], [false, []], [false, []]])

    // Obfuscated, as it is unless the config says otherwise
    write("tilua.config.json", JSON.stringify({ types: ["roblox"], output: "files", rootDir: "src" }))
    const listedBoth = await bundle({ root })
    const shopObfuscated = listedBoth.files.find(f => f.path === "shared/Shop.luau")?.code ?? ""
    check("bridge: obfuscated, the claims stay, their value hidden", [
        // The handle stays a real local of the file, by its own name
        /^local __tilua_bridge = /m.test(shopObfuscated),
        // but its value — the place, the token, the module's path — is in the VM
        shopObfuscated.includes(token("ReplicatedStorage/Shared/Shop")),
        shopObfuscated.includes("ReplicatedStorage/Shared/Shop"),
        shopObfuscated.includes('"_bridge"'),
    ], [true, false, false, false])
    check("bridge: a watching process obfuscates a claim once", (await bundle({ root })).files.find(f => f.path === "shared/Shop.luau")?.code, shopObfuscated)
    {
        // An obfuscated claim, run: it asks for the module where the plain one
        // does, and offers it the same place and token
        const { obfuscateClaim } = await import(pathToFileURL(join(here, "..", "packages", "bridge", "generate.mjs")).href)
        const place = "ReplicatedStorage/Shared/Shop"
        // The value the claim binds, as the lowering builds it
        const rhs = `require(game:GetService("ReplicatedStorage"):WaitForChild("Shared"):WaitForChild("_bridge"))("${place}", "${token(place)}")`
        const plain = `local __tilua_bridge = ${rhs}`
        // `require` and `game` are globals in a real file, so the VM resolves
        // them there too: the stubs stand in as globals, not locals
        const stubs = [
            "path = {}",
            "node = {}",
            "function node:WaitForChild(name) table.insert(path, name) return node end",
            "game = { GetService = function(_, name) table.insert(path, name) return node end }",
            "function require(target) return function(place, token) return { table.concat(path, '.'), place, token } end end",
        ].join("\n")
        const folder = mkdtempSync(join(tmpdir(), "tilua-claim-"))
        const runClaim = claim => {
            writeFileSync(join(folder, "claim.luau"), `${stubs}\n${claim}\nprint(table.concat(__tilua_bridge, " "))\n`)
            return execFileSync(luau, [join(folder, "claim.luau")], { encoding: "utf8" }).trim()
        }
        if (!luau) skipped++
        else check("bridge: an obfuscated claim runs as the plain one does", runClaim(obfuscateClaim("__tilua_bridge", rhs)), runClaim(plain))
    }
    check("bridge: the module is obfuscated unless the config says otherwise, with no secret to be found",
        listedBoth.files.find(f => f.path === "shared/_bridge.luau")?.code.includes(secret), false)

    // No Rojo project: the module is still written, and reached by its path
    {
        const bare = project("")
        const put = (path, text) => {
            mkdirSync(dirname(join(bare, path)), { recursive: true })
            writeFileSync(join(bare, path), text)
        }
        put("tilua.config.json", JSON.stringify({ types: ["roblox"], output: "files", rootDir: "src", bridgeObfuscate: false }))
        put("src/shared/Shop.tilua", `import { bridge } from "bridge"\nexport function buy(item: string) { bridge.send("Buy", item) }\n`)
        put("src/server/Main.server.tilua", `import { bridge } from "bridge"\nbridge.onServer("Buy", (player: Player, item: string) => { print(item) })\n`)
        const built = await bundle({ root: bare })
        const at = path => built.files.find(f => f.path === path)?.code ?? ""
        const moduleSecret = /local SECRET = "(\w+)"/.exec(at("_bridge.luau"))?.[1] ?? ""
        const claimOf = path => at(path).split("\n").find(line => line.startsWith("local __tilua_bridge = require("))
        check("bridge: with no Rojo project the module is written beside the runtime and each file requires it by path", [
            built.diagnostics.filter(d => d.severity !== "warning").map(d => d.message),
            moduleSecret !== "",
            claimOf("shared/Shop.luau"),
            claimOf("server/Main.server.luau"),
        ], [
            [], true,
            `local __tilua_bridge = require("../_bridge")("shared/Shop", "${createHmac("sha256", moduleSecret).update("shared/Shop").digest("hex")}");`,
            `local __tilua_bridge = require("../_bridge")("server/Main.server", "${createHmac("sha256", moduleSecret).update("server/Main.server").digest("hex")}");`,
        ])
    }

    // The module itself, run as server and client over a fake network and
    // attacked; again after obfuscation
    const run = spawnSync(process.execPath, [join(here, "..", "packages", "bridge", "test", "run.mjs"), "--obfuscated"], { encoding: "utf8" })
    if (!luau) skipped++
    else check("bridge: the module carries traffic both ways and refuses every attack, plain and obfuscated",
        run.status === 0 ? "ok" : run.stdout + run.stderr, "ok")
}

// A sourcemap the config names is the place: `game`, each file's `script`,
// `GetService`, `WaitForChild` by name and `Children<T>`, every node shown as
// its Roblox class and still a type of its own.
{
    const typed = async (source, tree, { files = {}, ...rest } = {}) => {
        const sourceMap = "sourceMap" in rest ? rest.sourceMap : "sourcemap.json"
        const root = project(source)
        if (tree) writeFileSync(join(root, "sourcemap.json"), typeof tree === "string" ? tree : JSON.stringify(tree))
        for (const [file, text] of Object.entries(files)) {
            mkdirSync(dirname(join(root, file)), { recursive: true })
            writeFileSync(join(root, file), text)
        }
        writeFileSync(join(root, "tilua.config.json"), JSON.stringify({ types: ["roblox"], ...(sourceMap === undefined ? {} : { sourceMap }) }))
        const result = await bundle({ entry: join(root, "main.tilua"), config: join(root, "tilua.config.json") })
        return result.diagnostics.map(d => `${d.line}: ${d.message}`)
    }
    const tree = {
        name: "Game", className: "DataModel", children: [
            { name: "ReplicatedStorage", className: "ReplicatedStorage", children: [
                { name: "Shared", className: "Folder", children: [
                    { name: "Remotes", className: "Folder" },
                    { name: "Main", className: "ModuleScript", filePaths: ["main.luau"] },
                ] },
                { name: "Big Gun", className: "Tool" },
            ] },
            { name: "Workspace", className: "Workspace", children: [{ name: "Spawn", className: "Part" }] },
        ],
    }
    check("@tilua-types/roblox: the sourcemap types `game`, `workspace` and the file's own `script`", await typed([
        `const remotes: Folder = game.ReplicatedStorage.Shared.Remotes`,
        `const viaService: Folder = game:GetService("ReplicatedStorage").Shared.Remotes`,
        `const players: Players = game:GetService("Players")`,
        `const mine: Folder = script.Parent.Remotes`,
        `const spawn: Part = workspace.Spawn`,
        `const waited: Tool = game.ReplicatedStorage:WaitForChild("Big Gun")`,
        `const parent: Folder = game.ReplicatedStorage.Shared.Remotes.Parent`,
        `game.ReplicatedStorage.Shared.Remotes.Parent = workspace`,
        `const wrong: Part = remotes`,
    ].join("\n") + "\n", tree).then(messages => messages.map(m => m.split(",")[0])), [
        "9: Type 'Folder' is not assignable to 'Part'",
    ])
    check("@tilua-types/roblox: `Children<T>` is a node's children by name, and walks a path", await typed([
        `type At<T, P extends string[]> = P extends [infer H extends string, ...infer R extends string[]]`,
        `    ? H extends keyof Children<T> ? At<Children<T>[H], R> : never : T`,
        `function at<const P extends string[]>(...path: P): At<typeof game, P> { return nil as any }`,
        `const keys: number = nil as any as keyof Children<typeof game.ReplicatedStorage>`,
        `const gun: number = at("ReplicatedStorage", "Big Gun")`,
        `const remotes: number = at("ReplicatedStorage", "Shared", "Remotes")`,
        `const member: number = at("Name")`,
        `const leaf: number = nil as any as Children<typeof game.ReplicatedStorage.Shared.Remotes>`,
        `const other: number = nil as any as Children<Folder>`,
    ].join("\n") + "\n", tree), [
        `4: Type '"Shared" | "Big Gun"' is not assignable to 'number'`,
        "5: Type 'Tool' is not assignable to 'number'",
        "6: Type 'Folder' is not assignable to 'number'",
        "8: Type '{}' is not assignable to 'number'",
        "9: Type '{ [string]: Instance }' is not assignable to 'number'",
    ])
    check("@tilua-types/roblox: a sourcemap the config names that cannot be read is reported", [
        (await typed("print(1)\n", "{ nope")).map(m => m.split(":").slice(0, 2).join(":")),
        (await typed("print(1)\n", undefined)).map(m => m.split(" ").slice(1, 4).join(" ")),
    ], [["1: Invalid sourcemap"], ["Cannot find the"]])
    check("@tilua-types/roblox: with no sourceMap, the default.project.json beside the config; null, none", [
        await typed(`const remotes: Folder = game.ReplicatedStorage.Remotes\n`, undefined, {
            sourceMap: undefined,
            files: {
                "default.project.json": JSON.stringify({ name: "p", tree: { $className: "DataModel", ReplicatedStorage: { Remotes: { $className: "Folder" } } } }),
            },
        }),
        (await typed(`const remotes: Folder = game.ReplicatedStorage.Remotes\n`, tree, { sourceMap: null })).length,
    ], [[], 1])
}

for (const failure of failures) console.error(`FAIL ${failure}`)
const tail = skipped ? ` (${skipped} runs skipped: no Luau interpreter; put luau on PATH or set LUAU to run them)` : ""
console.log(`\n${passed} passed, ${failures.length} failed${tail}`)
process.exit(failures.length ? 1 : 0)
