-- @tilua-types/bridge: the glue of a "developing" build. The wire (wire.luau) is
-- the live game's, so messages are batched, ordered, limited and checked the same;
-- what is left out is what keeps an executor off: the claims' tokens, the hidden
-- names, the decoys, and — in the crypto handed to it, which does nothing — the
-- tags and the encryption. What would be a breach live is a warning here.
return function(crypto, makeWire)

local RunService = game:GetService("RunService")

-- Nothing here holds against an executor, so a live server does not get a bridge
if not RunService:IsStudio() then
	error("bridge: this is a \"developing\" build, which only runs in Studio", 0)
end

local IS_SERVER = RunService:IsServer()
local NO_SERVER_AFTER = 15
local ONE_VM = "bridge: this module ran a second time, which means an Actor: the bridge works in one Luau VM, so call it from outside Actors"
local SERVER_MARK, CLIENT_MARK = "BridgeServed", "BridgeFound"

-- See bridge.luau: the first VM to load marks the module, before anything yields
local function markVM(mark)
	if script:GetAttribute(mark) or not pcall(script.SetAttribute, script, mark, true) then
		error(ONE_VM, 0)
	end
end

-- Each reason once a player: a loop that trips one would bury the output
local warned = setmetatable({}, { __mode = "k" })
local function breach(player, reason)
	local reasons = warned[player]
	if not reasons then
		reasons = {}
		warned[player] = reasons
	end
	if reasons[reason] then
		return
	end
	reasons[reason] = true
	warn(("[bridge] %s: %s. A production build takes this for a breach: it calls bridge.onBreach, or bans the player"):format(player.Name, reason))
end

local wire = makeWire(crypto, breach)

local function newRemote(className, name, holder)
	local remote = Instance.new(className)
	remote.Name = name
	remote.Parent = holder
	return remote
end

local function startServer()
	markVM(SERVER_MARK)
	local holder = Instance.new("Folder")
	holder.Name = "Remotes"
	local packetRemote = newRemote("RemoteEvent", "Packet", holder)
	newRemote("RemoteFunction", "Invoke", holder).OnServerInvoke = wire.onInvoke
	-- The wire opens a session with a key, blank here
	newRemote("RemoteFunction", "Key", holder).OnServerInvoke = function(player)
		local key, twice = wire.giveKey(player)
		if twice then
			breach(player, "asked for the key twice")
		end
		return key
	end
	packetRemote.OnServerEvent:Connect(wire.onPacket)
	holder.Parent = script
	wire.serve(packetRemote)
end

local function startClient()
	markVM(CLIENT_MARK)
	local answered = false
	task.delay(NO_SERVER_AFTER, function()
		if not answered then
			warn("[bridge] no answer from the server: does a file there call bridge?")
		end
	end)
	while not script:FindFirstChildOfClass("Folder") do
		script.ChildAdded:Wait()
	end
	local holder = script:FindFirstChildOfClass("Folder")
	local packetRemote = holder:WaitForChild("Packet")
	local invokeRemote = holder:WaitForChild("Invoke")
	local key = holder:WaitForChild("Key"):InvokeServer()
	answered = key ~= nil
	wire.start({ packet = packetRemote, invoke = invokeRemote }, key)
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

return function(path)
	if IS_SERVER then
		return table.freeze({
			onServer = wire.onServer,
			sendTo = wire.sendTo,
			sendAll = wire.sendAll,
			onInvoke = wire.registerInvoke,
			-- Taken and never called: a breach here is a warning
			onBreach = function() end,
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

end
