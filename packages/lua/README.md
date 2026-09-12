# @luaut/lua

The Lua 5.1 standard library as luaut types: the base library (`print`,
`pairs`, `pcall`, `string`, `math`, `table`, `os`, `coroutine`, ...) and `type`
as an overload set that drives narrowing.

Only what Lua itself defines is here. `typeof`, `buffer`, `bit32`, `utf8`,
`table.create`, `string.split` and the rest of Luau's additions are in
[`@luaut/roblox`](../roblox) — Luau is Roblox's language — which depends on
this package and extends it: a name declared in both keeps what this one gave
it.

Install it directly only for plain Lua 5.1. For Luau or Roblox, install
`@luaut/roblox`; it brings this along.

Needs `luaut-parser` 3.1 or later.

```bash
npm i -D @luaut/lua
```

```json
{ "types": ["lua"], "paths": {}, "sourceMap": null }
```
