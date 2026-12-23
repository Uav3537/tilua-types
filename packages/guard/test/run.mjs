// The guard as a build writes it — where the check goes, beside bridge in either
// order — and then run as the game would run it over test/mock.luau: the server
// starting, a client loading its files fairly, and an executor running one again.
//
// It needs a compiler that lets a library build on another's layout and head
// the runtime. TILUA_COMPILER names one to use instead of the installed
// @tilua/compiler — a checkout's `dist/index.js`:
//
//     TILUA_COMPILER=../tilua-compiler/dist/index.js node packages/guard/test/run.mjs
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const repository = join(here, "..", "..", "..")
const { bundle } = await import(process.env.TILUA_COMPILER ? pathToFileURL(resolve(process.env.TILUA_COMPILER)).href : "@tilua/compiler")

let passed = 0
const failures = []
function check(name, actual, expected) {
    const a = JSON.stringify(actual)
    const b = JSON.stringify(expected)
    if (a === b) {
        passed++
        return
    }
    failures.push(`${name}\n    expected ${b}\n    actual   ${a}`)
}

/** A game laid out by Rojo, with the packages installed as a user's would be. */
function project(types, sources, options = {}) {
    const root = mkdtempSync(join(tmpdir(), "guard-"))
    mkdirSync(join(root, "node_modules", "@tilua-types"), { recursive: true })
    for (const name of ["luau", "roblox", "crypto", "bridge", "guard"]) {
        cpSync(join(repository, "packages", name), join(root, "node_modules", "@tilua-types", name), {
            recursive: true,
            filter: path => !path.includes("node_modules"),
        })
    }
    mkdirSync(join(root, "node_modules", "@tilua"), { recursive: true })
    symlinkSync(realpathSync(join(repository, "node_modules", "@tilua", "parser")), join(root, "node_modules", "@tilua", "parser"), "junction")
    symlinkSync(realpathSync(join(repository, "node_modules", "luau-obfuscator")), join(root, "node_modules", "luau-obfuscator"), "junction")
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    write("default.project.json", JSON.stringify({
        name: "game",
        tree: {
            $className: "DataModel",
            ReplicatedStorage: { Shared: { $path: "src/shared" } },
            ServerScriptService: { Server: { $path: "src/server" } },
            StarterPlayer: { StarterPlayerScripts: { Client: { $path: "src/client" } } },
        },
    }))
    write("tilua.config.json", JSON.stringify({ types, output: "files", rootDir: "src", ...options }))
    for (const [path, text] of Object.entries(sources)) write(path, text)
    return root
}

const SOURCES = {
    "src/shared/util.tilua": "export function twice(n: number): number { return n * 2 }\n",
    "src/client/Main.client.tilua": `import { twice } from "../shared/util"\nprint(twice(2))\n`,
    "src/server/Main.server.tilua": `guard.onDetect((player: Player, reason: string) => { print(player.Name, reason) })\n`,
}

const CHECK = "do\nlocal RunService = game:GetService(\"RunService\");\nif not RunService:IsServer() then"
const HANDLE = "local __tilua_guard = require(game:GetService(\"ReplicatedStorage\"):WaitForChild(\"Shared\"):WaitForChild(\"_guard\"));"
const STARTS_GUARD = "if game:GetService(\"RunService\"):IsServer() then\nrequire(game:GetService(\"ReplicatedStorage\"):WaitForChild(\"Shared\"):WaitForChild(\"_guard\"));\nend;"

const built = await bundle({ root: project(["guard"], SOURCES, { guardObfuscate: false }) })
const file = path => built.files.find(f => f.path === path)?.code ?? ""
check("the build: no problems, and the module beside the runtime", [
    built.diagnostics.map(d => d.message),
    built.files.map(f => f.path),
], [[], ["client/Main.client.luau", "server/Main.server.luau", "shared/util.luau", "shared/_tilua.luau", "shared/_guard.luau"]])
check("the check heads every file a client loads — before the client's wait — and no server script", [
    file("shared/util.luau").startsWith(CHECK),
    file("client/Main.client.luau").startsWith(CHECK),
    file("client/Main.client.luau").indexOf("game.Loaded:Wait()") > file("client/Main.client.luau").indexOf("FireServer"),
    file("shared/_tilua.luau").startsWith(CHECK),
    file("server/Main.server.luau").includes("FireServer"),
], [true, true, true, true, false])
check("the runtime starts the guard on the server, and a file that calls it holds it", [
    file("shared/_tilua.luau").includes(STARTS_GUARD),
    file("server/Main.server.luau").startsWith(HANDLE),
    file("shared/util.luau").includes("__tilua_guard"),
    file("shared/_guard.luau").includes(`local NAME = "Remote"`),
], [true, true, false, true])

