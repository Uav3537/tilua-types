# tilua-types

Type libraries for [tilua](https://www.npmjs.com/package/@tilua/parser),
published under `@tilua-types/*`.

tilua has **Lua's standard library built in**, as TypeScript has
JavaScript's: `print`, `pairs`, `string`, `pcall` and the rest are there in
every file, along with the language's own utility types (`Partial`, `Pick`,
`Omit`, `Record`, `ReturnType`, …). What a host adds on top, a project
installs and names in `tilua.config.json`, the way TypeScript uses `@types/*`.

| package | what it declares |
|---|---|
| [`@tilua-types/luau`](packages/luau) | Luau: what it adds to Lua 5.1 — `buffer`, `bit32`, `utf8`, `table.create`, … — and Luau's syntax in the compiled output (`+=`, `continue`, `if` expressions) |
| [`@tilua-types/roblox`](packages/roblox) | the whole Roblox API — every class, enum, data type, service and global. Loads `luau` |
| [`@tilua-types/sunc`](packages/sunc) | the script-executor environment in namespaces: `env.getgenv`, `fs.write`, `closure.hook`, `drawing.new`, … following [sUNC](https://docs.sunc.io) and the UNC standard. Depends on `roblox` |
| [`@tilua-types/zod`](packages/zod) | `import { z } from "zod"`: checking a value as the program runs, modeled on zod — `z.object`, `z.string():min(3)`, `z.infer`, `parse`, `safeParse`. Stands on its own, with Lua's standard library alone or beside `roblox` |
| [`@tilua-types/bridge`](packages/bridge) | `import { bridge } from "bridge"`: Roblox client–server traffic through a per-game, obfuscated module that hands each file its handle once — `bridge.send`, `bridge.onServer`, `bridge.onBreach`. Needs `"output": "files"`. Loads `roblox` |
| [`@tilua-types/guard`](packages/guard) | `guard`: a check at the top of every file a Roblox client loads that reports, kicks and bans a client whose executor ran the game's own code — `guard.onDetect`. Needs `"output": "files"`. Loads `roblox` |
| [`@tilua-types/crypto`](packages/crypto) | `import { crypto } from "crypto"`: SHA-256, HMAC-SHA256, AES-GCM, random bytes and hashes, hex and base64 — `crypto.sha256(data).hex`, `crypto.aesGcm.encrypt(key, text)`. Runs on Lua 5.1 to 5.4, LuaJIT and Luau, on its own or beside `roblox` |

`@tilua-types/lua`, the Lua 5.1 standard library, is **deprecated**: it is built
into tilua now, naming it loads nothing, and it is no longer released.

Lua, `luau` and `roblox` are layers, each adding to the one before. Lua is
underneath every project already — plain Lua needs no library at all, and
what the compiler writes then runs on any Lua. `luau` makes the project Luau:
its additions are typed, and the output is written in Luau's syntax.
`roblox` loads `luau`, since Roblox's Lua is Luau.

`@tilua-types/sunc` is for scripts that run under an executor rather than in
the game; it is not part of the chain the other two form.

```bash
npm i -D @tilua-types/roblox
```

```jsonc
// tilua.config.json
{
  "types": ["roblox"],   // on top of Lua's standard library
  "paths": {},
  "sourceMap": null      // roblox's option: no instance tree
}
```

A name in `types` is looked up as `@tilua-types/<name>` first, then as a
package of that name; a full package name (`"@tilua-types/roblox"`) or a
relative path (`"./types"`) works too.

`zod`, `bridge` and `crypto` are **modules**, not globals: they are installed
and imported where they are used, and never listed in `types`.

```bash
npm i -D @tilua-types/zod
```

```ts
import { z } from "zod"   // or "@tilua-types/zod"
const User = z.object({ name: z.string() })
type User = z.infer<typeof User>
```

The environment's libraries — `luau`, `roblox`, `sunc`, `guard` — stay in
`types`: they say where the code runs, and `guard` heads every file a client
loads, imported or not.

## Writing a type library

A type library is an npm package whose `package.json` names its definitions
file under `tilua.types` (default `index.d.tilua`). Any of its `dependencies`
that are type libraries themselves are loaded first — which is how a library
builds on another. Declaring a name a second time *adds* to it: overloads of a
function accumulate, and the members of a declared table merge (a property
declared twice takes its later type). That is all `@tilua-types/roblox` does to
the standard library's `table` and `type`.

A definitions file with an `export` at its top level is a module library
instead: `export declare z: { ... }` and `export type z.ZodIssue = ...` are
had by `import { z } from "<name>"`, with the types named under `z` coming
along, and nothing of it is global. Its lowering answers `importCall` and
`importValue` rather than `globalCall` and `globalValue`.

```json
{
  "name": "@tilua-types/sunc",
  "tilua": { "types": "index.d.tilua" },
  "dependencies": { "@tilua-types/roblox": "^5.0.1" }
}
```

What a name is for goes above it in documentation tags — `@desc`, `@param`,
`@returns`, `@deprecated` — on a `declare`, a `type` or any of their members,
and an editor shows it where the name is used:

```luau
declare drawing: {
    @desc --Destroy every drawing at once; references to them stop working.
    clear?: () => void,
}
```

A library can also give values methods, and say how they run. A string's, an
array's and a table's methods are the language's (`text:trim()`,
`names:filter(f)`, `point:keys()`), and a library adds to them by declaring the
same metatable target again — or declares one for a type of its own:

