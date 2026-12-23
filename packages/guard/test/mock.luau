-- Roblox, as much of it as the guard touches: services, instances with parents,
-- a RemoteEvent that reaches the server at once, a player that can be kicked and
-- banned, and a task library whose delays wait for `step()`. test/run.mjs
-- appends the files the build wrote, as strings, and the scenario.

local world = {
	server = false,
	studio = false,
	-- The permissions an executor runs at: CoreGui opens
	elevated = false,
	kicked = nil,
	bans = {},
	warnings = {},
	fired = {},
	delays = {},
}

local function newInstance(className, name)
	local children = {}
	local fields = { ClassName = className, Name = name or className }
	local self = setmetatable({}, {
		__index = function(_, key)
			return fields[key]
		end,
		__newindex = function(self, key, value)
			if key == "Parent" then
				local before = fields.Parent
				if before then
					before:_remove(self)
				end
				if value then
					value:_add(self)
				end
			end
			fields[key] = value
		end,
	})
	function fields._add(_, child)
		table.insert(children, child)
	end
	function fields._remove(_, child)
		for i, other in children do
			if other == child then
				table.remove(children, i)
				return
			end
		end
	end
	function fields.FindFirstChild(_, wanted)
		for _, child in children do
			if child.Name == wanted then
				return child
			end
		end
		return nil
	end
	function fields.WaitForChild(me, wanted)
		return assert(me:FindFirstChild(wanted), "nothing named " .. wanted)
	end
	function fields.GetChildren(_)
		return table.clone(children)
	end
	function fields.IsA(_, wanted)
		return className == wanted
	end
	return self, fields
end

local services = {}
local function service(name)
	local instance, fields = newInstance(name)
	services[name] = instance
	return instance, fields
end

local RunService, runFields = service("RunService")
function runFields.IsServer()
	return world.server
end
function runFields.IsClient()
	return not world.server
end
function runFields.IsStudio()
	return world.studio
end

service("ReplicatedStorage")
service("ServerStorage")

local CoreGui, coreFields = service("CoreGui")
local robloxGui = newInstance("ScreenGui", "RobloxGui")
robloxGui.Parent = CoreGui
local plainChildren = coreFields.GetChildren
local plainFind = coreFields.FindFirstChild
local function guarded(method)
	return function(...)
		if not world.elevated then
			error("The current thread cannot access 'CoreGui' (lacking capability Plugin)", 2)
		end
		return method(...)
	end
end
coreFields.GetChildren = guarded(plainChildren)
coreFields.FindFirstChild = guarded(plainFind)

local Players, playerFields = service("Players")
local player, me = newInstance("Player", "P1")
me.UserId = 1
player.Parent = Players
function me.Kick(_, message)
	world.kicked = message or ""
end
function me.GetNetworkPing()
	return 0.05
end
playerFields.LocalPlayer = player
function playerFields.BanAsync(_, config)
	table.insert(world.bans, config.UserIds[1] .. " " .. tostring(config.Duration) .. " " .. config.PrivateReason)
end

local function signal()
	local handlers = {}
	return {
		Connect = function(_, handler)
			table.insert(handlers, handler)
		end,
		_fire = function(...)
			for _, handler in handlers do
				handler(...)
			end
		end,
	}
end

Instance = {
	new = function(className)
		local instance, fields = newInstance(className)
		if className == "RemoteEvent" then
			fields.OnServerEvent = signal()
			function fields.FireServer(_, ...)
				table.insert(world.fired, select("#", ...) > 0 and tostring((...)) or "")
				fields.OnServerEvent._fire(player, ...)
			end
		end
		return instance
	end,
}

game = {
	GetService = function(_, name)
		return assert(services[name], "no service " .. name)
	end,
	IsLoaded = function()
		return true
	end,
}

-- A ModuleScript: its source, run once a VM as the game runs it (`load`, below)
local modules = {}
local function moduleScript(parent, name, source)
	local instance = newInstance("ModuleScript", name)
	modules[instance] = { source = source }
	instance.Parent = parent
	return instance
end
local load
require = function(instance)
	local module = assert(modules[instance], "not a ModuleScript")
	if not module.loaded then
		module.loaded = true
		module.value = load(module.source, instance.Name)
	end
	return module.value
end

warn = function(...)
	table.insert(world.warnings, table.concat({ ... }, " "))
end

task = {
	-- A kicked client is gone: whatever waits on it stops there
	wait = function(seconds)
		if world.kicked ~= nil then
			error("left the game", 0)
		end
		world.waited = seconds
		return seconds
	end,
	spawn = function(callback, ...)
		callback(...)
	end,
	delay = function(_, callback)
		table.insert(world.delays, callback)
	end,
}

local function step()
	local due = world.delays
	world.delays = {}
	for _, callback in due do
		callback()
	end
end

-- As the game loads a file: on a thread of its own, with no caller
function load(source, name)
	local chunk = assert(loadstring(source, "=" .. name))
	local thread = coroutine.create(chunk)
	local results = table.pack(coroutine.resume(thread))
	assert(results[1], results[2])
	return table.unpack(results, 2, results.n)
end

-- As an executor runs it again: `getscriptclosure(module)()`, called by its script
local function rerun(source, name)
	local chunk = assert(loadstring(source, "=" .. name))
	local function executor()
		return chunk()
	end
	return pcall(executor)
end

local function reset()
	world.kicked = nil
	world.fired = {}
	world.warnings = {}
	world.waited = nil
end
