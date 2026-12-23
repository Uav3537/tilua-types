-- Bridge probe: which values a RemoteEvent carries bit for bit, and which it
-- changes on the way. Both sides build the same cases; the side that receives
-- one describes what arrived exactly — numbers by their bits, strings by their
-- bytes, Roblox's types by their components — and compares it with what the
-- sender built.
--
-- In Studio: this file is a ModuleScript named BridgeProbeCases in
-- ReplicatedStorage, BridgeProbe.server.luau a Script in ServerScriptService,
-- BridgeProbe.client.luau a LocalScript in StarterPlayerScripts. Play (not Run),
-- then copy everything under "bridge probe" in the Output.

local function hex(s: string): string
	return (string.gsub(s, ".", function(c)
		return string.format("%02x", string.byte(c))
	end))
end

-- A number by its value and its exact bits
local function num(v: number): string
	return string.format("%.17g", v) .. "#" .. hex(string.pack(">d", v))
end

local function nums(kind: string, ...: number): string
	local parts = {}
	for i = 1, select("#", ...) do
		parts[i] = num((select(i, ...)))
	end
	return kind .. "(" .. table.concat(parts, ",") .. ")"
end

local DUMPERS = {
	Vector3 = function(v)
		return nums("Vector3", v.X, v.Y, v.Z)
	end,
	Vector2 = function(v)
		return nums("Vector2", v.X, v.Y)
	end,
	Vector3int16 = function(v)
		return nums("Vector3int16", v.X, v.Y, v.Z)
	end,
	Vector2int16 = function(v)
		return nums("Vector2int16", v.X, v.Y)
	end,
	CFrame = function(v)
		return nums("CFrame", v:GetComponents())
	end,
	Color3 = function(v)
		return nums("Color3", v.R, v.G, v.B)
	end,
	BrickColor = function(v)
		return "BrickColor(" .. v.Number .. " " .. v.Name .. ")"
	end,
	UDim = function(v)
		return nums("UDim", v.Scale, v.Offset)
	end,
	UDim2 = function(v)
		return nums("UDim2", v.X.Scale, v.X.Offset, v.Y.Scale, v.Y.Offset)
	end,
	Rect = function(v)
		return nums("Rect", v.Min.X, v.Min.Y, v.Max.X, v.Max.Y)
	end,
	NumberRange = function(v)
		return nums("NumberRange", v.Min, v.Max)
	end,
	NumberSequence = function(v)
		local parts = {}
		for _, point in v.Keypoints do
			table.insert(parts, nums("", point.Time, point.Value, point.Envelope))
		end
		return "NumberSequence[" .. table.concat(parts, " ") .. "]"
	end,
	ColorSequence = function(v)
		local parts = {}
		for _, point in v.Keypoints do
			table.insert(parts, nums("", point.Time, point.Value.R, point.Value.G, point.Value.B))
		end
		return "ColorSequence[" .. table.concat(parts, " ") .. "]"
	end,
	Ray = function(v)
		return nums("Ray", v.Origin.X, v.Origin.Y, v.Origin.Z, v.Direction.X, v.Direction.Y, v.Direction.Z)
	end,
	Region3 = function(v)
		return nums("Region3", v.CFrame:GetComponents()) .. nums("Size", v.Size.X, v.Size.Y, v.Size.Z)
	end,
	PhysicalProperties = function(v)
		return nums("PhysicalProperties", v.Density, v.Friction, v.Elasticity, v.FrictionWeight, v.ElasticityWeight)
	end,
	DateTime = function(v)
		return nums("DateTime", v.UnixTimestampMillis)
	end,
	EnumItem = function(v)
		return "EnumItem(" .. tostring(v) .. ")"
	end,
	Font = function(v)
		return "Font(" .. v.Family .. "," .. tostring(v.Weight) .. "," .. tostring(v.Style) .. ")"
	end,
	TweenInfo = function(v)
		return nums("TweenInfo", v.Time, v.RepeatCount, v.DelayTime)
			.. "(" .. tostring(v.EasingStyle) .. "," .. tostring(v.EasingDirection) .. "," .. tostring(v.Reverses) .. ")"
	end,
	Faces = function(v)
		return ("Faces(%s,%s,%s,%s,%s,%s)"):format(
			tostring(v.Top), tostring(v.Bottom), tostring(v.Left), tostring(v.Right), tostring(v.Back), tostring(v.Front))
	end,
	Axes = function(v)
		return ("Axes(%s,%s,%s)"):format(tostring(v.X), tostring(v.Y), tostring(v.Z))
	end,
}

local dump

-- A table by its length as # sees it, whether it has a metatable, and each entry,
-- sorted, so two tables built alike describe alike
local function dumpTable(t, seen)
	if seen[t] then
		return "<cycle>"
	end
	seen[t] = true
	local entries = {}
	for k, v in next, t do
		table.insert(entries, dump(k, seen) .. "=" .. dump(v, seen))
	end
	table.sort(entries)
	seen[t] = nil
	return "{#" .. rawlen(t) .. (if getmetatable(t) ~= nil then " meta" else "") .. "|" .. table.concat(entries, "; ") .. "}"
