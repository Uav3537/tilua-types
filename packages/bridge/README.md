# @tilua-types/bridge

`bridge`: client and server talking in a Roblox game, through a module only the
game's own scripts can open. Each file that calls `bridge` gets its handle as it
loads, with a token only the build can make; the handle stays a local of that
file. A script that can only `require` the module has no token and gets nothing.
Each build makes a new secret, so what was read from one update is no use on the
next.

```bash
npm i -D @tilua-types/bridge
```

`@tilua-types/crypto` is a peer dependency: npm 7 and later install it with
this, and a project that installs it itself picks the version the runtime
carries — or another package with the same API, through an alias:
`"@tilua-types/crypto": "npm:my-crypto@^1.0.0"`.

```jsonc
// tilua.config.json — needs "output": "files"
{
  "types": ["roblox"],
  "output": "files",
  "bridgeMaxPacket": 65536,  // the largest client packet, in bytes; a larger one is a breach
  "bridgeRateLimit": 120,    // client packets a player may send a second; the rest are dropped
  "bridgeObfuscate": true    // false only to read the module while debugging; never ship that
}
```

It is a module: each file that uses `bridge` imports it. It is not listed in
`types`; its options still go in the config.

```ts
import { bridge } from "bridge"   // or "@tilua-types/bridge"

// client
bridge.send("Buy", "sword", 2)
bridge.onClient("Toast", (text: string) => { print(text) })

// server
bridge.onServer("Buy", (player: Player, item: string, count: number) => {
    bridge.sendTo(player, "Toast", `bought ${count} ${item}`)
})
```

`bridge` loads `@tilua-types/roblox`, which a Roblox project lists anyway. `0` turns
either limit off.

Every handler of a name runs, on the server and the client alike, and what comes
before the first one waits for it, up to 256 messages from each player (on the
client, from the server), so one player cannot crowd out another's. A name still
without a handler after ten seconds is warned about.

What a side sends in one frame goes out together at the next `Heartbeat`, in the
order it was sent: one tagged packet from a client — or as few as fit under
`bridgeMaxPacket` and 256 messages each — and one remote call to each player from
the server, or a single `FireAllClients` when the frame held only `sendAll`. So
`bridgeRateLimit` counts packets, not messages; a packet carries at most 256
messages, so one packet runs at most 256 handlers, and a client's packet with more
is a breach. `bridgeMaxPacket` counts a packet's header with its tags and its
arguments as the bridge encodes them, and an invoke's the same.

The client keeps itself to half of `bridgeRateLimit`: past that, what a frame
sends waits for the next and goes in its packet, so a client running at 240 fps
under a limit of 120 loses nothing — its messages arrive a frame or two later, in
order. The other half is room for packets the network bunches up on the way. The
server counts the limit as a bucket that refills at that rate; a packet past it
is dropped, and the first drop for a player is warned about.

### A handler's own limits

A handler can take its own limits as a third argument, on top of the config's:

```ts
bridge.onServer("Chat", (player: Player, text: string) => { ... }, {
    rateLimit: 5,    // messages of this name a player may have it run a second
    maxPacket: 512,  // the largest message, in bytes of its arguments as the bridge encodes them
})
```

Past either, the message is dropped for that handler alone — before its
arguments are checked — and another handler of the name still gets it. The
first message over `maxPacket` is warned about. Neither is a breach: the client
does not know a handler's limits, so a fair one can cross them. `onClient` takes
the same options, counted per handler.

### Which files may send a name

A server's handler can take its name from some files alone, named by their path
in the game or by the script itself, as many as it likes:

```ts
const hud = game:GetService("StarterGui"):WaitForChild("Hud")
bridge.onServer("Buy", (player: Player, item: string) => { ... }, {
    allowFrom: ["ReplicatedStorage/Shared/Shop", hud],
})
bridge.onInvoke("Price", (player: Player, item: string) => { ... }, {
    allowFrom: ["StarterPlayer/StarterPlayerScripts/Client/Main.client"],
})
```

Each client message carries the number of the file whose handle sent it, in the
header its MAC covers. A message by that name from any other file is a breach —
the game's own client never sends one — and so is an invoke, which raises.

- The file is the one whose code calls `bridge`: a module's `bridge.send` is the
  module's, whoever calls the function it is in.
- A path is the file's place as its claim names it: from the service down, by
  `/`, as the Rojo project puts it. A script the game runs has its kind after it
  (`Main.client`, `Main.server`); without it, the path names every file there,
  the script and a module of its name alike. A script is matched by its path and
  by whether it is a module.
- Only a file that calls `bridge` can be named: anything else — a path no such
  file has, an empty list — is an error where the handler is registered, as are
  `allowFrom` with `allowPlain` (a plain message says not where it came from) and
  on `onClient`.
