# @tilua-types/roblox

Luau and the whole Roblox API as tilua types: every class (921 of them), enum
(633), data type, service and global, plus what Luau adds to Lua —
`buffer`, `bit32`, `utf8`, `table.create`, `string.split`, `math.clamp`, ...

Luau is Roblox's language, so the two ship together. Underneath is the Lua
5.1 standard library, which is built into tilua — so this is the only package
a Roblox project installs.

```bash
npm i -D @tilua-types/roblox
```

```json
{ "types": ["roblox"], "paths": {}, "sourceMap": "sourcemap.json" }
```

With `sourceMap` pointing at a Rojo sourcemap (`rojo sourcemap -o sourcemap.json`),
`game`, `workspace` and each file's `script` are typed from the real instance
tree, down to `script.Parent`. `sourceMap` is this library's option: a
sourcemap or a Rojo project (`*.project.json`), from the config's folder.
Left unset, the `default.project.json` beside the config is read; `null`
reads nothing. The tree is made into types by `declarations.mjs`, which
tilua loads from this package (`tilua.declarations`).

## What you get

- **Classes with Roblox's own hierarchy.** Every type is a nominal
  `declare class` (`Part extends FormFactorPart extends BasePart ...`). A
  `Part` passes wherever a `BasePart` or `Instance` is expected, but a
  `Folder` does not pass as a `Part`, and a table never passes as an
  `Instance`. `typeof instance` is `"Instance"`: `TypeofNames` tells the
  language's `typeof` what each Roblox value answers.
- **Events with typed arguments.** In `Players.PlayerAdded:Connect(function(player) ... end)`,
  `player` is a `Player`. Callbacks assigned to a property, such as
  `remote.OnServerInvoke = function(player, ...)`, are typed the same way.