end

function dump(value, seen)
	local kind = typeof(value)
	if kind == "nil" or kind == "boolean" then
		return tostring(value)
	elseif kind == "number" then
		return num(value)
	elseif kind == "string" then
		return "string[" .. #value .. "]:" .. hex(value)
	elseif kind == "buffer" then
		local bytes = buffer.tostring(value)
		return "buffer[" .. #bytes .. "]:" .. hex(bytes)
	elseif kind == "function" then
		return "function"
	elseif kind == "Instance" then
		return "Instance(" .. value.ClassName .. " " .. value:GetFullName() .. ")"
	elseif kind == "table" then
		return dumpTable(value, seen or {})
	end
	local dumper = DUMPERS[kind]
	if dumper then
		return dumper(value)
	end
	return kind .. "?" .. tostring(value)
end

local function dumpArgs(args): string
	local parts = table.create(args.n)
	for i = 1, args.n do
		parts[i] = dump(args[i])
	end
	return "n=" .. args.n .. " | " .. table.concat(parts, " , ")
end

-- The cases: each makes the arguments one FireServer / FireClient is given

local cases = {}

local function case(name: string, make: () -> any)
	table.insert(cases, { name = name, make = make })
end

local function one(value)
	return function()
		return table.pack(value)
	end
end

-- Numbers
case("number 0", one(0))
case("number -0", one(-0.0))
case("number 1/3", one(1 / 3))
case("number 2^53+2", one(2 ^ 53 + 2))
case("number 2^63", one(2 ^ 63))
case("number 1e308", one(1e308))
case("number denormal 5e-324", one(5e-324))
case("number inf", one(math.huge))
case("number -inf", one(-math.huge))
case("number NaN", one(0 / 0))
case("number -NaN", one(-(0 / 0)))
case("number NaN with payload", one((string.unpack(">d", "\127\248\0\0\0\0\0\1"))))

-- Strings
case("string empty", one(""))
case("string ascii", one("hello"))
case("string NUL and high bytes", one("\0\1\127\128\255"))
case("string invalid UTF-8", one("\192\128\237\160\128\255"))
case("string valid UTF-8", one("한글 ✓"))
case("string 2000 binary bytes", function()
	local bytes = table.create(2000)
	for i = 0, 1999 do
		bytes[i + 1] = string.char((i * 37 + 11) % 256)
	end
	return table.pack(table.concat(bytes))
end)
case("buffer", function()
	return table.pack(buffer.fromstring("\0\1\2\127\128\255"))
end)

-- Roblox's types
case("Vector3", one(Vector3.new(0.1, 0.2, 0.3)))
case("Vector3 NaN and inf", one(Vector3.new(0 / 0, math.huge, -0.0)))
case("Vector2", one(Vector2.new(0.1, -0.2)))
case("Vector3int16", one(Vector3int16.new(1, -2, 32767)))
case("Vector2int16", one(Vector2int16.new(-32768, 5)))
case("CFrame identity", one(CFrame.new()))
case("CFrame translation", one(CFrame.new(0.1, 0.2, 0.3)))
case("CFrame axis-aligned rotation", one(CFrame.new(1, 2, 3) * CFrame.Angles(0, math.pi / 2, 0)))
case("CFrame arbitrary rotation", one(CFrame.new(1, 2, 3) * CFrame.Angles(0.1, 0.2, 0.3)))
case("CFrame tiny rotation", one(CFrame.new(1, 2, 3) * CFrame.Angles(1e-6, 0, 0)))
case("CFrame far away", one(CFrame.new(1e7, -1e7, 0.5) * CFrame.Angles(0.4, 0.5, 0.6)))
case("CFrame not orthonormal", one(CFrame.new(0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1)))
case("Color3", one(Color3.new(0.1, 0.2, 0.3)))
case("Color3 out of range", one(Color3.new(2, -1, 0.5)))
case("BrickColor", one(BrickColor.new("Bright red")))
case("UDim", one(UDim.new(0.5, -3)))
case("UDim2", one(UDim2.new(0.1, 10, 0.9, -4)))
case("Rect", one(Rect.new(0.5, 1, 2.5, 3)))
case("NumberRange", one(NumberRange.new(0.1, 0.9)))
case("NumberSequence", one(NumberSequence.new({ NumberSequenceKeypoint.new(0, 0.1, 0.2), NumberSequenceKeypoint.new(1, 0.7) })))
case("ColorSequence", one(ColorSequence.new({ ColorSequenceKeypoint.new(0, Color3.new(0.1, 0.2, 0.3)), ColorSequenceKeypoint.new(1, Color3.new(1, 0, 0)) })))
case("Ray", one(Ray.new(Vector3.new(0.1, 0.2, 0.3), Vector3.new(1, 2, 3))))
case("Region3", one(Region3.new(Vector3.new(-1, -2, -3), Vector3.new(4, 5, 6))))
case("PhysicalProperties", one(PhysicalProperties.new(0.7, 0.3, 0.5, 1, 2)))
case("DateTime", one(DateTime.fromUnixTimestampMillis(1700000000123)))
case("EnumItem", one(Enum.Material.Plastic))
case("Font", function()
	return table.pack(Font.new("rbxasset://fonts/families/GothamSSm.json", Enum.FontWeight.Bold, Enum.FontStyle.Italic))
end)
case("TweenInfo", function()
	return table.pack(TweenInfo.new(1.5, Enum.EasingStyle.Quad, Enum.EasingDirection.InOut, 2, true, 0.25))
end)
case("Faces", function()
	return table.pack(Faces.new(Enum.NormalId.Top, Enum.NormalId.Front))
end)
case("Axes", function()
	return table.pack(Axes.new(Enum.Axis.X, Enum.Axis.Z))
end)