- Without a Rojo project a file's place is its path from `outDir`
  (`client/Main.client`), so name it by that path: a script by itself is found
  only where the Rojo project put it.
- Every handler of a name gets every message, so two handlers of one name that
  take it from different files make one of them refuse what the other takes.

The build lists every file that calls `bridge` in the module, so adding or
removing one makes a new module.

### Asking the server

`bridge.invoke` asks the server and waits for its answer, through a RemoteFunction:

```ts
// server: one handler a name; what it returns goes back
bridge.onInvoke("Price", (player: Player, item: string) => {
    return prices[item]
})

// client
const price = bridge.invoke("Price", "sword")
```

The request is tagged, numbered and checked like a packet, on a count of its own,
and counts toward `bridgeRateLimit`; the answer comes back plain, to that client
alone, carrying what arguments carry. What the client sent before the invoke goes
out first, so the handler sees it. `onInvoke` takes a handler's limits as
`onServer` does. The handler runs on the invoke's own thread, so it may yield.

`invoke` returns every value the handler returned, as a RemoteFunction does:
`const [a, b] = bridge.invoke(...)`; one that returns nothing answers nothing. It
raises when there is no answer: no handler within ten seconds (the invoke
waits for one, as a message would, up to 256 a player), over the handler's limits, arguments that are
not what the request was tagged as, or the handler failed. The client is told only that
— the error itself is warned on the server. There is no invoke from the server
to a client: a client that never answers would hold the server's thread for good.

### One send, another way

By default a client's messages are tagged and the server's go plain. A table in
place of the name changes that for one send:

```ts
// client: untagged — no header, no MACs, no checks on the server
bridge.send({ name: "Move", plain: true }, position)
const price = bridge.invoke({ name: "Price", plain: true }, "sword")

// server: only handlers that say so take plain ones
bridge.onServer("Move", (player: Player, position: Vector3) => { ... }, { allowPlain: true })
bridge.onInvoke("Price", (player: Player, item: string) => { ... }, { allowPlain: true })

// server: sealed with AES-GCM under each player's own key
bridge.sendTo(player, { name: "Code", encrypt: true }, code)
bridge.sendAll({ name: "Round", encrypt: true }, round)
// client: the answer to an invoke, sealed the same way
const secret = bridge.invoke({ name: "Secret", encrypt: true })
```

**`plain`** skips what the tags cost on both sides: the client copies the
arguments, as ever, and sends them with their names, as the server's messages go;
the server hands them on unchecked. So anyone who can fire the remote can send
one, as with any remote, and the server delivers it only to a handler registered
with `allowPlain: true`: to any other it is dropped, warned about once a handler.
Its arguments are a remote's, as unchecked as its handler's parameter types are:
check them in the handler. A plain message waits for no handler — one with none
yet is dropped — and an invoke does not wait for one either, so a flood of them
cannot crowd out the tagged ones. `bridgeMaxPacket` counts tagged packets alone;
a handler's `maxPacket` and `rateLimit`, and `bridgeRateLimit`, count plain ones
too. A plain packet whose names do not count its arguments is a breach. Plain
messages go in packets of their own, between the tagged ones in the order they
were sent.

**`encrypt`** seals a server's message — or, asked by `invoke`, its answer —
with AES-GCM under a 16-byte key made from the player's session key: the name
and every value that is bytes (numbers, strings, buffers, booleans and tables of
them) inside, so a spy on the remote sees neither. Instances and Roblox's types
(`Vector3`, `CFrame` and the rest) go beside it as the remote's own arguments,
so they arrive as they always do, by reference and in the clear. The key is on
the client — it has to be, to open them — so this keeps what a game sends out of
reach of a remote spy, not of a script that reaches the key. A sealed message is
encrypted once for each player it goes to: `sendAll` then costs a remote call and
an encryption a player, not one `FireAllClients`. A packet that does not open is
dropped and warned about.

What cannot run does not build: `bridge` read as a value, a `.client` script
calling a server's member or the other way round, and any output but `"files"`.

## How it holds

- **One handle per file.** tilua puts
  `local __tilua_bridge = require(<module>)("<place>", "<token>")` at the top of
  every file that calls `bridge` — after a LocalScript's wait for the game —
  where the token is the HMAC of the file's place in the game under the build's
  secret. A token the build did not make is a breach and gets nothing. A real one
  claims as often as it is offered: the game can clone any script, and it runs
  again wherever it lands, so a second claim cannot be told from a replay.
  The claim's value — the module's path, the place and the token — is compiled
  into luau-obfuscator's VM, the same one the module's glue runs in, so reading
  the script's constants or searching its source does not turn up a token to
  replay: lifting one out means running or unrolling the VM
  (`bridgeObfuscate: false` leaves the claim as written). Only the local it
  binds — `__tilua_bridge` — stays in the file by its own name, for the file's
  own code to reach.
