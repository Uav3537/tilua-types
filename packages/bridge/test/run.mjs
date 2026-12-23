// The bridge module, run as the game would run it — once as the server, once as
// the client — over test/mock.luau's fake network, then attacked the way an
// executor that can only `require` and fire remotes would. Run with
// `--obfuscated` to do it all again on the obfuscated module.
import { execFileSync } from "node:child_process"
import { createHmac } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { bridgeDevelopingSource, bridgeSource, obfuscateBridge } from "../generate.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const secret = "5e".repeat(32)
const token = place => createHmac("sha256", secret).update(place).digest("hex")
const places = {
    server: "ServerScriptService/Server/Main",
    shop: "ReplicatedStorage/Shared/Shop",
    main: "StarterPlayer/StarterPlayerScripts/Client/Main.client",
    sprint: "StarterPlayer/StarterCharacterScripts/Sprint",
}

const scenario = `
local results = {}
local function note(key, value)
	table.insert(results, key .. "=" .. tostring(value))
end

asServer()
local serverClaim = loadBridge()
asClient()
local clientClaim = loadBridge()

-- The game's own scripts, as they load: each claims its handle once
asServer()
local server = serverClaim("${places.server}", "${token(places.server)}")
local got = "nothing"
server.onServer("Buy", function(p, item, count, flag)
	got = table.concat({ p.Name, item, tostring(count), tostring(flag) }, ",")
end)
local breaches = {}
server.onBreach(function(_, reason)
	table.insert(breaches, reason)
end)

asClient()
local shop = clientClaim("${places.shop}", "${token(places.shop)}")
local main = clientClaim("${places.main}", "${token(places.main)}")
local toast = "nothing"
main.onClient("Toast", function(text)
	toast = text
end)

shop.send("Buy", "sword", 2, true)
note("sent_in_the_frame", got)
step()
note("server_got", got)
asServer()
server.sendTo(player, "Toast", "bought sword")
step()
asClient()
note("client_got", toast)

-- A script run again, as a clone in PlayerGui or for a new character is; the
-- server's scripts likewise
note("rerun_first", clientClaim("${places.sprint}", "${token(places.sprint)}") ~= nil)
note("rerun_second", clientClaim("${places.sprint}", "${token(places.sprint)}") ~= nil)
asServer()
note("server_claims_twice", serverClaim("${places.server}", "${token(places.server)}") ~= nil)
asClient()

-- What comes before its handler waits for it, and every handler of a name runs
asServer()
server.sendTo(player, "Early", "held", 2)
step()
asClient()
local early, secondHandler = "nothing", 0
main.onClient("Early", function(text, count)
	early = text .. "," .. tostring(count)
end)
main.onClient("Twice", function()
	secondHandler += 1
end)
shop.onClient("Twice", function()
	secondHandler += 1
end)
asServer()
server.sendTo(player, "Twice")
step()
asClient()
note("held_until_handled", early)
note("every_handler_ran", secondHandler)

-- What a handle is: functions alone, frozen, and the module's value a function
note("module_is_function", type(clientClaim) == "function")
note("handle_frozen", table.isfrozen(shop))
local onlyFunctions = true
for _, value in pairs(shop) do
	if type(value) ~= "function" then
		onlyFunctions = false
	end
end
note("handle_only_functions", onlyFunctions)
note("wrong_side_errors", not pcall(server.send, "Buy"))

-- The remotes, as an executor finds them; what it does with them comes later, as
-- the first breach ends what this player's game can send
local packetRemote = fired[1].remote
local holder = moduleScript:FindFirstChildOfClass("Folder")
local captured = fired[1].args[1]
local sameForm = true
for _, child in holder:GetChildren() do
	if not string.match(child.Name, "^%x+$") or #child.Name ~= 24 then
		sameForm = false
	end
end
note("every_name_same_form", sameForm)
local oversend = pcall(shop.send, "Buy", string.rep("x", 70000))
note("send_over_limit_refused", not oversend)
shop.send("Buy", "axe", 1, false)
step()
note("server_got_after", got)

-- What is sent in a frame goes as one packet, in order, either way
local order = {}
asServer()
server.onServer("Order", function(_, n)
	table.insert(order, n)
end)
asClient()
local firedBefore = #fired
for n = 1, 5 do
	shop.send("Order", n)
end
step()
local packetsFired = 0
for i = firedBefore + 1, #fired do
	if fired[i].remote == packetRemote then
		packetsFired += 1
	end
end
note("one_packet_a_frame", packetsFired)
note("batch_in_order", table.concat(order, ","))
local heard = {}
main.onClient("Heard", function(text)
	table.insert(heard, text)
end)
asServer()
local clientFiresBefore = clientFires
server.sendAll("Heard", "a")
server.sendTo(player, "Heard", "b")
server.sendAll("Heard", "c")
step()
note("one_client_packet_a_frame", clientFires - clientFiresBefore)
clientFiresBefore = clientFires
server.sendAll("Heard", "d")
server.sendAll("Heard", "e")
step()
note("one_broadcast_a_frame", clientFires - clientFiresBefore)
note("client_batch_in_order", table.concat(heard, ","))

-- Instances go by reference beside the packet; one the other side has no copy of is nil.
-- Nils between and after the arguments keep their places, and the game's own
-- keys that look like the bridge's marks come through as they were.
local gotPart, gotTable, gotCount, gotLoose, gotNil
asServer()
server.onServer("Place", function(_, a, nested, loose, gap, last, ...)
	gotPart = a
	gotTable = nested
	gotLoose = loose
	gotNil = gap == nil and last == 3
	gotCount = select("#", ...)
end)
asClient()
shop.send("Place", part, { inner = { part }, ["\\1i"] = "kept", ["\\1\\1x"] = "kept too" }, loosePart, nil, 3, nil, nil)
step()
note("instance_found", gotPart == part)
note("instance_nested_found", gotTable ~= nil and gotTable.inner[1] == part)
note("marked_keys_kept", gotTable ~= nil and gotTable["\\1i"] == "kept" and gotTable["\\1\\1x"] == "kept too")
note("instance_lost_is_nil", gotLoose == nil)
note("nil_between_kept", gotNil)
note("trailing_nils_counted", gotCount)
local backPart
main.onClient("Back", function(p)
	backPart = p
end)
asServer()
server.sendTo(player, "Back", part)
step()
note("instance_back_found", backPart == part)

-- Two of one name, and one renamed before it arrives: each is that very Instance,
-- as a remote carries it
local twinA = makeInstance("Part", "Twin", workspaceMock)
local twinB = makeInstance("Part", "Twin", workspaceMock)
local gotTwins
asServer()
server.onServer("Twins", function(_, b, a)
	gotTwins = b == twinB and a == twinA
end)
asClient()
shop.send("Twins", twinB, twinA)
twinB.Name = "Renamed"
step()
note("twins_each_that_one", gotTwins)

-- Past the cap on arguments a packet carries beside it (200: a remote call refuses many more
-- after a table), the frame goes as more packets: 254 each, one message a packet
local manyGot = 0
asServer()
server.onServer("Many", function(_, ...)
	manyGot += select("#", ...)
end)
asClient()
local firedBeforeMany = #fired
for _ = 1, 5 do
	shop.send("Many", table.unpack(table.create(254, part)))
end
step()
local manyPackets = 0
for i = firedBeforeMany + 1, #fired do
	if fired[i].remote == packetRemote then
		manyPackets += 1
	end
end
note("values_split_over_cap", manyPackets .. "," .. manyGot)
note("instances_over_cap_refused", not pcall(shop.send, "Many", table.create(1100, part)))

-- What goes beside a sealed packet, changed on the way: an argument added, a
-- value changed or a CFrame turned is dropped and warned about (an Instance of
-- another class, a breach, comes with the attacks). Only what was not touched
-- arrives.
local swappedGot = 0
asServer()
server.onServer("Swap", function()
	swappedGot += 1
end)
asClient()
local function tampering(change)
	tamper = function(remote, args)
		if remote == packetRemote then
			change(args)
		end
		return args
	end
end
local warningsBeforeTamper = #warnings
tampering(function(args)
	args.n += 1
	args[args.n] = part
end)
shop.send("Swap")
step()
tampering(function(args)
	args[2] = 6
end)
shop.send("Swap", 5)
step()
tampering(function(args)
	args[2] = CFrame.new(0, 0, 0, 0, -1, 0, 1, 0, 0, 0, 0, 1)
end)
shop.send("Swap", CFrame.new(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1))
step()
tamper = nil
shop.send("Swap", part)
step()
note("tampered_refused", swappedGot)
note("tampered_warned", #warnings - warningsBeforeTamper)

-- The copy: what the engine would make of the arguments, made at the call
local rules
asServer()
server.onServer("Rules", function(_, ...)
	rules = table.pack(...)
end)
asClient()
local mutable = { 1, 2, 3 }
shop.send(
	"Rules",
	{ 1, 2, a = 3 },
	{ [1] = "a", [3] = "c" },
	{ [10] = "x", [1.5] = "y", [-1] = "z" },
	setmetatable({ k = 1 }, {}),
	{ f = function() end, a = 1 },
	function() end,
	mutable,
	0 / 0,
	"\\0\\255",
	buffer.fromstring("ab")
)
mutable[1] = 99
step()
local r = rules or {}
note("rule_mixed_sends_array_part", r[1] ~= nil and #r[1] == 2 and r[1].a == nil)
note("rule_sparse_to_its_border", r[2] ~= nil and r[2][1] == "a" and r[2][3] == nil)
note("rule_keys_made_strings", r[3] ~= nil and r[3]["10"] == "x" and r[3]["1"] == "y" and r[3]["-1"] == "z")
note("rule_metatable_dropped", r[4] ~= nil and getmetatable(r[4]) == nil and r[4].k == 1)
note("rule_functions_dropped", r[5] ~= nil and r[5].f == nil and r[5].a == 1 and r[6] == nil and r.n == 10)
note("rule_copied_at_the_call", r[7] ~= nil and r[7][1] == 1)
note("rule_values_exact", r[8] ~= r[8] and r[9] == "\\0\\255" and buffer.tostring(r[10]) == "ab")
note("rule_boolean_key_refused", not pcall(shop.send, "Rules", { [true] = 1 }))
local cyclic = {}
cyclic.self = cyclic
note("rule_cycle_refused", not pcall(shop.send, "Rules", cyclic))
asServer()
note("rule_server_refuses_too", not pcall(server.sendTo, player, "Rules", { [true] = 1 }))
asClient()

-- Roblox's value types go by their components and are made again
local values
asServer()
server.onServer("Values", function(_, ...)
	values = table.pack(...)
end)
asClient()
shop.send(
	"Values",
	Vector3.new(1, 2, 3),
	CFrame.new(1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1),
	{ color = Color3.new(0.5, 0.25, 1), size = UDim2.new(0.5, 10, 1, -4) },
	NumberSequence.new({ NumberSequenceKeypoint.new(0, 1), NumberSequenceKeypoint.new(1, 0, 0.5) }),
	Enum.Material.Plastic,
	{ ["\\1d"] = "a key of the game's" }
)
step()
local v, cf, ui, seq, item, plain = table.unpack(values or {}, 1, 6)
note("vector3_made", typeof(v) == "Vector3" and v.X == 1 and v.Y == 2 and v.Z == 3)
note("cframe_made", typeof(cf) == "CFrame" and math.abs(select(12, cf:GetComponents()) - 1) < 1e-3 and cf.Position.Y == 2)
note("nested_values_made", ui ~= nil and typeof(ui.color) == "Color3" and ui.color.G == 0.25 and typeof(ui.size) == "UDim2" and ui.size.Y.Offset == -4)
note("sequence_made", typeof(seq) == "NumberSequence" and #seq.Keypoints == 2 and seq.Keypoints[2].Envelope == 0.5)
note("enum_item_made", item == Enum.Material.Plastic)
note("datatype_key_kept", plain ~= nil and plain["\\1d"] == "a key of the game's")
local backValue
main.onClient("BackValue", function(value)
	backValue = value
end)
asServer()
server.sendTo(player, "BackValue", Vector3.new(4, 5, 6))
step()
note("value_back_made", typeof(backValue) == "Vector3" and backValue.Z == 6)

-- An invoke: the handler's answer comes back, after what was sent before it
local beforeInvoke = {}
asServer()
server.onServer("First", function(_, n)
	table.insert(beforeInvoke, n)
end)
server.onInvoke("Price", function(p, item, at)
	return { item = item, price = 100, by = p.Name, seen = #beforeInvoke, at = at }
end)
server.onInvoke("Nothing", function() end)
server.onInvoke("Where", function(_, asked)
	return { asked = asked, found = part }
end)
server.onInvoke("Many", function()
	return 1, nil, "three"
end)
server.onInvoke("Fails", function()
	error("the shop is closed")
end)
server.onInvoke("Once", function()
	return "yes"
end, { rateLimit = 1 })
note("second_invoke_handler_refused", not pcall(server.onInvoke, "Price", function() end))
asClient()
shop.send("First", 1)
local answer = shop.invoke("Price", "sword", Vector3.new(1, 2, 3))
note("invoke_answered", answer ~= nil and answer.item == "sword" and answer.price == 100 and answer.by == "P1")
note("invoke_after_what_was_sent", answer ~= nil and answer.seen)
note("invoke_carries_values", answer ~= nil and typeof(answer.at) == "Vector3" and answer.at.Z == 3)
note("invoke_nothing_is_nil", shop.invoke("Nothing") == nil)
local where = shop.invoke("Where", twinA)
note("invoke_carries_instances", where ~= nil and where.asked == twinA and where.found == part)
local a, b, c = shop.invoke("Many")
note("invoke_answers_every_value", a == 1 and b == nil and c == "three" and select("#", shop.invoke("Many")) == 3)
local warningsBeforeInvoke = #warnings
local failed, failure = pcall(shop.invoke, "Fails")
note("invoke_failure_raised", not failed and string.find(tostring(failure), "failed on the server", 1, true) ~= nil)
note("invoke_failure_hides_why", string.find(tostring(failure), "closed", 1, true) == nil)
local unhandled, unhandledWhy = pcall(shop.invoke, "Nobody")
note("invoke_unhandled_raised", not unhandled and string.find(tostring(unhandledWhy), "no handler", 1, true) ~= nil)
note("invoke_problems_warned", #warnings - warningsBeforeInvoke)
local once = shop.invoke("Once")
local twice, twiceWhy = pcall(shop.invoke, "Once")
note("invoke_handler_rate_limit", once == "yes" and not twice and string.find(tostring(twiceWhy), "limits", 1, true) ~= nil)
note("invoke_wrong_side_errors", not pcall(main.onInvoke, "x", function() end))
-- An invoke as an executor saw it, to replay with the attacks
local seen = invokes[#invokes]

-- The honeypots go beside packets and invokes now and then, not every time: what
-- the game sent through them is let be, and the same sent again by someone who
-- saw it is a breach. A honeypot's blob says so in its IV's first byte.
local function honeypotOf(blob, channel)
	return type(blob) == "string" and #blob >= 28 and string.byte(blob, 1) == channel
end
local firedBeforeHoney, invokesBeforeHoney = #fired, #invokes
for n = 1, 20 do
	shop.send("Order", n + 100)
	step()
	shop.invoke("Nothing")
end
local honeyEvents, honeyInvokes = 0, 0
local honeypotEvent, honeypotInvoke
for i = firedBeforeHoney + 1, #fired do
	if honeypotOf(fired[i].args[1], 3) then
		honeyEvents += 1
		honeypotEvent = fired[i]
	end
end
for i = invokesBeforeHoney + 1, #invokes do
	if honeypotOf(invokes[i].args[1], 4) then
		honeyInvokes += 1
		honeypotInvoke = invokes[i]
	end
end
note("honeypots_now_and_then", honeyEvents > 0 and honeyEvents < 20 and honeyInvokes > 0 and honeyInvokes < 20)

-- A handler's own limits: over its rate or its size a message is dropped, and
-- the handler beside it with none still gets it
local limited, unlimited, small = 0, 0, {}
asServer()
server.onServer("Limited", function()
	limited += 1
end, { rateLimit = 2 })
server.onServer("Limited", function()
	unlimited += 1
end)
server.onServer("Small", function(_, text)
	table.insert(small, text)
end, { maxPacket = 20 })
note("bad_options_refused", not pcall(server.onServer, "Bad", function() end, { rateLimit = "fast" }))
asClient()
for _ = 1, 5 do
	shop.send("Limited")
end
shop.send("Small", "short")
shop.send("Small", string.rep("long", 20))
local warningsBefore = #warnings
step()
note("handler_rate_limit", limited .. "," .. unlimited)
note("handler_max_packet", table.concat(small, ","))
note("handler_max_packet_warns_once", #warnings - warningsBefore)
table.clear(warnings)
local clientLimited = 0
main.onClient("Spam", function()
	clientLimited += 1
end, { rateLimit = 1 })
asServer()
server.sendTo(player, "Spam")
server.sendTo(player, "Spam")
step()
note("client_handler_rate_limit", clientLimited)
asClient()

-- A send can go plain: untagged, in packets of its own, between the tagged ones in
-- the order they were sent. Only a handler that takes plain ones gets it; another
-- drops it and says so once.
local plainGot, strictGot = {}, 0
asServer()
server.onServer("Move", function(p, at, n)
	table.insert(plainGot, p.Name .. "," .. tostring(at == part) .. "," .. tostring(n))
end, { allowPlain = true })
server.onServer("Strict", function()
	strictGot += 1
end)
note("allow_plain_is_boolean", not pcall(server.onServer, "Bad", function() end, { allowPlain = 1 }))
asClient()
local firedBeforePlain, warningsBeforePlain = #fired, #warnings
shop.send({ name = "Move", plain = true }, part, 1)
shop.send("Move", part, 2)
shop.send({ name = "Move", plain = true }, part, 3)
shop.send({ name = "Strict", plain = true })
shop.send({ name = "Strict", plain = true })
shop.send("Strict")
step()
note("plain_delivered_in_order", table.concat(plainGot, "|"))
note("plain_refused_by_strict_handler", strictGot)
note("plain_refused_warned_once", #warnings - warningsBeforePlain)
local packetsWithPlain, untagged = 0, 0
for i = firedBeforePlain + 1, #fired do
	if fired[i].remote == packetRemote then
		packetsWithPlain += 1
		if type(fired[i].args[1]) == "table" then
			untagged += 1
		end
	end
end
note("plain_packets_apart", packetsWithPlain .. "," .. untagged)
note("bad_send_options_refused", not pcall(shop.send, { name = "Move", encrypt = true })
	and not pcall(shop.send, { name = "Move", plain = "yes" })
	and not pcall(shop.send, { plain = true })
	and not pcall(shop.send, 5))

-- Plain packets an executor fires itself reach only what takes plain ones, wait
-- for no handler (one that miscounts its arguments, a breach, comes with the attacks)
packetRemote:FireServer({ "Strict", 0 })
packetRemote:FireServer({ "Later", 0 })
asServer()
local laterGot = 0
server.onServer("Later", function()
	laterGot += 1
end, { allowPlain = true })
asClient()
note("plain_not_held", laterGot == 0 and strictGot == 1)

-- A server's send can go encrypted: the names and every value that is bytes
-- sealed to each player, Instances and Roblox's types beside as ever
local sealedGot = {}
main.onClient("Secret", function(...)
	table.insert(sealedGot, table.pack(...))
end)
asServer()
local toClientsBefore = #toClients
server.sendTo(player, { name = "Secret", encrypt = true }, "code", part, { inner = { part, 2 }, at = Vector3.new(1, 2, 3) }, nil, buffer.fromstring("b"), loosePart)
server.sendTo(player, "Heard", "between")
server.sendAll({ name = "Secret", encrypt = true }, "to all")
note("bad_server_options_refused", not pcall(server.sendTo, player, { name = "Secret", plain = true }))
step()
asClient()
local s = sealedGot[1]
note("encrypted_arrives", s ~= nil and s.n == 6 and s[1] == "code" and s[2] == part
	and s[3].inner[1] == part and s[3].inner[2] == 2 and typeof(s[3].at) == "Vector3" and s[3].at.Z == 3
	and s[4] == nil and buffer.tostring(s[5]) == "b" and s[6] == nil)
note("encrypted_to_all_arrives", sealedGot[2] ~= nil and sealedGot[2][1] == "to all")
note("encrypted_in_order", #sealedGot == 2 and heard[#heard] == "between")
local hidden = true
for i = toClientsBefore + 1, #toClients do
	local first = toClients[i][1]
	if type(first) == "string" and (string.find(first, "Secret", 1, true) or string.find(first, "code", 1, true) or string.find(first, "to all", 1, true)) then
		hidden = false
	end
end
note("encrypted_hidden", hidden and #toClients - toClientsBefore == 3)

-- An invoke can go plain, have its answer encrypted, or both
asServer()
server.onInvoke("PlainPrice", function(_, item)
	return item .. "=5", part
end, { allowPlain = true })
asClient()
local pa, pb = shop.invoke({ name = "PlainPrice", plain = true }, "gem")
note("plain_invoke_answered", pa == "gem=5" and pb == part)
local strictInvoke, strictWhy = pcall(shop.invoke, { name = "Price", plain = true }, "sword")
note("plain_invoke_refused_by_strict", not strictInvoke and string.find(tostring(strictWhy), "plain", 1, true) ~= nil)
local nobodyInvoke, nobodyWhy = pcall(shop.invoke, { name = "NobodyPlain", plain = true })
note("plain_invoke_does_not_wait", not nobodyInvoke and string.find(tostring(nobodyWhy), "no handler", 1, true) ~= nil)
local ea = shop.invoke({ name = "Price", encrypt = true }, "sword", Vector3.new(1, 2, 3))
note("encrypted_answer", ea ~= nil and ea.item == "sword" and ea.price == 100 and typeof(ea.at) == "Vector3")
local e1, e2, e3 = shop.invoke({ name = "PlainPrice", plain = true, encrypt = true }, "ore")
note("plain_invoke_encrypted_answer", e1 == "ore=5" and e2 == part and e3 == nil)
local multi = table.pack(shop.invoke({ name = "Many", encrypt = true }))
note("encrypted_answer_every_value", multi.n == 3 and multi[1] == 1 and multi[2] == nil and multi[3] == "three")

-- The executor, running late: it can require the module and fire what it finds.
-- The first breach ends what this player sends: each after it is still caught.
note("made_up_token_handle", clientClaim("ReplicatedStorage/Shared/Other", string.rep("0", 64)) ~= nil)
packetRemote:FireServer("not a sealed packet")
packetRemote:FireServer(captured)
local invoked, gaveSomething = 0, 0
for _, child in holder:GetChildren() do
	if child.ClassName == "RemoteFunction" then
		invoked += 1
		if child:InvokeServer() ~= nil then
			gaveSomething += 1
		end
	elseif child ~= packetRemote then
		child:FireServer("anything")
	end
end
note("functions_invoked", invoked)
note("functions_that_gave_something", gaveSomething)
-- Over the size is a breach, before the crypto
packetRemote:FireServer(string.rep("A", 70000))
-- A plain packet whose names miscount its arguments
packetRemote:FireServer({ "Move", 1 })
-- An Instance of another class beside a sealed packet
tampering(function(args)
	args[2] = makeInstance("Model", "Other", workspaceMock)
end)
shop.send("Swap", part)
step()
tamper = nil
-- An invoke replayed is a packet sent twice
seen.remote:InvokeServer(table.unpack(seen.args, 1, seen.args.n))
-- What the game sent through the honeypots, sent again; the game's own after it
-- is let be
local breachesBeforeHoney = #breaches
honeypotEvent.remote:FireServer(table.unpack(honeypotEvent.args, 1, honeypotEvent.args.n))
honeypotInvoke.remote:InvokeServer(table.unpack(honeypotInvoke.args, 1, honeypotInvoke.args.n))
note("honeypot_replays_caught", #breaches - breachesBeforeHoney)
local breachesAfterReplay = #breaches
for _ = 1, 8 do
	shop.send("Order", 6)
	step()
	pcall(shop.invoke, "Nothing")
end
note("honeypot_goes_on_after", #breaches == breachesAfterReplay)
-- And nothing of the game's own is delivered or answered any more
shop.send("Buy", "bow", 3, true)
step()
note("revoked_not_delivered", got == "P1,axe,1,false" and swappedGot == 1)
local revokedInvoke, revokedWhy = pcall(shop.invoke, "Nothing")
note("revoked_not_answered", not revokedInvoke and string.find(tostring(revokedWhy), "refused", 1, true) ~= nil)
local plainBefore = #plainGot
shop.send({ name = "Move", plain = true }, part, 4)
step()
note("revoked_plain_not_delivered", #plainGot == plainBefore)

-- The module again in this VM's place, as an Actor would run it
local actor, said = pcall(loadBridge)
note("second_vm_says_so", not actor and string.find(tostring(said), "Actor", 1, true) ~= nil)
asServer()
local serverActor, serverSaid = pcall(loadBridge)
note("second_server_vm_says_so", not serverActor and string.find(tostring(serverSaid), "Actor", 1, true) ~= nil)

-- Past the rate: with the window full, the rest is dropped and costs nothing
asClient()
local countBefore = #breaches
for _ = 1, 500 do
	packetRemote:FireServer("not a sealed packet")
end
note("rate_limit_drops", #breaches - countBefore < 500)
while #breaches > countBefore do
	table.remove(breaches)
end

-- A client that loads before the server finds the remotes when they come
moduleScript = newModuleScript()
asClient()
local lateClaim
local waiting = coroutine.create(function()
	lateClaim = loadBridge()
end)
coroutine.resume(waiting)
note("client_first_waits", lateClaim == nil)
asServer()
loadBridge()
note("client_first_found", type(lateClaim) == "function")

-- With no onBreach: a ban for good, alts too, once, and only after the grace
runDelayed()
local function serverWithNoHandler()
	moduleScript = newModuleScript()
	asServer()
	local claim = loadBridge()
	return moduleScript:FindFirstChildOfClass("Folder"), claim
end
local function fireDecoys(folder)
	for _, child in folder:GetChildren() do
		if child.ClassName == "RemoteEvent" and child.Name ~= "" then
			pcall(child.FireServer, child, "anything")
		end
	end
end
local folder = serverWithNoHandler()
fireDecoys(folder)
note("ban_waits_for_grace", #bans == 0)
runDelayed()
local issued = bans[1]
note("ban_once", #bans)
note("ban_forever_with_alts", issued ~= nil and issued.Duration == -1 and issued.ExcludeAltAccounts == false and issued.UserIds[1] == 1)

-- A handler that arrives during the grace takes it instead
local handled = 0
local lateFolder, lateClaim2 = serverWithNoHandler()
fireDecoys(lateFolder)
lateClaim2("${places.server}", "${token(places.server)}").onBreach(function()
	handled += 1
end)
local bansBefore = #bans
runDelayed()
note("late_handler_took_it", handled > 0 and #bans == bansBefore)

-- A ban that fails is a kick; in Studio it is a kick, and no ban
banFails = true
player.Parent = playersService
fireDecoys((serverWithNoHandler()))
runDelayed()
banFails = false
note("failed_ban_kicks", #kicked)
studio = true
bansBefore = #bans
fireDecoys((serverWithNoHandler()))
runDelayed()
studio = false
note("studio_kicks", #bans == bansBefore and #kicked == 2)
table.clear(kicked)
table.clear(warnings)
moduleScript = newModuleScript()
asServer()
loadBridge()
local holderForNames = moduleScript:FindFirstChildOfClass("Folder")

-- Another server: no name carries over, and a client there still finds the remotes
local function names(folder)
	local out = {}
	for _, child in folder:GetChildren() do
		out[child.Name] = true
	end
	return out
end
local before = names(holder)
local firstFolder = holder.Name
local nextFolder = holderForNames
local carried = nextFolder.Name == firstFolder
for name in names(nextFolder) do
	carried = carried or before[name] == true
end
note("names_carry_over", carried)

-- From here, each on a server and client of its own: a new module, its server's
-- breaches told to the same list. \`loader\` makes the client, the game's own by
-- default.
local function pair(loader)
	moduleScript = newModuleScript()
	asServer()
	local s = loadBridge()("${places.server}", "${token(places.server)}")
	s.onBreach(function(_, reason)
		table.insert(breaches, reason)
	end)
	asClient()
	local c = (loader or loadBridge)()("${places.shop}", "${token(places.shop)}")
	return s, c
end
table.clear(warnings)

-- A client that loads in two VMs at once, both waiting for the server: the second
-- stops at once, and never asks for the key
moduleScript = newModuleScript()
asClient()
local racing = coroutine.create(loadBridge)
coroutine.resume(racing)
local raced, raceSaid = pcall(loadBridge)
local breachesBeforeRace = #breaches
asServer()
loadBridge()("${places.server}", "${token(places.server)}").onBreach(function(_, reason)
	table.insert(breaches, reason)
end)
note("client_race_says_so", not raced and string.find(tostring(raceSaid), "Actor", 1, true) ~= nil)
note("client_race_no_breach", #breaches == breachesBeforeRace and coroutine.status(racing) == "dead")

-- An invoke is held to bridgeMaxPacket as a packet is: a client built without
-- the limit sends one over it, and it is a breach
local bigServer, bigClient = pair(loadLooseBridge)
asServer()
local bigRan = false
bigServer.onInvoke("Big", function()
	bigRan = true
	return "ok"
end)
asClient()
local bigOk = pcall(bigClient.invoke, "Big", string.rep("x", 70000))
note("invoke_over_limit_breach", not bigOk and not bigRan)

-- A plain packet carries at most 256 messages: past that it is a breach, and the
-- game's own over that go as more packets
local s2, c2 = pair()
local moves = 0
asServer()
s2.onServer("Move", function()
	moves += 1
end, { allowPlain = true })
asClient()
c2.send({ name = "Move", plain = true })
step()
local plainRemote = fired[#fired].remote
local firedBeforeSplit = #fired
for _ = 1, 300 do
	c2.send({ name = "Move", plain = true })
end
step()
note("plain_split_over_cap", moves .. "," .. (#fired - firedBeforeSplit))

-- Tables 64 deep go tagged as they go plain, and 65 deep go neither way
local function nested(levels)
	local t = {}
	for _ = 2, levels do
		t = { t }
	end
	return t
end
local deep = 0
asServer()
s2.onServer("Deep", function()
	deep += 1
end, { allowPlain = true })
asClient()
local tagged64 = pcall(c2.send, "Deep", nested(64))
local plain64 = pcall(c2.send, { name = "Deep", plain = true }, nested(64))
step()
note("depth_64_both_ways", tagged64 and plain64 and deep == 2)
note("depth_65_neither", not pcall(c2.send, "Deep", nested(65)) and not pcall(c2.send, { name = "Deep", plain = true }, nested(65)))

-- A handler that listens for another name as it runs: what that one took leaves
-- the queue, so all 256 places are there for what comes next
asServer()
s2.sendTo(player, "Outer")
s2.sendTo(player, "Inner")
step()
asClient()
local innerGot, cs = 0, 0
c2.onClient("Outer", function()
	c2.onClient("Inner", function()
		innerGot += 1
	end)
end)
asServer()
for i = 1, 256 do
	s2.sendTo(player, "Later", i)
end
step()
asClient()
c2.onClient("Later", function()
	cs += 1
end)
note("reentrant_listen_frees_its_place", innerGot .. "," .. cs)

-- A client running at 240 fps, sending every frame: it keeps to half of
-- bridgeRateLimit, joining frames, and every message arrives in order
local ticks = {}
asServer()
s2.onServer("Tick", function(_, n)
	table.insert(ticks, n)
end)
asClient()
local firedBeforeTicks = #fired
for n = 1, 300 do
	c2.send("Tick", n)
	step(1 / 240)
end
for _ = 1, 30 do
	step()
end
local inOrder = #ticks == 300
for i, n in ticks do
	inOrder = inOrder and n == i
end
local tickPackets = 0
for i = firedBeforeTicks + 1, #fired do
	if type(fired[i].args[1]) == "string" and string.byte(fired[i].args[1], 1) == 1 then
		tickPackets += 1
	end
end
note("fast_client_loses_nothing", inOrder)
note("fast_client_paced", tickPackets < 150)
note("fast_client_not_warned", #warnings == 0)

-- An executor's plain packet of 300 messages: a breach, and none of them run
local movesBeforeFlood = moves
local flood = {}
for _ = 1, 300 do
	table.insert(flood, "Move")
	table.insert(flood, 0)
end
plainRemote:FireServer(flood)
note("plain_flood_refused", moves == movesBeforeFlood)

-- One player filling what waits for handlers leaves room for every other's
local p1 = player
local p2 = { Name = "P2", UserId = 2, Kick = p1.Kick, Parent = playersService }
moduleScript = newModuleScript()
asServer()
local s3 = loadBridge()("${places.server}", "${token(places.server)}")
s3.onBreach(function(_, reason)
	table.insert(breaches, reason)
end)
-- A client renames the remotes it found in its own copy of the game alone: here
-- the names are put back between the two
local served = {}
for _, child in moduleScript:FindFirstChildOfClass("Folder"):GetChildren() do
	served[child] = child.Name
end
player = p2
asClient()
local invokesBeforeP2 = #invokes
local c3b = loadBridge()("${places.shop}", "${token(places.shop)}")
local keyRemote = invokes[invokesBeforeP2 + 1].remote
for child, name in served do
	child.Name = name
end
player = p1
local c3 = loadBridge()("${places.shop}", "${token(places.shop)}")
player = p2
for i = 1, 300 do
	c3b.send("Junk" .. i)
end
step()
player = p1
c3.send("Late")
step()
local lateFrom
asServer()
s3.onServer("Late", function(p)
	lateFrom = p.Name
end)
note("hold_is_per_player", lateFrom)
note("hold_full_warned", #warnings)
table.clear(warnings)

-- A player who leaves while their invoke runs: no session made for them again,
-- no key, and what they still send dropped with no breach
s3.onInvoke("Leave", function(p)
	playersService.PlayerRemoving._fire(p)
	return "bye"
end)
player = p2
asClient()
local breachesBeforeLeave = #breaches
local leftOk = pcall(c3b.invoke, { name = "Leave", encrypt = true })
note("left_answer_not_sealed", not leftOk)
note("left_gets_no_key", keyRemote:InvokeServer() == nil)
c3b.send("After")
step()
note("left_no_breach", #breaches == breachesBeforeLeave)
player = p1

-- A handler that takes a name from some files alone, named by path or by the
-- script itself: what another file sends by that name is a breach
do
	local replicated = makeInstance("ReplicatedStorage", "ReplicatedStorage", dataModel)
	local sharedFolder = makeInstance("Folder", "Shared", replicated)
	local shopScript = makeInstance("ModuleScript", "Shop", sharedFolder)
	local starterPlayer = makeInstance("StarterPlayer", "StarterPlayer", dataModel)
	local mainScript = makeInstance("LocalScript", "Main", makeInstance("Folder", "Client", makeInstance("StarterPlayerScripts", "StarterPlayerScripts", starterPlayer)))
	local function fromPair()
		moduleScript = newModuleScript()
		asServer()
		local s = loadBridge()("${places.server}", "${token(places.server)}")
		s.onBreach(function(_, reason)
			table.insert(breaches, reason)
		end)
		asClient()
		local claim = loadBridge()
		return s, claim("${places.shop}", "${token(places.shop)}"), claim("${places.main}", "${token(places.main)}")
	end
	local fs, fShop, fMain = fromPair()
	asServer()
	local onlyGot = {}
	fs.onServer("Only", function(_, n)
		table.insert(onlyGot, n)
	end, { allowFrom = { "ReplicatedStorage/Shared/Shop" } })
	fs.onInvoke("Ask", function()
		return "yes"
	end, { allowFrom = { shopScript, mainScript } })
	local function refused(options)
		return not pcall(fs.onServer, "X", function() end, options)
	end
	note("from_nowhere_refused", refused({ allowFrom = { "ReplicatedStorage/Nowhere" } }))
	note("from_empty_refused", refused({ allowFrom = {} }))
	note("from_not_a_script_refused", refused({ allowFrom = { sharedFolder } }))
	note("from_other_class_refused", refused({ allowFrom = { makeInstance("LocalScript", "Shop", sharedFolder) } }))
	note("from_with_plain_refused", refused({ allowFrom = { shopScript }, allowPlain = true }))
	asClient()
	note("from_on_client_refused", not pcall(fShop.onClient, "X", function() end, { allowFrom = { "ReplicatedStorage/Shared/Shop" } }))
	note("from_invoke_taken", fMain.invoke("Ask") == "yes" and fShop.invoke("Ask") == "yes")
	local breachesBeforeFrom = #breaches
	fShop.send("Only", 1)
	step()
	note("from_taken", table.concat(onlyGot, ",") == "1" and #breaches == breachesBeforeFrom)
	fMain.send("Only", 2)
	fShop.send("Only", 3)
	step()
	note("from_other_breach", #breaches == breachesBeforeFrom + 1 and table.concat(onlyGot, ",") == "1")
	local gs, _, gMain = fromPair()
	asServer()
	gs.onInvoke("Ask", function()
		return "yes"
	end, { allowFrom = { "ReplicatedStorage/Shared/Shop" } })
	asClient()
	note("from_other_invoke_refused", not pcall(gMain.invoke, "Ask"))
end

table.sort(results)
for _, line in results do
	print(line)
end
local counts = {}
for _, reason in breaches do
	counts[reason] = (counts[reason] or 0) + 1
end
local lines = {}
for reason, count in counts do
	table.insert(lines, "breach " .. count .. "x " .. reason)
end
table.sort(lines)
for _, line in lines do
	print(line)
end
print("kicked=" .. #kicked .. " warnings=" .. #warnings)
`

