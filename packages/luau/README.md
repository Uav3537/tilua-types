# @tilua-types/luau

Luau as a tilua type library.

tilua itself knows Lua: its standard library is Lua's, and what the compiler
writes runs on Lua 5.1 to 5.4, LuaJIT and Luau alike. This library is what
makes a project Luau:

- **Luau's additions, typed.** `buffer`, `bit32`, `utf8`, `string.split`,
  `table.find`, `table.freeze`, `warn`, `debug.info` and the rest — added to
  the standard library's own tables rather than replacing them.
- **Luau's syntax in the output.** The compiler writes `a += b`, `continue`,
  `if c then a else b`, `a // b` and `for _, v in t` as they are, where plain
  Lua needs longer forms: shorter output, and the code Luau compiles fastest.
  A bundle of several files loads the others with `require` by path.
- **Typed exports.** A bundle whose entry exports is cast to the entry's
  exports, written as Luau types, so a script that `require`s it knows what
  it got (see below).

```bash
npm i -D @tilua-types/luau
```

```json
{ "types": ["luau"] }
```

[`@tilua-types/roblox`](../roblox) loads it: Roblox's Lua is Luau, so a
Roblox project has both without naming this one.

## Typed exports

```lua
export type Point = { x: number, y: number }
export type Dog = { name: string, friend: (self: Dog) -> Dog, ClassObject: DogClass }
type DogClass = { new: (name: string) -> Dog, name: "Dog", ParentClass: nil }
return (G.require("src/main") :: any) :: { origin: () -> Point, Dog: DogClass, id: <T>(v: T) -> T }
```

- Every `export type` of the entry is written as one, so the requirer can
  name it: `local p: Main.Point = Main.origin()`.
- Any other named type the exports reach — a class, an interface — gets a
  local alias, which is also how a type that reaches itself is written.
- A class the host made (a Roblox `Part`, `Vector3`, `Enum.Material`) is named
  as it is: its Luau has that type already. Its type arguments are left out —
  `NumberValue<0>` is `NumberValue` — since no host class takes any in Luau. A
  type of yours with a host class's name is written as `Part2`; one you
  `export type` keeps its name, and the host's class is then `any`.
- A generic type that reaches itself with other arguments than its own
  (`type Tree<T> = { kids: Tree<T[]>[] }`), which Luau refuses, has `any` there.
- An `export type` named like a type Luau has built in (`string`) is not
  exported.
- What Luau's types cannot say is written as near as they come: a tuple is a
  table of its elements' union, a template literal type a `string`, and a
  conditional or mapped type that was never resolved `any`. A `private`
  member is left out.

The cast goes through `any`, so it is never an error in the bundle itself.
It is this library's option, on unless the config turns it off:

```json
{ "types": ["luau"], "typedExports": false }
```

<!-- compatibility:start -->
## Compatibility

`@tilua-types/luau@10.1.0` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
