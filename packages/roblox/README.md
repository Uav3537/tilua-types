# @luaut/roblox

Roblox type definitions for luaut: the `Instance` class hierarchy, services
(`game.ReplicatedStorage`, `game:GetService("Players")`), `Instance.new`, `IsA`
narrowing, and the Roblox globals. Depends on `@luaut/luau`, which is loaded
along with it.

```bash
npm i -D @luaut/roblox
```

```json
{ "types": ["roblox"], "paths": {}, "sourceMap": "sourcemap.json" }
```

With `sourceMap` pointing at a Rojo sourcemap (`rojo sourcemap -o sourcemap.json`),
`game`, `workspace` and each file's `script` are typed from the real instance
tree, down to `script.Parent`.
