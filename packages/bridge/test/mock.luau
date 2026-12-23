-- Roblox, as much of it as the bridge module touches: remotes that reach across
-- a fake network, Players, a JSON HttpService. The module is loaded twice — as
-- the server, then as the client — with the globals switched in between; both
-- see one `script`, the replicated ModuleScript the remotes are parented to.
-- test/run.mjs appends the module source and the scenario.

local function isArray(t)
	local n = 0
	for k in pairs(t) do
		if type(k) ~= "number" then
			return false
		end
		n += 1
	end
	return n == #t
end

local function encode(value)
	local kind = type(value)
	if kind == "nil" then
		return "null"
	elseif kind == "boolean" or kind == "number" then
		return tostring(value)
	elseif kind == "string" then
		return '"' .. value:gsub('[%c"\\]', function(c)
			return string.format("\\u%04x", string.byte(c))
		end) .. '"'
	elseif kind == "table" then
		local parts = {}
		if isArray(value) then
			for i = 1, #value do
				parts[i] = encode(value[i])
			end
			return "[" .. table.concat(parts, ",") .. "]"
		end
		for k, v in pairs(value) do
			table.insert(parts, encode(tostring(k)) .. ":" .. encode(v))
		end
		return "{" .. table.concat(parts, ",") .. "}"
	end
	error("cannot encode " .. kind)
end

