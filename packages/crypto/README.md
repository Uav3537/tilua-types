# @tilua-types/crypto

`crypto`: SHA-256, HMAC-SHA256, AES-GCM, a keyed universal hash and its MAC, random bytes
and hashes, and hex and base64, for tilua. The runtime is Lua 5.1, so it runs on Lua 5.1 to 5.4,
LuaJIT and Luau — in Roblox on the server and the client — with nothing else
to install. It needs no other type library.

```bash
npm i -D @tilua-types/crypto
```

It is a module: import `crypto` where it is used. It is not listed in `types`.

```ts
import { crypto } from "crypto"    // or "@tilua-types/crypto"

const key = crypto.randomBytes(32)

const sealed = crypto.aesGcm.encrypt(key, "secret", { aad: "header" })
// sealed: { iv, ciphertext, tag }
const text = crypto.aesGcm.decrypt(key, sealed, "header")   // "secret", or nil

print(crypto.sha256("abc").hex)                    // ba7816bf...
print(crypto.hmacSha256(key, "message").base64)
print(crypto.randomString(16))                     // A-Z, a-z, 0-9
print(crypto.randomHash().hex)                     // 64 hex characters
```

Bytes are strings, as Luau keeps them: a key, an IV and a tag are raw bytes.
`crypto.hex` and `crypto.base64` turn them into text and back.

## API

| | |
| --- | --- |
| `sha256(data)` | a `Digest`: `{ bytes, hex, base64 }` |
| `sha512(data)` | a `Digest` of 64 bytes |
| `hmacSha256(key, data)` | a `Digest` |
| `ed25519.verify(publicKey, message, signature)` | whether `signature` (64 bytes) is `publicKey`'s (32 bytes) over `message`: see below |
| `aesGcm.encrypt(key, plaintext, options?)` | a `Sealed`: `{ iv, ciphertext, tag }`. `options.iv` is 12 random bytes when left out; `options.aad` is authenticated, not encrypted |
| `aesGcm.decrypt(key, sealed, aad?)` | the plaintext, or `nil` when the tag does not match |
| `aesGcm.context(key)` | `{ encrypt(plaintext, options?), decrypt(sealed, aad?) }` for that key, its round keys and hash subkey worked out once |
| `universalHash(key, data)` | 16 bytes, from a 16-byte key: see below |
| `universalMac.context(key)` | `{ tag(nonce, data), verify(nonce, data, tag) }` from a 32-byte key: see below |
| `randomBytes(length)` | that many bytes |
| `randomString(length, charset?)` | characters of `charset` (A-Z, a-z, 0-9 by default), each equally likely |
| `randomHash()` | a `Digest` of fresh random bytes |
| `hex.encode` / `hex.decode` | lowercase hex |
| `base64.encode` / `base64.decode` | standard alphabet, with padding |

A key is 16, 24 or 32 bytes: AES-128, -192 or -256. Never encrypt twice with
one key and one IV: leave `iv` out and a new one is drawn each time.

For many messages under one key, `aesGcm.context` saves setting the key up on
every call; with an IV of your own — a counter, never repeated under the key —
it saves drawing random bytes too, which is most of what a short message costs.

`universalHash` is four polynomials over GF(2^26 - 5), evaluated at points the
key picks. Two different strings of `n` bytes or fewer agree under a random key
with a chance of about `(n / 3 / 2^26)^4` — about 10^-18 at 8 KB — and it runs
tens of times faster than SHA-256. It is no MAC by itself: a result seen tells
about the key. Keep each result secret, or use `universalMac`.

`universalMac` is a Wegman-Carter MAC made as Poly1305-AES is: each of the hash's
four values plus a word of AES-128 of a 16-byte nonce, mod p. The key is 32 bytes,
16 for AES and 16 for the hash. A tag is 16 bytes, costs one AES block and one
pass of the hash whatever the data's length, and a forgery passes with a chance
of about `(n / 3 / 2^26)^4` a try. It authenticates and does not encrypt. Never
tag two things with one nonce under one key: a counter is the usual nonce.

`ed25519.verify` checks a signature as RFC 8032 does, after TweetNaCl: a
field element is 16 limbs of 16 bits held in doubles, every step exact. It
refuses a signature whose `S` is not below the group order, and a public key
that is not a point on the curve. It only verifies: the secret key that signs
belongs on a server, where Node's `crypto.sign(null, message, privateKey)` makes
the signature. One verify takes about 65 ms in Luau.

## What to know

- **The random bytes are best effort, not a CSPRNG.** Lua has no secure source
  of randomness. Each block is SHA-256 over the clock, `Random` (or
  `math.random`) and, in Roblox, a fresh GUID, chained from the last.
- **Nothing here has been audited**, and plain Lua does not run in constant
  time. The tag comparison in `decrypt` does look at every byte.
- **Bit operations** come from whatever the Lua has: `bit32` (Luau, 5.2),
  LuaJIT's `bit`, the operators of 5.3 and later, or tables in a Lua 5.1 with
  none — the slowest by far.

Speed on a desktop, in milliseconds:

| | SHA-256 200 B | SHA-256 10 KB | AES-GCM 200 B | AES-GCM 10 KB |
| --- | --- | --- | --- | --- |
| LuaJIT 2.1 | 0.06 | 0.8 | 0.25 | 4 |
| Luau (`-O2`) | 0.13 | 5.1 | 0.29 | 6.7 |
| Lua 5.5 | 0.26 | 9.6 | 0.8 | 22 |
| Lua 5.1, no bit library | 2.3 | 98 | 6 | 167 |

In Luau, `universalMac`'s tag takes 0.006 ms at 200 B and 0.16 ms at 10 KB, with
its context made once.

GHASH works a nibble at a time from tables of H's multiples (Shoup's method), and
where `bit32` takes any number of arguments an AES round xors in one call; the
Luau row is measured with both, the others from before them, when GHASH went a
bit at a time and took most of AES-GCM's time.

Tested against Node's `crypto` on each of those: SHA-256 around every padding
boundary, HMAC with short, block-sized and long keys, AES-GCM for every key
size, 12-byte and other IVs, with and without AAD, and contexts; the universal
hash and its MAC against the same polynomials worked out in BigInt over Node's
AES; SHA-512 around every padding boundary and Ed25519 against Node's signatures,
RFC 8032's vectors, and signatures, messages and keys with a bit changed.

<!-- compatibility:start -->
## Compatibility

`@tilua-types/crypto@3.1.0` works with these tilua packages. *Released with* is the
version it was built and tested against.

| Package | Range | Released with | |
| --- | --- | --- | --- |
| `@tilua/parser` | `^15.0.0` | 15.2.0 | peer |
<!-- compatibility:end -->
