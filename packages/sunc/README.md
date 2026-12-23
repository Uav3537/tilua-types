# @tilua-types/sunc

The script-executor environment as tilua types — what an executor injects
into a script: `getgenv`, `writefile`, `hookfunction`, `getconnections`,
`Drawing`, `request` and the rest, each in a namespace by what it does.

Names and shapes follow [sUNC](https://docs.sunc.io) (senS' Unified Naming
Convention) and the [UNC standard](https://github.com/unified-naming-convention/NamingStandard)
it grew out of. Where the two disagree, sUNC's shape is the one written down;
where only UNC has a name (`crypt`, `rconsole`, mouse input), it is kept,
since executors still expose it.

Depends on [`@tilua-types/roblox`](../roblox), which is loaded along with it:
nearly every one of these takes or returns an engine type. The runtime also
carries [`@tilua-types/crypto`](../crypto)'s, for the HMACs and AES-GCM of
[what the project keeps](#what-the-project-keeps).

```bash
npm i -D @tilua-types/sunc
```

`@tilua-types/crypto` is a peer dependency: npm 7 and later install it with
this, and a project that installs it itself picks the version the runtime
carries — or another package with the same API, through an alias:
`"@tilua-types/crypto": "npm:my-crypto@^1.0.0"`.

```json
{ "types": ["sunc"], "paths": {}, "sourceMap": null }
```

## Namespaces

No function is a global of its own. Each is in a namespace, a name the
namespace already says is not said again, and every name is lowercase, as
sUNC's are:

```luau
const genv = env.getgenv()
fs.write("log.txt", fs.read("in.txt"))
const original = closure.hook(target, (...args) => print("called"))
http.request({ Url: url })
```

The namespaces are not the executor's — no executor has `fs` or `closure`.
The compiler reads each from the library's runtime, which builds it as the
script starts from whatever the executor has, under whichever spelling it
has. A function the executor has under none of them is `nil`, so every
member is optional and a script says what it needs before it calls it:

```luau
if (fs.write) fs.write("log.txt", text)
const hui = instance.gethui
const parent = hui ? hui() : game:GetService("CoreGui")
```

| Namespace | Functions (what the executor calls them) |
| --- | --- |
| `env` | `getgenv`, `getrenv`, `getreg`, `getgc`, `filtergc`; `getmain` (the library's own) |
| `closure` | `hook` (`hookfunction`, `replaceclosure`), `restore` (`restorefunction`), `clone` (`clonefunction`), `newcclosure`, `iscclosure`, `islclosure`, `isexecutorclosure` (`isourclosure`, `checkclosure`), `checkcaller`, `hash` (`getfunctionhash`), `bytecode` (`getfunctionbytecode`) |
| `metatable` | `getraw` / `setraw` (`getrawmetatable` / `setrawmetatable`), `isreadonly`, `setreadonly`, `hook` (`hookmetamethod`), `getnamecallmethod` |
| `scripts` | `calling` (`getcallingscript`), `all` (`getscripts`), `running` (`getrunningscripts`), `loadedmodules`, `fromthread` (`getscriptfromthread`), `env` (`getsenv`), `bytecode` (`getscriptbytecode`, `dumpstring`), `closure` (`getscriptclosure`, `getscriptfunction`), `hash` (`getscripthash`), `decompile` |
| `identity` | `get` / `set` (`getthreadidentity`, `getidentity`, `getthreadcontext`, and the setters) |
| `instance` | `cloneref`, `compare` (`compareinstances`), `all` (`getinstances`), `nilparented` (`getnilinstances`), `gethui`, `gethidden` / `sethidden` (`gethiddenproperty` / `sethiddenproperty`), `isscriptable`, `setscriptable`, `getcallback` (`getcallbackvalue`), `fireclickdetector`, `fireproximityprompt`, `firetouch` (`firetouchinterest`), `getobjects`, `isnetworkowner`, `save` (`saveinstance`) |
| `cache` | `invalidate`, `replace`, `iscached` |
| `signal` | `connections` (`getconnections`), `fire` (`firesignal`), `replicate` (`replicatesignal`) |
| `fs` | `read`, `write`, `append`, `delete` (`delfile`), `isfile`, `list` (`listfiles`), `makefolder`, `deletefolder` (`delfolder`), `isfolder`, `dofile`, `loadfile`, `getcustomasset` |
| `http` | `request` (`request`, `http_request`, `http.request`, `syn.request`, `fluxus.request`); `to`, `clearcache` (the library's own) |
| `websocket` | `connect` (`WebSocket.connect`); `open` (the library's own) |
| `encoding` | `base64encode` / `base64decode` (also `crypt.base64encode`, `crypt.base64_encode`, `crypt.base64.encode`, `base64.encode`), `lz4compress`, `lz4decompress` |
| `crypt` | `encrypt`, `decrypt`, `hash`, `generatebytes`, `generatekey` |
| `drawing` | `new` (`Drawing.new`), `fonts` (`Drawing.Fonts`), `clear` (`cleardrawcache`), `getproperty` / `setproperty` (`getrenderproperty` / `setrenderproperty`), `isdrawing` (`isrenderobj`) |
| `rconsole` | `create`, `destroy`, `clear`, `print`, `settitle`, `input` (`rconsole…`, `console…`, `rconsolename`) |
| `input` | `isactive` (`isrbxactive`, `isgameactive`), `mouse1click` … `mousescroll`, `keypress`, `keyrelease`, `keyclick` |
| `executor` | `identify` (`identifyexecutor`, `getexecutorname`), `hwid` (`gethwid`), `setfpscap`, `getfpscap`, `messagebox`; `fingerprint` (the library's own) |
| `clipboard` | `set` (`setclipboard`, `toclipboard`), `setrbx` (`setrbxclipboard`) |
| `teleport` | `queue` (`queue_on_teleport`, `queueonteleport`, `queueteleport`, `syn.queue_on_teleport`) |
| `actor` | `all` (`getactors`), `run` (`run_on_actor`), `isparallel` |

The executor's own globals are out of a script's reach: `readfile` or
`getrawmetatable` written in a script is reported, and is `nil` there, as if
the script began with `local readfile = nil`. The executor's environment is
not touched — other scripts share it — so `env.getgenv().readfile` is still
there for whoever means it.

`debug` is the one exception: it is Lua's own global already, and the
library adds `getconstants`, `getupvalues`, `getprotos` and the rest to it.

## What you get

- **Typed.** `fs.read` gives a `string`, `fs.list` a `string[]`,
  `env.getgenv()` a `{ [string]: unknown }` you can write to.
- **`drawing.new` knows its shapes.** The argument picks the type:
  `drawing.new("Circle").Radius` is a number, `drawing.new("Line").From` is a
  `Vector2`, and asking a line for its radius is an error.
- **Hooks keep the type they replace.** `closure.hook(f, hook)` returns `f`'s
  own type, so the saved original is still called the way `f` was.
- **One value.** What Luau answers as several values is one object:
  `const { name, version } = executor.identify()`. `fs.loadfile` answers like
  `pcall`, `{ success, data, error }`.
- **Signals.** `signal.connections(part.Touched)` gives `Connection[]`, each
  with `Function`, `Thread`, `Fire`, `Disconnect` and the rest.
- **Bodies Luau cannot write.** A Luau table has no key whose value is nil.
  Given a function, `http.request` hands it placeholders for one, and writes
  them out as the request goes:

  ```luau
  http.request(types => ({
      Url: url,
      Method: "POST",
      -- {"meta":{},"name":"x","tags":[],"team":null}
      Body: { name: "x", team: types.null, gone: types.undefined, tags: [], meta: {} },
  }))
  ```

  `types.null` is JSON's `null`; `types.undefined` is left out of an object
  and `null` in an array, as JavaScript's. A `Body` that is a table is sent
  as JSON — `[]` an array and `{}` an object, as `HttpService:JSONEncode`
  writes them under tilua — with `Content-Type: application/json` unless the
  headers name one; a string is sent as it is.

## What the project keeps

`env.getmain()` is a table every script of the project shares, for whatever
they keep between runs — the executor's `getgenv()` is shared by everything
it runs, and this is the part of it that is the project's:

```luau
const main = env.getmain()
main.runs = ((main.runs as number | nil) ?? 0) + 1
```

It is kept in the first of `getgenv()`, `shared` and `_G` there is, under a
name of 24 hex digits: the HMAC of `executor.fingerprint()` under the
project's secret. Another script sees one more random-looking key, and only
the project's own scripts, on this machine, know which it is — as the bridge
names its remotes.

`executor.fingerprint(salt?)` is that machine hash, for a script's own use,
made the way [FingerprintJS](https://github.com/fingerprintjs/fingerprintjs)
makes a browser's: many components, each read the same way on every run, put
together and hashed (an HMAC, in hex; another `salt`, another hash).
`executor.components()` answers them by name, each one the executor could
read:

| Component | What it is |
| --- | --- |
| `hwid` | the executor's `gethwid` |
| `clientid` | Roblox's id for the client install (`RbxAnalyticsService:GetClientId`) |
| `executor` | the executor's name |
| `capabilities` | which of this library's functions the executor has |
| `genv` | how many of the names sUNC and UNC define (`hookfunction`, `getrawmetatable`, `readfile`, ...) are a function in `getgenv()`; nothing else a script put there counts |
| `math` | what the CPU and C library make of awkward floating-point arguments, as FingerprintJS's `math` |
| `quirks` | what the executor's own functions answer for a fixed input — its base64 of edge bytes, its LZ4, its SHA-256 — where executors differ |
| `locale` | the system's locale (`LocalizationService.SystemLocaleId`) |
| `timezone` | the offset from UTC in January and in July: the timezone and its daylight saving, the same all year |
| `platform` | touch, keyboard, mouse, the platform, a ten-foot interface |

What answers differently from run to run is left out, as FingerprintJS
leaves it out, since what is kept under the fingerprint would be lost with
it: a benchmark of the CPU (timing is never the same twice), the window's
size and the client's settings, and versions — Roblox's and the executor's
change every week. `capabilities`, `genv` and `quirks` do change when the
executor adds functions or changes how one answers; what was kept is lost
then, as a browser's fingerprint changes when the browser does.

### The secret

The compiler writes the project's secret into the runtime. It is the
config's `suncSecret` when that is set; otherwise one is made the first time
the project is built and kept in `.tilua/sunc.secret`, beside the
`tilua.config.json` at or above the folder the compiler runs in, so every
build shares what the last one kept. Delete it and what was kept is lost:
the names and the disk cache's key change with it. Outside a project (no
config above) it is new each build.

```json
{ "types": ["sunc"], "suncSecret": "..." }
```

The secret is in the script it is built into, as the bridge's is: what keeps
it from another script is that the other script does not have this one's
source.

## `http.to`: a request builder, cached as a browser caches

```luau
const to = http.to
if (not to) error("this executor cannot send requests")
const api = to("https://api.example.com"):header("Authorization", token)

const users = api:path("/users"):query({ page: 1 }):get()
if (users.ok) print(users:json(), users.fromCache)

const made = api:path("/users"):json(types => ({ name: "x", team: types.null })):post()
```

Every method answers a new builder and leaves the one it was called on as
it was, so `api` above can be kept and built on. `path`, `query` (one name
and value, or a table, put in the order of its names), `header` (nil takes
one away; set again in another case, it is one header), `headers`, `cookie`,
`method`, `body(text, contentType?)`, `json(value)` (or `json(types => ...)`,
with `http.request`'s placeholders), `cache(mode)`, and `build()`, the
request as the executor's `request` takes it. `send()` sends it with its
method, and `get()`, `post()`, `put()`, `patch()`, `delete()`, `head()` and
`options()` with theirs. The answer has `status`, `statusText`, `ok`,
`headers` (by name in lower case), `body`, `url`, `fromCache` and `json()`.

### The cache

A GET is cached the way a browser's own cache does (RFC 9111):

- **How long:** the response's `Cache-Control: max-age`, else `Expires`
  against `Date`, else a tenth of the time since `Last-Modified` (a day at
  most). `Age` and the time the request took count against it.
- **Not kept:** `no-store` (the response's or the request's), `Vary: *`, a
  status a browser would not keep, and an answer neither fresh for any time
  nor able to be revalidated.
- **Revalidated:** once stale, or always with `no-cache`, a response with an
  `ETag` or `Last-Modified` is asked again with `If-None-Match` /
  `If-Modified-Since`; a 304 answers from what was kept and refreshes it.
  `must-revalidate` forbids the request's `max-stale`.
- **The request's own** `Cache-Control` — `no-store`, `no-cache`,
  `max-age`, `max-stale`, `min-fresh`, `only-if-cached` — and
  `Pragma: no-cache` are honoured.
- **`Vary`:** an entry answers only a request with the same values of the
  headers it names, and of `Authorization` always, so one URL asked with two
  tokens is two answers.
- **Writes forget:** a POST, PUT, PATCH or DELETE that succeeds forgets what
  was kept for its URL.

`:cache(mode)` takes fetch's modes: `"default"`, `"no-store"`, `"reload"`
(always asked, and kept), `"no-cache"` (always revalidated),
`"force-cache"` (what is kept, stale or not) and `"only-if-cached"` (never
asked; a 504 when nothing is kept). `http.clearcache()` forgets everything.

What is kept is in memory, beside `env.getmain()` — so every script of the
project shares it, the least recently used of more than 128 going — and on
disk when the executor has `readfile`, `writefile`, `isfile`, `isfolder`,
`makefolder` and `delfile`. On disk each URL is one file in one folder, both
named by HMACs of the secret and the machine, and each sealed with AES-GCM
under a key from the same, bound to its file name: another script sees
random names and cannot read them, and a file copied to another machine
does not open. Sealing is @tilua-types/crypto's, in Luau: about 0.1 s for a
100 KB body, paid on each store and on the first read after a restart.

## `websocket.open`: a socket that keeps its handlers

```luau
const open = websocket.open
if (not open) error("this executor has no WebSocket")
const ws = open("wss://example.com/feed", { reconnect: true, json: true })

ws:onOpen(() => ws:send({ type: "subscribe", channel: "prices" }))
ws:onMessage(message => print(message))
ws:onClose(reconnecting => print("closed", reconnecting))
ws:onError(problem => warn(problem))

ws:send({ type: "hello" })   -- kept until it opens
ws:close()
```

`open` answers at once and opens in the background, so the handlers set
right after it are there before anything happens. They belong to the
socket, not to the connection under it, so they stay through every
reconnect, and `onOpen` runs on each open: the place to subscribe again.
Each `on...` answers a function that takes its handler away.

- **`state`:** `"connecting"`, `"open"`, `"reconnecting"` or `"closed"`.
- **`send`:** sent at once when open; while connecting or reconnecting, kept
  and sent in order on the next open. Once closed it errors.
- **`reconnect`:** `true`, or `{ delay, maxDelay, attempts }`. After a drop it
  waits `delay` (1 s) and opens again; each failure to open in a row doubles
  the wait, up to `maxDelay` (30 s), and `attempts` failures in a row give up.
  Without it, a socket that closes is closed for good.
- **`json: true`:** what is sent is encoded (`send(types => ...)` takes
  `http.request`'s placeholders) and what arrives is decoded, `[]` an array
  and `{}` an object; a message that is not JSON goes to `onError`.
- **`close()`:** closes it, stops reconnecting, and drops what was kept to
  send. `onClose` gets `false`, as it does when it gives up.

## Caveats

No executor implements all of this, and several names mean slightly different
things between them — the types say what the standard says, not what any one
executor does. Nothing here exists in a normal Roblox game: a script using
these runs only under an executor.

<!-- compatibility:start -->
## Compatibility

`@tilua-types/sunc@13.1.1` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua-types/roblox` | `^14.1.1` | 14.1.1 | dependency |
| `@tilua-types/crypto` | `^3.0.0` | 3.1.0 | peer |
<!-- compatibility:end -->