const expected = [
    "allow_plain_is_boolean=true",
    "bad_options_refused=true",
    "bad_send_options_refused=true",
    "bad_server_options_refused=true",
    "ban_forever_with_alts=true",
    "ban_once=1",
    "ban_waits_for_grace=true",
    "batch_in_order=1,2,3,4,5",
    "cframe_made=true",
    "client_batch_in_order=a,b,c,d,e",
    "client_first_found=true",
    "client_first_waits=true",
    "client_got=bought sword",
    "client_handler_rate_limit=1",
    "client_race_no_breach=true",
    "client_race_says_so=true",
    "datatype_key_kept=true",
    "depth_64_both_ways=true",
    "depth_65_neither=true",
    "encrypted_answer=true",
    "encrypted_answer_every_value=true",
    "encrypted_arrives=true",
    "encrypted_hidden=true",
    "encrypted_in_order=true",
    "encrypted_to_all_arrives=true",
    "enum_item_made=true",
    "every_handler_ran=2",
    "every_name_same_form=true",
    "failed_ban_kicks=1",
    "fast_client_loses_nothing=true",
    "fast_client_not_warned=true",
    "fast_client_paced=true",
    "from_empty_refused=true",
    "from_invoke_taken=true",
    "from_not_a_script_refused=true",
    "from_nowhere_refused=true",
    "from_on_client_refused=true",
    "from_other_breach=true",
    "from_other_class_refused=true",
    "from_other_invoke_refused=true",
    "from_taken=true",
    "from_with_plain_refused=true",
    "functions_invoked=6",
    "functions_that_gave_something=0",
    "handle_frozen=true",
    "handle_only_functions=true",
    "handler_max_packet=short",
    "handler_max_packet_warns_once=1",
    "handler_rate_limit=2,5",
    "held_until_handled=held,2",
    "hold_full_warned=1",
    "hold_is_per_player=P1",
    "honeypot_goes_on_after=true",
    "honeypot_replays_caught=2",
    "honeypots_now_and_then=true",
    "instance_back_found=true",
    "instance_found=true",
    "instance_lost_is_nil=true",
    "instance_nested_found=true",
    "instances_over_cap_refused=true",
    "invoke_after_what_was_sent=1",
    "invoke_answered=true",
    "invoke_answers_every_value=true",
    "invoke_carries_instances=true",
    "invoke_carries_values=true",
    "invoke_failure_hides_why=true",
    "invoke_failure_raised=true",
    "invoke_handler_rate_limit=true",
    "invoke_nothing_is_nil=true",
    "invoke_over_limit_breach=true",
    "invoke_problems_warned=2",
    "invoke_unhandled_raised=true",
    "invoke_wrong_side_errors=true",
    "late_handler_took_it=true",
    "left_answer_not_sealed=true",
    "left_gets_no_key=true",
    "left_no_breach=true",
    "made_up_token_handle=false",
    "marked_keys_kept=true",
    "module_is_function=true",
    "names_carry_over=false",
    "nested_values_made=true",
    "nil_between_kept=true",
    "one_broadcast_a_frame=1",
    "one_client_packet_a_frame=1",
    "one_packet_a_frame=1",
    "plain_delivered_in_order=P1,true,1|P1,true,2|P1,true,3",
    "plain_flood_refused=true",
    "plain_invoke_answered=true",
    "plain_invoke_does_not_wait=true",
    "plain_invoke_encrypted_answer=true",
    "plain_invoke_refused_by_strict=true",
    "plain_not_held=true",
    "plain_packets_apart=4,2",
    "plain_refused_by_strict_handler=1",
    "plain_refused_warned_once=1",
    "plain_split_over_cap=301,2",
    "rate_limit_drops=true",
    "reentrant_listen_frees_its_place=1,256",
    "rerun_first=true",
    "rerun_second=true",
    "revoked_not_answered=true",
    "revoked_not_delivered=true",
    "revoked_plain_not_delivered=true",
    "rule_boolean_key_refused=true",
    "rule_copied_at_the_call=true",
    "rule_cycle_refused=true",
    "rule_functions_dropped=true",
    "rule_keys_made_strings=true",
    "rule_metatable_dropped=true",
    "rule_mixed_sends_array_part=true",
    "rule_server_refuses_too=true",
    "rule_sparse_to_its_border=true",
    "rule_values_exact=true",
    "second_invoke_handler_refused=true",
    "second_server_vm_says_so=true",
    "second_vm_says_so=true",
    "send_over_limit_refused=true",
    "sent_in_the_frame=nothing",
    "sequence_made=true",
    "server_claims_twice=true",
    "server_got=P1,sword,2,true",
    "server_got_after=P1,axe,1,false",
    "studio_kicks=true",
    "tampered_refused=1",
    "tampered_warned=3",
    "trailing_nils_counted=2",
    "twins_each_that_one=true",
    "value_back_made=true",
    "values_split_over_cap=5,1270",
    "vector3_made=true",
    "wrong_side_errors=true",
    "breach 1x 'Ask' from StarterPlayer/StarterPlayerScripts/Client/Main.client, which its handler does not take it from",
    "breach 1x 'Only' from StarterPlayer/StarterPlayerScripts/Client/Main.client, which its handler does not take it from",
    "breach 1x Instances that are not what the packet says",
    "breach 1x a packet the bridge did not seal",
    "breach 1x a packet without a session",
    "breach 1x asked for the key twice",
    "breach 1x client: a claim with a token the build did not make",
    "breach 2x a packet out of shape",
    "breach 2x a packet over bridgeMaxPacket",
    "breach 2x a packet sent twice",
    "breach 2x replayed a honeypot",
    "breach 4x fired a decoy",
    "breach 4x invoked a decoy",
    "kicked=0 warnings=0",
]

