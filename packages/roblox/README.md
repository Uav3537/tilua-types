# @luaut/roblox

Luau and the whole Roblox API as luaut types: every class (921 of them), enum
(633), data type, service and global, plus what Luau adds to Lua — `typeof`,
`buffer`, `bit32`, `utf8`, `table.create`, `string.split`, `math.clamp`, ...

Luau is Roblox's language, so the two ship together. `@luaut/luau` was a
package of its own through 2.x; 3.0.0 of this one absorbs it. Underneath is
[`@luaut/lua`](../lua), the Lua 5.1 standard library, which this depends on and
is loaded along with it. Needs `luaut-parser` 3.1 or later.

```bash
npm i -D @luaut/roblox
```

```json
{ "types": ["roblox"], "paths": {}, "sourceMap": "sourcemap.json" }
```

With `sourceMap` pointing at a Rojo sourcemap (`rojo sourcemap -o sourcemap.json`),
`game`, `workspace` and each file's `script` are typed from the real instance
tree, down to `script.Parent`.

## What you get

- **Classes with Roblox's own hierarchy.** Every type is a nominal
  `declare class` (`Part extends FormFactorPart extends BasePart ...`). A
  `Part` passes wherever a `BasePart` or `Instance` is expected, but a
  `Folder` does not pass as a `Part`, and a table never passes as an
  `Instance`. `typeof(instance)` is `"Instance"`.
- **Events with typed arguments.** In `Players.PlayerAdded:Connect(function(player) ... end)`,
  `player` is a `Player`. Callbacks assigned to a property, such as
  `remote.OnServerInvoke = function(player, ...)`, are typed the same way.
- **Enums.** `Enum.KeyCode.E` is an `Enum.KeyCode`, `Enum.Material` works as
  a type, and one enum's items do not pass as another's.
- **Data types with their operators.** `Vector3 + Vector3`, `CFrame * Vector3`
  and `2 * vector` get their types from the declared metamethods.
- **Names checked against the API.** `game:GetService("Players")`,
  `inst:IsA("BasePart")` (which also narrows), `Instance.new("Part")` and
  `FindFirstChildOfClass("Humanoid")` all return the class they name, and a
  misspelt name is an error.

Deprecated members are left out. Deprecated globals such as `wait` and
`spawn` stay.

## Where it comes from

`index.d.luaut` is generated. Don't edit it by hand; change
`scripts/generate-roblox.mjs` instead — or `scripts/luau.d.luaut`, the
hand-written Luau layer the generator copies into the head of the file. The generator converts the definitions
[luau-lsp](https://github.com/JohnnyMorganz/luau-lsp) builds from the Roblox
API dump, at a pinned commit, into luaut syntax. To pick up a newer API:

```bash
npm run generate:roblox                                      # the pinned commit
node scripts/generate-roblox.mjs --commit <luau-lsp commit>  # a newer one
```

luau-lsp is MIT licensed. Its notice is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