```luau
declare metatable string: { __index: { split: (self: string, separator?: string) => string[] } }
declare metatable<T> T[]: { __index: { first: (self: T[]) => T | nil } }
```

A method the value really has, as a Luau string has `split`, needs nothing
more. One it does not needs the Luau behind it, and a JavaScript module that
says so:

```json
"tilua": { "types": "index.d.tilua", "lowering": "lowering.mjs" }
```

The module is shipped as it is written — a type library is data and a little
glue, and needs no build. `@ts-check` and a JSDoc type check it against
`LoweringPlugin`, the contract `@tilua/parser` declares, in any editor:

```js
// lowering.mjs
// @ts-check
/** @type {import("@tilua/parser").LoweringPlugin} */
const plugin = {
    runtime: { array: "local __NAME__ = {}\nfunction __NAME__.first(t) return t[1] end" },
    methodCall({ method, use }) {
        if (method === "first") return { callee: `${use("array")}.first` }
        return undefined
    },
}
export default plugin
```

(TypeScript works too, if a library would rather build: the contract is the
same `LoweringPlugin`.)

A call through a metatable a library declared is asked of that library alone;
a method of a value's own (`console:log`) is asked of every library, the last
loaded first. The answer says what to call, with the receiver as its first
argument. `use(key)` names the table from `runtime`, emitted once and only if a
call needed it, so nothing is attached to the value itself. Answering
`undefined` leaves a plain Luau method call, which is how `text:split(",")`
reaches Luau's own.

What a lowering needs to decide and to write comes from `@tilua/parser`, so a
library keeps no copy of its own: `luauString(text)` quotes a string as Luau
source, and `isFunctionType`, `isInstanceOf`, `hasMembers` and `returnsTuple`
answer what a receiver or an argument is. A library that imports them lists
`@tilua/parser` under `peerDependencies`.

A library whose types depend on the project — `roblox`'s `game` is the place
the project builds — names a second module, `tilua.declarations`, which the
compiler and the editor ask for `.d.tilua` source made from the project
(`DeclarationsPlugin`, declared by `@tilua/parser`). It reads the project
through the `host` it is handed, so the editor notices a change to anything it
read. `roblox`'s `declarations.mjs` is one: it turns a Rojo sourcemap into
types. Unlike a lowering it is loaded where only the types are installed, so
it imports nothing from `@tilua/parser` at runtime.

Declare an engine type as a `declare class` rather than a `type` alias. A
class is nominal and inherits with `extends`. It is not a table, which is what
`typeof` and `IsA` rely on:

```ts
declare class Instance { Name: string, Parent: Instance | nil }
declare class Folder extends Instance {}
```

## Development

```bash
npm test                      # bundles each case, and runs it with the `luau` on PATH
LUAU=/path/to/luau npm test   # or with this one
```

The suite covers the code the libraries ship as well as their declarations —
the lowering behind their methods, and the runtime it emits.

The Roblox API is generated (`npm run generate:roblox`); the Lua and Luau
standard libraries are written by hand, since their types say what tilua means
rather than what Luau does. What can drift is which names exist, so

```bash
npm run check:luau
```

compares the two hand-written layers against every function and constant the
Luau VM registers, and what Roblox adds to those libraries, and lists what is
missing. Regenerate the Roblox definitions after editing `scripts/luau.d.tilua`.

Publishing goes through `publish-tilua` on the Desktop, which releases each
package and everything downstream of it in order. By hand, the order is the
dependency order, since each depends on the one before it:

```bash
cd packages/lua && npm publish
cd packages/roblox && npm publish
cd packages/sunc && npm publish
cd packages/zod && npm publish
cd packages/crypto && npm publish
cd packages/bridge && npm publish
```