// A "developing" build: the same traffic and rules, with nothing to hold off an
// executor, and a warning where a live game would ban
const developingScenario = `
local results = {}
local function note(key, value)
	table.insert(results, key .. "=" .. tostring(value))
end

asServer()
local live, failure = pcall(loadBridge)
note("refused_live", not live and string.find(failure, "only runs in Studio", 1, true) ~= nil)
note("nothing_made_live", moduleScript:FindFirstChildOfClass("Folder") == nil)
studio = true
local serverClaim = loadBridge()
asClient()
local clientClaim = loadBridge()

asServer()
local names = {}
for _, remote in moduleScript:FindFirstChildOfClass("Folder"):GetChildren() do
	table.insert(names, remote.Name)
end
table.sort(names)
note("remotes", table.concat(names, ","))
local server = serverClaim("${places.server}")
local got, breached = {}, 0
server.onServer("Buy", function(p, item, place)
	table.insert(got, p.Name .. ":" .. item .. ":" .. typeof(place))
end)
server.onServer("Only", function()
	table.insert(got, "only")
end, { allowFrom = { "${places.shop}" } })
server.onServer("Tagged", function()
	table.insert(got, "tagged")
end)
server.onInvoke("Price", function(_, item)
	return item, 100
end)
server.onBreach(function()
	breached += 1
end)

asClient()
local shop = clientClaim("${places.shop}")
local main = clientClaim("${places.main}")
shop.send("Buy", "sword", part)
shop.send("Buy", "axe", CFrame.new(1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1))
note("before_the_frame", #got)
step()
note("one_packet", #fired)
note("server_got", table.concat(got, " "))
note("invoke", table.concat({ shop.invoke("Price", "sword") }, ","))
note("invoke_encrypted", table.concat({ shop.invoke({ name = "Price", encrypt = true }, "axe") }, ","))

local toasts = {}
main.onClient("Toast", function(text)
	table.insert(toasts, text)
end)
asServer()
server.sendTo(player, "Toast", "plain")
server.sendAll({ name = "Toast", encrypt = true }, "sealed")
step()
asClient()
note("client_got", table.concat(toasts, ","))

-- What the live game refuses is refused, and said once
table.clear(got)
table.clear(warnings)
main.send("Only")
main.send("Only")
step()
shop.send("Only")
step()
note("allow_from", table.concat(got, ","))
note("warned_once", #warnings)
note("says_it_is_a_breach", string.find(warnings[1], "Main.client, which its handler does not take it from. A production build takes this for a breach", 1, true) ~= nil)
table.clear(got)
shop.send({ name = "Tagged", plain = true })
step()
note("plain_dropped", #got)
note("boolean_key_refused", not pcall(shop.send, "Buy", { [true] = 1 }))
note("wrong_side_errors", not pcall(shop.sendAll, "Buy") and not pcall(server.send, "Buy"))
note("same_members", (function()
	for _, name in { "send", "invoke", "onClient", "onServer", "onInvoke", "sendTo", "sendAll", "onBreach" } do
		if type(shop[name]) ~= "function" or type(server[name]) ~= "function" then
			return false
		end
	end
	return true
end)())
note("second_vm_says_so", not pcall(loadBridge))
for _ = 1, 3 do
	runDelayed()
end
note("no_one_punished", #kicked + #bans + breached)
table.sort(results)
for _, line in results do
	print(line)
end
`

