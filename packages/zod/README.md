# @tilua-types/zod

`z`: what a value has to be, checked as the program runs — modeled on
[zod](https://zod.dev), close enough that its examples read the same. It is
not zod: it is written for tilua and Luau, and keeps what makes sense there.

```bash
npm i -D @tilua-types/zod
```

It is a module: import `z` where it is used. It is not listed in `types`.

```ts
import { z } from "zod"            // or "@tilua-types/zod"

const User = z.object({
    name: z.string():trim():min(1),
    age: z.number():int():optional(),
    role: z.enum(["admin", "user"]):default("user"),
    tags: z.array(z.string()):max(5),
})
type User = z.infer<typeof User>   // { name: string, role: "admin" | "user", tags: string[] } & { age?: number | nil }

const user = User:parse(data)       // a User, or an error naming each problem by its path
const result = User:safeParse(data) // { success, data, error }, as pcall answers
if (User:is(data)) { data.name }    // a one-sided guard: false says only that a check failed
```

`z`'s types come with it — `z.infer`, `z.ZodIssue` — under whatever name it is
imported by: after `import { z as schema }`, `schema.infer<typeof User>`. A
module that passes it on (`export { z } from "zod"`) passes them on too.

A schema's methods are called with `:`, as every method is; `z`'s own
functions with `.`. Each method answers a new schema. `parse` answers a new
value: an object holds only the keys its shape names (`strict()` makes the
others an error), and `trim`, `default` and `transform` have been applied.
An error's `message` is each issue on a line of its own, its path first:

```
age: Number must be an integer
tags[2]: Expected string, received number
```

## What there is

| | |
|---|---|
| `z` | `string`, `number`, `boolean`, `any`, `unknown`, `literal`, `enum`, `array`, `tuple`, `object`, `record`, `union`, `optional`, `custom` |
| every schema | `parse`, `safeParse`, `is`, `optional`, `default`, `refine`, `transform`, `array` |
| strings | `min`, `max`, `length`, `nonempty`, `pattern`, `startsWith`, `endsWith`, `includes`, `trim`, `lower`, `upper` |
| numbers | `min`, `max`, `gt`, `lt`, `int`, `positive`, `negative`, `nonnegative`, `nonpositive`, `multipleOf`, `finite` |
| arrays | `min`, `max`, `length`, `nonempty` |
| objects | `shape`, `partial`, `extend`, `pick`, `omit`, `strict` |

The types are under `z.` too: `z.infer`, `z.ZodType<T>`, `z.ZodString`,
`z.ZodObject<S>`, `z.ZodError`, …

## Where it differs from zod

- **Lua has one nothing.** `optional` is zod's `optional` and `nullable` at
  once, and a key whose schema allows `nil` may be left out.
- **`nil` and `or` are words Lua keeps**, so there is no `z.nil()` and no
  `a:or(b)`: `optional` and `z.union([a, b])` say the same.
- **Lengths are Lua's `#`**, in bytes, and `pattern` takes a Lua pattern.
- **What zod has for the web is not here**: `email`, `url`, `uuid`, `ip`,
  dates, `coerce`. `z.custom<T>(check)` and `refine` cover what a program
  needs of its own — `z.custom<Part>(v => typeof v == "Instance")`.

Runs on Luau and on Lua 5.1.

<!-- compatibility:start -->
## Compatibility

`@tilua-types/zod@12.1.0` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
