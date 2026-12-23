-- Callbacks Roblox runs on a thread of their own, reported in the project's
-- files.
--
-- A bundle's entry runs under `xpcall`, so an error nothing caught names the
-- file and line the author wrote. A callback handed to `task.spawn` or to
-- `signal:Connect` runs later, on a new thread, where that `xpcall` is not on
-- the stack: its errors would name lines of the bundle. `guard` gives such a
-- callback the same handler — `__FAIL__`, the bundle's own — and raises what
-- it returns on the callback's thread, where Roblox reports it as before.
--
-- The error is raised again, never swallowed: code that relied on it
-- stopping the callback still sees it stop. Outside a bundle there is nothing
-- to map, and callbacks are passed through untouched.

local __NAME__ = {}
local fail = __FAIL__

local function guard(callback)
	if type(callback) ~= "function" or fail == nil then
		return callback
	end
	return function(...)
		local results = table.pack(xpcall(callback, fail, ...))
		if not results[1] then
			error(results[2], 0)
		end
		return table.unpack(results, 2, results.n)
	end
end

__NAME__.guard = guard

-- `signal:Connect(f)` and its siblings.
function __NAME__.Connect(signal, callback)
	return signal:Connect(guard(callback))
end

function __NAME__.Once(signal, callback)
	return signal:Once(guard(callback))
end

function __NAME__.ConnectParallel(signal, callback)
	return signal:ConnectParallel(guard(callback))
end

-- Services that keep a callback and run it later.
function __NAME__.BindToRenderStep(service, name, priority, callback)
	return service:BindToRenderStep(name, priority, guard(callback))
end

function __NAME__.BindToClose(game, callback)
	return game:BindToClose(guard(callback))
end

function __NAME__.BindAction(service, name, callback, ...)
	return service:BindAction(name, guard(callback), ...)
end

function __NAME__.BindActionAtPriority(service, name, callback, ...)
	return service:BindActionAtPriority(name, guard(callback), ...)
end

-- `task`, with the functions that start a thread guarding what they start.
-- A thread passed instead of a function is left as it is. Everything else is
-- `task`'s own. Standing in for the global, rather than rewriting calls,
-- covers `local spawn = task.spawn` too.
__NAME__.task = setmetatable({
	spawn = function(target, ...)
		return task.spawn(guard(target), ...)
	end,
	defer = function(target, ...)
		return task.defer(guard(target), ...)
	end,
	delay = function(duration, target, ...)
		return task.delay(duration, guard(target), ...)
	end,
}, { __index = task })

-- HttpService's JSON, as tilua's values have it: `[]` is an array and `{}`
-- an object, empty or not — `JSONEncode` alone writes every empty table as
-- `[]` — and what `JSONDecode` reads back is the same. `__JSON__` is the
-- language's; the Async ones yield nothing here, the work being the same.
--
-- Given a function, it is what the function builds that is written. The
-- function is handed the two values JSON has that a table cannot hold:
-- `marker.null`, written `null`, and `marker.undefined`, JavaScript's — left
-- out of an object, and `null` in an array.
local MARKERS = { null = __JSON__.null, undefined = __JSON__.undefined }

function __NAME__.JSONEncode(_, value)
	if type(value) == "function" then
		value = value(MARKERS)
	end
	return __JSON__.encode(value)
end

function __NAME__.JSONDecode(_, text)
	return __JSON__.decode(text)
end

__NAME__.JSONEncodeAsync = __NAME__.JSONEncode
__NAME__.JSONDecodeAsync = __NAME__.JSONDecode

-- Where Luau answers several values, tilua has one: an array. A Roblox method
-- whose type says it returns several — `cf:ToOrientation()`, a signal with several arguments — is called through
-- this, which hands its values back as that array.
function __NAME__.values(name, receiver, ...)
	return { receiver[name](receiver, ...) }
end

-- The same for a method whose results have names (results.mjs): one object. The
-- names come apart, not in a table, as this may run every frame.
function __NAME__.named(a, b, c, d, name, receiver, ...)
	local first, second, third, fourth = receiver[name](receiver, ...)
	if c == nil then
		return { [a] = first, [b] = second }
	end
	return { [a] = first, [b] = second, [c] = third, [d] = fourth }
end

-- The same for Roblox's globals that answer several values.
__NAME__.globals = {
	-- `wait()` answers the time waited and the time elapsed,
	-- `Color3.toHSV(c)` the hue, saturation and value.
	wait = function(...)
		return { wait(...) }
	end,
	Wait = function(...)
		return { wait(...) }
	end,
	Color3_toHSV = function(color)
		return { Color3.toHSV(color) }
	end,
}

-- `Signal`: an event of the script's own. What `Fire` is given reaches each
-- listener as it is — no copy, so a table keeps its metatable, which a
-- BindableEvent's does not. Each listener runs on a thread of its own, as a
-- Roblox event's does, so one that yields holds up neither `Fire` nor the
-- others; a thread that has finished a listener runs the next one, rather
-- than a new one being made for each.
local Connection = {}
Connection.__index = Connection