const named = await bundle({ root: project(["guard"], SOURCES, { guardRemote: "Events", guardObfuscate: false }) })
check("guardRemote names the remote, in the module and the check alike", [
    named.files.find(f => f.path === "shared/_guard.luau")?.code.includes(`local NAME = "Events"`),
    named.files.find(f => f.path === "shared/util.luau")?.code.includes(`FindFirstChild("Events")`),
], [true, true])

// Beside bridge, which a file imports: bridge builds on the guard's layout
for (const types of [["guard"]]) {
    const both = await bundle({
        root: project(types, {
            ...SOURCES,
            "src/client/Main.client.tilua": `import { bridge } from "bridge"\nbridge.send("Hi")\n`,
            "src/server/Main.server.tilua": `import { bridge } from "bridge"\n${SOURCES["src/server/Main.server.tilua"]}bridge.onServer("Hi", (player: Player) => {})\n`,
        }, { bridgeObfuscate: false, guardObfuscate: false }),
    })
    const code = path => both.files.find(f => f.path === path)?.code ?? ""
    const client = code("client/Main.client.luau")
    const server = code("server/Main.server.luau")
    check(`beside bridge: both modules, the check first, each claim and handle`, [
        both.diagnostics.map(d => d.message),
        both.files.map(f => f.path).filter(path => path.endsWith("_guard.luau") || path.endsWith("_bridge.luau")).sort(),
        client.startsWith(CHECK),
        client.indexOf("game.Loaded:Wait()") < client.indexOf("local __tilua_bridge"),
        server.includes(HANDLE) && server.includes("local __tilua_bridge"),
        code("shared/_tilua.luau").startsWith(CHECK),
    ], [[], ["shared/_bridge.luau", "shared/_guard.luau"], true, true, true, true])
}

/** @param {string} path @param {string} source */
async function refused(path, source) {
    const result = await bundle({ root: project(["guard"], { ...SOURCES, [path]: source }) })
    return result.diagnostics.map(d => d.message)
}
check("onDetect from a client script does not build", await refused("src/client/Main.client.tilua", `guard.onDetect((p: Player, r: string) => {})\n`),
    ["guard.onDetect runs on the server, and this is a client script"])
check("guard read as a value does not build", await refused("src/shared/other.tilua", `export const g = guard.onDetect\n`),
    ["guard can only be called — guard.onDetect(...) — never kept, passed or exported"])

/** What a file runs before it requires the runtime: the host's prelude. */
const head = code => code.slice(0, code.indexOf("\nlocal G = require("))
/** What the runtime runs before its own: the check, then the guard's start. */
const runtimeHead = code => code.slice(0, code.indexOf(STARTS_GUARD) + STARTS_GUARD.length)
const pieces = {
    UTIL: head(file("shared/util.luau")),
    CLIENT: head(file("client/Main.client.luau")),
    RUNTIME: runtimeHead(file("shared/_tilua.luau")),
    GUARD: file("shared/_guard.luau"),
}
const mock = readFileSync(join(here, "mock.luau"), "utf8")
const strings = Object.entries(pieces).map(([name, code]) => `local ${name} = ${JSON.stringify(code)}`).join("\n")

