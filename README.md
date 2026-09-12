# luaut-types

Type libraries for [luaut](https://www.npmjs.com/package/luaut-parser). The
parser ships no types of its own — not even `print` — so a project installs
the ones it wants and lists them in `luaut.config.json`, the way TypeScript
uses `@types/*`.

They are layers, each depending on the one below and adding to it:

| package | what it declares |
|---|---|
| [`@luaut/lua`](packages/lua) | the Lua 5.1 standard library, `type` |
| [`@luaut/luau`](packages/luau) | what Luau adds on top: `typeof`, `buffer`, `bit32`, `utf8`, `table.create`, ... Depends on `@luaut/lua` |
| [`@luaut/roblox`](packages/roblox) | the whole Roblox API — every class, enum, data type, service and global, generated from luau-lsp's definitions (`npm run generate:roblox`). Depends on `@luaut/luau`; needs `luaut-parser` 3.1 or later |

Layering needs `luaut-parser` 3.1 or later, which is where a second
declaration of a name started adding to the first instead of replacing it.

Install the layer you write against: `roblox` for Roblox, `luau` for Luau on
its own, `lua` for plain Lua 5.1. Each brings the ones below it along.

```bash
npm i -D @luaut/roblox
```

```jsonc
// luaut.config.json
{
  "types": ["roblox"],   // brings @luaut/luau and @luaut/lua along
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
declared twice takes its later type). That is all `@luaut/luau` does to
`@luaut/lua`'s `table` and `type`.

```json
{
  "name": "@luaut/roblox",
  "luaut": { "types": "index.d.luaut" },
  "dependencies": { "@luaut/luau": "^3.0.0" }
}
```

Declare an engine type as a `declare class` rather than a `type` alias. A
class is nominal and inherits with `extends`. It is not a table, which is what
`typeof` and `IsA` rely on:

```luau
declare class Instance { Name: string, Parent: Instance | nil }
declare class Folder extends Instance {}
```

## Publishing

Scoped packages need the `luaut` organization on npm. Each package publishes
publicly (`publishConfig.access`):

```bash
cd packages/lua && npm publish
cd packages/luau && npm publish
cd packages/roblox && npm publish
```

In that order — each depends on the one before it.
