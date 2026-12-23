local __NAME__ = {}

-- `crypto`, as index.d.tilua declares it: SHA-256, HMAC-SHA256, AES-GCM, random
-- bytes, and hex and base64. Written in Lua 5.1, so it runs on 5.1 to 5.4,
-- LuaJIT and Luau alike. Bytes are strings at the edges and tables of numbers
-- inside; a 32-bit word is a number from 0 to 2^32 - 1.

local floor = math.floor
local char, byte = string.char, string.byte
local concat = table.concat
local unpack = table.unpack or unpack
local WORD = 4294967296

local band, bor, bxor, rshift

if type(bit32) == "table" then
	-- Luau and Lua 5.2
	band, bor, bxor, rshift = bit32.band, bit32.bor, bit32.bxor, bit32.rshift
elseif type(bit) == "table" and bit.bxor then
	-- LuaJIT, whose answers are signed
	local b, o, x, r = bit.band, bit.bor, bit.bxor, bit.rshift
	band = function(p, q) return b(p, q) % WORD end
	bor = function(p, q) return o(p, q) % WORD end
	bxor = function(p, q) return x(p, q) % WORD end
	rshift = function(p, n) return r(p, n) % WORD end
else
	-- Lua 5.3 and later have operators, which 5.1 cannot even read: compiled from text
	local compile = loadstring or load
	local ok, operators = pcall(compile, "return function(p, q) return p & q end, function(p, q) return p | q end, "
		.. "function(p, q) return p ~ q end, function(p, n) return p >> n end")
	if ok and operators then
		band, bor, bxor, rshift = operators()
	else
		-- Lua 5.1 with no bit library: a byte at a time, from tables
		local AND, OR, XOR = {}, {}, {}
		for p = 0, 255 do
			for q = 0, 255 do
				local a, o, x, place, pp, qq = 0, 0, 0, 1, p, q
				for _ = 1, 8 do
					local pb, qb = pp % 2, qq % 2
					if pb == 1 and qb == 1 then a = a + place end
					if pb == 1 or qb == 1 then o = o + place end
					if pb ~= qb then x = x + place end
					pp, qq, place = (pp - pb) / 2, (qq - qb) / 2, place * 2
				end
				local key = p * 256 + q + 1
				AND[key], OR[key], XOR[key] = a, o, x
			end
		end
		local function bytewise(table)
			return function(p, q)
				p, q = p % WORD, q % WORD
				local result, place = 0, 1
				for _ = 1, 4 do
					local pb, qb = p % 256, q % 256
					result = result + table[pb * 256 + qb + 1] * place
					p, q, place = (p - pb) / 256, (q - qb) / 256, place * 256
				end
				return result
			end
		end
		band, bor, bxor = bytewise(AND), bytewise(OR), bytewise(XOR)
		rshift = function(p, n) return floor((p % WORD) / 2 ^ n) end
	end
end

local function bnot(x)
	return WORD - 1 - x % WORD
end

local rrotate = type(bit32) == "table" and bit32.rrotate or function(x, n)
	x = x % WORD
	local low = x % 2 ^ n
	return (x - low) / 2 ^ n + low * 2 ^ (32 - n)
end

-- A string's bytes, a few thousand at a time: `string.byte` returns them all at once
local function toBytes(text)
	local out = {}
	for at = 1, #text, 4096 do
		local chunk = { byte(text, at, at + 4095) }
		for i = 1, #chunk do
			out[at + i - 1] = chunk[i]
		end
	end
	return out
end