-- Instances and functions
case("Instance Workspace", function()
	return table.pack(workspace)
end)
case("Instance Terrain", function()
	return table.pack(workspace.Terrain)
end)
case("Instance not replicated", function()
	return table.pack(Instance.new("Part"))
end)
case("function", one(function() end))

-- How many arguments, and nils among them
case("args none", function()
	return table.pack()
end)
case("args (nil)", function()
	return table.pack(nil)
end)
case("args (nil, 1)", function()
	return table.pack(nil, 1)
end)
case("args (1, nil)", function()
	return table.pack(1, nil)
end)
case("args (1, nil, nil)", function()
	return table.pack(1, nil, nil)
end)
case("args (1, nil, 2, nil)", function()
	return table.pack(1, nil, 2, nil)
end)

-- Tables
case("table empty", one({}))
case("table array", one({ 1, 2, 3 }))
case("table array with a hole", one({ 1, nil, 3 }))
case("table array of 1000", function()
	local t = table.create(1000)
	for i = 1, 1000 do
		t[i] = i / 7
	end
	return table.pack(t)
end)
case("table mixed", one({ 1, 2, a = 3 }))
case("table sparse number keys", one({ [1] = "a", [3] = "c" }))
case("table number key only", one({ [10] = "x" }))
case("table float key", one({ [1.5] = "x" }))
case("table keys 0 and 1", one({ [0] = "z", [1] = "a" }))
case("table negative key", one({ [-1] = "n" }))
case("table numeric string keys", one({ ["1"] = "a", ["2"] = "b" }))
case("table boolean key", one({ [true] = "t" }))
case("table Instance key", function()
	return table.pack({ [workspace] = "w" })
end)
case("table Vector3 key", one({ [Vector3.new(1, 2, 3)] = "v" }))
case("table table key", one({ [{}] = "t" }))
case("table with a metatable", one(setmetatable({ a = 1 }, { __index = function()
	return 0
end })))
case("table nested", one({ a = { b = { c = { 1, 2 } } } }))
case("table NaN value", one({ n = 0 / 0 }))
case("table function value", one({ f = function() end, a = 1 }))
case("table cyclic", function()
	local t = { a = 1 }
	t.self = t
	return table.pack(t)
end)

-- Where two descriptions first differ, with some of each around it
local function window(sent: string, got: string): string
	local at = 1
	while at <= #sent and string.byte(sent, at) == string.byte(got, at) do
		at += 1
	end
	local from = math.max(1, at - 60)
	local function cut(s)
		local piece = string.sub(s, from, from + 240)
		return (if from > 1 then "…" else "") .. piece .. (if from + 240 < #s then "…" else "")
	end
	return "      sent: " .. cut(sent) .. "\n      got:  " .. cut(got)
end

-- One line: what the case's arguments were sent as and arrived as
local function compare(index: number, got): string
	local entry = cases[index]
	local ok, sent = pcall(entry.make)
	if not ok then
		return "SKIP  " .. entry.name .. ": could not build here: " .. tostring(sent)
	end
	local a, b = dumpArgs(sent), dumpArgs(got)
	if a == b then
		return "SAME  " .. entry.name
	end
	return "DIFF  " .. entry.name .. "\n" .. window(a, b)
end

-- Fires every case through `fire(index, ...)`: the errors, one line each
local function sendAll(fire): { string }
	local errors = {}
	for index, entry in cases do
		local ok, args = pcall(entry.make)
		if not ok then
			table.insert(errors, entry.name .. ": could not build: " .. tostring(args))
			continue
		end
		local sent, why = pcall(fire, index, table.unpack(args, 1, args.n))
		if not sent then
			table.insert(errors, entry.name .. ": " .. tostring(why))
		end
	end
	return errors
end

-- Every case's line, in order, from the lines that arrived
local function lines(results: { [number]: string }): string
	local out = {}
	for index, entry in cases do
		table.insert(out, results[index] or ("MISSING  " .. entry.name))
	end
	return table.concat(out, "\n")
end

return {
	cases = cases,
	compare = compare,
	sendAll = sendAll,
	lines = lines,
}
