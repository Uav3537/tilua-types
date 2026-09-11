# luaut-types

Type libraries for [luaut](https://www.npmjs.com/package/luaut-parser). The
parser ships no types of its own — not even `print` — so a project installs
the ones it wants and lists them in `luaut.config.json`, the way TypeScript
uses `@types/*`.

| package | what it declares |
|---|---|
| [`@luaut/luau`](packages/luau) | the Luau base library, `type` / `typeof`, `Truthy` / `Falsy`, utility types (`Partial`, `Omit`, `ReturnType`, ...) |
| [`@luaut/roblox`](packages/roblox) | Roblox classes, services, `game` / `workspace` / `script`, `Instance.new` — depends on `@luaut/luau` |

```bash
npm i -D @luaut/roblox
```

```jsonc
// luaut.config.json
{
  "types": ["roblox"],   // brings @luaut/luau along, since roblox depends on it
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
that are type libraries themselves are loaded first.

```json
{
  "name": "@luaut/roblox",
  "luaut": { "types": "index.d.luaut" },
  "dependencies": { "@luaut/luau": "^1.0.0" }
}
```

## Publishing

Scoped packages need the `luaut` organization on npm. Each package publishes
publicly (`publishConfig.access`):

```bash
cd packages/luau && npm publish
cd packages/roblox && npm publish
```

Publish `@luaut/luau` first — `@luaut/roblox` depends on it.
