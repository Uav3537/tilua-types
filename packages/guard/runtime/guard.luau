-- @tilua-types/guard: the server's side, written beside tilua's runtime as
-- `_guard.luau`. The runtime requires it on the server as it loads, so the
-- remote is there before any client could fire it; a file that calls
-- `guard.onDetect` requires it too, for that.
--
-- The remote is a plain RemoteEvent in ReplicatedStorage under a name that looks
-- like any game's. The game never fires it: what does is the check at the top of
-- a file an executor ran (runtime/check.luau), or a script firing every remote it
-- finds. Either way the player is the one cheating, so every event is a
-- detection, whatever it carries.
local RunService = game:GetService("RunService")

local NAME = __REMOTE__

if not RunService:IsServer() then
	return table.freeze({
		onDetect = function()
			error("guard.onDetect runs on the server", 2)
		end,
	})
end

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerStorage = game:GetService("ServerStorage")

-- How long a detection waits for a file that registers `guard.onDetect` to load
local GRACE = 5
-- Server-side only, so no client sees which VM made the remote
local MARKER = "TiluaGuard"
local ONE_VM = "guard: the remote was made in another Luau VM: call guard.onDetect from outside Actors"

-- What the check sends, by its code. Anything else came from a script firing it
local REASONS = {
	s = "a script ran one of the game's files itself, as an executor does",
	i = "one of the game's files ran with an executor's permissions",
}
local FIRED = "fired the guard's remote"

local handlers = {}
-- Once a player: the check fires once, a spy may fire many times
local detected = setmetatable({}, { __mode = "k" })

-- With no handler: for good, and the player's alt accounts too. A ban that fails
-- is a kick. In Studio it is a kick that says why, so a test cannot ban whoever
-- runs it.
local function punish(player, reason)
	warn(("[guard] %s: %s"):format(player.Name, reason))
	if RunService:IsStudio() then
		if player.Parent then
			player:Kick("[guard] " .. reason)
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
			warn("[guard] could not ban " .. player.Name .. ": " .. tostring(failure))
			if player.Parent then
				player:Kick()
			end
		end
	end)
end

local function runHandlers(player, reason)
	for _, handler in handlers do
		task.spawn(handler, player, reason)
	end
end

local function detect(player, code)
	if detected[player] then
		return
	end
	detected[player] = true
	local reason = (type(code) == "string" and REASONS[code]) or FIRED
	if #handlers > 0 then
		runHandlers(player, reason)
		return
	end
	task.delay(GRACE, function()
		if #handlers > 0 then
			runHandlers(player, reason)
		else
			punish(player, reason)
		end
	end)
end

-- One VM makes the remote: an Actor that loads the runtime finds the marker
local owner = ServerStorage:FindFirstChild(MARKER) == nil
if owner then
	local marker = Instance.new("Folder")
	marker.Name = MARKER
	marker.Parent = ServerStorage
	if ReplicatedStorage:FindFirstChild(NAME) ~= nil then
		warn(
			("[guard] ReplicatedStorage already has a '%s', so the guard made no remote of its own: set guardRemote to a name nothing else uses"):format(
				NAME
			)
		)
	else
		local remote = Instance.new("RemoteEvent")
		remote.Name = NAME
		remote.OnServerEvent:Connect(detect)
		remote.Parent = ReplicatedStorage
	end
end

return table.freeze({
	onDetect = function(handler)
		if not owner then
			error(ONE_VM, 2)
		end
		if type(handler) ~= "function" then
			error("guard.onDetect takes a function", 2)
		end
		table.insert(handlers, handler)
	end,
})