local function fromBytes(bytes, from, to)
	local parts = {}
	for at = from, to, 4096 do
		parts[#parts + 1] = char(unpack(bytes, at, math.min(at + 4095, to)))
	end
	return concat(parts)
end

-- A big-endian word from four bytes; past `length`, a byte reads as zero
local function readWord(bytes, at, length)
	if length and at + 3 > length then
		local value = 0
		for i = at, at + 3 do
			value = value * 256 + (i <= length and bytes[i] or 0)
		end
		return value
	end
	return ((bytes[at] * 256 + bytes[at + 1]) * 256 + bytes[at + 2]) * 256 + bytes[at + 3]
end

local function writeWord(bytes, at, value)
	bytes[at] = floor(value / 16777216) % 256
	bytes[at + 1] = floor(value / 65536) % 256
	bytes[at + 2] = floor(value / 256) % 256
	bytes[at + 3] = value % 256
end

local function hexEncode(bytes)
	return (string.gsub(bytes, ".", function(c)
		return string.format("%02x", byte(c))
	end))
end

local function hexDecode(text)
	if #text % 2 ~= 0 or string.find(text, "[^%x]") then
		error("crypto.hex.decode: not hex", 2)
	end
	return (string.gsub(text, "%x%x", function(pair)
		return char(tonumber(pair, 16))
	end))
end

local ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local DECODE = {}
for i = 1, 64 do
	DECODE[byte(ALPHABET, i)] = i - 1
end

local function letter(index)
	return string.sub(ALPHABET, index + 1, index + 1)
end

local function base64Encode(bytes)
	local out = {}
	for i = 1, #bytes, 3 do
		local a, b, c = byte(bytes, i, i + 2)
		local n = a * 65536 + (b or 0) * 256 + (c or 0)
		out[#out + 1] = letter(floor(n / 262144)) .. letter(floor(n / 4096) % 64)
			.. (b and letter(floor(n / 64) % 64) or "=") .. (c and letter(n % 64) or "=")
	end
	return concat(out)
end

local function base64Decode(text)
	local clean = string.gsub(text, "%s", "")
	if #clean % 4 ~= 0 then
		error("crypto.base64.decode: not base64", 2)
	end
	local out = {}
	for i = 1, #clean, 4 do
		local n, padding = 0, 0
		for k = 0, 3 do
			local value = DECODE[byte(clean, i + k)]
			-- "=" only at the end, and at most two
			if byte(clean, i + k) == 61 and i + 3 == #clean and k >= 2 then
				padding = padding + 1
				value = 0
			elseif value == nil or padding > 0 then
				error("crypto.base64.decode: not base64", 2)
			end
			n = n * 64 + value
		end
		local chunk = char(floor(n / 65536), floor(n / 256) % 256, n % 256)
		out[#out + 1] = string.sub(chunk, 1, 3 - padding)
	end
	return concat(out)
end

__NAME__.hex = { encode = hexEncode, decode = hexDecode }
__NAME__.base64 = { encode = base64Encode, decode = base64Decode }

local K = {
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
}

local function sha256(data)
	local length = #data
	local message = toBytes(data)
	local size = math.ceil((length + 9) / 64) * 64
	message[length + 1] = 0x80
	for i = length + 2, size - 8 do
		message[i] = 0
	end
	local bits = length * 8
	writeWord(message, size - 7, floor(bits / WORD))
	writeWord(message, size - 3, bits % WORD)

	local h0, h1, h2, h3 = 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a
	local h4, h5, h6, h7 = 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
	local w = {}
	for block = 0, size - 1, 64 do
		for i = 1, 16 do
			w[i] = readWord(message, block + i * 4 - 3)
		end
		for i = 17, 64 do
			local a, b = w[i - 15], w[i - 2]
			local s0 = bxor(bxor(rrotate(a, 7), rrotate(a, 18)), rshift(a, 3))
			local s1 = bxor(bxor(rrotate(b, 17), rrotate(b, 19)), rshift(b, 10))
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) % WORD
		end
		local a, b, c, d, e, f, g, h = h0, h1, h2, h3, h4, h5, h6, h7
		for i = 1, 64 do
			local S1 = bxor(bxor(rrotate(e, 6), rrotate(e, 11)), rrotate(e, 25))
			local ch = bxor(band(e, f), band(bnot(e), g))
			local t1 = (h + S1 + ch + K[i] + w[i]) % WORD
			local S0 = bxor(bxor(rrotate(a, 2), rrotate(a, 13)), rrotate(a, 22))
			local maj = bxor(bxor(band(a, b), band(a, c)), band(b, c))
			local t2 = (S0 + maj) % WORD
			h, g, f, e = g, f, e, (d + t1) % WORD
			d, c, b, a = c, b, a, (t1 + t2) % WORD
		end
		h0, h1, h2, h3 = (h0 + a) % WORD, (h1 + b) % WORD, (h2 + c) % WORD, (h3 + d) % WORD
		h4, h5, h6, h7 = (h4 + e) % WORD, (h5 + f) % WORD, (h6 + g) % WORD, (h7 + h) % WORD
	end

	local out = {}
	local hs = { h0, h1, h2, h3, h4, h5, h6, h7 }
	for i = 1, 8 do
		writeWord(out, i * 4 - 3, hs[i])
	end
	return fromBytes(out, 1, 32)
end

local function digest(bytes)
	return { bytes = bytes, hex = hexEncode(bytes), base64 = base64Encode(bytes) }
end

local function xorPad(key, value)
	return (string.gsub(key, ".", function(c)
		return char(bxor(byte(c), value))
	end))
end

-- RFC 2104, with SHA-256's 64-byte block
local function hmacSha256(key, data)
	if #key > 64 then
		key = sha256(key)
	end
	key = key .. string.rep("\0", 64 - #key)
	return sha256(xorPad(key, 0x5c) .. sha256(xorPad(key, 0x36) .. data))
end

function __NAME__.sha256(data)
	return digest(sha256(data))
end

function __NAME__.hmacSha256(key, data)
	return digest(hmacSha256(key, data))
end

-- AES's forward cipher alone, which is all GCM uses

local SBOX, T0, T1, T2, T3 = {}, {}, {}, {}, {}

local function xtime(x)
	return bxor((x * 2) % 256, x >= 128 and 0x1B or 0)
end

local function rotl8(x, n)
	return (x * 2 ^ n) % 256 + floor(x / 2 ^ (8 - n))
end

-- A word turned a byte to the right
local function rotateByte(x)
	return floor(x / 256) + (x % 256) * 16777216
end

do
	-- The S-box: each byte's inverse in GF(2^8), walked through by powers of 3,
	-- then the affine transform
	local p, q = 1, 1
	repeat
		p = bxor(p, xtime(p))
		q = bxor(q, (q * 2) % 256)
		q = bxor(q, (q * 4) % 256)
		q = bxor(q, (q * 16) % 256)
		if q >= 128 then
			q = bxor(q, 0x09)
		end
		SBOX[p + 1] = bxor(bxor(bxor(bxor(bxor(q, rotl8(q, 1)), rotl8(q, 2)), rotl8(q, 3)), rotl8(q, 4)), 0x63)
	until p == 1
	SBOX[1] = 0x63

	for x = 0, 255 do
		local s = SBOX[x + 1]
		local word = xtime(s) * 16777216 + s * 65536 + s * 256 + bxor(xtime(s), s)
		T0[x + 1] = word
		T1[x + 1] = rotateByte(word)
		T2[x + 1] = rotateByte(T1[x + 1])
		T3[x + 1] = rotateByte(T2[x + 1])
	end
end

local function subWord(x)
	return SBOX[floor(x / 16777216) + 1] * 16777216 + SBOX[floor(x / 65536) % 256 + 1] * 65536
		+ SBOX[floor(x / 256) % 256 + 1] * 256 + SBOX[x % 256 + 1]
end

-- The round keys, as words, and how many rounds they make
local function expandKey(key)
	if #key ~= 16 and #key ~= 24 and #key ~= 32 then
		error("crypto.aesGcm: a key is 16, 24 or 32 bytes, not " .. #key, 3)
	end
	local nk = #key / 4
	local rounds = nk + 6
	local bytes = toBytes(key)
	local w = {}
	for i = 0, nk - 1 do
		w[i + 1] = readWord(bytes, i * 4 + 1)
	end
	local rcon = 1
	for i = nk, 4 * (rounds + 1) - 1 do
		local temp = w[i]
		if i % nk == 0 then
			-- RotWord, a byte to the left, then SubWord
			temp = bxor(subWord((temp * 256) % WORD + floor(temp / 16777216)), rcon * 16777216)
			rcon = xtime(rcon)
		elseif nk > 6 and i % nk == 4 then
			temp = subWord(temp)
		end
		w[i + 1] = bxor(w[i - nk + 1], temp)
	end
	return w, rounds
end

-- Five words xored: one call where bit32 takes any number, four elsewhere
local bxor5 = type(bit32) == "table" and bit32.bxor or function(a, b, c, d, e)
	return bxor(bxor(bxor(bxor(a, b), c), d), e)
end

-- The last round's word: SubBytes and ShiftRows, no MixColumns
local function lastRound(a, b, c, d, key)
	return bxor(SBOX[floor(a / 16777216) + 1] * 16777216 + SBOX[floor(b / 65536) % 256 + 1] * 65536
		+ SBOX[floor(c / 256) % 256 + 1] * 256 + SBOX[d % 256 + 1], key)
end

local function encryptBlock(w, rounds, s0, s1, s2, s3)
	s0, s1, s2, s3 = bxor(s0, w[1]), bxor(s1, w[2]), bxor(s2, w[3]), bxor(s3, w[4])
	for round = 1, rounds - 1 do
		local k = round * 4
		local t0 = bxor5(T0[floor(s0 / 16777216) + 1], T1[floor(s1 / 65536) % 256 + 1],
			T2[floor(s2 / 256) % 256 + 1], T3[s3 % 256 + 1], w[k + 1])
		local t1 = bxor5(T0[floor(s1 / 16777216) + 1], T1[floor(s2 / 65536) % 256 + 1],
			T2[floor(s3 / 256) % 256 + 1], T3[s0 % 256 + 1], w[k + 2])
		local t2 = bxor5(T0[floor(s2 / 16777216) + 1], T1[floor(s3 / 65536) % 256 + 1],
			T2[floor(s0 / 256) % 256 + 1], T3[s1 % 256 + 1], w[k + 3])
		local t3 = bxor5(T0[floor(s3 / 16777216) + 1], T1[floor(s0 / 65536) % 256 + 1],
			T2[floor(s1 / 256) % 256 + 1], T3[s2 % 256 + 1], w[k + 4])
		s0, s1, s2, s3 = t0, t1, t2, t3
	end
	local k = rounds * 4
	return lastRound(s0, s1, s2, s3, w[k + 1]), lastRound(s1, s2, s3, s0, w[k + 2]),
		lastRound(s2, s3, s0, s1, w[k + 3]), lastRound(s3, s0, s1, s2, w[k + 4])
end

local HIGH = 2147483648

-- What a 4-bit shift right drops off the end, reduced back in at the top
local LAST4 = { 0x0000, 0x1c20, 0x3840, 0x2460, 0x7080, 0x6ca0, 0x48c0, 0x54e0,
	0xe100, 0xfd20, 0xd940, 0xc560, 0x9180, 0x8da0, 0xa9c0, 0xb5e0 }
for i = 1, 16 do
	LAST4[i] = LAST4[i] * 65536
end

-- H's 16 multiples a nibble picks, as four tables of words: Shoup's 4-bit
-- method, which multiplies a nibble at a time where a bit at a time takes eight
-- times the steps. Worked out once for each H.
local function hashTables(h0, h1, h2, h3)
	local m0, m1, m2, m3 = {}, {}, {}, {}
	for i = 1, 16 do
		m0[i], m1[i], m2[i], m3[i] = 0, 0, 0, 0
	end
	-- 8 is H itself, the bits read from the left; 4, 2 and 1 are H times x, x^2, x^3
	local v0, v1, v2, v3 = h0, h1, h2, h3
	local i = 8
	while i >= 1 do
		m0[i + 1], m1[i + 1], m2[i + 1], m3[i + 1] = v0, v1, v2, v3
		local carry = v3 % 2
		v3 = (v3 - carry) / 2 + (v2 % 2) * HIGH
		v2 = (v2 - v2 % 2) / 2 + (v1 % 2) * HIGH
		v1 = (v1 - v1 % 2) / 2 + (v0 % 2) * HIGH
		v0 = (v0 - v0 % 2) / 2
		if carry == 1 then
			v0 = bxor(v0, 0xE1000000)
		end
		i = floor(i / 2)
	end
	-- The rest are sums of those
	local size = 2
	while size <= 8 do
		for j = 1, size - 1 do
			m0[size + j + 1] = bxor(m0[size + 1], m0[j + 1])
			m1[size + j + 1] = bxor(m1[size + 1], m1[j + 1])
			m2[size + j + 1] = bxor(m2[size + 1], m2[j + 1])
			m3[size + j + 1] = bxor(m3[size + 1], m3[j + 1])
		end
		size = size * 2
	end
	return { m0, m1, m2, m3 }
end

-- X * H in GF(2^128), a nibble at a time from the last byte back
local function multiply(x0, x1, x2, x3, h)
	local m0, m1, m2, m3 = h[1], h[2], h[3], h[4]
	local z0, z1, z2, z3 = 0, 0, 0, 0
	for w = 4, 1, -1 do
		local word = w == 4 and x3 or w == 3 and x2 or w == 2 and x1 or x0
		for _ = 1, 4 do
			local b = word % 256
			word = (word - b) / 256
			local lo = b % 16
			local hi = (b - lo) / 16
			-- Z shifted four bits right, reduced, then H times the nibble added
			local rem = z3 % 16
			z3 = (z3 - rem) / 16 + (z2 % 16) * 268435456
			z2 = (z2 - z2 % 16) / 16 + (z1 % 16) * 268435456
			z1 = (z1 - z1 % 16) / 16 + (z0 % 16) * 268435456
			z0 = bxor((z0 - z0 % 16) / 16, LAST4[rem + 1])
			z0, z1, z2, z3 = bxor(z0, m0[lo + 1]), bxor(z1, m1[lo + 1]), bxor(z2, m2[lo + 1]), bxor(z3, m3[lo + 1])
			rem = z3 % 16
			z3 = (z3 - rem) / 16 + (z2 % 16) * 268435456
			z2 = (z2 - z2 % 16) / 16 + (z1 % 16) * 268435456
			z1 = (z1 - z1 % 16) / 16 + (z0 % 16) * 268435456
			z0 = bxor((z0 - z0 % 16) / 16, LAST4[rem + 1])
			z0, z1, z2, z3 = bxor(z0, m0[hi + 1]), bxor(z1, m1[hi + 1]), bxor(z2, m2[hi + 1]), bxor(z3, m3[hi + 1])
		end
	end
	return z0, z1, z2, z3
end

local function ghash(state, h, bytes, length)
	local y0, y1, y2, y3 = state[1], state[2], state[3], state[4]
	for at = 1, length, 16 do
		y0, y1, y2, y3 = multiply(
			bxor(y0, readWord(bytes, at, length)), bxor(y1, readWord(bytes, at + 4, length)),
			bxor(y2, readWord(bytes, at + 8, length)), bxor(y3, readWord(bytes, at + 12, length)),
			h
		)
	end
	state[1], state[2], state[3], state[4] = y0, y1, y2, y3
end

local function ghashLengths(state, h, aadBytes, dataBytes)
	local a, c = aadBytes * 8, dataBytes * 8
	state[1], state[2], state[3], state[4] = multiply(
		bxor(state[1], floor(a / WORD)), bxor(state[2], a % WORD),
		bxor(state[3], floor(c / WORD)), bxor(state[4], c % WORD),
		h
	)
end

-- The counter block an IV starts from
local function firstCounter(h, iv)
	local bytes = toBytes(iv)
	if #iv == 12 then
		return { readWord(bytes, 1), readWord(bytes, 5), readWord(bytes, 9), 1 }
	end
	local state = { 0, 0, 0, 0 }
	ghash(state, h, bytes, #iv)
	ghashLengths(state, h, 0, #iv)
	return state
end

-- Counter mode from the block after `counter`: what encrypts also decrypts
local function counterMode(w, rounds, counter, input, length)
	local out = {}
	local c0, c1, c2, c3 = counter[1], counter[2], counter[3], counter[4]
	local stream = {}
	for at = 1, length, 16 do
		c3 = (c3 + 1) % WORD
		local k0, k1, k2, k3 = encryptBlock(w, rounds, c0, c1, c2, c3)
		writeWord(stream, 1, k0)
		writeWord(stream, 5, k1)
		writeWord(stream, 9, k2)
		writeWord(stream, 13, k3)
		for i = 0, math.min(16, length - at + 1) - 1 do
			out[at + i] = bxor(input[at + i], stream[i + 1])
		end
	end
	return out
end

local function computeTag(w, rounds, h, counter, aad, ciphertext, length)
	local state = { 0, 0, 0, 0 }
	ghash(state, h, toBytes(aad), #aad)
	ghash(state, h, ciphertext, length)
	ghashLengths(state, h, #aad, length)
	local e0, e1, e2, e3 = encryptBlock(w, rounds, counter[1], counter[2], counter[3], counter[4])
	local tag = {}
	writeWord(tag, 1, bxor(e0, state[1]))
	writeWord(tag, 5, bxor(e1, state[2]))
	writeWord(tag, 9, bxor(e2, state[3]))
	writeWord(tag, 13, bxor(e3, state[4]))
	return fromBytes(tag, 1, 16)
end

-- Random bytes: best effort, from what the place has to give

-- In Roblox a GUID is random, and a fresh one is mixed into every block
local guid
do
	local ok, http = pcall(function()
		return game:GetService("HttpService")
	end)
	if ok and http then
		guid = function()
			return http:GenerateGUID(false)
		end
	end
end

local generator = type(Random) == "table" and Random.new() or nil
local counter = 0

local function entropy()
	counter = counter + 1
	-- A fresh table's address differs from run to run where nothing else does
	local parts = { tostring(counter), tostring(os.clock()), tostring(os.time()), tostring({}) }
	if guid then
		parts[#parts + 1] = guid()
	end
	-- 16 bits at a time: Luau's math.random takes no interval wider than an int
	for _ = 1, 8 do
		parts[#parts + 1] = tostring(generator and generator:NextInteger(0, 65535) or math.random(0, 65535))
	end
	return concat(parts, "|")
end

local state = sha256(entropy())

local function randomBytes(length)
	if type(length) ~= "number" or length < 0 or length % 1 ~= 0 then
		error("crypto.randomBytes: a length is a whole number", 2)
	end
	local parts = {}
	local filled = 0
	while filled < length do
		state = sha256(state .. entropy())
		local block = sha256(state .. "\0out")
		local take = math.min(32, length - filled)
		parts[#parts + 1] = string.sub(block, 1, take)
		filled = filled + take
	end
	return concat(parts)
end

__NAME__.randomBytes = randomBytes

local ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

function __NAME__.randomString(length, charset)
	charset = charset or ALPHANUMERIC
	local size = #charset
	if size == 0 or size > 256 then
		error("crypto.randomString: a charset has 1 to 256 characters", 2)
	end
	-- Bytes past the last whole multiple of the charset are thrown away, or the
	-- first characters would come up more often than the rest
	local limit = 256 - 256 % size
	local out = {}
	while #out < length do
		local bytes = randomBytes(length - #out + 8)
		for i = 1, #bytes do
			local value = byte(bytes, i)
			if value < limit and #out < length then
				local index = value % size + 1
				out[#out + 1] = string.sub(charset, index, index)
			end
		end
	end
	return concat(out)
end

function __NAME__.randomHash()
	return digest(sha256(randomBytes(32)))
end

__NAME__.aesGcm = {}

-- H, the hash subkey: the zero block encrypted, as the tables GHASH multiplies by
local function hashKey(w, rounds)
	return hashTables(encryptBlock(w, rounds, 0, 0, 0, 0))
end

local function encryptWith(w, rounds, h, plaintext, options)
	local iv = options and options.iv or randomBytes(12)
	local aad = options and options.aad or ""
	if #iv == 0 then
		error("crypto.aesGcm.encrypt: an IV is at least 1 byte", 3)
	end
	local first = firstCounter(h, iv)
	local length = #plaintext
	local ciphertext = counterMode(w, rounds, first, toBytes(plaintext), length)
	return {
		iv = iv,
		ciphertext = fromBytes(ciphertext, 1, length),
		tag = computeTag(w, rounds, h, first, aad, ciphertext, length),
	}
end

local function decryptWith(w, rounds, h, sealed, aad)
	if type(sealed) ~= "table" then
		return nil
	end
	local iv, ciphertext, tag = sealed.iv, sealed.ciphertext, sealed.tag
	if type(iv) ~= "string" or type(ciphertext) ~= "string" or type(tag) ~= "string" or #iv == 0 or #tag ~= 16 then
		return nil
	end
	local first = firstCounter(h, iv)
	local length = #ciphertext
	local input = toBytes(ciphertext)
	local expected = computeTag(w, rounds, h, first, aad or "", input, length)
	-- Every byte compared, whatever the first one says
	local differs = false
	for i = 1, 16 do
		if byte(expected, i) ~= byte(tag, i) then
			differs = true
		end
	end
	if differs then
		return nil
	end
	return fromBytes(counterMode(w, rounds, first, input, length), 1, length)
end

function __NAME__.aesGcm.encrypt(key, plaintext, options)
	local w, rounds = expandKey(key)
	return encryptWith(w, rounds, hashKey(w, rounds), plaintext, options)
end

function __NAME__.aesGcm.decrypt(key, sealed, aad)
	local w, rounds = expandKey(key)
	return decryptWith(w, rounds, hashKey(w, rounds), sealed, aad)
end

-- One key, set up once: its round keys and H, which encrypt and decrypt would
-- otherwise work out on every call. Its functions take what encrypt and decrypt
-- take, less the key.
function __NAME__.aesGcm.context(key)
	local w, rounds = expandKey(key)
	local h = hashKey(w, rounds)
	return {
		encrypt = function(plaintext, options)
			return encryptWith(w, rounds, h, plaintext, options)
		end,
		decrypt = function(sealed, aad)
			return decryptWith(w, rounds, h, sealed, aad)
		end,
	}
end

-- Four polynomials over GF(p), p = 2^26 - 5, each evaluated at a point the key
-- picks, three bytes a coefficient, the length last. Every product stays under
-- 2^53, so it is exact in a double and in an integer alike. Two different
-- strings of n bytes or fewer agree under a random key with a chance of about
-- (n / 3 / 2^26)^4. It is no MAC by itself: whoever sees a result can learn
-- about the key, so a result is kept secret, sealed inside AES-GCM for one.
local PRIME = 67108859

local function lanes(k1, k2, k3, k4, data)
	local h1, h2, h3, h4 = 0, 0, 0, 0
	local length = #data
	local whole = length - length % 3
	for at = 1, whole, 3 do
		local a, b, c = byte(data, at, at + 2)
		local x = (a * 256 + b) * 256 + c
		h1 = (h1 * k1 + x) % PRIME
		h2 = (h2 * k2 + x) % PRIME
		h3 = (h3 * k3 + x) % PRIME
		h4 = (h4 * k4 + x) % PRIME
	end
	if whole < length then
		local a, b = byte(data, whole + 1, length)
		local x = (a * 256 + (b or 0)) * 256
		h1 = (h1 * k1 + x) % PRIME
		h2 = (h2 * k2 + x) % PRIME
		h3 = (h3 * k3 + x) % PRIME
		h4 = (h4 * k4 + x) % PRIME
	end
	local n = length % PRIME
	return (h1 * k1 + n) % PRIME, (h2 * k2 + n) % PRIME, (h3 * k3 + n) % PRIME, (h4 * k4 + n) % PRIME
end

local function points(key, at)
	local kb = toBytes(string.sub(key, at, at + 15))
	return readWord(kb, 1) % (PRIME - 1) + 1, readWord(kb, 5) % (PRIME - 1) + 1,
		readWord(kb, 9) % (PRIME - 1) + 1, readWord(kb, 13) % (PRIME - 1) + 1
end

local function words(h1, h2, h3, h4)
	return char(
		floor(h1 / 16777216) % 256, floor(h1 / 65536) % 256, floor(h1 / 256) % 256, h1 % 256,
		floor(h2 / 16777216) % 256, floor(h2 / 65536) % 256, floor(h2 / 256) % 256, h2 % 256,
		floor(h3 / 16777216) % 256, floor(h3 / 65536) % 256, floor(h3 / 256) % 256, h3 % 256,
		floor(h4 / 16777216) % 256, floor(h4 / 65536) % 256, floor(h4 / 256) % 256, h4 % 256
	)
end

function __NAME__.universalHash(key, data)
	if type(key) ~= "string" or #key ~= 16 then
		error("crypto.universalHash: a key is 16 bytes", 2)
	end
	local k1, k2, k3, k4 = points(key, 1)
	return words(lanes(k1, k2, k3, k4, data))
end

-- As Poly1305-AES is made: each of the hash's four values plus a word of AES-128
-- of the nonce, mod p, so the result says nothing of the hash's key. One AES block
-- a tag, whatever the data's length: much cheaper than AES-GCM over the same data,
-- which runs AES and GHASH on every 16 bytes. It authenticates and does not
-- encrypt. A forgery passes with a chance of about (length / 3 / 2^26)^4 a try.
-- Never tag two things with one nonce under one key.
__NAME__.universalMac = {}

function __NAME__.universalMac.context(key)
	if type(key) ~= "string" or #key ~= 32 then
		error("crypto.universalMac.context: a key is 32 bytes, 16 for AES-128 and 16 for the hash", 2)
	end
	local w, rounds = expandKey(string.sub(key, 1, 16))
	local k1, k2, k3, k4 = points(key, 17)
	local function tag(nonce, data)
		if type(nonce) ~= "string" or #nonce ~= 16 then
			error("crypto.universalMac: a nonce is 16 bytes", 3)
		end
		local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 = byte(nonce, 1, 16)
		local s0, s1, s2, s3 = encryptBlock(w, rounds,
			((b1 * 256 + b2) * 256 + b3) * 256 + b4, ((b5 * 256 + b6) * 256 + b7) * 256 + b8,
			((b9 * 256 + b10) * 256 + b11) * 256 + b12, ((b13 * 256 + b14) * 256 + b15) * 256 + b16)
		local h1, h2, h3, h4 = lanes(k1, k2, k3, k4, data)
		return words((h1 + s0 % PRIME) % PRIME, (h2 + s1 % PRIME) % PRIME, (h3 + s2 % PRIME) % PRIME, (h4 + s3 % PRIME) % PRIME)
	end
	return {
		tag = tag,
		-- Every byte compared, whatever the first one says
		verify = function(nonce, data, expected)
			if type(expected) ~= "string" or #expected ~= 16 then
				return false
			end
			local made = tag(nonce, data)
			local differs = false
			for i = 1, 16 do
				if byte(made, i) ~= byte(expected, i) then
					differs = true
				end
			end
			return not differs
		end,
	}
end

-- In a block of its own: the chunk's locals are counted, and Lua allows 200
do
	-- SHA-512, its 64-bit words as two 32-bit halves: a high and a low

	-- H0 and K as high, low pairs: the first 64 bits of the fractional parts of
	-- the square roots of the first 8 primes and the cube roots of the first 80
	local H512 = {
		0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
		0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179,
	}
	local K512 = {
		0x428a2f98, 0xd728ae22, 0x71374491, 0x23ef65cd, 0xb5c0fbcf, 0xec4d3b2f, 0xe9b5dba5, 0x8189dbbc,
		0x3956c25b, 0xf348b538, 0x59f111f1, 0xb605d019, 0x923f82a4, 0xaf194f9b, 0xab1c5ed5, 0xda6d8118,
		0xd807aa98, 0xa3030242, 0x12835b01, 0x45706fbe, 0x243185be, 0x4ee4b28c, 0x550c7dc3, 0xd5ffb4e2,
		0x72be5d74, 0xf27b896f, 0x80deb1fe, 0x3b1696b1, 0x9bdc06a7, 0x25c71235, 0xc19bf174, 0xcf692694,
		0xe49b69c1, 0x9ef14ad2, 0xefbe4786, 0x384f25e3, 0x0fc19dc6, 0x8b8cd5b5, 0x240ca1cc, 0x77ac9c65,
		0x2de92c6f, 0x592b0275, 0x4a7484aa, 0x6ea6e483, 0x5cb0a9dc, 0xbd41fbd4, 0x76f988da, 0x831153b5,
		0x983e5152, 0xee66dfab, 0xa831c66d, 0x2db43210, 0xb00327c8, 0x98fb213f, 0xbf597fc7, 0xbeef0ee4,
		0xc6e00bf3, 0x3da88fc2, 0xd5a79147, 0x930aa725, 0x06ca6351, 0xe003826f, 0x14292967, 0x0a0e6e70,
		0x27b70a85, 0x46d22ffc, 0x2e1b2138, 0x5c26c926, 0x4d2c6dfc, 0x5ac42aed, 0x53380d13, 0x9d95b3df,
		0x650a7354, 0x8baf63de, 0x766a0abb, 0x3c77b2a8, 0x81c2c92e, 0x47edaee6, 0x92722c85, 0x1482353b,
		0xa2bfe8a1, 0x4cf10364, 0xa81a664b, 0xbc423001, 0xc24b8b70, 0xd0f89791, 0xc76c51a3, 0x0654be30,
		0xd192e819, 0xd6ef5218, 0xd6990624, 0x5565a910, 0xf40e3585, 0x5771202a, 0x106aa070, 0x32bbd1b8,
		0x19a4c116, 0xb8d2d0c8, 0x1e376c08, 0x5141ab53, 0x2748774c, 0xdf8eeb99, 0x34b0bcb5, 0xe19b48a8,
		0x391c0cb3, 0xc5c95a63, 0x4ed8aa4a, 0xe3418acb, 0x5b9cca4f, 0x7763e373, 0x682e6ff3, 0xd6b2b8a3,
		0x748f82ee, 0x5defb2fc, 0x78a5636f, 0x43172f60, 0x84c87814, 0xa1f0ab72, 0x8cc70208, 0x1a6439ec,
		0x90befffa, 0x23631e28, 0xa4506ceb, 0xde82bde9, 0xbef9a3f7, 0xb2c67915, 0xc67178f2, 0xe372532b,
		0xca273ece, 0xea26619c, 0xd186b8c7, 0x21c0c207, 0xeada7dd6, 0xcde0eb1e, 0xf57d4f7f, 0xee6ed178,
		0x06f067aa, 0x72176fba, 0x0a637dc5, 0xa2c898a6, 0x113f9804, 0xbef90dae, 0x1b710b35, 0x131c471b,
		0x28db77f5, 0x23047d84, 0x32caab7b, 0x40c72493, 0x3c9ebe0a, 0x15c9bebc, 0x431d67c4, 0x9c100d4c,
		0x4cc5d4be, 0xcb3e42b6, 0x597f299c, 0xfc657e2a, 0x5fcb6fab, 0x3ad6faec, 0x6c44198c, 0x4a475817,
	}

	-- A 64-bit word turned `n` bits to the right (0 < n < 64); the bits a half
	-- takes from the other are added, as they never overlap its own
	local function rotr64(hi, lo, n)
		if n >= 32 then
			hi, lo, n = lo, hi, n - 32
		end
		if n == 0 then
			return hi, lo
		end
		local up = 2 ^ (32 - n)
		local down = 2 ^ n
		return rshift(hi, n) + (lo % down) * up, rshift(lo, n) + (hi % down) * up
	end

	-- Shifted `n` bits to the right (0 < n < 32)
	local function shr64(hi, lo, n)
		return rshift(hi, n), rshift(lo, n) + (hi % 2 ^ n) * 2 ^ (32 - n)
	end

	local function sha512(data)
		local length = #data
		local message = toBytes(data)
		local size = math.ceil((length + 17) / 128) * 128
		message[length + 1] = 0x80
		for i = length + 2, size - 8 do
			message[i] = 0
		end
		local bits = length * 8
		writeWord(message, size - 7, floor(bits / WORD))
		writeWord(message, size - 3, bits % WORD)

		local h = {}
		for i = 1, 16 do
			h[i] = H512[i]
		end
		local wh, wl = {}, {}
		for block = 0, size - 1, 128 do
			for i = 1, 16 do
				wh[i] = readWord(message, block + i * 8 - 7)
				wl[i] = readWord(message, block + i * 8 - 3)
			end
			for i = 17, 80 do
				local ah, al = wh[i - 15], wl[i - 15]
				local r1h, r1l = rotr64(ah, al, 1)
				local r8h, r8l = rotr64(ah, al, 8)
				local s7h, s7l = shr64(ah, al, 7)
				local bh, bl = wh[i - 2], wl[i - 2]
				local r19h, r19l = rotr64(bh, bl, 19)
				local r61h, r61l = rotr64(bh, bl, 61)
				local s6h, s6l = shr64(bh, bl, 6)
				local low = wl[i - 16] + bxor(bxor(r1l, r8l), s7l) + wl[i - 7] + bxor(bxor(r19l, r61l), s6l)
				wl[i] = low % WORD
				wh[i] = (wh[i - 16] + bxor(bxor(r1h, r8h), s7h) + wh[i - 7] + bxor(bxor(r19h, r61h), s6h) + floor(low / WORD)) % WORD
			end

			local ah, al, bh, bl, ch, cl, dh, dl = h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8]
			local eh, el, fh, fl, gh, gl, hh, hl = h[9], h[10], h[11], h[12], h[13], h[14], h[15], h[16]
			for i = 1, 80 do
				local x1h, x1l = rotr64(eh, el, 14)
				local x2h, x2l = rotr64(eh, el, 18)
				local x3h, x3l = rotr64(eh, el, 41)
				local S1h, S1l = bxor(bxor(x1h, x2h), x3h), bxor(bxor(x1l, x2l), x3l)
				local chh = bxor(band(eh, fh), band(bnot(eh), gh))
				local chl = bxor(band(el, fl), band(bnot(el), gl))
				local t1l = hl + S1l + chl + K512[i * 2] + wl[i]
				local t1h = hh + S1h + chh + K512[i * 2 - 1] + wh[i] + floor(t1l / WORD)
				t1l = t1l % WORD
				local y1h, y1l = rotr64(ah, al, 28)
				local y2h, y2l = rotr64(ah, al, 34)
				local y3h, y3l = rotr64(ah, al, 39)
				local S0h, S0l = bxor(bxor(y1h, y2h), y3h), bxor(bxor(y1l, y2l), y3l)
				local majh = bxor(bxor(band(ah, bh), band(ah, ch)), band(bh, ch))
				local majl = bxor(bxor(band(al, bl), band(al, cl)), band(bl, cl))
				local t2l = S0l + majl
				local t2h = S0h + majh + floor(t2l / WORD)
				t2l = t2l % WORD
				hh, hl, gh, gl, fh, fl = gh, gl, fh, fl, eh, el
				local newEl = dl + t1l
				eh, el = (dh + t1h + floor(newEl / WORD)) % WORD, newEl % WORD
				dh, dl, ch, cl, bh, bl = ch, cl, bh, bl, ah, al
				local newAl = t1l + t2l
				ah, al = (t1h + t2h + floor(newAl / WORD)) % WORD, newAl % WORD
			end
			local add = { ah, al, bh, bl, ch, cl, dh, dl, eh, el, fh, fl, gh, gl, hh, hl }
			for i = 1, 16, 2 do
				local low = h[i + 1] + add[i + 1]
				h[i + 1] = low % WORD
				h[i] = (h[i] + add[i] + floor(low / WORD)) % WORD
			end
		end

		local out = {}
		for i = 1, 16 do
			writeWord(out, i * 4 - 3, h[i])
		end
		return fromBytes(out, 1, 64)
	end

	__NAME__.sha512 = function(data)
		return digest(sha512(data))
	end

	-- Ed25519, after TweetNaCl: a field element mod p = 2^255 - 19 is 16 limbs
	-- of 16 bits, little end first, each a double. Limbs go out of range
	-- between carries, never past 2^53, so every step is exact.

	local function gf(init)
		local r = {}
		for i = 1, 16 do
			r[i] = init and init[i] or 0
		end
		return r
	end

	local GF0 = gf()
	local GF1 = gf({ 1 })
	-- d = -121665/121666, 2d, sqrt(-1), and the base point's x and y (4/5)
	local D = gf({ 0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070, 0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203 })
	local D2 = gf({ 0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0, 0xd130, 0xeef3, 0x80f2, 0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406 })
	local SQRTM1 = gf({ 0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43, 0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83 })
	local BASE_X = gf({ 0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c, 0xdc5c, 0xfdd6, 0xe231, 0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169 })
	local BASE_Y = gf({ 0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666 })
	-- The group order, 2^252 + 27742317777372353535851937790883648493, as 32 bytes little end first
	local L = {
		0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
		0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
	}

	-- Every limb back under 2^16; what carries out of the top comes back in at
	-- the bottom times 38, as 2^256 = 38 mod p
	local function car(o)
		local c = 1
		for i = 1, 16 do
			local v = o[i] + c + 65535
			c = floor(v / 65536)
			o[i] = v - c * 65536
		end
		o[1] = o[1] + 38 * (c - 1)
	end

	local function A(o, a, b)
		for i = 1, 16 do
			o[i] = a[i] + b[i]
		end
	end

	local function Z(o, a, b)
		for i = 1, 16 do
			o[i] = a[i] - b[i]
		end
	end

	-- The product's 31 limbs, before they fold back into 16
	local product = {}

	-- o = a * b; o may be a or b
	local function M(o, a, b)
		local t = product
		for i = 1, 31 do
			t[i] = 0
		end
		for i = 1, 16 do
			local ai = a[i]
			for j = 1, 16 do
				local k = i + j - 1
				t[k] = t[k] + ai * b[j]
			end
		end
		for i = 1, 15 do
			o[i] = t[i] + 38 * t[i + 16]
		end
		o[16] = t[16]
		car(o)
		car(o)
	end

	local function S(o, a)
		M(o, a, a)
	end

	-- a^(p - 2)
	local function inverse(o, i)
		local c = gf(i)
		for a = 253, 0, -1 do
			S(c, c)
			if a ~= 2 and a ~= 4 then
				M(c, c, i)
			end
		end
		for k = 1, 16 do
			o[k] = c[k]
		end
	end

	-- a^((p - 5) / 8)
	local function pow2523(o, i)
		local c = gf(i)
		for a = 250, 0, -1 do
			S(c, c)
			if a ~= 1 then
				M(c, c, i)
			end
		end
		for k = 1, 16 do
			o[k] = c[k]
		end
	end

	-- The 32 bytes of the element, fully reduced mod p
	local function pack25519(n)
		local t = gf(n)
		car(t)
		car(t)
		car(t)
		local m = {}
		for _ = 1, 2 do
			-- t - p, borrowing a limb at a time; kept when it did not go below zero
			m[1] = t[1] - 0xffed
			for i = 2, 15 do
				local borrow = m[i - 1] < 0 and 1 or 0
				m[i] = t[i] - 0xffff - borrow
				m[i - 1] = m[i - 1] % 65536
			end
			local borrow = m[15] < 0 and 1 or 0
			m[16] = t[16] - 0x7fff - borrow
			m[15] = m[15] % 65536
			if m[16] >= 0 then
				for i = 1, 16 do
					t[i] = m[i]
				end
			end
		end
		local out = {}
		for i = 1, 16 do
			out[i * 2 - 1] = t[i] % 256
			out[i * 2] = floor(t[i] / 256)
		end
		return out
	end

	local function unpack25519(bytes)
		local o = {}
		for i = 1, 16 do
			o[i] = bytes[i * 2 - 1] + bytes[i * 2] * 256
		end
		o[16] = o[16] % 32768
		return o
	end

	local function equalBytes(a, b, count)
		for i = 1, count do
			if a[i] ~= b[i] then
				return false
			end
		end
		return true
	end

	local function parity(a)
		return pack25519(a)[1] % 2
	end

	-- Points are extended coordinates { X, Y, Z, T }, x = X/Z, y = Y/Z, xy = T/Z
	local ta, tb, tc, td, te, tf, tg, th, tt = gf(), gf(), gf(), gf(), gf(), gf(), gf(), gf(), gf()

	-- p = p + q; q may be p
	local function add(p, q)
		Z(ta, p[2], p[1])
		Z(tt, q[2], q[1])
		M(ta, ta, tt)
		A(tb, p[1], p[2])
		A(tt, q[1], q[2])
		M(tb, tb, tt)
		M(tc, p[4], q[4])
		M(tc, tc, D2)
		M(td, p[3], q[3])
		A(td, td, td)
		Z(te, tb, ta)
		Z(tf, td, tc)
		A(tg, td, tc)
		A(th, tb, ta)
		M(p[1], te, tf)
		M(p[2], th, tg)
		M(p[3], tg, tf)
		M(p[4], te, th)
	end

	-- The point's 32 bytes: y, with x's parity in the top bit
	local function packPoint(p)
		local zi, tx, ty = gf(), gf(), gf()
		inverse(zi, p[3])
		M(tx, p[1], zi)
		M(ty, p[2], zi)
		local out = pack25519(ty)
		out[32] = out[32] + parity(tx) * 128
		return out
	end

	-- s * q, for the 32 bytes of s; not constant time, which verifying does not need
	local function scalarmult(q, s)
		local p = { gf(), gf(GF1), gf(GF1), gf() }
		q = { gf(q[1]), gf(q[2]), gf(q[3]), gf(q[4]) }
		for i = 255, 0, -1 do
			local bit = floor(s[floor(i / 8) + 1] / 2 ^ (i % 8)) % 2
			if bit == 1 then
				p, q = q, p
			end
			add(q, p)
			add(p, p)
			if bit == 1 then
				p, q = q, p
			end
		end
		return p
	end

	local BASE = { BASE_X, BASE_Y, gf(GF1), gf() }
	M(BASE[4], BASE_X, BASE_Y)

	-- The negation of the point the 32 bytes encode, or nil when they encode none
	local function unpackNegated(bytes)
		local r = { gf(), unpack25519(bytes), gf(GF1), gf() }
		local num, den, den2, den4, den6, t, chk = gf(), gf(), gf(), gf(), gf(), gf(), gf()
		S(num, r[2])
		M(den, num, D)
		Z(num, num, r[3])
		A(den, r[3], den)
		S(den2, den)
		S(den4, den2)
		M(den6, den4, den2)
		M(t, den6, num)
		M(t, t, den)
		pow2523(t, t)
		M(t, t, num)
		M(t, t, den)
		M(t, t, den)
		M(r[1], t, den)
		S(chk, r[1])
		M(chk, chk, den)
		if not equalBytes(pack25519(chk), pack25519(num), 32) then
			M(r[1], r[1], SQRTM1)
		end
		S(chk, r[1])
		M(chk, chk, den)
		if not equalBytes(pack25519(chk), pack25519(num), 32) then
			return nil
		end
		if parity(r[1]) == floor(bytes[32] / 128) then
			Z(r[1], GF0, r[1])
		end
		M(r[4], r[1], r[2])
		return r
	end

	-- The 64 bytes of x, mod L, as 32 bytes
	local function reduce(x)
		for i = 63, 32, -1 do
			local carry = 0
			local j = i - 32
			while j < i - 12 do
				x[j + 1] = x[j + 1] + carry - 16 * x[i + 1] * L[j - (i - 32) + 1]
				carry = floor((x[j + 1] + 128) / 256)
				x[j + 1] = x[j + 1] - carry * 256
				j = j + 1
			end
			x[j + 1] = x[j + 1] + carry
			x[i + 1] = 0
		end
		local carry = 0
		for j = 1, 32 do
			x[j] = x[j] + carry - floor(x[32] / 16) * L[j]
			carry = floor(x[j] / 256)
			x[j] = x[j] % 256
		end
		for j = 1, 32 do
			x[j] = x[j] - carry * L[j]
		end
		local r = {}
		for i = 1, 32 do
			x[i + 1] = x[i + 1] + floor(x[i] / 256)
			r[i] = x[i] % 256
		end
		return r
	end

	-- S, the signature's second half, below L: anything else is malleable
	local function canonical(signature)
		for i = 32, 1, -1 do
			local s = signature[32 + i]
			if s ~= L[i] then
				return s < L[i]
			end
		end
		return false
	end

	local function verify(publicKey, message, signature)
		if type(publicKey) ~= "string" or #publicKey ~= 32 then
			error("crypto.ed25519.verify: a public key is 32 bytes", 2)
		end
		if type(message) ~= "string" then
			error("crypto.ed25519.verify: a message is a string", 2)
		end
		if type(signature) ~= "string" or #signature ~= 64 then
			return false
		end
		local sig = toBytes(signature)
		if not canonical(sig) then
			return false
		end
		local negA = unpackNegated(toBytes(publicKey))
		if not negA then
			return false
		end
		-- R = s*B - h*A, h = SHA-512(R || A || M) mod L
		local h = reduce(toBytes(sha512(string.sub(signature, 1, 32) .. publicKey .. message)))
		local s = {}
		for i = 1, 32 do
			s[i] = sig[32 + i]
		end
		local p = scalarmult(negA, h)
		add(p, scalarmult(BASE, s))
		return equalBytes(packPoint(p), sig, 32)
	end

	__NAME__.ed25519 = { verify = verify }
end
