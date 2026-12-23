# @tilua-types/guard

`guard`: a check at the top of every Roblox file a client loads. If an
executor runs one of the game's own files again, as
`getscriptclosure(module)()` does, the check reports the client to the server,
kicks it, and the server bans it.

```bash
npm i -D @tilua-types/guard
```

```jsonc
// tilua.config.json — needs "output": "files"
{
  "types": ["guard"],
  "output": "files",
  "guardRemote": "Remote",  // the RemoteEvent the server puts in ReplicatedStorage
  "guardObfuscate": true     // false only to read the check while debugging; never ship that
}
```

Nothing to call: listing it is enough. To answer a detection another way than
the ban, register a handler on the server:

```ts
// server
guard.onDetect((player: Player, reason: string) => {
    warn(player.Name, reason)
})
```

`guard` loads `@tilua-types/roblox`, and goes beside `bridge`, which a file
imports. `guard` stays in `types`: its check heads every file a client loads,
whether that file names `guard` or not.
It needs a compiler that lets a library build on another's layout and put code
at the top of the runtime. An older one stops the build and says so.

## What it checks

The game loads a file on a thread of its own, at the game's permissions. So a
file the game loaded has no caller, and cannot see into CoreGui. A file an
executor runs again is called by the executor's script, on that script's thread
and at its permissions, and either one gives it away:

- **a caller**: `debug.info(2, "f")` from the file's own chunk is something;
- **an executor's permissions**: `CoreGui:GetChildren()` works.

The check heads each module, each client script, and tilua's runtime
(`_tilua.luau`), before anything else in them, the client's wait for the game
included. A `.server`, `.legacy` or `.plugin` script never runs on a client
and has none. On the server a module's check does nothing.

When it finds either, it fires the guard's remote, waits for the event to
arrive (the player's ping, and at least a second), kicks the player, and never
returns. The file's own code does not run.

## The remote

The server makes a plain `RemoteEvent` in ReplicatedStorage, named by
`guardRemote` (`Remote` unless set), as tilua's runtime loads on the server, so
it is there before any client could fire it. The game never fires it, so every
event on it counts as a detection, whatever it carries. That includes a script
that fires every remote it can find.

If ReplicatedStorage already has something by that name, the server warns and
makes no remote of its own. The check then still kicks, but nothing reaches the
server. Pick a name that nothing else uses.

## Answering a detection

With no handler, a detection bans the player for good across the experience,
their alt accounts too, through `Players:BanAsync`; a ban that fails is a kick.
A file that loads within five seconds of the detection can still take it. A
handler replaces the ban entirely. Either way it is called **once a player**.

In Studio the client only warns, and the server kicks with the reason instead
of banning. Studio is where a false alarm shows: the command bar and plugins
run at more than the game's permissions, so a module required from one warns.
**Play-test in Studio before you ship.** If a fair play-test prints a `[guard]`
warning, the check is wrong for your game: report it, and do not ship with the
ban. A ban is not undone by fixing the bug.

`reason` is one of:

- `a script ran one of the game's files itself, as an executor does`
- `one of the game's files ran with an executor's permissions`
- `fired the guard's remote` (anything else on the remote)

## What it does not stop

This catches the first, plain look at a game: an executor's script calling a
module's closure, or poking through CoreGui. It is not meant to stand up to
someone who reads the check. An executor can call the closure on a new thread
(`task.spawn`), drop its permissions to the game's (`setthreadidentity(2)`),
hook `debug.info` or `FireServer`, or read the check and skip it. Against a
determined attacker, the bar is set by what the server checks, as with
`bridge`.

The module runs in one Luau VM: an Actor that loads the runtime finds the
remote already made, and `guard.onDetect` called from one stops with an error
saying so.

## In a developing build

With `"type": "developing"` there is no guard: no check, no `_guard.luau`, and
`guard.onDetect` does nothing. `@tilua-types/roblox` keeps such a build from
running outside Studio. To see whether a fair play-test sets the guard off,
play-test a `"production"` build.

## The module

Each build writes `_guard.luau` beside tilua's runtime (`shared/_guard.luau` in
a project laid out by `tilua init`). The server's side lives there: the remote,
the handlers, the ban. A client requiring it gets nothing it can use.

## The obfuscation

The check and the module are obfuscated once a build, with
[luau-obfuscator](https://www.npmjs.com/package/luau-obfuscator), and the one
result goes in every file — so `CoreGui`, the remote's name and the check's shape
are not there to read, or to find and strip out. The passes are the ones that
cost nothing at runtime: strings and numbers encrypted and spread into
expressions, constants tabled, names renamed, minified to one line. Never the
VM or a wrapping function — either adds a stack frame, and the check reads its
own caller to tell a fair file from one an executor called, so a fair file would
look called and every player would be kicked. Not `GlobalMapping` either: it
taxes every `game` and `task` call, which a file runs on load, for no secret.

This raises the cost of reading the check and grepping it out; it does not stand
up to someone who hooks `debug.info` or `FireServer`, as above. `guardObfuscate:
false` leaves both readable — to debug, never to ship. A `.tilua` sent by
`tilua-sync run`, and a `"developing"` build, have no check at all.

<!-- compatibility:start -->
## Compatibility

`@tilua-types/guard@2.1.1` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua-types/roblox` | `^14.1.1` | 14.1.1 | dependency |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