- **Nothing hands it out.** The module's value is that one claim function. The
  handle is a local of the file: not in its exports, not in tilua's runtime
  (`G`, which anything can `require`). `bridge` read as a value — kept,
  exported, passed — does not build; only calls reach the handle.
- **Packets cannot be made without the bridge.** Client to server, each packet's
  header and its arguments are tagged with a MAC under a key the server hands each
  player once — the game's script asks as it loads, so an executor asking is a
  breach — and numbered, so none can be sent twice. The key is on the client, so
  this stops a script firing or rewriting the remote's traffic, not one reaching
  the key itself: a handler checks what it is given, and the types of its
  parameters check nothing at runtime. Server to
  client is plain: nothing but the server fires at a client, and what a client is
  sent, the client can read. Either can change for one send (`plain`,
  `encrypt`; see *One send, another way*).
- **Decoys, and names that last one server.** The server makes remotes the game
  never uses; firing or invoking one is a breach. Each server start picks a new
  salt: the real remotes are named by it under the secret, in a folder named
  after it, shuffled among the decoys, so a name kept from another server finds
  nothing. The client renames the real ones once found, in the decoys' form.
- **Honeypots.** One decoy RemoteEvent and one decoy RemoteFunction are named by
  the salt too. The game's client fires the first beside a packet and invokes the
  second beside an invoke now and then — one in four on average, at random — each
  tagged and numbered past the last, so a spy watching the remotes
  sees them carry traffic like the real ones, at a quarter of the cost of one
  beside every packet. The server lets a number past the last be; anything else
  through them — a blob it did not tag, or a replay of one it did — is a breach.

On the client a breach is reported to the server through the bridge.

## Answering a breach

With no handler, a breach bans the player for good across the experience, their
alt accounts too, through `Players:BanAsync`; a ban that fails is a kick. In Studio
it is a kick that says why, and no ban. A file that loads within five seconds of the breach can still take
it. To answer another way, register a handler on the server, which replaces the
ban entirely:

```ts
bridge.onBreach((player: Player, reason: string) => {
    player:Kick(reason)
})
```

Either way, from the breach on nothing the player sends is delivered or answered:
their packets are still checked, so each further breach reaches the handler, but
no handler of the game runs for them again and every invoke raises. The ban comes
after the grace; the player's traffic stops at once.

A breach should never come from a game playing fairly, so test with the handler
that only logs before relying on the ban: a ban is not undone by fixing the bug.
A logging handler still ends what the bridge carries for that player.

## What it does not stop

An executor that can read a script's upvalues or constants (`getupvalue`,
`getconstant`) or decompile it can lift a live handle out of a game's script,
and one that can find and hook the module's functions (`getgc`, `hookfunction`)
can read the session's keys as the crypto is handed them. That is out of scope
by design: the bridge raises the bar from `require` and firing remotes to
those. Two more things to know:

- An Instance is checked by its class alone. Nothing names an Instance the same
  way on both sides, so one swapped for another of its class passes, and so does
  one taken out of a table or turned to `nil`: a fair one arrives as `nil` when
  the server has no copy of it. A handler checks the Instances it is given —
  whose they are, how far, whether they may be touched — as it would a
  remote's.
- A module's own exported functions are the game's logic: one that calls
  `bridge.send` can be called by whoever requires that module. Keep the sending
  where it should be.
- A token is written into its file by the build, and the secret behind it lives
  in the module, so neither changes per server: what a client proves with what it
  already holds cannot be new each run. A token read from a decompile is good
  until the next build, in any file's place. Publishing without building keeps the
  last one's.

## The module

