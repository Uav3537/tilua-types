# @luaut/luau

What Luau adds to Lua 5.1, as luaut types: `typeof` as an overload set that
drives narrowing, the `buffer` type and library, `bit32`, `utf8`, and the
members Luau added to Lua's own libraries (`table.create`, `string.split`,
`math.clamp`, `debug.info`, ...).

The Lua 5.1 standard library itself is [`@luaut/lua`](../lua), which this
package depends on and extends — installing this brings it along. Declarations
of one name merge across libraries, so `table` here is Lua's `table` plus
Luau's members, and `type` keeps Lua's answers plus `"buffer"`.

The utility types (`Partial`, `Pick`, `Omit`, `ReturnType`, `Truthy`, ...) are
part of the language and built into luaut-parser 3.1.0 and later; they are no
longer declared here.

```bash
npm i -D @luaut/luau
```

```json
{ "types": ["luau"], "paths": {}, "sourceMap": null }
```
