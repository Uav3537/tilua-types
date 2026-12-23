// @ts-check
/**
 * The game's own bridge module. It is assembled from three chunks:
 *
 *  - the crypto runtime (@tilua-types/crypto: AES, SHA256, the universal
 *    hash and its MAC, the RNG), standard algorithms with nothing of the build in
 *    them, built native and deep-frozen;
 *  - the wire (runtime/wire.luau), what every message goes through — copying,
 *    encoding and tagging arguments, the handlers — with the limits but no
 *    secret, a `function(crypto, breach)` that makes the side's protocol; and
 *  - the glue (runtime/bridge.luau), with the secret, the claims, the remotes
 *    and the breaches, a `function(crypto, makeWire)` that is handed the other
 *    two and whose return — `claim` — is the module's value.
 *
 * Obfuscation wraps each apart: the glue goes through every pass luau-obfuscator
 * has, the VM included, so the secret is hidden; it runs once per load or per
 * claim, so the VM costs nothing that matters. The crypto and the wire take only
 * the passes that cost nothing at runtime, because they run for every packet,
 * and VM-compiling them made sealing every packet ~50x slower (240fps -> ~20fps)
 * for no secret gained: the source is public, and what the wire holds — each
 * session's key — the crypto it hands it to sees anyway. The build writes the
 * assembled result; the tests make it the same way.
 *
 * A "developing" build is the same wire between a crypto that does nothing and a
 * glue with no secret (runtime/bridge.dev.luau).
 */
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { obfuscate } from "luau-obfuscator"

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

/** @tilua-types/crypto's runtime: from the copy the project installed (a peer
 *  dependency, so the project picks its version, or an `npm:` alias of its own
 *  with the same API), or the checkout beside this one. */
function cryptoRuntime() {
    let folder
    try {
        folder = dirname(require.resolve("@tilua-types/crypto/package.json"))
    } catch {
        folder = join(here, "..", "crypto")
    }
    const file = join(folder, "runtime", "crypto.luau")
    if (!existsSync(file)) throw new Error("@tilua-types/bridge needs its peer dependency @tilua-types/crypto: npm i -D @tilua-types/crypto")
    return readFileSync(file, "utf8")
}

const CRYPTO = "BridgeCrypto"

/** The crypto runtime as a chunk whose value is its table: built native, handed
 *  to the glue. It holds nothing of the build, so it is the same every time. */
function cryptoChunk() {
    return `${cryptoRuntime().replace(/__NAME__/g, CRYPTO)}\nreturn ${CRYPTO}\n`
}

/**
 * The glue as a chunk whose value is `function(crypto, makeWire) ... end`:
 * runtime/bridge.luau with the build's values filled in. Function replacers
 * throughout, as the source holds `$` characters a replacement string would read
 * as patterns.
 * @param {{ secret: string, decoys?: number }} options
 */
function glueChunk({ secret, decoys = 4 }) {
    if (!/^[0-9a-f]{32,}$/.test(secret)) throw new Error("A bridge secret is at least 32 hex characters")
    return readFileSync(join(here, "runtime", "bridge.luau"), "utf8")
        .replace("__SECRET__", () => JSON.stringify(secret))
        .replace("__DECOYS__", () => String(decoys))
}

/** A string as a Luau literal: every byte that is not plain ASCII escaped, in
 *  three digits so a digit after it is not read as its own.
 *  @param {string} text */
const luauLiteral = text => `"${[...Buffer.from(text, "utf8")].map(byte =>
    byte >= 32 && byte < 127 && byte !== 34 && byte !== 92 ? String.fromCharCode(byte) : `\\${String(byte).padStart(3, "0")}`).join("")}"`

/**
 * The wire as a chunk whose value is `function(crypto, breach) ... end`:
 * runtime/wire.luau with the limits and the places of the files that call
 * `bridge` filled in.
 * @param {{ maxPacket?: number, rateLimit?: number, places?: readonly string[] }} options
 */
function wireChunk({ maxPacket = 65536, rateLimit = 120, places = [] }) {
    return readFileSync(join(here, "runtime", "wire.luau"), "utf8")
        .replace("__MAX_PACKET__", () => String(maxPacket))
        .replace("__RATE_LIMIT__", () => String(rateLimit))
        .replace("__PLACES__", () => `{ ${places.map(luauLiteral).join(", ")} }`)
}

/** The module: the crypto, deep-frozen, and the wire, handed to the glue, whose
 *  return — the `claim` function — is the module's value. The freeze is two
 *  levels, enough for the runtime's one layer of sub-tables (base64, aesGcm).
 *  @param {string} crypto the crypto chunk @param {string} wire the wire chunk
 *  @param {string} glue the glue chunk */
function assemble(crypto, wire, glue) {
    return `local function __bridgeFreeze(t)
	for _, v in t do
		if type(v) == "table" then table.freeze(v) end
	end
	return table.freeze(t)
end
return (function(...)
${glue}
end)()(__bridgeFreeze((function(...)
${crypto}
end)()), (function(...)
${wire}
end)())
`
}

/**
 * The module's Luau before obfuscation.
 * @param {{ secret: string, decoys?: number, maxPacket?: number, rateLimit?: number, places?: readonly string[] }} options
 */
export function bridgeSource(options) {
    return assemble(cryptoChunk(), wireChunk(options), glueChunk(options))
}