function Connection:Disconnect()
	if not self.Connected then
		return
	end
	self.Connected = false
	local connections = self._signal._connections
	local at = table.find(connections, self)
	if at then
		table.remove(connections, at)
	end
end

-- The thread that runs listeners while none of them has yielded.
local freeRunner = nil

local function runListener(callback, value)
	local runner = freeRunner
	freeRunner = nil
	callback(value)
	freeRunner = runner
end

local function listenerRunner()
	while true do
		runListener(coroutine.yield())
	end
end

local function spawnListener(callback, value)
	if freeRunner == nil then
		freeRunner = coroutine.create(listenerRunner)
		coroutine.resume(freeRunner)
	end
	task.spawn(freeRunner, callback, value)
end

local Signal = {}
Signal.__index = Signal

function Signal.new(options)
	return setmetatable({
		_connections = {},
		_once = type(options) == "table" and options.Once == true,
		_fired = false,
		_value = nil,
	}, Signal)
end

-- A signal that fires once, and has: what connects now runs right away, and
-- stays connected to nothing.
local function settled(signal, callback)
	spawnListener(callback, signal._value)
	return setmetatable({ Connected = false, _signal = signal }, Connection)
end

function Signal:Connect(callback)
	if self._fired then
		return settled(self, callback)
	end
	local connection = setmetatable({ Connected = true, _signal = self, _callback = callback }, Connection)
	table.insert(self._connections, connection)
	return connection
end

function Signal:Once(callback)
	if self._fired then
		return settled(self, callback)
	end
	local connection
	connection = self:Connect(function(value)
		connection:Disconnect()
		callback(value)
	end)
	return connection
end

function Signal:Fire(value)
	if self._once then
		if self._fired then
			error("This signal fires only once, and it has already fired", 2)
		end
		self._fired = true
		self._value = value
	end
	-- What a listener connects or disconnects while this runs changes the
	-- next `Fire`, not this one.
	for _, connection in table.clone(self._connections) do
		if connection.Connected then
			spawnListener(connection._callback, value)
		end
	end
	if self._once then
		self:DisconnectAll()
	end
end

function Signal:Wait()
	if self._fired then
		return self._value
	end
	local thread = coroutine.running()
	local connection
	connection = self:Connect(function(value)
		connection:Disconnect()
		task.spawn(thread, value)
	end)
	return coroutine.yield()
end

function Signal:DisconnectAll()
	for _, connection in self._connections do
		connection.Connected = false
	end
	table.clear(self._connections)
end

Signal.Destroy = Signal.DisconnectAll

__NAME__.Signal = { new = Signal.new }

-- `Trove`: what a part of a script made, cleaned up at once. A connection is
-- disconnected, an instance destroyed, a thread cancelled, a function called,
-- and a table's `Destroy` or `Disconnect` called — or the method `Add` named.
-- What was added last is cleaned first.
local Trove = {}
Trove.__index = Trove

local function cleanUp(item, method)
	if method ~= nil then
		item[method](item)
		return
	end
	local kind = typeof(item)
	if kind == "function" then
		item()
	elseif kind == "thread" then
		-- A thread cannot cancel itself: it is cancelled once it yields.
		if coroutine.running() == item then
			task.defer(task.cancel, item)
		elseif coroutine.status(item) ~= "dead" then
			task.cancel(item)
		end
	elseif kind == "RBXScriptConnection" then
		item:Disconnect()
	elseif kind == "Instance" then
		item:Destroy()
	elseif kind == "table" then
		if type(item.Destroy) == "function" then
			item:Destroy()
		elseif type(item.Disconnect) == "function" then
			item:Disconnect()
		end
	end
end

function Trove.new()
	return setmetatable({ _items = {}, _cleaning = false }, Trove)
end

function Trove:Add(item, method)
	if self._cleaning then
		error("Cannot add to a trove while it is being cleaned", 2)
	end
	local kind = typeof(item)
	if method == nil and kind ~= "function" and kind ~= "thread" and kind ~= "RBXScriptConnection"
		and kind ~= "Instance" and not (kind == "table" and (type(item.Destroy) == "function" or type(item.Disconnect) == "function")) then
		error(`A trove cannot clean up a {kind}`, 2)
	end
	table.insert(self._items, { item, method })
	return item
end

function Trove:Remove(item)
	for at, entry in self._items do
		if entry[1] == item then
			table.remove(self._items, at)
			cleanUp(entry[1], entry[2])
			return true
		end
	end
	return false
end

function Trove:Connect(signal, callback)
	return self:Add(signal:Connect(guard(callback)))
end

function Trove:Extend()
	return self:Add(Trove.new())
end

function Trove:Clean()
	if self._cleaning then
		return
	end
	self._cleaning = true
	local items = self._items
	for at = #items, 1, -1 do
		local entry = items[at]
		items[at] = nil
		cleanUp(entry[1], entry[2])
	end
	self._cleaning = false
end

Trove.Destroy = Trove.Clean

__NAME__.Trove = { new = Trove.new }
