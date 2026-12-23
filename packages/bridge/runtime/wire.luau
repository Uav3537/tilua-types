-- @tilua-types/bridge: the wire, what runs for every message. The glue
-- (bridge.luau) holds what is secret and runs once — the build's secret, the
-- claims, the remotes' names, the breaches — inside the obfuscator's VM; this
-- chunk is everything a message goes through, so it takes only the obfuscation
-- passes that cost nothing at runtime. It holds no secret of the build: what it
-- keeps is each session's key, which the per-packet crypto has to see anyway.
--
-- Arguments travel as a remote's own, so the engine carries them as it carries
-- any RemoteEvent's: Instances by reference, every number and string bit for bit,
-- Roblox's types as they are. Before it queues them the bridge makes its own copy
-- by the rules the engine would apply — a table with an array part sends that
-- part alone, any other has its keys made strings, functions and metatables are
-- dropped, a boolean key or a cycle is an error — so what is sent is what the
-- caller had at the call, and the engine carries the copy unchanged.
--
-- Client to server, beside the arguments goes a small header, numbered in its
-- nonce: each message's name, argument count and size, the place and class of
-- each Instance in them, and the rotation of each CFrame. Two tags go with it,
-- each a Wegman-Carter MAC under the session's key (crypto.universalMac: a keyed
-- universal hash plus one AES block) — one of the header, one of the arguments
-- as this chunk encodes them. The server checks both. A header it did not tag
-- is a breach, and so is an Instance of another class or one where the header
-- names none; arguments that tag otherwise, or a rotation moved past what the
-- engine's compression moves it, are dropped and warned about. Neither part is
-- encrypted: the arguments are a remote's own, in the clear like any remote's,
-- and the names are the game scripts' own constants. That leaves one AES block
-- a tag where AES-GCM over the header took one, and GHASH, every 16 bytes.
-- Server to client is plain: nothing but the server fires at a client.
--
-- Either way can be changed for one send. A client's send or invoke asked to go
-- `plain` goes as the server's do — the names in a table, the arguments beside —
-- with no header and no tag, and the server hands it only to a handler that
-- takes plain messages (`allowPlain`): to any other it is dropped. A server's
-- send asked to `encrypt`, or an invoke's answer, goes sealed with AES-GCM under
-- a key made from the player's session key: its names and every value that is
-- bytes — numbers, strings, buffers, tables of them — inside, and what is not
-- bytes, Instances and Roblox's types, beside it as the remote's own arguments.
return function(crypto, breach)

local RunService = game:GetService("RunService")
local Players = game:GetService("Players")

local IS_SERVER = RunService:IsServer()
local MAX_PACKET = __MAX_PACKET__
local RATE_LIMIT = __RATE_LIMIT__
-- Where each file that calls `bridge` is in the game, as its claim names it: a
-- client's message carries the number of the file that sent it, here, so a
-- server's handler can take a name from some of them alone (`allowFrom`)
local PLACES = __PLACES__

-- What waits for a handler, across every name, from each sender: one player's
-- cannot crowd out another's. On the server, invokes waiting for a handler too.
local HOLD_LIMIT = 256
local UNHANDLED_AFTER = 10
-- How deep a table, how many arguments a message, how many arguments a packet
-- carries across its messages and how many Instances a message may have
local MAX_DEPTH = 64
local MAX_ARGS = 255
-- How many messages a packet carries: bridgeRateLimit counts packets, so this
-- bounds the handlers one packet can run
local MAX_MESSAGES = 256
local MAX_VALUES = 1024
-- How many arguments one remote call carries across its messages. The engine
-- refuses a call with more than about 297 arguments after a table that is not
-- empty ("Max lua stack size reached"), fewer the deeper that table nests, and a
-- plain packet's first argument is always one (its names): kept well under that
local MAX_REMOTE_VALUES = 200
local MAX_INSTANCES = 1024
-- How far a rotation component may move on the way: the engine compresses a
-- CFrame's rotation, by about 1e-5 at most
local ROTATION_TOLERANCE = 1e-3
-- A honeypot goes beside one packet in this many, on average
local HONEY_EVERY = 4
-- Mismatches a session is warned about before the rest go unsaid
local MISMATCH_WARNINGS = 5

-- What an IV's first byte says the packet is for: no two share a counter
local PACKET, INVOKE, HONEY_EVENT, HONEY_FUNCTION, DOWN = 1, 2, 3, 4, 5
-- What a sealed packet holds; ANSWER_SEALED is an invoke whose answer is to come
-- back encrypted
local MESSAGES, BREACH, HONEY, ANSWER_SEALED = 1, 2, 3, 4

local SEND_OPTIONS = { plain = true }
local INVOKE_OPTIONS = { plain = true, encrypt = true }
local SERVER_OPTIONS = { encrypt = true }

local INSTANCES_WRONG = "Instances that are not what the packet says"