// The same project with the obfuscation on (the default): the one result is in
// every file, so what the check and the module name is not there to read
const builtOb = await bundle({ root: project(["guard"], SOURCES) })
const ob = path => builtOb.files.find(f => f.path === path)?.code ?? ""
const stringsOb = Object.entries({
    UTIL: head(ob("shared/util.luau")),
    CLIENT: head(ob("client/Main.client.luau")),
    RUNTIME: runtimeHead(ob("shared/_tilua.luau")),
    GUARD: ob("shared/_guard.luau"),
}).map(([name, code]) => `local ${name} = ${JSON.stringify(code)}`).join("\n")
check("obfuscated by default: the check and the module hold none of what they name as text", [
    builtOb.diagnostics.map(d => d.message),
    ob("shared/util.luau").includes("CoreGui"),
    ob("shared/util.luau").includes('"Remote"'),
    ob("shared/util.luau").startsWith(CHECK),
    ob("shared/_guard.luau").includes('"Remote"'),
], [[], false, false, false, false])
const setup = `
local Shared = newInstance("Folder", "Shared")
Shared.Parent = services.ReplicatedStorage
local guardModule = moduleScript(Shared, "_guard", GUARD)
local results = {}
local function note(key, value)
	table.insert(results, key .. "=" .. tostring(value))
end
local function asServer()
	world.server = true
	load(RUNTIME, "_tilua")
end
`

/** @param {string} name @param {string} scenario @param {string[]} expected */
function runs(name, scenario, expected, stringsBlock = strings) {
    const path = join(mkdtempSync(join(tmpdir(), "guard-run-")), "run.luau")
    writeFileSync(path, `${mock}\n${stringsBlock}\n${setup}\n${scenario}\nfor _, line in results do\n\tprint(line)\nend\n`)
    let output
    try {
        output = execFileSync(process.env.LUAU || "luau", [path], { encoding: "utf8", stdio: "pipe" }).trim().split(/\r?\n/)
    } catch (error) {
        failures.push(`${name}\n    the run failed: ${error.stderr ?? error}`)
        return
    }
    check(name, output, expected)
}

runs("a fair game: the remote made once, nothing fired", `
asServer()
local remote = services.ReplicatedStorage:FindFirstChild("Remote")
note("remote", remote ~= nil and remote.ClassName)
note("marker", services.ServerStorage:FindFirstChild("TiluaGuard") ~= nil)
-- An Actor loads the module in a VM of its own: it finds the marker
modules[guardModule].loaded = nil
local actor = require(guardModule)
local remotes = 0
for _, child in services.ReplicatedStorage:GetChildren() do
	if child.Name == "Remote" then
		remotes += 1
	end
end
note("remotes", remotes)
note("actor_onDetect_refused", not pcall(actor.onDetect, function() end))
world.server = false
load(UTIL, "util")
load(CLIENT, "Main.client")
load(RUNTIME, "_tilua")
note("fired", #world.fired)
note("kicked", world.kicked ~= nil)
note("warnings", #world.warnings)
step()
note("bans", #world.bans)
`, ["remote=RemoteEvent", "marker=true", "remotes=1", "actor_onDetect_refused=true", "fired=0", "kicked=false", "warnings=0", "bans=0"])

runs("an executor runs a module again: reported, kicked, and banned after the grace", `
asServer()
world.server = false
local ok, stopped = rerun(UTIL, "util")
note("fired", world.fired[1])
note("waited", world.waited)
note("kicked", world.kicked ~= nil)
note("stopped_there", not ok and stopped)
note("bans_before_grace", #world.bans)
step()
note("ban", world.bans[1])
`, ["fired=s", "waited=1","kicked=true", "stopped_there=left the game", "bans_before_grace=0", "ban=1 -1 a script ran one of the game's files itself, as an executor does"])

runs("the runtime run again, and a file at an executor's permissions, are caught too", `
asServer()
world.server = false
rerun(RUNTIME, "_tilua")
note("runtime_rerun", world.fired[1])
reset()
world.elevated = true
pcall(load, UTIL, "util")
note("elevated", world.fired[1])
step()
note("ban", world.bans[1])
`, ["runtime_rerun=s", "elevated=i", "ban=1 -1 a script ran one of the game's files itself, as an executor does"])