- **Values the program chooses.** `ObjectValue<T>`, `StringValue<T>`,
  `BoolValue<T>`, `IntValue<T>`, `NumberValue<T>`, `BindableEvent<A>` and
  `BindableFunction<A, R>` are generic, and `Instance.new` takes what one
  holds: `Instance.new<"Idle" | "Run">("StringValue")`,
  `Instance.new<[number, string]>("BindableEvent")`. `ref as ObjectValue<Model>` makes
  `ref.Value` a `Model | nil`, `StringValue<"Idle" | "Run">`, `BoolValue<true>`
  and `IntValue<1 | 2 | 3>` hold only those literals (`StringValue<number>`
  is an error: `T` must be the value's own type), and
  `BindableEvent<[number, string]>` makes
  `Fire` take and `Event` hand over a number and a string. The bare name
  takes the defaults — `Instance`, `string`, `boolean`, `number`, `any[]`,
  `any` — so `Instance.new` and
  `IsA` answer what they did, and an `ObjectValue<Model>` passes as an
  `ObjectValue`. Nothing checks it at runtime: Roblox puts whatever it is
  given in `Value`, and a reference not streamed in is `nil`.
- **Remotes hand over `unknown`.** What `OnServerEvent`, `OnClientEvent`,
  `OnServerInvoke`, `InvokeServer` and the rest hand over came from the
  other side — on the server, from a client an exploiter may control — so
  it is `unknown` until the program checks it (`typeof`, a guard, zod), and
  remotes are not generic: a type there would be believed without a check.
  What they send may be anything.
- **Enums.** `Enum.KeyCode.E` is an `Enum.KeyCode`, `Enum.Material` works as
  a type, and one enum's items do not pass as another's.
- **Data types with their operators.** `Vector3 + Vector3`, `CFrame * Vector3`
  and `2 * vector` get their types from the declared metamethods.
- **Names checked against the API.** `game:GetService("Players")`,
  `inst:IsA("BasePart")` (which also narrows), `Instance.new("Part")` and
  `FindFirstChildOfClass("Humanoid")` all return the class they name, and a
  misspelt name is an error.

- **Tweens checked against the instance.** `TweenService:Create(part, info, { Transparency: 1 })`
  takes only the properties of `part` a tween can animate (`TweenProperties<T>`:
  numbers, booleans, `CFrame`, `Color3`, `Vector3`, `Vector2`, `UDim2`, ...),
  each with its own type, so `{ Transparency: "1" }` or `{ Text: "x" }` on a
  part is an error.
- **Several results as one value.** Where Roblox answers several values that
  are different things, the call is one object, its fields named as Roblox
  names its own:
  `const { Position, OnScreen } = camera:WorldToScreenPoint(point)`,
  `const { CFrame: at, Size } = model:GetBoundingBox()`,
  `const { Value, KeyInfo } = store:GetAsync(key)`. Where the order says it all,
  it is an array: `const [rx, ry, rz] = cf:ToOrientation()`,
  `const [h, s, v] = color:ToHSV()`. The methods with named results are listed in
  [`results.mjs`](results.mjs). A callback Roblox calls itself
  returns several values the way Luau does, with `return ...[a, b]`:
  `store:UpdateAsync(key, (old, info) => ...[old + 1, [userId]])`, or just
  the one value, `(old, info) => old + 1`.

Deprecated members stay: `Humanoid:LoadAnimation`, `Model:SetPrimaryPartCFrame`
and the rest still run. Only the lowercase spellings from Roblox's early API
(`findFirstChild`, `isA`) are left out, since each is another name for a
member written the current way. Deprecated globals such as `wait`, `spawn`
and `Workspace` stay.

Each is marked `@deprecated`, so using one is a warning — `'wait' is deprecated;
use 'task.wait' instead` — that fails no build. Where the API names another
member of the same object or a global, the warning does too, and an editor
offers the change when the types fit. `--@tilua-ignore` above a line silences it.

## Signal and Trove

Two globals this package adds to Roblox's API, implemented in its runtime
(`runtime/roblox.luau`).

`Signal` is an event of the script's own, typed by what it fires:

```
const scored = Signal.new<{ result: number }>()
scored:Connect(function(event) { print(event.result) })
scored:Fire({ result: 3 })
const event = scored:Wait()
```

Unlike a `BindableEvent`, what `Fire` is given reaches the listeners as it
is, not as a copy, so a table keeps its identity and its metatable. Each
listener runs on a thread of its own, as a Roblox event's does. A signal has
`Connect`, `Once`, `Wait`, `Fire`, `DisconnectAll` and `Destroy`, and a
connection has `Connected` and `Disconnect`. `Signal.new<T>()` with no type
fires nothing: `Fire()`.

To let others listen without firing, hand the signal out as a `SignalEvent<T>`
— `Connect`, `Once` and `Wait` only. A `Signal<T>` is one as it is:

```
function CreateValue<T>(initial: T) {
    let current = initial
    const changed = Signal.new<T>()
    const set = (next: T) => { current = next; changed:Fire(next) }
    const Changed: SignalEvent<T> = changed
    return { set, Changed }
}
```

`Signal.new<T>({ Once: true })` fires at most once, and a second `Fire` is an
error. A listener connected after it fired runs right away with what it
fired, and `Wait` returns that value without waiting.

`Trove` keeps what a part of a script made and cleans it all up at once:

```
const trove = Trove.new()
trove:Add(humanoid.Died:Connect(onDied))
trove:Add(Instance.new("Part"))
trove:Add(task.spawn(loop))
trove:Add(function() { print("cleaned") })
trove:Connect(part.Touched, onTouched)
trove:Clean()
```

A connection is disconnected, an instance destroyed, a thread cancelled and a
function called. A table with a `Destroy` or `Disconnect` method, such as a
`Signal` or another `Trove`, has that method called, and `Add(item, "Stop")`
names a different method. What was added last is cleaned first. `Remove(item)`
cleans one item now, `Extend()` makes a trove that is cleaned with this one,
and `Destroy` is the same as `Clean`.

## JSON

`HttpService:JSONEncode` and `JSONDecode` use the language's JSON: `[]` is an
array and `{}` an object, empty or not. Roblox's own `JSONEncode` writes
every empty table as `[]`.

A table cannot hold `nil`, so `JSONEncode` also takes a function that builds
the value and receives the two values JSON has that a table cannot hold:

```
http:JSONEncode(function(marker) {
    return { a: marker.null, b: marker.undefined, list: [1, marker.undefined, 2] }
})
-- {"a":null,"list":[1,null,2]}
```

`marker.null` is written as `null`. `marker.undefined` behaves as JavaScript's
`undefined` does: a key that holds it is left out of an object, and in an
array it is written as `null` so the elements after it keep their positions.

## Errors in callbacks

A bundle's entry runs under `xpcall`, so an uncaught error names the project's
files, not lines of the bundle. A callback that Roblox runs later on its own
thread is outside that `xpcall`. This package's lowering (`lowering.mjs`) wraps
those callbacks in the same handler:

- `signal:Connect(f)`, `signal:Once(f)`, `signal:ConnectParallel(f)`
- `task.spawn`, `task.defer`, `task.delay`, including `const spawn = task.spawn`
- `RunService:BindToRenderStep`, `game:BindToClose`,
  `ContextActionService:BindAction` and `BindActionAtPriority`

```
main.tilua:5: attempt to index nil with 'Name'
    at main.tilua:5 (touched)
    at main.tilua:7
```

The error is still raised on the callback's thread, so the callback stops the
same way it did before. A callback that runs synchronously (a `table.sort`
comparator, `names:map(f)`) is not wrapped, because it is already inside its
caller's `xpcall`. `coroutine` is not wrapped either: `coroutine.resume`
returning `false, err` is part of how it behaves. Outside a bundle, nothing is
wrapped.

## A game through Rojo

In a Rojo project as `rojo init` makes it:

```bash
npm i -D @tilua/compiler @tilua-types/roblox
npx tilua init          # src is what you write, out what Rojo reads
npx tilua --watch       # beside `rojo serve`
```

```
src/                     what you write
  shared/Greet.tilua
  shared/Hello.luau      Luau written by hand
out/                     the build's: compiled, copied, and nothing else
  shared/Greet.luau
  shared/Hello.luau
  shared/_tilua.luau     the runtime
```

`tilua init` writes `{ "types": ["roblox"], "output": "files", "rootDir": "src", "outDir": "out" }`
— `src` being the folder the project's `$path`s share — points those `$path`s
at `out`, and adds `/out` to `.gitignore`. Each build makes `out` a mirror of
`src`: every `.tilua` compiled, every other file (Luau written by hand,
`.meta.json`, models) copied as it is, every folder there even when empty,
and nothing else — what is in `out` and no longer in `src` is removed.
`--watch` does that again on every change under `src`, and `rojo serve`
syncs it into Studio. A project set up the older way, each `.luau` compiled
beside its `.tilua`, is moved over by `tilua init` the same way, and the first
build removes those `.luau` from `src`.

The tree the project builds is typed as you write, read straight off
`default.project.json` and the files in `src` — nothing else to run:
`game.Workspace.Baseplate` is the project's part, `script` is the file's own
instance (`script.Parent` its folder), and `FindFirstChild("")` and
`WaitForChild("")` offer the children's names. `Children<T>` is those
children as a type, by name, so a function can take a path and give back
what is at its end:

```ts
type At<T, P extends string[]> =
    P extends [infer H extends string, ...infer R extends string[]]
        ? H extends keyof Children<T> ? At<Children<T>[H], R> : never
        : T

function at<const P extends string[]>(...path: P): At<typeof game, P> {
    let current: Instance = game
    for (const name of path) current = current:WaitForChild(name)
    return current as any
}

const handle = at("ReplicatedStorage", "Assets", "Sword", "Handle") -- the tree's Part
```

Where each file goes is read off the Rojo project — `default.project.json`
beside the config, or the one `"rojo"` names — and the files require each
other by the paths the game knows them by:

```jsonc
// default.project.json, as `rojo init` writes it
{
  "name": "game",
  "tree": {
    "$className": "DataModel",
    "ReplicatedStorage": { "Shared": { "$path": "src/shared" } },
    "ServerScriptService": { "Server": { "$path": "src/server" } },
    "StarterPlayer": { "StarterPlayerScripts": { "Client": { "$path": "src/client" } } }
  }
}
```

| in `src` | in the game | requires |
|---|---|---|
| `server/main.server.tilua` | `ServerScriptService.Server.main`, a Script | `./data` beside it; `@game/ReplicatedStorage/Shared/net` across services |
| `client/hud.client.tilua` | a LocalScript under `StarterPlayerScripts` | waits for `game.Loaded` first: a `require` by path does not wait for what it names to replicate |
| `shared/net/init.tilua` | `ReplicatedStorage.Shared.net`, the folder as a ModuleScript | `@self/remote` below it, `./util` beside it |

- The runtime every file requires, `_tilua.luau`, goes in the folder the
  project puts in `ReplicatedStorage`, where the server and the clients both
  reach it. A project with none there is an error.
- `.server` and `.client` files are scripts the game runs, not modules:
  importing one is an error, and what one returns is not typed.
- `import "./net"` finds `net/init.tilua`, as Rojo reads `net/init.luau`.
- A file the project puts nowhere is a warning: Rojo would leave it out.

### A build for Studio

With `"type": "developing"` (what `tilua-sync connect` builds), the libraries
leave out what protects a live game, so the files refuse to run on one. Each
script, and tilua's runtime, starts with a check of `RunService:IsStudio()`.
Where it is false, the server kicks everyone there and everyone who joins, a
client kicks itself, and the script stops with an error before any of the game's
code runs. A script has no call that shuts a live server down; an empty one closes.

Publish a build of `"type": "production"`, the default, which has none of this.
The check goes in `"output": "files"` alone: a `"single"` bundle has none. Roblox's
documents have disagreed on whether `IsStudio()` is true on the server of a Team
Test, so try one before you rely on it with a developing build.

## Where it comes from

`index.d.tilua` is generated. Don't edit it by hand; change
`scripts/generate-roblox.mjs` instead — or `scripts/luau.d.tilua`, the
hand-written Luau layer the generator copies into the head of the file. The generator converts the definitions
[luau-lsp](https://github.com/JohnnyMorganz/luau-lsp) builds from the Roblox
API dump, at a pinned commit, into tilua syntax. To pick up a newer API:

```bash
npm run generate:roblox                                      # the pinned commit
node scripts/generate-roblox.mjs --commit <luau-lsp commit>  # a newer one
```

The `@desc`, `@param` and `@returns` tags, which a hover shows, are Roblox's
[Creator Documentation](https://create.roblox.com/docs), matched to each
declaration by name from
[Roblox-Client-Tracker](https://github.com/MaximumADHD/Roblox-Client-Tracker)'s
`api-docs`, at a pinned commit (`API_DOCS_COMMIT` in the generator).

luau-lsp is MIT licensed and the documentation text is CC BY 4.0. Both notices
are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<!-- compatibility:start -->
## Compatibility

`@tilua-types/roblox@14.1.1` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua-types/luau` | `^10.1.0` | 10.1.0 | dependency |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