-- The number of each place, and each place apart: its path in the game and, for a
-- script the game runs, its kind (`server`, `client` and the rest)
local placeNumber = {}
local placeParts = table.create(#PLACES)
for i, place in PLACES do
	placeNumber[place] = i
	local path, kind = string.match(place, "^(.*)%.(%a+)$")
	if kind == "server" or kind == "client" or kind == "local" or kind == "legacy" or kind == "plugin" then
		placeParts[i] = { path = path, kind = kind }
	else
		placeParts[i] = { path = place, kind = nil }
	end
end

-- Players caught in a breach: what they send is still checked, so each breach is
-- told, but from then on none of it is delivered or answered
local revoked = setmetatable({}, { __mode = "k" })

-- A dictionary key, as the engine turns one into a string
local function keyName(key)
	local kind = typeof(key)
	if kind == "string" then
		return key
	elseif kind == "number" then
		local whole = if key >= 0 then math.floor(key) else math.ceil(key)
		return if math.abs(whole) < 2 ^ 53 then string.format("%d", whole) else tostring(whole)
	elseif kind == "boolean" then
		error("Invalid table key type used", 0)
	elseif kind == "table" then
		return "<Table> (" .. tostring(key) .. ")"
	elseif kind == "function" then
		return "<Function> (" .. tostring(key) .. ")"
	end
	return "<" .. kind .. "> (" .. tostring(key) .. ")"
end

-- The tables the copy is inside of, to find a cycle by
local inside = {}

local snapshot

local function snapshotTable(t, depth)
	if inside[t] then
		error("tables cannot be cyclic", 0)
	end
	if depth >= MAX_DEPTH then
		error(("tables nested deeper than %d"):format(MAX_DEPTH), 0)
	end
	inside[t] = true
	local out
	local n = rawlen(t)
	if n > 0 then
		-- The array part alone, up to its last value that is sent
		local last = n
		while last > 0 and type(rawget(t, last)) == "function" do
			last -= 1
		end
		out = table.create(last)
		for i = 1, last do
			local value = rawget(t, i)
			if value ~= nil then
				out[i] = snapshot(value, depth + 1)
			end
		end
	else
		out = {}
		for key, value in next, t do
			local copied = snapshot(value, depth + 1)
			if copied ~= nil then
				out[keyName(key)] = copied
			end
		end
	end
	inside[t] = nil
	return out
end

function snapshot(value, depth)
	local kind = typeof(value)
	if kind == "table" then
		return snapshotTable(value, depth)
	elseif kind == "function" then
		return nil
	elseif kind == "buffer" then
		local copy = buffer.create(buffer.len(value))
		buffer.copy(copy, 0, value)
		return copy
	elseif kind == "CFrame" then
		-- The engine orthonormalizes on the way; so does the copy
		return value:Orthonormalize()
	end
	return value
end

-- The arguments, `n` of them, copied: an error the engine would raise, raised
local function copyArgs(n, ...)
	local args = table.pack(...)
	for i = 1, n do
		local value = args[i]
		local kind = type(value)
		if kind == "table" or kind == "function" or kind == "buffer" or kind == "userdata" then
			local ok, copied = pcall(snapshot, value, 0)
			if not ok then
				table.clear(inside)
				error(copied, 0)
			end
			args[i] = copied
		end
	end
	return args
end

-- One buffer for everything written: nothing here yields between writes
local out = buffer.create(4096)
local size = 0
local limit = math.huge
local OVER = "over its size"

local function reserve(n)
	local need = size + n
	if need > limit then
		error(OVER, 0)
	end
	local capacity = buffer.len(out)
	if need > capacity then
		repeat
			capacity *= 2
		until capacity >= need
		local grown = buffer.create(capacity)
		buffer.copy(grown, 0, out, 0, size)
		out = grown
	end
end

local function begin(maximum)
	size = 0
	limit = maximum or math.huge
end

local function u8(v)
	reserve(1)
	buffer.writeu8(out, size, v)
	size += 1
end

local function u16(v)
	reserve(2)
	buffer.writeu16(out, size, v)
	size += 2
end

local function u32(v)
	reserve(4)
	buffer.writeu32(out, size, v)
	size += 4
end

local function f32(v)
	reserve(4)
	buffer.writef32(out, size, v)
	size += 4
end

local function f64(v)
	reserve(8)
	buffer.writef64(out, size, v)
	size += 8
end

local function raw(s)
	local n = #s
	reserve(n)
	buffer.writestring(out, size, s)
	size += n
end

local function str32(s)
	u32(#s)
	raw(s)
end

local function str16(s)
	if #s > 65535 then
		error("a string over 65535 bytes", 0)
	end
	u16(#s)
	raw(s)
end

local function str8(s)
	u8(math.min(#s, 255))
	raw(string.sub(s, 1, 255))
end

local function written()
	return buffer.readstring(out, 0, size)
end

-- What the walk met besides bytes: each Instance by its place, each rotation
local walkInstances, walkRotations
-- Where the walk is: the argument's index, then each key down to here
local path, depthNow = {}, 0

-- A place as a string no other place makes: the argument, then each key — a
-- number as such, a string by its length and bytes
local function place()
	local parts = table.create(depthNow)
	parts[1] = "a" .. path[1]
	for i = 2, depthNow do
		local key = path[i]
		parts[i] = if type(key) == "number" then "n" .. tostring(key) else "s" .. #key .. ":" .. key
	end
	return table.concat(parts, "/")
end

local function meet(instance)
	walkInstances = walkInstances or {}
	table.insert(walkInstances, { place(), instance })
end

-- Keys in a set order: numbers rising, then strings, then anything else
local function keyOrder(a, b)
	local ta, tb = type(a), type(b)
	if ta ~= tb then
		return (if ta == "number" then 0 elseif ta == "string" then 1 else 2) < (if tb == "number" then 0 elseif tb == "string" then 1 else 2)
	end
	if ta == "number" or ta == "string" then
		return a < b
	end
	return tostring(a) < tostring(b)
end

local encodeValue

local function encodeEntry(key, value, depth)
	depthNow += 1
	path[depthNow] = key
	if typeof(value) == "Instance" then
		-- Not hashed: it arrives as itself or as nil, and its class is checked
		meet(value)
	else
		if type(key) == "number" then
			u8(3)
			f64(key)
		elseif type(key) == "string" then
			u8(4)
			str32(key)
		else
			u8(12)
			str32(tostring(key))
		end
		encodeValue(value, depth)
	end
	depthNow -= 1
end

local function encodeTable(t, depth)
	-- An argument is depth 1 here, where the copy counts it 0: the same 64 levels
	if depth > MAX_DEPTH then
		error(("tables nested deeper than %d"):format(MAX_DEPTH), 0)
	end
	u8(6)
	local count, highest, dense = 0, 0, true
	for key in next, t do
		count += 1
		if type(key) == "number" and key >= 1 and key % 1 == 0 then
			if key > highest then
				highest = key
			end
		else
			dense = false
		end
	end
	if dense and highest <= count * 2 + 8 then
		for i = 1, highest do
			local value = rawget(t, i)
			if value ~= nil then
				encodeEntry(i, value, depth)
			end
		end
	else
		local keys = table.create(count)
		for key in next, t do
			table.insert(keys, key)
		end
		table.sort(keys, keyOrder)
		for _, key in keys do
			encodeEntry(key, rawget(t, key), depth)
		end
	end
	u8(7)
end

function encodeValue(v, depth)
	local kind = typeof(v)
	if kind == "nil" then
		u8(0)
	elseif kind == "boolean" then
		u8(if v then 2 else 1)
	elseif kind == "number" then
		u8(3)
		f64(v)
	elseif kind == "string" then
		u8(4)
		str32(v)
	elseif kind == "buffer" then
		u8(5)
		str32(buffer.tostring(v))
	elseif kind == "table" then
		encodeTable(v, depth + 1)
	elseif kind == "Instance" then
		u8(0)
		meet(v)
	elseif kind == "CFrame" then
		-- The position as it is; the rotation apart, compared within a tolerance
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = v:GetComponents()
		u8(8)
		f64(x)
		f64(y)
		f64(z)
		walkRotations = walkRotations or {}
		local at = #walkRotations
		walkRotations[at + 1], walkRotations[at + 2], walkRotations[at + 3] = r00, r01, r02
		walkRotations[at + 4], walkRotations[at + 5], walkRotations[at + 6] = r10, r11, r12
		walkRotations[at + 7], walkRotations[at + 8], walkRotations[at + 9] = r20, r21, r22
	elseif kind == "Vector3" then
		u8(9)
		f64(v.X)
		f64(v.Y)
		f64(v.Z)
	elseif kind == "Color3" then
		u8(10)
		f64(v.R)
		f64(v.G)
		f64(v.B)
	else
		u8(11)
		str32(kind)
		str32(tostring(v))
	end
end

-- `count` arguments of `args` from `first`, as bytes no longer than `maximum`:
-- the bytes, the Instances met, the rotations met
local function encodeArgs(args, first, count, maximum)
	begin(maximum)
	walkInstances, walkRotations = nil, nil
	u8(count)
	for i = 1, count do
		path[1] = i
		depthNow = 1
		encodeValue(args[first + i - 1], 0)
	end
	depthNow = 0
	return written(), walkInstances, walkRotations
end

-- Reading a sealed packet's bytes: an error past their end
local inText, inAt = "", 1

local function need(n)
	if inAt + n - 1 > #inText then
		error("short", 0)
	end
end

local function r8()
	need(1)
	local v = string.byte(inText, inAt)
	inAt += 1
	return v
end

local function r16()
	need(2)
	local v = string.unpack("<I2", inText, inAt)
	inAt += 2
	return v
end

local function r32()
	need(4)
	local v = string.unpack("<I4", inText, inAt)
	inAt += 4
	return v
end

local function rf32()
	need(4)
	local v = string.unpack("<f", inText, inAt)
	inAt += 4
	return v
end

local function rraw(n)
	need(n)
	local v = string.sub(inText, inAt, inAt + n - 1)
	inAt += n
	return v
end

local function rf64()
	need(8)
	local v = string.unpack("<d", inText, inAt)
	inAt += 8
	return v
end

-- What a sealed message cannot hold as bytes — Instances, Roblox's types — goes
-- beside it as the remote's own arguments, so the engine carries it as ever; the
-- bytes say where each goes back
local besides

local function sealValue(v, depth)
	local kind = typeof(v)
	if kind == "nil" then
		u8(0)
	elseif kind == "boolean" then
		u8(if v then 2 else 1)
	elseif kind == "number" then
		u8(3)
		f64(v)
	elseif kind == "string" then
		u8(4)
		str32(v)
	elseif kind == "buffer" then
		u8(5)
		str32(buffer.tostring(v))
	elseif kind == "table" then
		if depth >= MAX_DEPTH then
			error(("tables nested deeper than %d"):format(MAX_DEPTH), 0)
		end
		local count = 0
		for _ in next, v do
			count += 1
		end
		u8(6)
		u32(count)
		for key, value in next, v do
			sealValue(key, depth + 1)
			sealValue(value, depth + 1)
		end
	else
		if besides.n >= MAX_VALUES then
			error(("over %d Instances and Roblox values"):format(MAX_VALUES), 0)
		end
		besides.n += 1
		besides[besides.n] = v
		u8(7)
		u16(besides.n)
	end
end

-- A message's bytes as they go inside the seal — its name, its arguments, how
-- many went beside — and what goes beside
local function sealedMessage(name, args, n)
	begin()
	besides = { n = 0 }
	str16(name)
	u8(n)
	for i = 1, n do
		sealValue(args[i], 0)
	end
	u16(besides.n)
	local beside = besides
	besides = nil
	return written(), beside
end

local openValue

function openValue(beside, base, depth)
	local tag = r8()
	if tag == 0 then
		return nil
	elseif tag == 1 then
		return false
	elseif tag == 2 then
		return true
	elseif tag == 3 then
		return rf64()
	elseif tag == 4 then
		return rraw(r32())
	elseif tag == 5 then
		return buffer.fromstring(rraw(r32()))
	elseif tag == 6 then
		if depth >= MAX_DEPTH then
			error("deep", 0)
		end
		local t = {}
		for _ = 1, r32() do
			local key = openValue(beside, base, depth + 1)
			if key == nil or key ~= key then
				error("key", 0)
			end
			t[key] = openValue(beside, base, depth + 1)
		end
		return t
	elseif tag == 7 then
		local at = base + r16()
		if at <= base then
			error("beside", 0)
		end
		return beside[at]
	end
	error("tag", 0)
end

-- The messages an opened seal holds, each with its own arguments, or nil when
-- they are out of shape. What came beside but went missing on the way — an
-- Instance the client has no copy of — is nil in its place.
local function readSealed(text, beside)
	inText, inAt = text, 1
	local ok, messages = pcall(function()
		local messages = {}
		local base = 0
		for i = 1, r16() do
			local name = rraw(r16())
			local n = r8()
			local args = table.create(n)
			for j = 1, n do
				args[j] = openValue(beside, base, 0)
			end
			base += r16()
			messages[i] = { name = name, args = args, first = 1, count = n }
		end
		if inAt ~= #inText + 1 or base < beside.n then
			error("shape", 0)
		end
		return messages
	end)
	inText = ""
	return if ok then messages else nil
end

-- The AES-128 key a session's encrypted messages go under: made from its key,
-- apart from the half the MAC's AES uses
local function downKey(key)
	return string.sub(crypto.hmacSha256(key, "bridge/down").bytes, 1, 16)
end

-- A message as the client queues it: its arguments copied, their bytes as the
-- tag covers them, what the server will check them by, and how many bytes it
-- adds to a packet's header
local function newMessage(name, n, ...)
	local args = copyArgs(n, ...)
	local bytes, instances, rotations = encodeArgs(args, 1, n)
	if instances and #instances > MAX_INSTANCES then
		error(("%d Instances, over %d"):format(#instances, MAX_INSTANCES), 0)
	end
	local header = 2 + #name + 2 + 1 + 4 + 2 + 2
	for _, entry in instances or {} do
		header += 2 + #entry[1] + 1 + #entry[2].ClassName
	end
	if rotations then
		header += #rotations * 4
	end
	return {
		name = name,
		args = args,
		n = n,
		size = #bytes,
		bytes = bytes,
		instances = instances,
		rotations = rotations,
		header = header,
	}
end

-- How many bytes a packet of messages this large is, at most: the header with its
-- nonce and tags, and the arguments beside it
local function packetSize(total)
	return total + 1 + 2 + 44
end

local function writeMessage(message)
	str16(message.name)
	u16(message.place)
	u8(message.n)
	u32(message.size)
	local instances = message.instances or {}
	u16(#instances)
	for _, entry in instances do
		str16(entry[1])
		str8(entry[2].ClassName)
	end
	local rotations = message.rotations or {}
	u16(#rotations // 9)
	for _, value in rotations do
		f32(value)
	end
end

-- One message as the server reads it from a packet: `first` is where its
-- arguments start among those that came beside the packet
local function readMessage(first)
	local name = rraw(r16())
	local place = r16()
	local n = r8()
	local messageSize = r32()
	local expected = {}
	for _ = 1, r16() do
		local at = rraw(r16())
		expected[at] = rraw(r8())
	end
	local rotations = table.create(0)
	for i = 1, r16() * 9 do
		rotations[i] = rf32()
	end
	return { name = name, place = place, first = first, count = n, size = messageSize, expected = expected, rotations = rotations }
end

-- How a message goes: tagged (or, from the server, plain), plain from a client,
-- or encrypted from the server. A packet holds messages of one way.
local function wayOf(message)
	return if message.plain then 1 elseif message.beside then 2 else 0
end

-- Messages in order, in as few runs as keep each run's arguments and messages
-- under the caps and, when `sized`, a tagged packet under bridgeMaxPacket. A run
-- is of one way.
local function runs(queued, sized)
	local out = {}
	local run, values, total = {}, 0, 0
	for _, message in queued do
		-- An encrypted message's arguments are its bytes, and what goes beside them
		local weight = if message.beside then message.beside.n else message.n
		local tagged = sized and message.header ~= nil
		local over = values + weight > MAX_REMOTE_VALUES
			or #run >= MAX_MESSAGES
			or (tagged and MAX_PACKET > 0 and packetSize(total + message.size + message.header) > MAX_PACKET)
			or (#run > 0 and wayOf(run[1]) ~= wayOf(message))
		if over and #run > 0 then
			table.insert(out, run)
			run, values, total = {}, 0, 0
		end
		table.insert(run, message)
		values += weight
		if tagged then
			total += message.size + message.header
		end
	end
	if #run > 0 then
		table.insert(out, run)
	end
	return out
end

local function flatten(run)
	local flat = { n = 0 }
	for _, message in run do
		table.move(message.args, 1, message.n, flat.n + 1, flat)
		flat.n += message.n
	end
	return flat
end

-- A plain run's names and argument counts, the first argument of the remote call
local function namesOf(run)
	local names = table.create(#run * 2)
	for _, message in run do
		table.insert(names, message.name)
		table.insert(names, message.n)
	end
	return names
end

-- A plain run's messages as they arrive, each pointing at its arguments among
-- `came`: nil when the names are out of shape or do not count what came
local function plainMessages(names, came)
	if type(names) ~= "table" or #names % 2 ~= 0 or #names // 2 > MAX_MESSAGES then
		return nil
	end
	local messages = table.create(#names // 2)
	local first = 1
	for i = 1, #names, 2 do
		local name, count = names[i], names[i + 1]
		if type(name) ~= "string" or type(count) ~= "number" or count < 0 or count > MAX_ARGS or count % 1 ~= 0 then
			return nil
		end
		table.insert(messages, { name = name, args = came, first = first, count = count })
		first += count
	end
	if first - 1 ~= came.n then
		return nil
	end
	return messages
end

-- The first argument of a send: a name, or a table of the name and how it goes.
-- The name, and the options or nil. An error at the caller of the send.
local function sendOptions(what, first, allowed)
	if type(first) == "string" then
		return first, nil
	end
	if type(first) ~= "table" then
		error(("bridge.%s: the name is a string, not %s"):format(what, typeof(first)), 4)
	end
	local name = first.name
	if type(name) ~= "string" then
		error(("bridge.%s: the options' name is a string, not %s"):format(what, typeof(name)), 4)
	end
	for key, value in first do
		if key ~= "name" then
			if not allowed[key] then
				error(("bridge.%s('%s'): there is no option '%s' here"):format(what, name, tostring(key)), 4)
			end
			if type(value) ~= "boolean" then
				error(("bridge.%s('%s'): %s is a boolean, not %s"):format(what, name, tostring(key), typeof(value)), 4)
			end
		end
	end
	return name, first
end

-- An IV: what the packet is for, and its number on that count
local function ivOf(channel, number)
	return string.pack(">I1I3I4I4", channel, 0, number // 4294967296, number % 4294967296)
end

-- The two tags' nonces: the IV, then which tag
local HEADER_TAG, ARGS_TAG = "\0\0\0\0", "\0\0\0\1"

-- A packet as it goes: its IV, the header's tag, the arguments' tag, the header
local function seal(mac, channel, number, header, args)
	local iv = ivOf(channel, number)
	return iv .. mac.tag(iv .. HEADER_TAG, header) .. mac.tag(iv .. ARGS_TAG, args) .. header
end

local function argsOf(run)
	local parts = table.create(#run)
	for i, message in run do
		parts[i] = message.bytes
	end
	return table.concat(parts)
end

-- Every handler of a name runs. What comes before there is one is held for it, as
-- a remote holds events until something connects: up to HOLD_LIMIT from each
-- sender (a player, or `false` for the server), counted in `held`.
local function newInbox()
	return { handlers = {}, waiting = {}, held = {}, full = {}, noted = {} }
end

-- A game object's path from the game: its service by class, as the build names
-- it, then each name down to it. Nil when it is not in the game.
local function pathInGame(instance)
	local parts = {}
	local node = instance
	while node.Parent ~= game do
		table.insert(parts, 1, node.Name)
		node = node.Parent
		if node == nil then
			return nil
		end
	end
	table.insert(parts, 1, node.ClassName)
	return table.concat(parts, "/")
end

local SCRIPT_CLASSES = { ModuleScript = true, LocalScript = true, Script = true }

-- What `allowFrom` names, as the places' numbers: a path as the build gives places
-- (with or without the script's kind), or the script itself. Each has to be a
-- file that calls `bridge`, or the handler would refuse what no client can send
-- from anywhere else.
local function fromPlaces(what, name, allowFrom)
	if type(allowFrom) ~= "table" or #allowFrom == 0 then
		error(("bridge.%s('%s'): allowFrom is an array of the scripts it takes this name from, not %s"):format(what, name, typeof(allowFrom)), 0)
	end
	local taken = {}
	for _, script in allowFrom do
		local found = false
		if type(script) == "string" then
			local exact = placeNumber[script]
			if exact then
				taken[exact], found = true, true
			else
				for i, parts in placeParts do
					if parts.path == script then
						taken[i], found = true, true
					end
				end
			end
			if not found then
				error(("bridge.%s('%s'): allowFrom names '%s', where no file calls bridge"):format(what, name, script), 0)
			end
		elseif typeof(script) == "Instance" and SCRIPT_CLASSES[script.ClassName] then
			local path = pathInGame(script)
			local module = script.ClassName == "ModuleScript"
			for i, parts in placeParts do
				if parts.path == path and (parts.kind == nil) == module then
					taken[i], found = true, true
				end
			end
			if not found then
				error(("bridge.%s('%s'): allowFrom names the %s %s, and no file there calls bridge (without a Rojo project, name a file by its path from outDir)"):format(
					what, name, script.ClassName, path or script.Name), 0)
			end
		else
			error(("bridge.%s('%s'): allowFrom takes paths and scripts, not %s"):format(what, name, typeof(script)), 0)
		end
	end
	return taken
end

local function newEntry(what, name, handler, options)
	if type(name) ~= "string" then
		error(("bridge.%s: the name is a string, not %s"):format(what, typeof(name)), 0)
	end
	if options ~= nil and type(options) ~= "table" then
		error(("bridge.%s('%s'): the options are a table, not %s"):format(what, name, typeof(options)), 0)
	end
	local entry = {
		handler = handler,
		rateLimit = 0,
		maxPacket = 0,
		allowPlain = false,
		buckets = setmetatable({}, { __mode = "k" }),
		warned = false,
		warnedPlain = false,
	}
	for _, key in { "rateLimit", "maxPacket" } do
		local value = options and options[key]
		if value ~= nil then
			if type(value) ~= "number" or value < 0 or value ~= value then
				error(("bridge.%s('%s'): %s is a number from 0, not %s"):format(what, name, key, tostring(value)), 0)
			end
			entry[key] = value
		end
	end
	local allowPlain = options and options.allowPlain
	if allowPlain ~= nil then
		if type(allowPlain) ~= "boolean" then
			error(("bridge.%s('%s'): allowPlain is a boolean, not %s"):format(what, name, typeof(allowPlain)), 0)
		end
		entry.allowPlain = allowPlain
	end
	local allowFrom = options and options.allowFrom
	if allowFrom ~= nil then
		if what == "onClient" then
			error(("bridge.onClient('%s'): allowFrom is for the server's handlers: only the server sends to a client"):format(name), 0)
		end
		if entry.allowPlain then
			error(("bridge.%s('%s'): allowFrom and allowPlain together: a plain message does not say where it came from"):format(what, name), 0)
		end
		entry.allowFrom = fromPlaces(what, name, allowFrom)
	end
	return entry
end

-- A tagged message from a script its handler does not take the name from: the
-- game's own client never sends one, so it is a breach. False then.
local function fromTaken(entry, message)
	if not entry.allowFrom or entry.allowFrom[message.place] then
		return true
	end
	breach(message.from, ("'%s' from %s, which its handler does not take it from"):format(
		message.name, PLACES[message.place] or "no file of this build"))
	return false
end

-- A client's plain message reaches only a handler that takes them; any other
-- drops it, saying so the first time
local function takes(entry, message)
	if not message.plain or entry.allowPlain then
		return true
	end
	if not entry.warnedPlain then
		entry.warnedPlain = true
		warn(("[bridge] a '%s' came plain, and its handler takes only tagged ones (allowPlain), so it and those after it are dropped"):format(message.name))
	end
	return false
end

-- A message's size: as the client declared it, or worked out here
local function sizeOf(message)
	if message.size == nil then
		local ok, bytes = pcall(encodeArgs, message.args, message.first, message.count)
		message.size = if ok then #bytes else math.huge
	end
	return message.size
end

-- Within the handler's limits: no larger than its maxPacket, and no more of them
-- from this sender this second than its rateLimit. The rest is dropped.
local function admits(entry, message)
	if entry.maxPacket > 0 and sizeOf(message) > entry.maxPacket then
		if not entry.warned then
			entry.warned = true
			warn(("[bridge] a '%s' of %d bytes is over its handler's maxPacket of %d, so it and those after it are dropped"):format(message.name, sizeOf(message), entry.maxPacket))
		end
		return false
	end
	if entry.rateLimit > 0 then
		local key = message.from or false
		local now = os.clock()
		local bucket = entry.buckets[key]
		if not bucket or now - bucket.window >= 1 then
			bucket = { window = now, count = 0 }
			entry.buckets[key] = bucket
		end
		bucket.count += 1
		if bucket.count > entry.rateLimit then
			return false
		end
	end
	return true
end

-- A message is checked before it is delivered, with the rest of its packet
local function run(entry, message)
	if message.from ~= nil and revoked[message.from] then
		return
	end
	if not takes(entry, message) or not fromTaken(entry, message) or not admits(entry, message) then
		return
	end
	local args, first, count = message.args, message.first, message.count
	if message.from ~= nil then
		task.spawn(entry.handler, message.from, table.unpack(args, first, first + count - 1))
	else
		task.spawn(entry.handler, table.unpack(args, first, first + count - 1))
	end
end

local function deliver(inbox, message)
	local name = message.name
	local handlers = inbox.handlers[name]
	if handlers then
		for _, entry in handlers do
			run(entry, message)
		end
		return
	end
	-- A plain message needs no key to send, so it is not held: it could fill
	-- what waits for every player's tagged ones
	if message.plain then
		return
	end
	local from = message.from or false
	local held = inbox.held[from] or 0
	if held >= HOLD_LIMIT then
		if not inbox.full[from] then
			inbox.full[from] = true
			warn(("[bridge] %d messages%s wait for handlers, so '%s' and those after it are dropped"):format(
				HOLD_LIMIT, if from then " from " .. from.Name else "", name))
		end
		return
	end
	inbox.held[from] = held + 1
	table.insert(inbox.waiting, message)
	if not inbox.noted[name] then
		inbox.noted[name] = true
		task.delay(UNHANDLED_AFTER, function()
			if not inbox.handlers[name] then
				warn(("[bridge] nothing handles '%s'"):format(name))
			end
		end)
	end
end

local function listen(inbox, what, name, handler, options)
	local entry = newEntry(what, name, handler, options)
	local handlers = inbox.handlers[name]
	if handlers then
		table.insert(handlers, entry)
		return
	end
	inbox.handlers[name] = { entry }
	-- What waited for it, taken out before any of it runs: a handler that listens
	-- for another name as it runs finds the queue as it is now
	local due, still = {}, {}
	for _, message in inbox.waiting do
		table.insert(if message.name == name then due else still, message)
	end
	inbox.waiting = still
	for _, message in due do
		local from = message.from or false
		local held = inbox.held[from] - 1
		inbox.held[from] = if held > 0 then held else nil
		inbox.full[from] = nil
	end
	for _, message in due do
		run(entry, message)
	end
end

-- A player gone: what of theirs waits is let go
local function forget(inbox, player)
	if not inbox.held[player] then
		return
	end
	local still = {}
	for _, message in inbox.waiting do
		if message.from ~= player then
			table.insert(still, message)
		end
	end
	inbox.waiting = still
	inbox.held[player] = nil
	inbox.full[player] = nil
end

local sessions = {}
-- Players who have left: no session is made for them again, and what of theirs
-- is still on the way is dropped
local left = setmetatable({}, { __mode = "k" })
-- A player's session, made at the first need of it; nil once they have left
local function sessionOf(player)
	if left[player] then
		return nil
	end
	local session = sessions[player]
	if not session then
		-- 16 bytes of AES-128 key and 16 of the hash's
		local key = crypto.randomBytes(32)
		-- Packets and invokes are numbered apart, and each honeypot on its own
		session = {
			key = key,
			mac = crypto.universalMac.context(key),
			given = false,
			[PACKET] = 0,
			[INVOKE] = 0,
			[HONEY_EVENT] = 0,
			[HONEY_FUNCTION] = 0,
			-- What the server encrypts to this player, numbered on its own
			[DOWN] = 0,
			gcm = nil,
			-- bridgeRateLimit as a bucket that fills at that rate, up to a second's worth
			tokens = RATE_LIMIT,
			filled = os.clock(),
			warnedRate = false,
			mismatches = 0,
		}
		sessions[player] = session
	end
	return session
end

-- A client's packet, opened: its header, IV and arguments' tag, or nil and why
-- not — "seal" when the bridge did not tag it, "twice" when its number is not
-- past the last
local function open(session, blob, channel)
	if #blob < 44 then
		return nil, "seal"
	end
	local iv = string.sub(blob, 1, 12)
	local text = string.sub(blob, 45)
	if not session.mac.verify(iv .. HEADER_TAG, text, string.sub(blob, 13, 28)) then
		return nil, "seal"
	end
	local kind, _, high, low = string.unpack(">I1I3I4I4", iv)
	if kind ~= channel then
		return nil, "shape"
	end
	local number = high * 4294967296 + low
	if number <= session[channel] then
		return nil, "twice"
	end
	session[channel] = number
	return text, iv, string.sub(blob, 29, 44)
end

local OPEN_FAILURE = {
	seal = "a packet the bridge did not seal",
	twice = "a packet sent twice",
	shape = "a packet out of shape",
}

-- Before any of the crypto, which is what a flood would cost: the session, the
-- rate and the size. Past the rate a packet is dropped, not a breach: the client
-- keeps to half the rate, but the network can bunch packets up. The first drop
-- is warned about. A plain packet comes as a table of names, and its size is the
-- engine's to bound. A packet from a player who has left is dropped. The
-- session, or nil.
local function gate(player, blob)
	if left[player] then
		return nil
	end
	local session = sessions[player]
	if not session or not session.given or (type(blob) ~= "string" and type(blob) ~= "table") then
		breach(player, "a packet without a session")
		return nil
	end
	if RATE_LIMIT > 0 then
		local now = os.clock()
		session.tokens = math.min(RATE_LIMIT, session.tokens + (now - session.filled) * RATE_LIMIT)
		session.filled = now
		if session.tokens < 1 then
			if not session.warnedRate then
				session.warnedRate = true
				warn(("[bridge] %s sent over bridgeRateLimit (%d packets a second), so some are dropped"):format(player.Name, RATE_LIMIT))
			end
			return nil
		end
		session.tokens -= 1
	end
	if MAX_PACKET > 0 and type(blob) == "string" and #blob > MAX_PACKET then
		breach(player, "a packet over bridgeMaxPacket")
		return nil
	end
	return session
end

-- The messages a packet's text holds, or nil when it is out of shape; the second
-- value a breach's reason when it holds one
local function readPacket(text)
	inText, inAt = text, 1
	local ok, kind, messages = pcall(function()
		local kind = r8()
		if kind == BREACH then
			return kind, rraw(r16())
		elseif kind ~= MESSAGES and kind ~= ANSWER_SEALED then
			error("kind", 0)
		end
		local count = r16()
		if count > MAX_MESSAGES then
			error("many", 0)
		end
		local messages = {}
		local first = 1
		for i = 1, count do
			local message = readMessage(first)
			messages[i] = message
			first += message.count
		end
		return kind, messages
	end)
	inText = ""
	if not ok then
		return nil
	end
	return kind, messages
end

-- A packet dropped, warned about the first few times a session does it
local function dropped(session, player, messages, why)
	session.mismatches += 1
	if session.mismatches <= MISMATCH_WARNINGS then
		local first = messages[1]
		warn(("[bridge] a packet from %s%s %s, so it is dropped"):format(
			player.Name, if first then (" ('%s'%s)"):format(first.name, if #messages > 1 then " and others" else "") else "", why))
	end
	return false
end

-- What came beside a packet, against what it said: each Instance where the
-- header names one and of its class (a breach otherwise), each rotation within
-- the tolerance, and the arguments' tag right (dropped otherwise)
local function checkPacket(session, player, messages, iv, tag)
	local parts = table.create(#messages)
	for i, message in messages do
		local ok, bytes, instances, rotations = pcall(encodeArgs, message.args, message.first, message.count, message.size)
		if not ok then
			return dropped(session, player, messages, "is not what it was tagged as")
		end
		for _, entry in instances or {} do
			if message.expected[entry[1]] ~= entry[2].ClassName then
				breach(player, INSTANCES_WRONG)
				return false
			end
		end
		local sealedRotations = message.rotations
		rotations = rotations or {}
		if #rotations ~= #sealedRotations then
			return dropped(session, player, messages, "is not what it was tagged as")
		end
		for j, value in rotations do
			if not (math.abs(value - sealedRotations[j]) <= ROTATION_TOLERANCE) then
				return dropped(session, player, messages, "has a CFrame turned on the way")
			end
		end
		parts[i] = bytes
	end
	if not session.mac.verify(iv .. ARGS_TAG, table.concat(parts), tag) then
		return dropped(session, player, messages, "is not what it was tagged as")
	end
	return true
end

local serverInbox = newInbox()

-- What answers `bridge.invoke`: one handler a name. An invoke that comes before
-- it waits for it, as long as a message would wait to be warned about: up to
-- HOLD_LIMIT of them from each player.
local invokeHandlers = {}
local invokesWaiting = setmetatable({}, { __mode = "k" })

-- Text sealed to one player under their session's own encryption key: its IV,
-- its tag, the ciphertext. The session is made here when the player has yet to
-- ask for its key, so what is sent before then opens once it has. Nil when the
-- player has left.
local function sealFor(player, text)
	local session = sessionOf(player)
	if not session then
		return nil
	end
	if not session.gcm then
		session.gcm = crypto.aesGcm.context(downKey(session.key))
	end
	session[DOWN] += 1
	local sealed = session.gcm.encrypt(text, { iv = ivOf(DOWN, session[DOWN]) })
	return sealed.iv .. sealed.tag .. sealed.ciphertext
end

local function onPacket(player, blob, ...)
	local session = gate(player, blob)
	if not session then
		return
	end
	-- Plain: no tag to check, so each message goes to the handlers that take them
	if type(blob) == "table" then
		local messages = plainMessages(blob, table.pack(...))
		if not messages then
			breach(player, "a packet out of shape")
			return
		end
		if revoked[player] then
			return
		end
		for _, message in messages do
			message.from = player
			message.plain = true
			deliver(serverInbox, message)
		end
		return
	end
	local text, iv, tag = open(session, blob, PACKET)
	if not text then
		breach(player, OPEN_FAILURE[iv])
		return
	end
	local kind, messages = readPacket(text)
	if not kind or kind == ANSWER_SEALED then
		breach(player, "a packet out of shape")
		return
	end
	if kind == BREACH then
		breach(player, "client: " .. messages)
		return
	end
	local came = table.pack(...)
	local total, sizes = 0, 0
	for _, message in messages do
		total += message.count
		sizes += message.size
	end
	if MAX_PACKET > 0 and sizes + #blob > MAX_PACKET then
		breach(player, "a packet over bridgeMaxPacket")
		return
	end
	if came.n ~= total then
		dropped(session, player, messages, ("came with %d arguments where it said %d"):format(came.n, total))
		return
	end
	for _, message in messages do
		message.from = player
		message.args = came
	end
	if not checkPacket(session, player, messages, iv, tag) or revoked[player] then
		return
	end
	for _, message in messages do
		deliver(serverInbox, message)
	end
end

-- An invoke's answer: true and what the handler returned, or false and why not.
-- Why is the bridge's own words: a handler's error stays on the server. `verify`
-- checks a tagged invoke's arguments once its handler takes it; `encrypt` seals
-- the answer, which then comes as true, the sealed text and what goes beside it.
local function answerInvoke(player, message, verify, encrypt)
	local name = message.name
	local entry = invokeHandlers[name]
	-- A plain invoke needs no key, so it does not wait: it could hold up every
	-- player's tagged ones
	if not entry and message.plain then
		return false, "has no handler on the server"
	end
	if not entry then
		local waiting = invokesWaiting[player] or 0
		if waiting >= HOLD_LIMIT then
			return false, "found no handler, with too many invokes waiting"
		end
		invokesWaiting[player] = waiting + 1
		local waited = 0
		while not invokeHandlers[name] and waited < UNHANDLED_AFTER do
			waited += task.wait(0.1)
		end
		waiting = invokesWaiting[player] - 1
		invokesWaiting[player] = if waiting > 0 then waiting else nil
		entry = invokeHandlers[name]
		if not entry then
			warn(("[bridge] nothing answers the invoke '%s'"):format(name))
			return false, "has no handler on the server"
		end
	end
	if not takes(entry, message) then
		return false, "was sent plain, and its handler takes only tagged invokes"
	end
	if not fromTaken(entry, message) then
		return false, "was refused by the server"
	end
	if not admits(entry, message) then
		return false, "is over its handler's limits"
	end
	if verify and not verify() then
		return false, "was not what it was tagged as"
	end
	local came = message.args
	local results = table.pack(pcall(entry.handler, player, table.unpack(came, 1, message.count)))
	if not results[1] then
		warn(("[bridge] the handler of the invoke '%s' failed: %s"):format(name, tostring(results[2])))
		return false, "failed on the server"
	end
	local copied, answer = pcall(copyArgs, results.n - 1, table.unpack(results, 2, results.n))
	if not copied then
		warn(("[bridge] the answer to the invoke '%s' could not be sent: %s"):format(name, tostring(answer)))
		return false, "had an answer the bridge could not send"
	end
	if encrypt then
		local sealedOk, bytes, beside = pcall(sealedMessage, name, answer, answer.n)
		if not sealedOk then
			warn(("[bridge] the answer to the invoke '%s' could not be sent: %s"):format(name, tostring(bytes)))
			return false, "had an answer the bridge could not send"
		end
		-- The player may have left while the handler ran
		local sealed = sealFor(player, string.pack("<I2", 1) .. bytes)
		if not sealed then
			return false, "had no one to answer"
		end
		return true, sealed, table.unpack(beside, 1, beside.n)
	end
	return true, table.unpack(answer, 1, answer.n)
end

local function onInvoke(player, blob, ...)
	local session = gate(player, blob)
	if not session then
		return nil
	end
	local came = table.pack(...)
	-- Plain: its name, its argument count, and whether the answer is encrypted
	if type(blob) == "table" then
		local name, count, encrypt = blob[1], blob[2], blob[3]
		if #blob ~= 3 or type(name) ~= "string" or count ~= came.n or type(encrypt) ~= "boolean" then
			breach(player, "a packet out of shape")
			return nil
		end
		if revoked[player] then
			return false, "was refused by the server"
		end
		return answerInvoke(player, { name = name, args = came, first = 1, count = came.n, from = player, plain = true }, nil, encrypt)
	end
	local text, iv, tag = open(session, blob, INVOKE)
	if not text then
		breach(player, OPEN_FAILURE[iv])
		return nil
	end
	local kind, messages = readPacket(text)
	if (kind ~= MESSAGES and kind ~= ANSWER_SEALED) or #messages ~= 1 then
		breach(player, "a packet out of shape")
		return nil
	end
	local message = messages[1]
	-- Counted as a packet's are: its declared size, with the header and tags
	if MAX_PACKET > 0 and message.size + #blob > MAX_PACKET then
		breach(player, "a packet over bridgeMaxPacket")
		return nil
	end
	if came.n ~= message.count then
		return false, "was not what it was tagged as"
	end
	message.from = player
	message.args = came
	if revoked[player] then
		checkPacket(session, player, messages, iv, tag)
		return false, "was refused by the server"
	end
	return answerInvoke(player, message, function()
		return checkPacket(session, player, messages, iv, tag)
	end, kind == ANSWER_SEALED)
end

-- A honeypot fired by the game's own client: the next number on its count is let
-- be; anything else — a blob the bridge did not seal, a number not past the
-- last — is someone firing what they saw
local function honeypot(player, blob, channel, touched)
	if left[player] then
		return
	end
	local session = sessions[player]
	if not session or not session.given or type(blob) ~= "string" or #blob > 512 then
		breach(player, touched)
		return
	end
	local text, why = open(session, blob, channel)
	if not text then
		breach(player, if why == "twice" then "replayed a honeypot" else touched)
	end
end

-- What the server sends this frame, in order: `to` a player, or false for all
local serverOutbox = {}

local function queueServer(what, to, first, ...)
	local name, options = sendOptions(what, first, SERVER_OPTIONS)
	local n = select("#", ...)
	if n > MAX_ARGS then
		error(("bridge.%s: '%s' has %d arguments, over %d"):format(what, name, n, MAX_ARGS), 3)
	end
	local ok, args = pcall(copyArgs, n, ...)
	if not ok then
		error(("bridge.%s('%s'): %s"):format(what, name, tostring(args)), 3)
	end
	local message = { to = to, name = name, args = args, n = n }
	-- Encrypted: its bytes made now, from the copy, and sealed to each player as
	-- it goes
	if options and options.encrypt then
		local sealedOk, bytes, beside = pcall(sealedMessage, name, args, n)
		if not sealedOk then
			error(("bridge.%s('%s'): %s"):format(what, name, tostring(bytes)), 3)
		end
		message.bytes, message.beside = bytes, beside
	end
	table.insert(serverOutbox, message)
end

local packetRemote

-- A run as it goes to `player`, or to everyone when nil: plain in one remote
-- call, encrypted in one a player, each under that player's key
local function fireRun(player, run)
	if not run[1].beside then
		local flat = flatten(run)
		if player then
			packetRemote:FireClient(player, namesOf(run), table.unpack(flat, 1, flat.n))
		else
			packetRemote:FireAllClients(namesOf(run), table.unpack(flat, 1, flat.n))
		end
		return
	end
	local parts = table.create(#run + 1)
	parts[1] = string.pack("<I2", #run)
	local beside = { n = 0 }
	for i, message in run do
		parts[i + 1] = message.bytes
		table.move(message.beside, 1, message.beside.n, beside.n + 1, beside)
		beside.n += message.beside.n
	end
	local text = table.concat(parts)
	for _, target in if player then { player } else Players:GetPlayers() do
		local sealed = sealFor(target, text)
		if sealed then
			packetRemote:FireClient(target, sealed, table.unpack(beside, 1, beside.n))
		end
	end
end

local function flushServer()
	if #serverOutbox == 0 then
		return
	end
	local queued = serverOutbox
	serverOutbox = {}
	local everyone = true
	for _, message in queued do
		if message.to then
			everyone = false
			break
		end
	end
	if everyone then
		for _, packet in runs(queued, false) do
			fireRun(nil, packet)
		end
		return
	end
	-- One packet a player, still in the order they were sent
	for _, player in Players:GetPlayers() do
		local own = {}
		for _, message in queued do
			if not message.to or message.to == player then
				table.insert(own, message)
			end
		end
		for _, packet in runs(own, false) do
			fireRun(player, packet)
		end
	end
end

local clientMac
local remotes = {}
local numbers = { [PACKET] = 0, [INVOKE] = 0, [HONEY_EVENT] = 0, [HONEY_FUNCTION] = 0 }
-- Packets until the next honeypot, of each kind
local honeyIn = { [HONEY_EVENT] = 0, [HONEY_FUNCTION] = 0 }

local clientOutbox = {}

-- The client keeps to half of bridgeRateLimit, as a bucket that fills at that
-- rate up to a second's worth: a packet past it waits for the next frame, joined
-- to that frame's, so a client running faster than the limit loses nothing. The
-- other half is room for packets the network bunches up on the way.
local PACE = math.max(RATE_LIMIT / 2, 1)
local paceTokens, paceFilled = PACE, os.clock()

local function slot()
	if RATE_LIMIT <= 0 then
		return true
	end
	local now = os.clock()
	paceTokens = math.min(PACE, paceTokens + (now - paceFilled) * PACE)
	paceFilled = now
	if paceTokens < 1 then
		return false
	end
	paceTokens -= 1
	return true
end

local function nextNumber(channel)
	numbers[channel] += 1
	return numbers[channel]
end

-- A honeypot's next number, tagged, with as much padding as a packet might have;
-- or nil when this packet goes without one
local function honey(channel)
	if not remotes[channel] then
		return nil
	end
	honeyIn[channel] -= 1
	if honeyIn[channel] > 0 then
		return nil
	end
	honeyIn[channel] = math.random(1, HONEY_EVERY * 2 - 1)
	local padding = string.rep("\0", math.random(8, 64))
	return seal(clientMac, channel, nextNumber(channel), string.char(HONEY) .. padding, "")
end

-- The packet remote fired with its arguments, and the event honeypot beside it now
-- and then
local function fire(blob, flat)
	remotes[PACKET]:FireServer(blob, table.unpack(flat, 1, flat.n))
	local beside = honey(HONEY_EVENT)
	if beside then
		remotes[HONEY_EVENT]:FireServer(beside)
	end
end

local function packetText(run, kind)
	begin()
	u8(kind or MESSAGES)
	u16(#run)
	for _, message in run do
		writeMessage(message)
	end
	return written()
end

-- One packet for the frame, or as few as fit under bridgeMaxPacket and the caps;
-- what was asked to go plain in packets of its own, untagged, between them in the
-- order it was sent. Past the pace, the rest waits for the next frame: false then.
local function flushClient()
	if #clientOutbox == 0 or not clientMac then
		return true
	end
	local queued = clientOutbox
	clientOutbox = {}
	local packets = runs(queued, true)
	for i, packet in packets do
		if not slot() then
			local rest = {}
			for j = i, #packets do
				table.move(packets[j], 1, #packets[j], #rest + 1, rest)
			end
			clientOutbox = rest
			return false
		end
		local flat = flatten(packet)
		if packet[1].plain then
			remotes[PACKET]:FireServer(namesOf(packet), table.unpack(flat, 1, flat.n))
		else
			fire(seal(clientMac, PACKET, nextNumber(PACKET), packetText(packet), argsOf(packet)), flat)
		end
	end
	return true
end

local function reportBreach(reason)
	if clientMac and remotes[PACKET] then
		pcall(function()
			begin()
			u8(BREACH)
			str16(string.sub(reason, 1, 1000))
			fire(seal(clientMac, PACKET, nextNumber(PACKET), written(), ""), { n = 0 })
		end)
	end
end

local clientInbox = newInbox()

-- The session's key, and the context its encrypted messages open with, made at
-- the first of them
local clientKey, clientGcm

-- What the server sealed, opened: its messages, or nil when it does not open
local function openSealed(blob, beside)
	if not clientKey or type(blob) ~= "string" or #blob < 28 then
		return nil
	end
	if not clientGcm then
		clientGcm = crypto.aesGcm.context(downKey(clientKey))
	end
	local text = clientGcm.decrypt({ iv = string.sub(blob, 1, 12), tag = string.sub(blob, 13, 28), ciphertext = string.sub(blob, 29) })
	if not text then
		return nil
	end
	return readSealed(text, beside)
end

local function onClientPacket(names, ...)
	local messages
	if type(names) == "string" then
		messages = openSealed(names, table.pack(...))
	else
		messages = plainMessages(names, table.pack(...))
	end
	if not messages then
		warn("[bridge] the server sent a packet the bridge could not read")
		return
	end
	for _, message in messages do
		deliver(clientInbox, message)
	end
end

-- A message, made where it is sent: an error there when it cannot go. Plain, it
-- is copied and no more; tagged, encoded and its size checked too.
local function clientMessage(what, allowed, place, first, ...)
	if not clientMac then
		error("bridge: the server gave this client no key", 3)
	end
	local name, options = sendOptions(what, first, allowed)
	local n = select("#", ...)
	if n > MAX_ARGS then
		error(("bridge.%s: '%s' has %d arguments, over %d"):format(what, name, n, MAX_ARGS), 3)
	end
	local plain = options ~= nil and options.plain == true
	local ok, made
	if plain then
		ok, made = pcall(copyArgs, n, ...)
		if ok then
			made = { name = name, args = made, n = n, plain = true }
		end
	else
		ok, made = pcall(newMessage, name, n, ...)
	end
	if not ok then
		error(("bridge.%s('%s'): %s"):format(what, name, tostring(made)), 3)
	end
	if not plain and MAX_PACKET > 0 and packetSize(made.size + made.header) > MAX_PACKET then
		error(("bridge.%s: '%s' is %d bytes, over bridgeMaxPacket"):format(what, name, packetSize(made.size + made.header)), 3)
	end
	made.encrypt = options ~= nil and options.encrypt == true
	made.place = place
	return made
end

-- A handle's send and invoke, for the file at `place`: what they send says so
local function sendFrom(place)
	return function(first, ...)
		table.insert(clientOutbox, clientMessage("send", SEND_OPTIONS, place, first, ...))
	end
end

-- The server's handler of that name, called and waited for: what it returned, or
-- an error saying why there is nothing
local function invokeFrom(place)
	return function(first, ...)
		local message = clientMessage("invoke", INVOKE_OPTIONS, place, first, ...)
		local name = message.name
		-- What was sent before it goes first, and the invoke, a packet too, keeps the pace
		while not (flushClient() and slot()) do
			task.wait()
		end
		local results
		if message.plain then
			results = table.pack(remotes[INVOKE]:InvokeServer({ name, message.n, message.encrypt }, table.unpack(message.args, 1, message.n)))
		else
			local blob = seal(clientMac, INVOKE, nextNumber(INVOKE), packetText({ message }, if message.encrypt then ANSWER_SEALED else MESSAGES), message.bytes)
			-- Its honeypot, now and then, on a thread of its own so the invoke waits for one answer
			local beside = honey(HONEY_FUNCTION)
			if beside then
				task.spawn(remotes[HONEY_FUNCTION].InvokeServer, remotes[HONEY_FUNCTION], beside)
			end
			results = table.pack(remotes[INVOKE]:InvokeServer(blob, table.unpack(message.args, 1, message.n)))
		end
		if results[1] ~= true then
			error(("bridge.invoke: '%s' %s"):format(name, if type(results[2]) == "string" then results[2] else "was refused by the server"), 2)
		end
		if message.encrypt then
			local opened = openSealed(results[2], table.pack(table.unpack(results, 3, results.n)))
			local answer = opened and opened[1]
			if not answer or #opened ~= 1 then
				error(("bridge.invoke: '%s' had an encrypted answer that did not open"):format(name), 2)
			end
			return table.unpack(answer.args, 1, answer.count)
		end
		return table.unpack(results, 2, results.n)
	end
end

if IS_SERVER then
	return {
		-- The remotes, made by the glue: the packets come here
		serve = function(packet)
			packetRemote = packet
			RunService.Heartbeat:Connect(flushServer)
			Players.PlayerRemoving:Connect(function(player)
				sessions[player] = nil
				left[player] = true
				forget(serverInbox, player)
			end)
		end,
		-- The key, once per player: nil and true when given already, nil and
		-- false when the player has left
		giveKey = function(player)
			local session = sessionOf(player)
			if not session then
				return nil, false
			end
			if session.given then
				return nil, true
			end
			session.given = true
			return session.key
		end,
		-- A breach: nothing more from this player is delivered or answered
		revoke = function(player)
			revoked[player] = true
		end,
		onPacket = onPacket,
		onInvoke = onInvoke,
		onHoneyEvent = function(player, blob)
			honeypot(player, blob, HONEY_EVENT, "fired a decoy")
		end,
		onHoneyFunction = function(player, blob)
			honeypot(player, blob, HONEY_FUNCTION, "invoked a decoy")
			return nil
		end,
		onServer = function(name, handler, options)
			listen(serverInbox, "onServer", name, handler, options)
		end,
		sendTo = function(player, name, ...)
			queueServer("sendTo", player, name, ...)
		end,
		sendAll = function(name, ...)
			queueServer("sendAll", false, name, ...)
		end,
		registerInvoke = function(name, handler, options)
			local entry = newEntry("onInvoke", name, handler, options)
			if invokeHandlers[name] then
				error(("bridge.onInvoke: '%s' already has a handler, and an invoke has one answer"):format(name), 2)
			end
			invokeHandlers[name] = entry
		end,
	}
end

return {
	-- The remotes found and the key given: from here the client sends
	start = function(found, key)
		remotes[PACKET] = found.packet
		remotes[INVOKE] = found.invoke
		remotes[HONEY_EVENT] = found.honeyEvent
		remotes[HONEY_FUNCTION] = found.honeyFunction
		honeyIn[HONEY_EVENT] = math.random(1, HONEY_EVERY * 2 - 1)
		honeyIn[HONEY_FUNCTION] = math.random(1, HONEY_EVERY * 2 - 1)
		if type(key) == "string" and #key == 32 then
			clientMac = crypto.universalMac.context(key)
			clientKey = key
		end
		found.packet.OnClientEvent:Connect(onClientPacket)
		RunService.Heartbeat:Connect(flushClient)
	end,
	reportBreach = reportBreach,
	-- A claimed file's send and invoke, each message carrying its place's number:
	-- 0 for a place this build did not list, which no `allowFrom` takes
	bind = function(path)
		local place = placeNumber[path] or 0
		return sendFrom(place), invokeFrom(place)
	end,
	onClient = function(name, handler, options)
		listen(clientInbox, "onClient", name, handler, options)
	end,
}

end