const developingExpected = [
    "allow_from=only",
    "before_the_frame=0",
    "boolean_key_refused=true",
    "client_got=plain,sealed",
    "invoke=sword,100",
    "invoke_encrypted=axe,100",
    "no_one_punished=0",
    "nothing_made_live=true",
    "one_packet=1",
    "plain_dropped=0",
    "refused_live=true",
    "remotes=Invoke,Key,Packet",
    "same_members=true",
    "says_it_is_a_breach=true",
    "second_vm_says_so=true",
    "server_got=P1:sword:Instance P1:axe:CFrame",
    "warned_once=1",
    "wrong_side_errors=true",
]

/** @param {string} label @param {string} module @param {string} loose the module built without bridgeMaxPacket, as a client an attacker rebuilt would be */
async function run(label, module, loose, body = scenario, lines = expected) {
    const loader = `function loadBridge()\n\treturn (function(...)\n${module}\nend)()\nend\n`
        + `function loadLooseBridge()\n\treturn (function(...)\n${loose}\nend)()\nend\n`
    const file = join(mkdtempSync(join(tmpdir(), "bridge-run-")), "run.luau")
    writeFileSync(file, `${readFileSync(join(here, "mock.luau"), "utf8")}\n${loader}\n${body}`)
    let output
    const started = Date.now()
    try {
        output = execFileSync("luau", [file], { encoding: "utf8", stdio: "pipe" }).trim().split(/\r?\n/)
        console.log(`     ran in ${Date.now() - started} ms`)
    } catch (error) {
        console.log(`FAIL ${label}: the run failed\n${error.stdout ?? ""}${error.stderr ?? error}`)
        return false
    }
    // BRIDGE_DUMP=1 prints every line the run gave, to read a failure by
    if (process.env.BRIDGE_DUMP) console.log(output.join("\n"))
    const ok = JSON.stringify(output) === JSON.stringify(lines)
    console.log(`${ok ? "ok  " : "FAIL"} ${label}`)
    if (!ok) {
        for (let i = 0; i < Math.max(output.length, lines.length); i++) {
            if (output[i] !== lines[i]) console.log(`    expected ${JSON.stringify(lines[i])}\n    actual   ${JSON.stringify(output[i])}`)
        }
    }
    return ok
}

const listed = Object.values(places)
const source = bridgeSource({ secret, places: listed })
let ok = await run("bridge module: traffic both ways, and every attack refused", source, bridgeSource({ secret, maxPacket: 0, places: listed }))
const developing = bridgeDevelopingSource({ places: listed })
ok = (await run("bridge module, developing: the same traffic, and only warnings", developing, developing, developingScenario, developingExpected)) && ok
if (process.argv.includes("--obfuscated")) {
    const started = Date.now()
    const obfuscated = await obfuscateBridge({ secret, places: listed })
    console.log(`     obfuscated in ${((Date.now() - started) / 1000).toFixed(1)}s, ${(obfuscated.length / 1024).toFixed(0)} KB`)
    const loose = await obfuscateBridge({ secret, maxPacket: 0, places: listed })
    ok = (await run("bridge module, obfuscated: the same", obfuscated, loose)) && ok
}
process.exit(ok ? 0 : 1)