Each build writes the module beside tilua's runtime — `shared/_bridge.luau` in the
output of a project laid out by `tilua init` — with that build's secret inside,
obfuscated with [luau-obfuscator](https://www.npmjs.com/package/luau-obfuscator). The
secret is kept nowhere else, so there is nothing to set up or check in. `--watch`
keeps one secret while it runs. A Rojo project isn't needed: without one the module
is written as `_bridge.luau` in `outDir`, and each file requires it by its relative
path (`require("../_bridge")`). With one, files reach it from `game`, as before.
A project from before this has a
`src/shared/_bridge.luau` and a `.tilua` folder to delete.

The module runs in one Luau VM: calling `bridge` from an Actor stops with an error
saying so. The first VM to load it marks the module before anything yields, so of
two loading at once — on the server or on a client — the second stops, and never
asks for the key. If an Actor's script loads it first, the error comes in the
game's own script instead: keep Actors from requiring it at all.

### In a developing build

With `"type": "developing"` the module is not obfuscated and has no secret,
tokens, tags, encryption, decoys or bans. Its remotes are `Packet`, `Invoke` and
`Key`. The rest is the live game's own code: what a frame sends goes together, in
order, under the same limits, and arguments are copied and checked by the same
rules. `encrypt` and `plain` are taken and change nothing you can see, except
that a handler without `allowPlain` still drops a plain message.

What would be a breach is dropped where it would be live, and warned about once
for each player and reason; `bridge.onBreach` handlers are not called. The module
does not run outside Studio.

### What arguments arrive as

As a RemoteEvent's do, both ways: they go as the remote's own arguments, so the
engine carries them. Every number arrives bit for bit (NaN, `inf`, `-0`), every
string byte for byte (binary, invalid UTF-8), a `buffer` as it was, every Roblox
type as it was — `Vector3`, `Color3`, `UDim2`, `Font`, `TweenInfo`, `EnumItem`
and the rest — and an Instance by reference: that very Instance whatever its name
and wherever it has moved, or `nil` where the other side has no copy (not
replicated, not streamed in, destroyed). `nil`s between and after the others keep
their places, counted as `select("#", ...)` counts them.

The bridge copies the arguments at the call, by the rules the engine applies —
measured in Studio, so the copy is what the engine would deliver and goes through
unchanged:

- a table with an array part (`#t > 0`) sends that part alone, `1..#t`, holes
  and all: the rest of its keys are dropped;
- any other table has its keys made strings: `10` is `"10"`, `1.5` is `"1"`, an
  Instance key `"<Instance> (Name)"`;
- functions are dropped, as values and as arguments (`nil`), and metatables too;
- a boolean key, a table inside itself or tables nested more than 64 deep is an
  error, raised at the call, whichever way the message goes.

What is sent is what the caller had at the call: a table changed after
`bridge.send` but before the frame's packet goes does not change what arrives.

A `CFrame`'s rotation is the one thing the engine does not carry exactly: it
compresses it, by about 1e-5, snapping one near an axis onto it. The bridge
orthonormalizes a `CFrame` in the copy, as the engine does.

### How a client's message is checked

Beside the arguments goes a small header, numbered in its nonce: each message's
name, the number of the file that sent it, argument count and size, the place and class of each Instance in them, and
the rotation of each `CFrame`. Two tags go with it, each a Wegman-Carter MAC
under the session's key (`crypto.universalMac`: a keyed universal hash plus one
AES block, as Poly1305-AES is made) — one of the header, one of the arguments as
the bridge encodes them. The server checks both, so a packet made without the
bridge, or arguments changed between the bridge and the network — by a script
hooking `FireServer`, say — are caught:

- a header the bridge did not tag, or one numbered before the last, is a breach;
- so is an Instance of another class, or one where the header names none: a fair
  client never sends one;
- arguments that tag otherwise, an argument too many or too few, or a rotation
  moved by more than 1e-3, are dropped and warned about (five warnings a player)
  — not a breach, so a type the engine carries in a way not measured costs a
  packet, never a ban.

A client's message sent `plain` goes with no header and no tags, and none of
this is checked. Nothing a client sends is encrypted: the arguments are a remote's own, in the clear like any
remote's, and the names are constants in the game's own scripts. A tag costs one
AES block and one pass of the universal hash, whatever the data's length; AES-GCM
over the same header cost an AES block and a GHASH block for every 16 bytes.

The tags, the copying and the encoding run for every message, so they live in
the wire: the part of the module the obfuscator does not run in its VM (below). A
message carries at most 255 arguments and 1024 Instances, and a packet 256
messages and 200 arguments beside them (a remote call refuses many more after a
table); a frame with more goes as more packets.

On a desktop, in Luau's VM (`-O2`, as a Roblox client runs it), a client sending
one message a frame — a `Vector3`, a `CFrame`, a number and a small nested table —
costs about 65 µs a frame for both sides together: the client copying, encoding
and tagging it, the server checking it and sending a reply. With native code, as
a Roblox server can run it, about 40 µs.

### The obfuscation

The module is three chunks. The glue — the build's secret, the claims, the
remotes and their names, the key handed to each player, the breaches — runs once
per load or per claim, so luau-obfuscator runs it in its VM, and the secret and
every string in it are left nowhere as written. The crypto and the wire run for
every message, so they take only the passes that cost nothing at runtime —
renaming and minifying, not even the mapping of globals, which takes Luau's fast
calls to its builtins away: their source is public, they hold no secret of the
build, and the session key the wire keeps is one the crypto it hands it to sees
anyway.

<!-- compatibility:start -->
## Compatibility

`@tilua-types/bridge@4.1.1` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua-types/roblox` | `^14.1.1` | 14.1.1 | dependency |
| `@tilua-types/crypto` | `^3.0.0` | 3.1.0 | peer |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