runs("a handler is the whole answer, once a player; a spy firing the remote is one too", `
asServer()
local seen = {}
require(guardModule).onDetect(function(player, reason)
	table.insert(seen, player.Name .. ": " .. reason)
end)
world.server = false
services.ReplicatedStorage:FindFirstChild("Remote"):FireServer({ "anything" })
rerun(UTIL, "util")
step()
note("handled", #seen)
note("reason", seen[1])
note("bans", #world.bans)
note("not_a_function_refused", not pcall(require(guardModule).onDetect, 1))
`, ["handled=1", "reason=P1: fired the guard's remote", "bans=0", "not_a_function_refused=true"])

runs("in Studio: the client only warns, the server kicks and bans no one", `
world.studio = true
asServer()
world.server = false
rerun(UTIL, "util")
note("fired", #world.fired)
note("kicked", world.kicked ~= nil)
note("warned", world.warnings[1])
services.ReplicatedStorage:FindFirstChild("Remote"):FireServer("s")
step()
note("server_kicked", world.kicked)
note("bans", #world.bans)
`, [
    "fired=0", "kicked=false",
    "warned=[guard] this file was run by another script: a client would be reported and kicked here; Studio only warns",
    "server_kicked=[guard] a script ran one of the game's files itself, as an executor does", "bans=0",
])

runs("a name already taken: warned, and no remote of the guard's", `
local theirs = newInstance("RemoteFunction", "Remote")
theirs.Parent = services.ReplicatedStorage
asServer()
note("warned", world.warnings[1] ~= nil and string.find(world.warnings[1], "guardRemote", 1, true) ~= nil)
note("theirs_kept", services.ReplicatedStorage:FindFirstChild("Remote") == theirs)
world.server = false
rerun(UTIL, "util")
note("fired", #world.fired)
note("kicked", world.kicked ~= nil)
`, ["warned=true", "theirs_kept=true", "fired=0", "kicked=true"])

runs("the module on a client: nothing made, onDetect refused", `
world.server = false
local stub = require(guardModule)
note("remote", services.ReplicatedStorage:FindFirstChild("Remote") ~= nil)
note("refused", not pcall(stub.onDetect, function() end))
`, ["remote=false", "refused=true"])

// The obfuscated check and module, run as the game would: a fair file passes, an
// executor running one again is caught and banned — the logic survives obfuscation
runs("obfuscated: a fair file passes, an executor is caught and banned", `
asServer()
note("remote", services.ReplicatedStorage:FindFirstChild("Remote") ~= nil and services.ReplicatedStorage:FindFirstChild("Remote").ClassName)
world.server = false
load(UTIL, "util")
load(CLIENT, "Main.client")
note("fair_fired", #world.fired)
note("fair_kicked", world.kicked ~= nil)
local ok, stopped = rerun(UTIL, "util")
note("executor_fired", world.fired[1])
note("stopped_there", not ok and stopped)
step()
note("ban", world.bans[1])
`, [
    "remote=RemoteEvent", "fair_fired=0", "fair_kicked=false", "executor_fired=s",
    "stopped_there=left the game", "ban=1 -1 a script ran one of the game's files itself, as an executor does",
], stringsOb)

// A "developing" build has no guard in it
const developing = await bundle({ root: project(["guard"], SOURCES), type: "developing" })
check("the @tilua/compiler tested against knows build types (an old copy in node_modules does not)", developing.type, "developing")
{
    check("developing: no check, no module and no handle, and onDetect does nothing", [
        developing.diagnostics.map(d => d.message),
        developing.files.map(f => f.path).filter(path => path.includes("_guard")),
        developing.files.filter(f => /__tilua_guard|_guard|not a client's to run/.test(f.code)).map(f => f.path),
        developing.files.filter(f => f.code.includes(CHECK)).map(f => f.path),
        /\(function\(_handler\)\s*end\)\(/.test(developing.files.find(f => f.path === "server/Main.server.luau")?.code ?? ""),
    ], [[], [], [], [], true])
    const wrong = await bundle({ root: project(["guard"], { ...SOURCES, "src/client/Main.client.tilua": "guard.onDetect(() => {})\n" }), type: "developing" })
    check("developing: what does not build in production does not here", wrong.diagnostics.map(d => d.message).filter(m => m.includes("client script")),
        ["guard.onDetect runs on the server, and this is a client script"])
}

for (const failure of failures) console.log(`FAIL ${failure}`)
console.log(`\n${passed} passed, ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
