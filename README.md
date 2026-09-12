# luaut-types

Type libraries for [luaut](https://www.npmjs.com/package/luaut-parser). The
parser ships no types of its own — not even `print` — so a project installs
the ones it wants and lists them in `luaut.config.json`, the way TypeScript
uses `@types/*`.

The core two are layers, the second depending on the first and adding to it:

| package | what it declares |
|---|---|
| [`@luaut/lua`](packages/lua) | the Lua 5.1 standard library, `type`, and the methods arrays and strings answer to (`names:filter(f)`, `text:trim()`) |
| [`@luaut/roblox`](packages/roblox) | Luau and Roblox: `typeof`, `buffer`, `bit32`, `utf8`, `table.create`, ... and the whole Roblox API — every class, enum, data type, service and global, generated from luau-lsp's definitions (`npm run generate:roblox`). Depends on `@luaut/lua`; needs `luaut-parser` 3.1 or later |
| [`@luaut/sunc`](packages/sUNC) | the script-executor environment: `getgenv`, `writefile`, `hookfunction`, `Drawing`, ... following [sUNC](https://docs.sunc.io) and the UNC standard. Depends on `@luaut/roblox` |

`@luaut/sunc` is for scripts that run under an executor rather than in the
game; it is not part of the chain the other two form.

Luau is Roblox's language, so its additions ship with the Roblox API rather
than as a package of their own. (`@luaut/luau` was that package through 2.x;
`@luaut/roblox` 3.0.0 absorbs it.) What is *not* Roblox's is Lua itself, and
that stays underneath — install `@luaut/lua` alone to write plain Lua 5.1.

The layering needs `luaut-parser` 3.1 or later, which is where a second
declaration of a name started adding to the first instead of replacing it.

```bash
npm i -D @luaut/roblox
```

```jsonc
// luaut.config.json
{
  "types": ["roblox"],   // brings @luaut/lua along
  "paths": {},
  "sourceMap": null
}
```

A name in `types` is looked up as `@luaut/<name>` first, then as a package of
that name; a full package name (`"@luaut/roblox"`) or a relative path
(`"./types"`) works too.

## Writing a type library

A type library is an npm package whose `package.json` names its definitions
file under `luaut.types` (default `index.d.luaut`). Any of its `dependencies`
that are type libraries themselves are loaded first — which is how a library
builds on another. Declaring a name a second time *adds* to it: overloads of a
function accumulate, and the members of a declared table merge (a property
declared twice takes its later type). That is all `@luaut/roblox` does to
`@luaut/lua`'s `table` and `type`.

```json
{
  "name": "@luaut/roblox",
  "luaut": { "types": "index.d.luaut" },
  "dependencies": { "@luaut/lua": "^1.0.0" }
}
```

A library can also give values methods, and say how they run. Declare the
types as `ArrayMethods<T>` and `StringMethods` — the names luaut reads an
array's and a string's members from — and point at a JavaScript module:

```json
"luaut": { "types": "index.d.luaut", "lowering": "lowering.mjs" }
```

The module is shipped as it is written — a type library is data and a little
glue, and needs no build. `@ts-check` and a JSDoc type check it against
`LoweringPlugin`, the contract luaut-parser declares, in any editor:

```js
// lowering.mjs
// @ts-check
/** @type {import("luaut-parser").LoweringPlugin} */
const plugin = {
    runtime: { array: "local __NAME__ = {}\nfunction __NAME__.filter(t, test) ... end" },
    methodCall({ method, receiver, use }) {
        if (receiver?.kind === "array" && method === "filter") {
            return { callee: `${use("array")}.filter` }
        }
        return undefined
    },
}
export default plugin
```

(TypeScript works too, if a library would rather build: the contract is the
same `LoweringPlugin`.)

The compiler asks the module for every `receiver:method(...)` — the last
library loaded first — and takes the first answer: what to call, with the
receiver as its first argument. `use(key)` names the table from `runtime`,
emitted once and only if a call needed it, so nothing is attached to the value
itself. Answering `undefined` leaves a plain Luau method call, which is how
`text:upper()` reaches Lua's own.

Declare an engine type as a `declare class` rather than a `type` alias. A
class is nominal and inherits with `extends`. It is not a table, which is what
`typeof` and `IsA` rely on:

```luau
declare class Instance { Name: string, Parent: Instance | nil }
declare class Folder extends Instance {}
```

## Tests

`@luaut/lua` ships code as well as declarations — the methods it gives arrays
and strings, and the lowering behind them — so there is a suite for it:

```bash
npm test                      # bundles each case and checks it builds
LUAU=/path/to/luau npm test   # and runs it, comparing what it prints
```

## Publishing

Scoped packages need the `luaut` organization on npm. Each package publishes
publicly (`publishConfig.access`):

```bash
cd packages/lua && npm publish
cd packages/roblox && npm publish
cd packages/sUNC && npm publish
```

In that order — each depends on the one before it.