local function decode(text)
	local at = 1
	local function space()
		at = text:find("[^%s]", at) or #text + 1
	end
	local value
	function value()
		space()
		local c = text:sub(at, at)
		if c == "{" then
			at += 1
			local out = {}
			space()
			if text:sub(at, at) == "}" then
				at += 1
				return out
			end
			while true do
				local key = value()
				space()
				assert(text:sub(at, at) == ":", "expected :")
				at += 1
				out[key] = value()
				space()
				local d = text:sub(at, at)
				at += 1
				if d == "}" then
					return out
				end
				assert(d == ",", "expected ,")
			end
		elseif c == "[" then
			at += 1
			local out = {}
			space()
			if text:sub(at, at) == "]" then
				at += 1
				return out
			end
			local n = 0
			while true do
				n += 1
				out[n] = value()
				space()
				local d = text:sub(at, at)
				at += 1
				if d == "]" then
					return out
				end
				assert(d == ",", "expected ,")
			end
		elseif c == '"' then
			local out = {}
			at += 1
			while true do
				local ch = text:sub(at, at)
				if ch == '"' then
					at += 1
					return table.concat(out)
				elseif ch == "\\" then
					local e = text:sub(at + 1, at + 1)
					if e == "u" then
						table.insert(out, string.char(tonumber(text:sub(at + 2, at + 5), 16)))
						at += 6
					else
						table.insert(out, ({ n = "\n", t = "\t", r = "\r" })[e] or e)
						at += 2
					end
				else
					table.insert(out, ch)
					at += 1
				end
			end
		elseif text:sub(at, at + 3) == "true" then
			at += 4
			return true
		elseif text:sub(at, at + 4) == "false" then
			at += 5
			return false
		elseif text:sub(at, at + 3) == "null" then
			at += 4
			return nil
		end
		local number = text:match("^-?%d+%.?%d*[eE]?[-+]?%d*", at)
		assert(number and #number > 0, "bad json at " .. at)
		at += #number
		return tonumber(number)
	end
	return value()
end

local side = "server"

-- The clock both sides read: it moves with each frame and each wait, not as the
-- test runs, so how many packets a second go is the same every run
clock = 0
local realOs = os
os = setmetatable({
	clock = function()
		return clock
	end,
}, { __index = realOs })

local function signal()
	local handlers = {}
	return {
		Connect = function(_, handler)
			table.insert(handlers, handler)
			return { Disconnect = function() end }
		end,
		_fire = function(...)
			for _, handler in handlers do
				handler(...)
			end
		end,
	}
end

warnings = {}
delayed = {} -- what `task.delay` was given; a test runs it with runDelayed
function runDelayed()
	local due = delayed
	delayed = {}
	for _, f in due do
		f()
	end
end
kicked = {}
clientFires = 0 -- every FireClient and FireAllClients
toClients = {} -- the arguments of each, as a spy on the client would see them
invokes = {} -- every InvokeServer, likewise
fired = {} -- every FireServer, as the network carried it: what a spy would see

player = {
	Name = "P1",
	UserId = 1,
	Kick = function(self)
		kicked[#kicked + 1] = self.Name
	end,
}

local function parented(instance)
	return setmetatable(instance, {
		__newindex = function(self, key, value)
			rawset(self, key, value)
			if key == "Parent" then
				table.insert(value._children, self)
				for _, waiting in value._waiting do
					coroutine.resume(waiting)
				end
				table.clear(value._waiting)
			end
		end,
	})
end

-- Whose copy of the game an attribute is set in: the server's, or the client of
-- whichever player `player` is. An attribute a client sets stays on that client.
local function machine()
	return if side == "server" then "server" else player
end

-- What holds other instances: the replicated ModuleScript, and the folder in it
local function container(fields)
	fields._children = {}
	fields._waiting = {}
	fields._attributes = setmetatable({}, { __index = function(t, key)
		local own = {}
		rawset(t, key, own)
		return own
	end })
	fields.ChildAdded = {
		Wait = function()
			table.insert(fields._waiting, coroutine.running())
			coroutine.yield()
		end,
	}
	function fields:GetAttribute(name)
		return self._attributes[machine()][name]
	end
	function fields:SetAttribute(name, value)
		self._attributes[machine()][name] = value
	end
	function fields:WaitForChild(name)
		for _, child in self._children do
			if child.Name == name then
				return child
			end
		end
		error("no child " .. name)
	end
	function fields:FindFirstChild(name)
		for _, child in self._children do
			if child.Name == name then
				return child
			end
		end
		return nil
	end
	function fields:GetChildren()
		return table.clone(self._children)
	end
	function fields:FindFirstChildOfClass(className)
		for _, child in self._children do
			if child.ClassName == className then
				return child
			end
		end
		return nil
	end
	return fields
end

-- One value once the network has carried it, as Roblox carries it: a table is a
-- new one; an Instance goes by reference, so it is the same table, but one the
-- other side has no copy of (`_unreplicated`) arrives as nil; a CFrame's rotation
-- comes out a little off, as the engine's compression leaves it
local carryValue
function carryValue(value)
	if typeof(value) == "Instance" then
		return if rawget(value, "_unreplicated") then nil else value
	elseif typeof(value) == "CFrame" then
		local c = { value:GetComponents() }
		for i = 4, 12 do
			c[i] += 5e-6
		end
		return CFrame.new(table.unpack(c, 1, 12))
	elseif type(value) == "table" and getmetatable(value) == nil then
		local out = {}
		for k, v in next, value do
			out[k] = carryValue(v)
		end
		return out
	end
	return value
end

local function carry(args)
	local out = { n = args.n }
	for i = 1, args.n do
		out[i] = carryValue(args[i])
	end
	return out
end

-- A test's hook on what a client fires, before the network carries it: what an
-- executor hooking FireServer could change
tamper = nil

local function newRemote(className)
	if className == "Folder" then
		return parented(container({ ClassName = className, Name = className }))
	end
	local remote = { ClassName = className, Name = className }
	if className == "RemoteEvent" then
		remote.OnServerEvent = signal()
		remote.OnClientEvent = signal()
		function remote:FireServer(...)
			local args = table.pack(...)
			if tamper then
				args = tamper(self, args)
			end
			table.insert(fired, { remote = self, args = args })
			args = carry(args)
			self.OnServerEvent._fire(player, table.unpack(args, 1, args.n))
		end
		function remote:FireClient(_, ...)
			clientFires += 1
			table.insert(toClients, table.pack(...))
			local args = carry(table.pack(...))
			self.OnClientEvent._fire(table.unpack(args, 1, args.n))
		end
		function remote:FireAllClients(...)
			clientFires += 1
			table.insert(toClients, table.pack(...))
			local args = carry(table.pack(...))
			self.OnClientEvent._fire(table.unpack(args, 1, args.n))
		end
	else
		function remote:InvokeServer(...)
			table.insert(invokes, { remote = self, args = table.pack(...) })
			local args = carry(table.pack(...))
			local answer = carry(table.pack(self.OnServerInvoke(player, table.unpack(args, 1, args.n))))
			return table.unpack(answer, 1, answer.n)
		end
	end
	return parented(remote)
end

-- The replicated ModuleScript: the server parents its folder of remotes to it, the
-- client finds them there. A test starts another server by making a new one.
function newModuleScript()
	return container({ Name = "_bridge" })
end
moduleScript = newModuleScript()

bans = {}
banFails = false
local playersService = { PlayerRemoving = signal(), _children = {} }
function playersService:BanAsync(config)
	if banFails then
		error("the ban service is down")
	end
	table.insert(bans, config)
end
player.Parent = playersService
function playersService:GetPlayers()
	return { player }
end
local http = {
	JSONEncode = function(_, value)
		return encode(value)
	end,
	JSONDecode = function(_, text)
		return decode(text)
	end,
	GenerateGUID = function()
		return tostring(math.random(1, 2 ^ 30)) .. tostring(os.clock())
	end,
}

studio = false
local heartbeat = signal()
-- One frame, `dt` seconds of the clock (a 60 fps one by default): whatever both
-- sides queued goes out
function step(dt)
	clock += dt or 1 / 60
	heartbeat._fire(dt or 1 / 60)
end
local runService = {
	Heartbeat = heartbeat,
	IsServer = function()
		return side == "server"
	end,
	IsStudio = function()
		return studio
	end,
}

-- The game both sides see, and what is in it: an Instance passed across goes by
-- reference, so here it is the same table
local realTypeof = typeof
typeof = function(value)
	if type(value) == "table" and rawget(value, "_instance") then
		return "Instance"
	end
	local meta = type(value) == "table" and getmetatable(value)
	if type(meta) == "table" and meta.__type then
		return meta.__type
	end
	return realTypeof(value)
end

-- Some of Roblox's value types: as much as the bridge reads and makes of them
local function datatype(name, fields)
	return setmetatable(fields, { __type = name })
end
Vector3 = {
	new = function(x, y, z)
		return datatype("Vector3", { X = x, Y = y, Z = z })
	end,
}
CFrame = {
	new = function(...)
		local components = { ... }
		return datatype("CFrame", {
			Position = Vector3.new(components[1], components[2], components[3]),
			GetComponents = function()
				return table.unpack(components, 1, 12)
			end,
			-- Each axis made unit length: enough for the axis-aligned ones a test sends
			Orthonormalize = function()
				local c = table.clone(components)
				for axis = 0, 2 do
					local x, y, z = c[4 + axis], c[7 + axis], c[10 + axis]
					local length = math.sqrt(x * x + y * y + z * z)
					if length > 0 then
						c[4 + axis], c[7 + axis], c[10 + axis] = x / length, y / length, z / length
					end
				end
				return CFrame.new(table.unpack(c, 1, 12))
			end,
		})
	end,
}
Color3 = {
	new = function(r, g, b)
		return datatype("Color3", { R = r, G = g, B = b })
	end,
}
UDim = {
	new = function(scale, offset)
		return datatype("UDim", { Scale = scale, Offset = offset })
	end,
}
UDim2 = {
	new = function(xs, xo, ys, yo)
		return datatype("UDim2", { X = UDim.new(xs, xo), Y = UDim.new(ys, yo) })
	end,
}
NumberSequenceKeypoint = {
	new = function(time, value, envelope)
		return datatype("NumberSequenceKeypoint", { Time = time, Value = value, Envelope = envelope or 0 })
	end,
}
NumberSequence = {
	new = function(points)
		return datatype("NumberSequence", { Keypoints = points })
	end,
}
local material = { Name = "Material" }
setmetatable(material, { __tostring = function()
	return "Material"
end })
Enum = {
	Material = {
		Plastic = datatype("EnumItem", { Name = "Plastic", EnumType = material }),
	},
}
local function instance(className, name, parent)
	local made = container({ ClassName = className, Name = name, _instance = true })
	if parent then
		made.Parent = parent
		table.insert(parent._children, made)
	end
	return made
end
dataModel = instance("DataModel", "Game")
function dataModel:GetService(name)
	if name == "RunService" then
		return runService
	elseif name == "Players" then
		return playersService
	elseif name == "HttpService" then
		return http
	end
	error("no service " .. name)
end
makeInstance = instance
workspaceMock = instance("Workspace", "Workspace", dataModel)
part = instance("Part", "Part", instance("Model", "Model", workspaceMock))
loosePart = instance("Part", "Loose") -- the other side has no copy of it
loosePart._unreplicated = true

local function env(which)
	side = which
	script = moduleScript
	game = dataModel
end
asServer = function()
	env("server")
end
asClient = function()
	env("client")
end

Instance = {
	new = function(className)
		return newRemote(className)
	end,
}
task = {
	spawn = function(f, ...)
		f(...)
	end,
	delay = function(_, f)
		table.insert(delayed, f)
	end,
	-- A wait is over at once, its time gone by on the clock
	wait = function(seconds)
		seconds = seconds or 1 / 60
		clock += seconds
		return seconds
	end,
}
warn = function(...)
	table.insert(warnings, table.concat({ ... }, " "))
end
