local __NAME__ = {}

-- `z`: schemas, as index.d.tilua declares them. A schema is a table whose
-- metatable is `Schema`; each of its methods answers a new one and leaves the
-- one it was called on alone.
--
-- Checking a value is `run(schema, value, path, issues)`: it answers whether
-- the value passed and what it parses to, and adds what was wrong to
-- `issues`, each with the path it was found at.

local Schema = {}

local typeOf = typeof or type

-- What a value is, as an error message says it: Luau's name for it, with a
-- table told apart as an array or an object.
local function describe(value)
	local kind = typeOf(value)
	if kind == "number" and value ~= value then
		return "nan"
	end
	if kind ~= "table" then
		return kind
	end
	if next(value) == nil then
		return "object"
	end
	if #value > 0 then
		return "array"
	end
	return "object"
end

local function make(kind, check, fields)
	local schema = setmetatable({ kind = kind, check = check, steps = {} }, Schema)
	if fields then
		for key, value in pairs(fields) do
			schema[key] = value
		end
	end
	return schema
end

-- The same schema, with `step` run after the ones it has.
local function withStep(self, step)
	local copy = setmetatable({}, Schema)
	for key, value in pairs(self) do
		copy[key] = value
	end
	local steps = {}
	for i = 1, #self.steps do
		steps[i] = self.steps[i]
	end
	steps[#steps + 1] = step
	copy.steps = steps
	return copy
end

local function check(self, test, message)
	return withStep(self, function(value)
		if test(value) then
			return value, nil
		end
		return value, message
	end)
end

local function map(self, change)
	return withStep(self, function(value)
		return change(value), nil
	end)
end

local function addIssue(issues, path, message)
	local copy = __ARRAY__({})
	for i = 1, #path do
		copy[i] = path[i]
	end
	issues[#issues + 1] = { path = copy, message = message }
end

local function pathTo(path, key)
	local out = {}
	for i = 1, #path do
		out[i] = path[i]
	end
	out[#out + 1] = key
	return out
end

-- A check answers whether the value passed and what it parses to — and,
-- for a list or an object whose own members failed, `true` third: it is
-- still a list, so its own steps (`max`) are run on it and say what they
-- find too, as zod does.
local function run(schema, value, path, issues)
	local ok, out, isKind = schema.check(schema, value, path, issues)
	if not ok and not isKind then
		return false, nil
	end
	-- Every step runs, so a value too short and missing a prefix is told
	-- both; a step after a failed one still sees the value.
	local passed = ok
	for i = 1, #schema.steps do
		local message
		out, message = schema.steps[i](out)
		if message ~= nil then
			addIssue(issues, path, message)
			passed = false
		end
	end
	if not ok then
		return false, nil
	end
	return passed, out
end

-- `tags[2]: Expected string, received number`, one line per issue.
local function formatPath(path)
	local out = ""
	for i = 1, #path do
		local key = path[i]
		if type(key) == "number" then
			out = out .. "[" .. key .. "]"
		elseif out == "" then
			out = tostring(key)
		else
			out = out .. "." .. tostring(key)
		end
	end
	return out
end

local function errorOf(issues)
	local lines = {}
	for i = 1, #issues do
		local issue = issues[i]
		local at = formatPath(issue.path)
		lines[i] = at == "" and issue.message or (at .. ": " .. issue.message)
	end
	return { message = table.concat(lines, "\n"), issues = __ARRAY__(issues) }
end

local function expected(kind, message)
	return function(_, value, path, issues)
		if typeOf(value) == kind and not (kind == "number" and value ~= value) then
			return true, value
		end
		addIssue(issues, path, message or ("Expected " .. kind .. ", received " .. describe(value)))
		return false, nil
	end
end

function Schema:safeParse(value)
	local issues = {}
	local ok, out = run(self, value, {}, issues)
	if ok then
		return { success = true, data = out }
	end
	return { success = false, error = errorOf(issues) }
end

function Schema:parse(value)
	local result = self:safeParse(value)
	if result.success then
		return result.data
	end
	error(result.error.message, 2)
end

function Schema:is(value)
	local ok = run(self, value, {}, {})
	return ok
end

function Schema:optional()
	return make("optional", function(_, value, path, issues)
		if value == nil then
			return true, nil
		end
		return run(self, value, path, issues)
	end)
end

function Schema:default(fallback)
	return make("default", function(_, value, path, issues)
		if value == nil then
			value = fallback
		end
		return run(self, value, path, issues)
	end)
end

function Schema:refine(test, message)
	return check(self, test, message or "Invalid input")
end

function Schema:transform(change)
	return make("transform", function(_, value, path, issues)
		local ok, out = run(self, value, path, issues)
		if not ok then
			return false, nil
		end
		return true, change(out)
	end)
end

function Schema:array()
	return __NAME__.array(self)
end

-- `min`, `max` and `length` read a string's or a list's `#`; the words the
-- message uses are the only difference.
local function lengthChecks(noun)
	return {
		min = function(self, n, message)
			return check(self, function(v) return #v >= n end,
				message or (noun .. " must contain at least " .. n .. " " .. self.unit))
		end,
		max = function(self, n, message)
			return check(self, function(v) return #v <= n end,
				message or (noun .. " must contain at most " .. n .. " " .. self.unit))
		end,
		length = function(self, n, message)
			return check(self, function(v) return #v == n end,
				message or (noun .. " must contain exactly " .. n .. " " .. self.unit))
		end,
		nonempty = function(self, message)
			return check(self, function(v) return #v > 0 end, message or (noun .. " must not be empty"))
		end,
	}
end

local StringMethods = lengthChecks("String")

function StringMethods.pattern(self, pattern, message)
	return check(self, function(v) return string.find(v, pattern) ~= nil end,
		message or ("String must match the pattern " .. pattern))
end

function StringMethods.startsWith(self, text, message)
	return check(self, function(v) return string.sub(v, 1, #text) == text end,
		message or ("String must start with \"" .. text .. "\""))
end

function StringMethods.endsWith(self, text, message)
	return check(self, function(v) return text == "" or string.sub(v, -#text) == text end,
		message or ("String must end with \"" .. text .. "\""))
end

function StringMethods.includes(self, text, message)
	return check(self, function(v) return string.find(v, text, 1, true) ~= nil end,
		message or ("String must include \"" .. text .. "\""))
end

function StringMethods.trim(self)
	return map(self, function(v) return (string.gsub(v, "^%s*(.-)%s*$", "%1")) end)
end

function StringMethods.lower(self)
	return map(self, string.lower)
end

function StringMethods.upper(self)
	return map(self, string.upper)
end

local NumberMethods = {}

local function compare(name, test, words)
	NumberMethods[name] = function(self, n, message)
		return check(self, function(v) return test(v, n) end,
			message or ("Number must be " .. words .. " " .. tostring(n)))
	end
end

compare("min", function(v, n) return v >= n end, "greater than or equal to")
compare("max", function(v, n) return v <= n end, "less than or equal to")
compare("gt", function(v, n) return v > n end, "greater than")
compare("lt", function(v, n) return v < n end, "less than")
compare("multipleOf", function(v, n) return v % n == 0 end, "a multiple of")

local function sign(name, test, words)
	NumberMethods[name] = function(self, message)
		return check(self, test, message or ("Number must be " .. words))
	end
end

sign("int", function(v) return v == math.floor(v) and v ~= math.huge and v ~= -math.huge end, "an integer")
sign("positive", function(v) return v > 0 end, "greater than 0")
sign("negative", function(v) return v < 0 end, "less than 0")
sign("nonnegative", function(v) return v >= 0 end, "greater than or equal to 0")
sign("nonpositive", function(v) return v <= 0 end, "less than or equal to 0")
sign("finite", function(v) return v ~= math.huge and v ~= -math.huge end, "finite")

local ArrayMethods = lengthChecks("Array")

-- The shape's keys in order, so issues come out the same way every time.
local function keysOf(shape)
	local keys = {}
	for key in pairs(shape) do
		keys[#keys + 1] = key
	end
	table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
	return keys
end

local ObjectMethods = {}

local function object(shape, strict)
	local keys = keysOf(shape)
	return make("object", function(_, value, path, issues)
		if type(value) ~= "table" then
			addIssue(issues, path, "Expected object, received " .. describe(value))
			return false, nil
		end
		local out = {}
		local ok = true
		for i = 1, #keys do
			local key = keys[i]
			local passed, parsed = run(shape[key], value[key], pathTo(path, key), issues)
			if passed then
				out[key] = parsed
			else
				ok = false
			end
		end
		if strict then
			local unknown = {}
			for key in pairs(value) do
				if shape[key] == nil then
					unknown[#unknown + 1] = "'" .. tostring(key) .. "'"
				end
			end
			if #unknown > 0 then
				table.sort(unknown)
				addIssue(issues, path, "Unrecognized key(s) in object: " .. table.concat(unknown, ", "))
				ok = false
			end
		end
		if not ok then
			return false, value, true
		end
		return true, out
	end, { shape = shape, isStrict = strict, methods = ObjectMethods })
end

function ObjectMethods.partial(self)
	local shape = {}
	for key, schema in pairs(self.shape) do
		shape[key] = schema:optional()
	end
	return object(shape, self.isStrict)
end

function ObjectMethods.extend(self, more)
	local shape = {}
	for key, schema in pairs(self.shape) do
		shape[key] = schema
	end
	for key, schema in pairs(more) do
		shape[key] = schema
	end
	return object(shape, self.isStrict)
end

function ObjectMethods.pick(self, ...)
	local shape = {}
	for i = 1, select("#", ...) do
		local key = select(i, ...)
		shape[key] = self.shape[key]
	end
	return object(shape, self.isStrict)
end

function ObjectMethods.omit(self, ...)
	local left = {}
	for key, schema in pairs(self.shape) do
		left[key] = schema
	end
	for i = 1, select("#", ...) do
		left[select(i, ...)] = nil
	end
	return object(left, self.isStrict)
end

function ObjectMethods.strict(self)
	return object(self.shape, true)
end

-- A schema of a kind reaches that kind's own methods, then everything every
-- schema has.
Schema.__index = function(self, key)
	local methods = rawget(self, "methods")
	if methods ~= nil and methods[key] ~= nil then
		return methods[key]
	end
	return Schema[key]
end

function __NAME__.string(message)
	return make("string", expected("string", message), { methods = StringMethods, unit = "character(s)" })
end

function __NAME__.number(message)
	return make("number", expected("number", message), { methods = NumberMethods })
end

function __NAME__.boolean(message)
	return make("boolean", expected("boolean", message))
end

local function anything(_, value)
	return true, value
end

function __NAME__.any()
	return make("any", anything)
end

function __NAME__.unknown()
	return make("unknown", anything)
end

local function show(value)
	return type(value) == "string" and ("\"" .. value .. "\"") or tostring(value)
end

function __NAME__.literal(literal)
	return make("literal", function(_, value, path, issues)
		if value == literal then
			return true, value
		end
		addIssue(issues, path, "Expected " .. show(literal) .. ", received " .. show(value))
		return false, nil
	end, { literal = literal })
end

__NAME__["enum"] = function(values)
	local listed = {}
	local names = {}
	for i = 1, #values do
		listed[values[i]] = true
		names[i] = show(values[i])
	end
	return make("enum", function(_, value, path, issues)
		if value ~= nil and listed[value] then
			return true, value
		end
		addIssue(issues, path, "Expected " .. table.concat(names, " | ") .. ", received " .. show(value))
		return false, nil
	end, { options = values })
end

local function isList(value)
	local count = 0
	for _ in pairs(value) do
		count = count + 1
	end
	return count == #value
end

function __NAME__.array(item)
	return make("array", function(_, value, path, issues)
		if type(value) ~= "table" or not isList(value) then
			addIssue(issues, path, "Expected array, received " .. describe(value))
			return false, nil
		end
		local out = __ARRAY__({})
		local ok = true
		for i = 1, #value do
			local passed, parsed = run(item, value[i], pathTo(path, i), issues)
			if passed then
				out[i] = parsed
			else
				ok = false
			end
		end
		if not ok then
			return false, value, true
		end
		return true, out
	end, { element = item, methods = ArrayMethods, unit = "element(s)" })
end

function __NAME__.tuple(items)
	return make("tuple", function(_, value, path, issues)
		if type(value) ~= "table" then
			addIssue(issues, path, "Expected array, received " .. describe(value))
			return false, nil
		end
		if #value > #items then
			addIssue(issues, path, "Array must contain at most " .. #items .. " element(s)")
			return false, nil
		end
		local out = __ARRAY__({})
		local ok = true
		for i = 1, #items do
			local passed, parsed = run(items[i], value[i], pathTo(path, i), issues)
			if passed then
				out[i] = parsed
			else
				ok = false
			end
		end
		return ok, out
	end, { items = items })
end

function __NAME__.object(shape)
	return object(shape, false)
end

function __NAME__.record(key, item)
	return make("record", function(_, value, path, issues)
		if type(value) ~= "table" then
			addIssue(issues, path, "Expected object, received " .. describe(value))
			return false, nil
		end
		local out = {}
		local ok = true
		for k, v in pairs(value) do
			local at = pathTo(path, k)
			local keyPassed, parsedKey = run(key, k, at, issues)
			local valuePassed, parsedValue = run(item, v, at, issues)
			if keyPassed and valuePassed then
				out[parsedKey] = parsedValue
			else
				ok = false
			end
		end
		return ok, out
	end)
end

-- A key every option is an object with a literal at — `type` of
-- `{ type: z.literal("cmd") }` and `{ type: z.literal("msg") }` — and the
-- literal each option has there. Nil when the options have none.
local function discriminatorOf(options)
	local first = options[1]
	if first == nil or first.kind ~= "object" then
		return nil
	end
	local keys = keysOf(first.shape)
	for k = 1, #keys do
		local key = keys[k]
		if first.shape[key].kind == "literal" then
			local literals = {}
			for i = 1, #options do
				local field = options[i].kind == "object" and options[i].shape[key] or nil
				if field == nil or field.kind ~= "literal" then
					literals = nil
					break
				end
				literals[i] = field.literal
			end
			if literals ~= nil then
				return key, literals
			end
		end
	end
	return nil
end

-- Is every issue inside the value, rather than about the value itself? An
-- option that says only what is wrong with a field took the value for its
-- kind of thing, and is the one it was most likely meant to be.
local function onlyInside(issues, depth)
	for i = 1, #issues do
		if #issues[i].path <= depth then
			return false
		end
	end
	return true
end

-- The first option that takes the value is what it parses to. When none
-- does, the union says what was wrong with the option the value was meant
-- to be, as zod's discriminated union does: the one whose literal the value
-- has at the key that tells the options apart, or else the one that took it
-- for its kind of thing and has the fewest complaints — `team: Expected
-- number, received string` rather than that no option matched.
function __NAME__.union(options)
	return make("union", function(_, value, path, issues)
		local found = {}
		for i = 1, #options do
			local own = {}
			local passed, parsed = run(options[i], value, path, own)
			if passed then
				return true, parsed
			end
			found[i] = own
		end
		if type(value) == "table" then
			local key, literals = discriminatorOf(options)
			if key ~= nil then
				for i = 1, #options do
					if value[key] == literals[i] then
						for _, issue in ipairs(found[i]) do
							issues[#issues + 1] = issue
						end
						return false, nil
					end
				end
				local names = {}
				for i = 1, #literals do
					names[i] = show(literals[i])
				end
				addIssue(issues, pathTo(path, key), "Expected " .. table.concat(names, " | ") .. ", received " .. show(value[key]))
				return false, nil
			end
		end
		local closest
		for i = 1, #options do
			local own = found[i]
			if #own > 0 and onlyInside(own, #path) and (closest == nil or #own < #closest) then
				closest = own
			end
		end
		if closest ~= nil then
			for _, issue in ipairs(closest) do
				issues[#issues + 1] = issue
			end
			return false, nil
		end
		addIssue(issues, path, "Invalid input: it matches none of the union's " .. #options .. " options, received " .. describe(value))
		return false, nil
	end, { options = options })
end

function __NAME__.optional(schema)
	return schema:optional()
end

function __NAME__.custom(test, message)
	return make("custom", function(_, value, path, issues)
		if test(value) then
			return true, value
		end
		addIssue(issues, path, message or "Invalid input")
		return false, nil
	end)
end
