-- @tilua-types/bridge: the game's own copy, made by each build with that build's
-- secret baked in, then obfuscated. What reaches the client is that output, not
-- this template.
--
-- The module's value is one function, `claim(path, token)`. The Bridge — the
-- remotes, the keys, the handlers — lives in this chunk's upvalues and nothing
-- returns it. tilua puts a claim at the top of each file that uses `bridge`,
-- with a token only the build can make (HMAC of the file's place under the
-- secret). A token claims as often as it is offered: a script cloned into
-- PlayerGui runs again wherever it goes, so nothing can tell that from a replay. A
-- script that can only `require` has no token, and one it made up is a breach.
--
-- This chunk is the glue: what is secret or runs once — the build's secret, the
-- claims, the remotes and their names, the key handed to each player, the
-- breaches. The obfuscator wraps it whole, its VM included. What runs for every
-- message — copying arguments, encoding and tagging them, the handlers — is the wire
-- (wire.luau), injected as `makeWire`, which takes only the obfuscation passes
-- that cost nothing at runtime; see there for how a message travels.
--
-- `crypto` is injected too: the standard-algorithm runtime (AES, SHA256, the
-- universal hash and its MAC, the RNG) lives native beside this chunk and is never
-- VM-compiled.
return function(crypto, makeWire)

local RunService = game:GetService("RunService")
local Players = game:GetService("Players")

local IS_SERVER = RunService:IsServer()
local SECRET = __SECRET__
local DECOYS = __DECOYS__

local NO_SERVER_AFTER = 15
-- How long a breach waits for a file that registers `bridge.onBreach` to load.
local BREACH_GRACE = 5

local ONE_VM = "bridge: this module ran a second time, which means an Actor: the bridge works in one Luau VM, so call it from outside Actors"

-- The module's mark on its ModuleScript, one a side: the server's replicates, so
-- the two are apart
local SERVER_MARK, CLIENT_MARK = "BridgeServed", "BridgeFound"

-- The first VM to load marks the module, before anything yields, so one that
-- loads at once beside it — an Actor's — sees the mark and stops. Setting it fails
-- in parallel, where only an Actor runs: a second VM too.
local function markVM(mark)
	if script:GetAttribute(mark) or not pcall(script.SetAttribute, script, mark, true) then
		error(ONE_VM, 0)
	end
end

local function hmacHex(text)
	return crypto.hmacSha256(SECRET, text).hex
end

-- Every name is new each time a server starts. The server picks a salt and names
-- the folder of remotes after it; the real remotes are named by the salt under the
-- secret, so the client finds them, a name kept from an earlier server finds
-- nothing, and the decoys, named at random, look the same.
local function randomName()
	return string.sub(crypto.randomHash().hex, 1, 24)
end

local function remoteName(salt, role)
	return string.sub(hmacHex(salt .. "/" .. role), 1, 24)
end

local breachHandlers = {}

local banning = {}

-- With no handler: for good, and the player's alt accounts too. A ban that fails
-- is a kick. In Studio it is a kick that says why, so a test cannot ban whoever
-- runs it.
local function punish(player, reason)
	warn(("[bridge] %s: %s"):format(player.Name, reason))
	if banning[player] then
		return
	end
	banning[player] = true
	if RunService:IsStudio() then
		if player.Parent then
			player:Kick("[bridge] " .. reason)
		end
		return
	end
	task.spawn(function()
		local ok, failure = pcall(Players.BanAsync, Players, {
			UserIds = { player.UserId },
			Duration = -1,
			DisplayReason = "Banned for cheating",
			PrivateReason = string.sub(reason, 1, 1000),
			ExcludeAltAccounts = false,
			ApplyToUniverse = true,
		})
		if not ok then
			warn("[bridge] could not ban " .. player.Name .. ": " .. tostring(failure))
			if player.Parent then
				player:Kick()
			end
		end
	end)
end

local function runBreachHandlers(player, reason)
	for _, handler in breachHandlers do
		task.spawn(handler, player, reason)
	end
end

local wire

-- On the server: whoever the game registered with `bridge.onBreach`, or the
-- punishment. Either way, nothing more the player sends is delivered or answered.
local function serverBreach(player, reason)
	if player then
		wire.revoke(player)
	end
	if #breachHandlers > 0 then
		runBreachHandlers(player, reason)
		return
	end
	task.delay(BREACH_GRACE, function()
		if #breachHandlers > 0 then
			runBreachHandlers(player, reason)
		elseif player then
			punish(player, reason)
		end
	end)
end

wire = makeWire(crypto, serverBreach)