/** The crypto of a "developing" build: the shapes the wire reads and writes, with
 *  nothing computed. Tags are blank and always right, and what is "encrypted" is
 *  its own text, so the wire frames, batches and checks messages as it does live. */
const NO_CRYPTO = `local BLANK = string.rep("\\0", 16)
return {
	randomBytes = function(n)
		return string.rep("\\0", n)
	end,
	hmacSha256 = function()
		return { hex = string.rep("0", 64), bytes = string.rep("\\0", 32) }
	end,
	universalMac = {
		context = function()
			return {
				tag = function()
					return BLANK
				end,
				verify = function()
					return true
				end,
			}
		end,
	},
	aesGcm = {
		context = function()
			return {
				encrypt = function(text, options)
					return { iv = options.iv, tag = BLANK, ciphertext = text }
				end,
				decrypt = function(sealed)
					return sealed.ciphertext
				end,
			}
		end,
	},
}
`

/**
 * The module of a "developing" build: messages batched and checked as in a live
 * game, with no key, tag, encryption, decoy or ban.
 * @param {{ maxPacket?: number, rateLimit?: number, places?: readonly string[] }} options
 */
export function bridgeDevelopingSource(options) {
    return assemble(NO_CRYPTO, wireChunk(options), readFileSync(join(here, "runtime", "bridge.dev.luau"), "utf8"))
}

/**
 * The glue's passes: every one luau-obfuscator has, the VM included.
 * @type {import("luau-obfuscator").ObfuscatePartialConfig}
 */
export const OBFUSCATION_CONFIG = {
    InsertJunk: { active: true },
    ControlFlowFlattening: { active: true },
    OpaquePredicates: { active: true },
    ExpressionMBA: { active: true },
    RenameVariables: { active: true },
    Vmify: { active: true },
    ConstantArray: { active: true },
    GlobalMapping: { active: true },
    StringsToExpressions: { active: true },
    NumbersToExpressions: { active: true },
    EncryptStrings: { active: true },
    EncryptNumbers: { active: true },
    WrapInFunction: { active: true },
    Minify: { active: true },
}

/**
 * The crypto's and the wire's passes: public code with no secret of the build, on
 * the hot path of every packet — so only the passes that cost nothing at runtime
 * (names and layout), never the VM or the control-flow/encryption passes that tax
 * its loops. Not GlobalMapping either: it turns each global (`buffer.writeu8`,
 * `typeof`) into a walk through nested tables, which costs Luau's fast calls to
 * its builtins on every use — about a quarter of a message's cost.
 * @type {import("luau-obfuscator").ObfuscatePartialConfig}
 */
const CRYPTO_CONFIG = Object.fromEntries(
    Object.keys(OBFUSCATION_CONFIG).map(pass => [pass, { active: pass === "RenameVariables" || pass === "Minify" }]),
)

/**
 * The module, obfuscated: the glue through every pass (the VM included), the
 * crypto and the wire through the cheap passes only, then assembled.
 * @param {{ secret: string, decoys?: number, maxPacket?: number, rateLimit?: number, places?: readonly string[] }} options
 */
export async function obfuscateBridge(options) {
    return assemble(
        obfuscate(cryptoChunk(), CRYPTO_CONFIG),
        obfuscate(wireChunk(options), CRYPTO_CONFIG),
        obfuscate(glueChunk(options), OBFUSCATION_CONFIG),
    )
}

/**
 * What a claim goes through. The place and token it carries must not be a
 * constant to read off and replay, so the value is compiled into the VM
 * (`Vmify`) — encrypting the strings alone (EncryptStrings) left them a decode
 * away. But the VM emits its own constant table in the clear, so the place, the
 * token and the module's path would sit there as plain strings; `EncryptStrings`
 * and `EncryptNumbers` over the VM hide them. The rest of the glue's passes —
 * junk, control-flow flattening, MBA — are left off: on a one-line claim they
 * add nothing a lifter cannot step through, and they take one claim from ~50 KB
 * to ~360 KB, a cost paid in every file that calls bridge. `RenameVariables`
 * and `Minify` keep it small.
 * @type {import("luau-obfuscator").ObfuscatePartialConfig}
 */
const CLAIM_PASSES = new Set(["Vmify", "EncryptStrings", "EncryptNumbers", "RenameVariables", "Minify"])
const CLAIM_CONFIG = Object.fromEntries(
    Object.keys(OBFUSCATION_CONFIG).map(pass => [pass, { active: CLAIM_PASSES.has(pass) }]),
)

/**
 * A file's claim, the value it binds VM-obfuscated:
 *
 *     local <handle> = (function(...) <vm returning require(module)(place, token)> end)()
 *
 * The handle stays a real local of the file, by its own name, so the file's
 * own code reaches it; only how it is produced — the module's path, the place
 * and the token — is hidden inside the VM. The RHS is wrapped in a chunk that
 * returns it, as the module's own chunks are (see `assemble`).
 * @param {string} handle the claim's local name
 * @param {string} rhs the claim's value as written: `require(<module>)(<place>, <token>)`
 */
export function obfuscateClaim(handle, rhs) {
    return `local ${handle} = (function(...)\n${obfuscate(`return ${rhs}`, CLAIM_CONFIG)}\nend)()`
}