local function startServer()
	if script:FindFirstChildOfClass("Folder") then
		error(ONE_VM, 0)
	end
	markVM(SERVER_MARK)
	local salt = randomName()
	local holder = Instance.new("Folder")
	holder.Name = salt

	local packetRemote = Instance.new("RemoteEvent")
	packetRemote.Name = remoteName(salt, "packet")
	local keyRemote = Instance.new("RemoteFunction")
	keyRemote.Name = remoteName(salt, "key")
	local invokeRemote = Instance.new("RemoteFunction")
	invokeRemote.Name = remoteName(salt, "invoke")
	invokeRemote.OnServerInvoke = wire.onInvoke
	local remotes = { packetRemote, keyRemote, invokeRemote }

	-- The key, once per player: the game's own script asks for it as it loads,
	-- before an executor can, so a second ask is one
	keyRemote.OnServerInvoke = function(player)
		local key, twice = wire.giveKey(player)
		if twice then
			serverBreach(player, "asked for the key twice")
		end
		-- Nil too for a player who has left
		return key
	end

	packetRemote.OnServerEvent:Connect(wire.onPacket)

	-- Decoys: nothing the game sends goes through them, so anything that does is
	-- an executor firing every remote it can find. The first of each kind is a
	-- honeypot, named by the salt so the client finds it; to anything else it is
	-- one more decoy.
	for n = 1, DECOYS do
		local decoy = Instance.new("RemoteEvent")
		local decoyFunction = Instance.new("RemoteFunction")
		if n == 1 then
			decoy.Name = remoteName(salt, "honeypotEvent")
			decoy.OnServerEvent:Connect(wire.onHoneyEvent)
			decoyFunction.Name = remoteName(salt, "honeypotFunction")
			decoyFunction.OnServerInvoke = wire.onHoneyFunction
		else
			decoy.Name = randomName()
			decoy.OnServerEvent:Connect(function(player)
				serverBreach(player, "fired a decoy")
			end)
			decoyFunction.Name = randomName()
			decoyFunction.OnServerInvoke = function(player)
				serverBreach(player, "invoked a decoy")
				return nil
			end
		end
		table.insert(remotes, decoy)
		table.insert(remotes, decoyFunction)
	end

	-- In no order the real ones can be told by
	for i = #remotes, 2, -1 do
		local j = string.byte(crypto.randomBytes(1)) % i + 1
		remotes[i], remotes[j] = remotes[j], remotes[i]
	end
	for _, remote in remotes do
		remote.Parent = holder
	end
	holder.Parent = script

	wire.serve(packetRemote)
end

local clientKeyGiven = false

local function startClient()
	-- Marked now, not once the remotes are found: two VMs could both be waiting
	-- for them, and the second to ask for the key would be a breach
	markVM(CLIENT_MARK)
	task.delay(NO_SERVER_AFTER, function()
		if not clientKeyGiven then
			warn("[bridge] no answer from the server: does a file there call bridge?")
		end
	end)
	while not script:FindFirstChildOfClass("Folder") do
		script.ChildAdded:Wait()
	end
	local holder = script:FindFirstChildOfClass("Folder")
	local packetRemote = holder:WaitForChild(remoteName(holder.Name, "packet"))
	local keyRemote = holder:WaitForChild(remoteName(holder.Name, "key"))
	local invokeRemote = holder:WaitForChild(remoteName(holder.Name, "invoke"))
	-- None with no decoys
	local honeypotEvent = holder:FindFirstChild(remoteName(holder.Name, "honeypotEvent"))
	local honeypotFunction = holder:FindFirstChild(remoteName(holder.Name, "honeypotFunction"))
	local key = keyRemote:InvokeServer()
	clientKeyGiven = key ~= nil
	wire.start({ packet = packetRemote, invoke = invokeRemote, honeyEvent = honeypotEvent, honeyFunction = honeypotFunction }, key)

	-- Once found, the real remotes take names nothing else can look up, in the
	-- decoys' form
	packetRemote.Name = randomName()
	keyRemote.Name = randomName()
	invokeRemote.Name = randomName()
	for _, remote in { honeypotEvent, honeypotFunction } do
		remote.Name = randomName()
	end
end

if IS_SERVER then
	startServer()
else
	startClient()
end

local function wrongSide(what)
	return function()
		error(("bridge.%s runs on the %s"):format(what, IS_SERVER and "client" or "server"), 2)
	end
end

-- A handle: the operations alone, the wire's own functions. Nothing on it
-- reaches the remotes, the keys or the handler tables. A client's send and invoke
-- are bound to the file's place, so what it sends says which file sent it.
local function makeHandle(path)
	if IS_SERVER then
		return table.freeze({
			onServer = wire.onServer,
			sendTo = wire.sendTo,
			sendAll = wire.sendAll,
			onInvoke = wire.registerInvoke,
			onBreach = function(handler)
				table.insert(breachHandlers, handler)
			end,
			send = wrongSide("send"),
			invoke = wrongSide("invoke"),
			onClient = wrongSide("onClient"),
		})
	end
	local send, invoke = wire.bind(path)
	return table.freeze({
		send = send,
		invoke = invoke,
		onClient = wire.onClient,
		onServer = wrongSide("onServer"),
		onInvoke = wrongSide("onInvoke"),
		sendTo = wrongSide("sendTo"),
		sendAll = wrongSide("sendAll"),
		onBreach = wrongSide("onBreach"),
	})
end

-- The only way in. The token has to be the build's for this place; otherwise it
-- is a breach and there is no handle.
local function claim(path, token)
	if type(path) ~= "string" or type(token) ~= "string" or hmacHex(path) ~= token then
		if IS_SERVER then
			warn("[bridge] a claim with a token this build did not make: was the module left from another build?")
		else
			wire.reportBreach("a claim with a token the build did not make")
		end
		return nil
	end
	return makeHandle(path)
end

return claim

end
