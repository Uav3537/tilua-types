local __NAME__ = {}

-- The namespaces of index.d.tilua — `env`, `fs`, `closure`, ... — built from
-- whatever the executor has. The compiler reads each namespace from here: none
-- of them is the executor's own global, and most executors have none of them.
--
-- Each function is looked up once, as the script starts, under every spelling
-- executors use for it; the first one there is the one called. With none of
-- them it is nil — and a name that is there but is not a function (a table, a
-- stub value) counts as not there. The namespace holds no function the executor
-- does not have, so `if (fs.write)` says whether it does.

local function pick(...)
	for i = 1, select("#", ...) do
		local found = select(i, ...)
		if type(found) == "function" then
			return found
		end
	end
	return nil
end

-- `t[key]`, where `t` may not be a table at all — `syn.request` in an
-- executor with no `syn`.
local function field(t, key)
	if type(t) == "table" then
		return t[key]
	end
	return nil
end

-- A function whose Luau answer is two values, answering one table with them
-- under these names.
local function named(f, first, second)
	if f == nil then
		return nil
	end
	return function(...)
		local a, b = f(...)
		return { [first] = a, [second] = b }
	end
end

__NAME__.env = {
	getgenv = pick(getgenv),
	getrenv = pick(getrenv),
	getreg = pick(getreg),
	getgc = pick(getgc),
	filtergc = pick(filtergc),
}

__NAME__.closure = {
	hook = pick(hookfunction, replaceclosure),
	restore = pick(restorefunction),
	clone = pick(clonefunction),
	newcclosure = pick(newcclosure),
	iscclosure = pick(iscclosure),
	islclosure = pick(islclosure),
	isexecutorclosure = pick(isexecutorclosure, isourclosure, checkclosure),
	checkcaller = pick(checkcaller),
	hash = pick(getfunctionhash),
	bytecode = pick(getfunctionbytecode),
}

__NAME__.metatable = {
	getraw = pick(getrawmetatable),
	setraw = pick(setrawmetatable),
	isreadonly = pick(isreadonly),
	setreadonly = pick(setreadonly),
	hook = pick(hookmetamethod),
	getnamecallmethod = pick(getnamecallmethod),
}

__NAME__.scripts = {
	calling = pick(getcallingscript),
	all = pick(getscripts),
	running = pick(getrunningscripts),
	loadedmodules = pick(getloadedmodules),
	fromthread = pick(getscriptfromthread),
	env = pick(getsenv),
	bytecode = pick(getscriptbytecode, dumpstring),
	closure = pick(getscriptclosure, getscriptfunction),
	hash = pick(getscripthash),
	decompile = pick(decompile),
}

__NAME__.identity = {
	get = pick(getthreadidentity, getidentity, getthreadcontext),
	set = pick(setthreadidentity, setidentity, setthreadcontext),
}

local gethidden = pick(gethiddenproperty)

__NAME__.instance = {
	cloneref = pick(cloneref),
	compare = pick(compareinstances),
	all = pick(getinstances),
	nilparented = pick(getnilinstances),
	gethui = pick(gethui),
	gethidden = named(gethidden, "value", "hidden"),
	sethidden = pick(sethiddenproperty),
	isscriptable = pick(isscriptable),
	setscriptable = pick(setscriptable),
	getcallback = pick(getcallbackvalue),
	fireclickdetector = pick(fireclickdetector),
	fireproximityprompt = pick(fireproximityprompt),
	firetouch = pick(firetouchinterest),
	getobjects = pick(getobjects),
	isnetworkowner = pick(isnetworkowner),
	save = pick(saveinstance),
}

__NAME__.cache = {
	invalidate = pick(field(cache, "invalidate")),
	replace = pick(field(cache, "replace")),
	iscached = pick(field(cache, "iscached")),
}

__NAME__.signal = {
	connections = pick(getconnections),
	fire = pick(firesignal),
	replicate = pick(replicatesignal),
}

local loadfileOf = pick(loadfile)

__NAME__.fs = {
	read = pick(readfile),
	write = pick(writefile),
	append = pick(appendfile),
	delete = pick(delfile),
	isfile = pick(isfile),
	list = pick(listfiles),
	makefolder = pick(makefolder),
	deletefolder = pick(delfolder),
	isfolder = pick(isfolder),
	dofile = pick(dofile),
	loadfile = loadfileOf and function(path, chunkname)
		local f, message = loadfileOf(path, chunkname)
		if f == nil then
			return { success = false, error = message }
		end
		return { success = true, data = f }
	end or nil,
	getcustomasset = pick(getcustomasset),
}

__NAME__.websocket = {
	connect = pick(field(WebSocket, "connect"), field(WebSocket, "Connect")),
}

__NAME__.encoding = {
	base64encode = pick(base64encode, field(crypt, "base64encode"), field(crypt, "base64_encode"),
		field(field(crypt, "base64"), "encode"), field(base64, "encode"), base64_encode),
	base64decode = pick(base64decode, field(crypt, "base64decode"), field(crypt, "base64_decode"),
		field(field(crypt, "base64"), "decode"), field(base64, "decode"), base64_decode),
	lz4compress = pick(lz4compress),
	lz4decompress = pick(lz4decompress),
}

__NAME__.crypt = {
	encrypt = named(pick(field(crypt, "encrypt")), "ciphertext", "iv"),
	decrypt = pick(field(crypt, "decrypt")),
	hash = pick(field(crypt, "hash")),
	generatebytes = pick(field(crypt, "generatebytes")),
	generatekey = pick(field(crypt, "generatekey")),
}

__NAME__.drawing = {
	new = pick(field(Drawing, "new")),
	fonts = field(Drawing, "Fonts"),
	clear = pick(cleardrawcache),
	getproperty = pick(getrenderproperty),
	setproperty = pick(setrenderproperty),
	isdrawing = pick(isrenderobj),
}

__NAME__.rconsole = {
	create = pick(rconsolecreate, consolecreate),
	destroy = pick(rconsoledestroy, consoledestroy),
	clear = pick(rconsoleclear, consoleclear),
	print = pick(rconsoleprint, consoleprint),
	settitle = pick(rconsolesettitle, rconsolename, consolesettitle),
	input = pick(rconsoleinput, consoleinput),
}

__NAME__.input = {
	isactive = pick(isrbxactive, isgameactive),
	mouse1click = pick(mouse1click),
	mouse1press = pick(mouse1press),
	mouse1release = pick(mouse1release),
	mouse2click = pick(mouse2click),
	mouse2press = pick(mouse2press),
	mouse2release = pick(mouse2release),
	mousemoveabs = pick(mousemoveabs),
	mousemoverel = pick(mousemoverel),
	mousescroll = pick(mousescroll),
	keypress = pick(keypress),
	keyrelease = pick(keyrelease),
	keyclick = pick(keyclick),
}

__NAME__.executor = {
	identify = named(pick(identifyexecutor, getexecutorname), "name", "version"),
	hwid = pick(gethwid),
	setfpscap = pick(setfpscap),
	getfpscap = pick(getfpscap),
	messagebox = pick(messagebox),
}

__NAME__.clipboard = {
	set = pick(setclipboard, toclipboard),
	setrbx = pick(setrbxclipboard),
}

__NAME__.teleport = {
	queue = pick(queue_on_teleport, queueonteleport, queueteleport, field(syn, "queue_on_teleport")),
}

__NAME__.actor = {
	all = pick(getactors),
	run = pick(run_on_actor),
	isparallel = pick(isparallel),
}

-- What a request body can hold that a Luau table cannot: a key whose value
-- is nil. A body built by a function may hold `types.null` and
-- `types.undefined` for it, and a body that is a table is sent as JSON —
-- the language's (`__JSON__`), which writes them as what they say, and
-- `[]` and `{}` as what they are.

local send = pick(request, http_request, field(http, "request"), field(syn, "request"), field(fluxus, "request"))

local types = { null = __JSON__.null, undefined = __JSON__.undefined }

local function hasHeader(headers, name)
	for key in pairs(headers) do
		if type(key) == "string" and key:lower() == name then
			return true
		end
	end
	return false
end

local function built(options)
	if options.Body == nil or type(options.Body) == "string" then
		return options
	end
	local copy = {}
	for key, value in pairs(options) do
		copy[key] = value
	end
	copy.Body = __JSON__.encode(options.Body)
	local headers = {}
	for key, value in pairs(options.Headers or {}) do
		headers[key] = value
	end
	if not hasHeader(headers, "content-type") then
		headers["Content-Type"] = "application/json"
	end
	copy.Headers = headers
	return copy
end

-- Some executors (Solara) fail with "Can't parse JSON" when `Headers` is an
-- empty table, as they send it on as JSON `[]`: one with no headers is sent
-- without the field.
local function withoutEmptyHeaders(options)
	if type(options) ~= "table" or type(options.Headers) ~= "table" or next(options.Headers) ~= nil then
		return options
	end
	local copy = {}
	for key, value in pairs(options) do
		copy[key] = value
	end
	copy.Headers = nil
	return copy
end

__NAME__.http = {
	request = send and function(options)
		if type(options) == "function" then
			return send(withoutEmptyHeaders(built(options(types))))
		end
		return send(withoutEmptyHeaders(options))
	end or nil,
}

-- A table every script of this project shares — what `env.getmain()` answers,
-- and the HTTP cache beside it — kept in the first of `getgenv()`, `shared`
-- and `_G` there is. It is kept under a name nothing else can look up, as the
-- bridge names its remotes: the HMAC of this machine's fingerprint under the
-- project's secret, which the compiler writes in. Another
-- script sees one more key of random hex; only this project's scripts, on this
-- machine, know which.
--
-- The SHA-256, HMAC and AES-GCM are @tilua-types/crypto's runtime, put here
-- by the compiler and set up the first time it is needed.

local SECRET = __SECRET__

local freeze = table.freeze or function(t)
	return t
end

local loadCrypto = __CRYPTO__
local cryptoLib

local function lib()
	if cryptoLib == nil then
		cryptoLib = loadCrypto()
	end
	return cryptoLib
end

local function hmacHex(key, text)
	return lib().hmacSha256(key, text).hex
end

-- The fingerprint, as FingerprintJS makes a browser's: many components, each
-- something this machine and executor answer the same way on every run, put
-- together and hashed. A component that cannot be read is left out, as one
-- the browser does not have. Nothing timed (a benchmark of the CPU is
-- different on every run), nothing a player changes as they play (the
-- window's size, the client's settings), and nothing that changes every week
-- (Roblox's version, the executor's version), or what is kept under the
-- fingerprint would be lost with it:
--
--   - `hwid`: the executor's `gethwid`;
--   - `clientid`: Roblox's id for the client install;
--   - `executor`: the executor's name;
--   - `capabilities`: which of the library's functions the executor has;
--   - `genv`: how many of the names sUNC and UNC define (`hookfunction`,
--     `getrawmetatable`, ...) are a function in `getgenv()`. Only those
--     names: whatever else a script put there does not count;
--   - `math`: what the CPU and the C library make of awkward floating-point
--     arguments, as FingerprintJS's `math` component;
--   - `quirks`: what the executor's own functions answer for a fixed input —
--     its base64 of edge bytes, its LZ4, its SHA-256 — where executors differ;
--   - `locale`: the system's locale;
--   - `timezone`: the offset from UTC in January and in July, which is the
--     timezone and its daylight saving, the same all year;
--   - `platform`: touch, keyboard, mouse, the platform and a ten-foot
--     interface.

local components

-- Every global of the executor's this library reads, written in by the
-- compiler from the names the runtime hands to `pick`
local SUNC_NAMES = __SUNC_NAMES__

local function shortHash(text)
	return string.sub(lib().sha256(text).hex, 1, 16)
end

local function sortedNames(names)
	table.sort(names)
	return #names .. ":" .. shortHash(table.concat(names, ","))
end

local function utcOffset(t)
	local here, utc = os.date("*t", t), os.date("!*t", t)
	here.isdst, utc.isdst = false, false
	return os.time(here) - os.time(utc)
end

local COMPONENTS = {
	hwid = function()
		return __NAME__.executor.hwid()
	end,
	clientid = function()
		return game:GetService("RbxAnalyticsService"):GetClientId()
	end,
	executor = function()
		return __NAME__.executor.identify().name
	end,
	capabilities = function()
		local names = {}
		for space, members in pairs(__NAME__) do
			if type(members) == "table" then
				for member, value in pairs(members) do
					if type(value) == "function" then
						names[#names + 1] = space .. "." .. member
					end
				end
			end
		end
		return sortedNames(names)
	end,
	genv = function()
		local genv = __NAME__.env.getgenv()
		local count = 0
		for _, name in SUNC_NAMES do
			local ok, value = pcall(function()
				return genv[name]
			end)
			if ok and type(value) == "function" then
				count = count + 1
			end
		end
		return count
	end,
	math = function()
		local values = {
			math.acos(0.123124234234234242), math.asin(0.123124234234234242), math.atan(0.5),
			math.atan2(-0.1, -1e-300), math.cos(21 * math.pi), math.sin(-1e300), math.tan(-1e300),
			math.exp(1), math.log(1e300), math.log10(7), math.sinh(1), math.cosh(1), math.tanh(1),
			math.pow(math.pi, -100), math.sqrt(2), math.fmod(1e300, 0.1),
		}
		local ok, noise = pcall(function()
			return math.noise(0.4, 1.7, 2.3)
		end)
		if ok then
			values[#values + 1] = noise
		end
		for i, value in values do
			values[i] = string.format("%.17g", value)
		end
		return shortHash(table.concat(values, ","))
	end,
	quirks = function()
		local parts = {}
		local function add(f)
			local ok, value = pcall(f)
			parts[#parts + 1] = ok and tostring(value) or "-"
		end
		add(function()
			return __NAME__.encoding.base64encode("\0\1\127\128\255tilua")
		end)
		add(function()
			return shortHash(__NAME__.encoding.lz4compress(string.rep("tilua-sunc ", 16)))
		end)
		add(function()
			return __NAME__.crypt.hash("tilua", "sha256")
		end)
		return shortHash(table.concat(parts, "|"))
	end,
	locale = function()
		return game:GetService("LocalizationService").SystemLocaleId
	end,
	timezone = function()
		return utcOffset(1577836800) .. "/" .. utcOffset(1593561600)
	end,
	platform = function()
		local input = game:GetService("UserInputService")
		local parts = { tostring(input.TouchEnabled), tostring(input.KeyboardEnabled), tostring(input.MouseEnabled) }
		local ok, platform = pcall(function()
			return input:GetPlatform()
		end)
		parts[#parts + 1] = ok and tostring(platform) or "-"
		local tenFoot
		ok, tenFoot = pcall(function()
			return game:GetService("GuiService"):IsTenFootInterface()
		end)
		parts[#parts + 1] = ok and tostring(tenFoot) or "-"
		return table.concat(parts, ",")
	end,
}

local function collect()
	if components == nil then
		components = {}
		for name, read in pairs(COMPONENTS) do
			local ok, value = pcall(read)
			if ok and value ~= nil then
				components[name] = tostring(value)
			end
		end
		freeze(components)
	end
	return components
end

local machineText

local function machine()
	if machineText == nil then
		local lines = {}
		for name, value in pairs(collect()) do
			lines[#lines + 1] = name .. "=" .. value
		end
		table.sort(lines)
		machineText = table.concat(lines, "\n")
	end
	return machineText
end

__NAME__.executor.fingerprint = function(salt)
	return hmacHex(type(salt) == "string" and salt or "tilua-sunc", machine())
end

__NAME__.executor.components = function()
	local copy = {}
	for name, value in pairs(collect()) do
		copy[name] = value
	end
	return copy
end

local ROOT_VERSION = 1
local rootKey

local function holder()
	local getgenv = __NAME__.env.getgenv
	if getgenv then
		local ok, genv = pcall(getgenv)
		if ok and type(genv) == "table" then
			return genv
		end
	end
	if type(shared) == "table" then
		return shared
	end
	return _G
end

local function root()
	if rootKey == nil then
		rootKey = string.sub(hmacHex(SECRET, "main\n" .. machine()), 1, 24)
	end
	local where = holder()
	local found = rawget(where, rootKey)
	if type(found) ~= "table" or found.version ~= ROOT_VERSION then
		local globals = type(found) == "table" and type(found.globals) == "table" and found.globals or {}
		found = { version = ROOT_VERSION, globals = globals, http = { entries = {}, count = 0, clock = 0 } }
		rawset(where, rootKey, found)
	end
	return found
end

__NAME__.env.getmain = function()
	return root().globals
end

-- Every method answers a new builder and leaves the one it was called on as it
-- was, so one with a base URL and headers can be kept and built on. What a
-- builder holds is in `states`, out of the builder itself: the builder is an
-- empty frozen table.
--
-- A GET is cached the way a browser's private cache does (RFC 9111): the
-- response's `Cache-Control` (`max-age`, `no-store`, `no-cache`,
-- `must-revalidate`), `Expires` and `Date`, `Age`, a guess from
-- `Last-Modified` when nothing says how long, `Vary`, and revalidation with
-- `If-None-Match` / `If-Modified-Since`, a 304 refreshing what was kept. The
-- request's own `Cache-Control` (`no-store`, `no-cache`, `max-age`,
-- `max-stale`, `min-fresh`, `only-if-cached`) and `Pragma: no-cache` are
-- honoured, and `:cache(mode)` takes fetch's modes. A POST, PUT, PATCH or
-- DELETE that succeeds forgets what was kept for its URL.
--
-- What is kept is in memory, in the table `env.getmain()` sits beside, and on
-- disk when the executor has a filesystem: one file a URL, in a folder, both
-- named by HMACs, each sealed with AES-GCM under a key from the project's
-- secret and this machine.

local CACHEABLE = {
	[200] = true, [203] = true, [204] = true, [300] = true, [301] = true, [308] = true,
	[404] = true, [405] = true, [410] = true, [414] = true, [501] = true,
}
local UNSAFE = { POST = true, PUT = true, PATCH = true, DELETE = true }
-- The longest a response is guessed fresh for from its Last-Modified
local HEURISTIC_LIMIT = 86400
-- Entries kept in memory; past it the least recently used goes (its file stays)
local MEMORY_LIMIT = 128
-- Varied on whether the response says so or not: one URL asked with two
-- tokens is two answers
local ALWAYS_VARY = { "authorization" }

local function lowerHeaders(headers)
	local out = {}
	if type(headers) == "table" then
		for key, value in pairs(headers) do
			if type(key) == "string" then
				out[string.lower(key)] = tostring(value)
			end
		end
	end
	return out
end

local function copyOf(t)
	local out = {}
	for key, value in pairs(t) do
		out[key] = value
	end
	return out
end

-- `Cache-Control` as `{ ["max-age"] = "60", ["no-cache"] = true }`
local function directives(value)
	local out = {}
	if type(value) ~= "string" then
		return out
	end
	for part in string.gmatch(value, "[^,]+") do
		local name, argument = string.match(part, "^%s*([^=%s]+)%s*=%s*\"?([^\"]*)\"?%s*$")
		if name then
			out[string.lower(name)] = argument
		else
			name = string.match(part, "^%s*(.-)%s*$")
			if name ~= "" then
				out[string.lower(name)] = true
			end
		end
	end
	return out
end

local function seconds(value)
	if type(value) ~= "string" then
		return nil
	end
	return tonumber(string.match(value, "^%s*(%d+)%s*$"))
end

local MONTHS = {
	jan = 1, feb = 2, mar = 3, apr = 4, may = 5, jun = 6,
	jul = 7, aug = 8, sep = 9, oct = 10, nov = 11, dec = 12,
}

-- Days from 1970-01-01 to a date of the proleptic Gregorian calendar
local function daysFromCivil(y, m, d)
	if m <= 2 then
		y = y - 1
	end
	local era = math.floor(y / 400)
	local yearOfEra = y - era * 400
	local dayOfYear = math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1
	local dayOfEra = yearOfEra * 365 + math.floor(yearOfEra / 4) - math.floor(yearOfEra / 100) + dayOfYear
	return era * 146097 + dayOfEra - 719468
end

-- An HTTP date as Unix seconds: `Sun, 06 Nov 1994 08:49:37 GMT`, the RFC 850
-- form and asctime's. Nil for anything else.
local function httpDate(value)
	if type(value) ~= "string" then
		return nil
	end
	local d, mon, y, h, mi, s = string.match(value, "(%d%d?)[ %-](%a%a%a)[ %-](%d+) (%d%d):(%d%d):(%d%d)")
	if not d then
		mon, d, h, mi, s, y = string.match(value, "(%a%a%a) +(%d%d?) (%d%d):(%d%d):(%d%d) (%d%d%d%d)")
	end
	local month = mon and MONTHS[string.lower(mon)]
	if not month then
		return nil
	end
	local year = tonumber(y)
	if year < 100 then
		year = year + (year < 70 and 2000 or 1900)
	end
	return daysFromCivil(year, month, tonumber(d)) * 86400 + tonumber(h) * 3600 + tonumber(mi) * 60 + tonumber(s)
end

-- What a response is kept as, or nil when it is not to be kept
local function makeEntry(url, requestHeaders, status, statusText, headers, body, requestTime, responseTime)
	local control = directives(headers["cache-control"])
	if control["no-store"] then
		return nil
	end
	local vary = {}
	for _, name in ALWAYS_VARY do
		vary[name] = requestHeaders[name] or ""
	end
	if headers["vary"] then
		for name in string.gmatch(headers["vary"], "[^,%s]+") do
			if name == "*" then
				return nil
			end
			name = string.lower(name)
			vary[name] = requestHeaders[name] or ""
		end
	end
	local date = httpDate(headers["date"]) or responseTime
	local initialAge = math.max(responseTime - date, seconds(headers["age"]) or 0) + (responseTime - requestTime)
	local lifetime = 0
	local maxAge = seconds(control["max-age"])
	if maxAge then
		lifetime = maxAge
	elseif headers["expires"] then
		local expires = httpDate(headers["expires"])
		lifetime = expires and math.max(0, expires - date) or 0
	elseif headers["last-modified"] then
		local modified = httpDate(headers["last-modified"])
		lifetime = modified and math.min(HEURISTIC_LIMIT, math.max(0, math.floor((date - modified) / 10))) or 0
	end
	local etag, lastModified = headers["etag"], headers["last-modified"]
	-- Never to be fresh again and unable to be revalidated: no use keeping
	if etag == nil and lastModified == nil and math.max(0, initialAge) >= lifetime then
		return nil
	end
	return {
		url = url,
		status = status,
		statusText = statusText,
		headers = headers,
		body = body,
		responseTime = responseTime,
		initialAge = math.max(0, initialAge),
		lifetime = lifetime,
		vary = vary,
		etag = etag,
		lastModified = lastModified,
		noCache = control["no-cache"] ~= nil,
		mustRevalidate = control["must-revalidate"] ~= nil,
	}
end

local function currentAge(entry)
	return entry.initialAge + math.max(0, os.time() - entry.responseTime)
end

local function varyMatches(entry, requestHeaders)
	for name, value in pairs(entry.vary) do
		if (requestHeaders[name] or "") ~= value then
			return false
		end
	end
	return true
end

-- "use" what was kept, "validate" it with the server, or "fetch" anew
local function decide(entry, control, mode)
	if mode == "force-cache" then
		return "use"
	end
	local canValidate = entry.etag ~= nil or entry.lastModified ~= nil
	local otherwise = canValidate and "validate" or "fetch"
	if mode == "no-cache" or control["no-cache"] or entry.noCache then
		return otherwise
	end
	local age = currentAge(entry)
	local maxAge = seconds(control["max-age"])
	local minFresh = seconds(control["min-fresh"]) or 0
	if age + minFresh < entry.lifetime and (maxAge == nil or age <= maxAge) then
		return "use"
	end
	local maxStale = control["max-stale"]
	if maxStale ~= nil and not entry.mustRevalidate and (maxAge == nil or age <= maxAge) then
		local allowed = seconds(maxStale)
		if maxStale == true or (allowed and age - entry.lifetime <= allowed) then
			return "use"
		end
	end
	return otherwise
end

local fs = __NAME__.fs
local hasDisk = fs.read ~= nil and fs.write ~= nil and fs.isfile ~= nil and fs.isfolder ~= nil
	and fs.makefolder ~= nil and fs.delete ~= nil
local disk

local function diskState()
	if disk == nil then
		local fingerprint = machine()
		local key = lib().hmacSha256(SECRET, "disk\n" .. fingerprint).bytes
		disk = {
			folder = string.sub(hmacHex(SECRET, "folder\n" .. fingerprint), 1, 24),
			fingerprint = fingerprint,
			sealer = lib().aesGcm.context(key),
		}
	end
	return disk
end

local function pathOf(url)
	local state = diskState()
	return state.folder .. "/" .. string.sub(hmacHex(SECRET, "file\n" .. state.fingerprint .. "\n" .. url), 1, 32)
end

local KEPT = {
	"url", "status", "statusText", "headers", "responseTime", "initialAge", "lifetime",
	"vary", "etag", "lastModified", "noCache", "mustRevalidate",
}

-- The entry's fields as JSON, a newline, then the body as it is: JSON writes
-- control characters escaped, so the first newline is the end of the fields
local function writeDisk(url, entry)
	if not hasDisk then
		return
	end
	pcall(function()
		local state = diskState()
		local fields = {}
		for _, name in KEPT do
			fields[name] = entry[name]
		end
		local path = pathOf(url)
		local sealed = state.sealer.encrypt(__JSON__.encode(fields) .. "\n" .. entry.body, { aad = path })
		if not fs.isfolder(state.folder) then
			fs.makefolder(state.folder)
		end
		fs.write(path, lib().base64.encode(sealed.iv .. sealed.tag .. sealed.ciphertext))
	end)
end

local function deleteDisk(url)
	if not hasDisk then
		return
	end
	pcall(function()
		local path = pathOf(url)
		if fs.isfile(path) then
			fs.delete(path)
		end
	end)
end

local function readDisk(url)
	if not hasDisk then
		return nil
	end
	local ok, entry = pcall(function()
		local path = pathOf(url)
		if not fs.isfile(path) then
			return nil
		end
		local raw = lib().base64.decode(fs.read(path))
		local text = diskState().sealer.decrypt({
			iv = string.sub(raw, 1, 12),
			tag = string.sub(raw, 13, 28),
			ciphertext = string.sub(raw, 29),
		}, path)
		local split = text and string.find(text, "\n", 1, true)
		if not split then
			-- Not sealed by this project on this machine, or damaged
			fs.delete(path)
			return nil
		end
		local fields = __JSON__.decode(string.sub(text, 1, split - 1))
		if type(fields) ~= "table" or fields.url ~= url then
			return nil
		end
		fields.body = string.sub(text, split + 1)
		return fields
	end)
	return ok and entry or nil
end

local function memory()
	return root().http
end

local function remember(url, entry)
	local kept = memory()
	kept.clock = kept.clock + 1
	entry.used = kept.clock
	if kept.entries[url] == nil then
		kept.count = kept.count + 1
	end
	kept.entries[url] = entry
	while kept.count > MEMORY_LIMIT do
		local oldest, oldestUrl = math.huge, nil
		for key, value in pairs(kept.entries) do
			if value.used < oldest then
				oldest, oldestUrl = value.used, key
			end
		end
		kept.entries[oldestUrl] = nil
		kept.count = kept.count - 1
	end
end

local function lookup(url)
	local entry = memory().entries[url]
	if entry == nil then
		entry = readDisk(url)
		if entry then
			remember(url, entry)
		end
	end
	return entry
end

local function store(url, entry)
	remember(url, entry)
	writeDisk(url, entry)
end

local function forget(url)
	local kept = memory()
	if kept.entries[url] ~= nil then
		kept.entries[url] = nil
		kept.count = kept.count - 1
	end
	deleteDisk(url)
end

local function clearCache()
	local kept = memory()
	kept.entries = {}
	kept.count = 0
	if hasDisk then
		pcall(function()
			local folder = diskState().folder
			if not fs.isfolder(folder) then
				return
			end
			if fs.deletefolder then
				fs.deletefolder(folder)
			elseif fs.list then
				for _, path in fs.list(folder) do
					fs.delete(path)
				end
			end
		end)
	end
end

local Result = {}
Result.__index = Result

function Result.json(self)
	return __JSON__.decode(self.body)
end

local function result(url, status, statusText, headers, body, fromCache)
	return freeze(setmetatable({
		url = url,
		status = status,
		statusText = statusText or "",
		ok = status >= 200 and status < 300,
		headers = freeze(copyOf(headers)),
		body = body,
		fromCache = fromCache,
	}, Result))
end

local function fromEntry(entry, fresh)
	local kept = memory()
	kept.clock = kept.clock + 1
	entry.used = kept.clock
	local headers = copyOf(entry.headers)
	headers["age"] = tostring(math.floor(currentAge(entry)))
	return result(entry.url, entry.status, entry.statusText, headers, entry.body, fresh)
end

local Builder = {}
Builder.__index = Builder

local states = setmetatable({}, { __mode = "k" })

local function make(state)
	local builder = freeze(setmetatable({}, Builder))
	states[builder] = freeze(state)
	return builder
end

local function stateOf(builder, method)
	local state = states[builder]
	if state == nil then
		error(("http builder:%s: call it with `:` on a builder"):format(method), 3)
	end
	return state
end

local function derive(builder, method, changes)
	local state = copyOf(stateOf(builder, method))
	for key, value in pairs(changes) do
		state[key] = value
	end
	return make(state)
end

local function encodeComponent(value)
	return (string.gsub(tostring(value), "[^%w%-%._~]", function(c)
		return string.format("%%%02X", string.byte(c))
	end))
end

-- Headers are kept by their name in lower case, as `{ name, value }`, so one
-- set twice in two cases is one header
local function withHeader(headers, name, value)
	local out = copyOf(headers)
	out[string.lower(name)] = value ~= nil and freeze({ name, tostring(value) }) or nil
	return freeze(out)
end

function Builder.path(self, path)
	local url = stateOf(self, "path").url
	local main, rest = string.match(url, "^([^?#]*)(.*)$")
	path = tostring(path)
	if path == "" then
		return self
	end
	main = string.gsub(main, "/+$", "")
	path = string.gsub(path, "^/+", "")
	return derive(self, "path", { url = main .. "/" .. path .. rest })
end

function Builder.query(self, name, value)
	local query = copyOf(stateOf(self, "query").query)
	if type(name) == "table" then
		local keys = {}
		for key in pairs(name) do
			keys[#keys + 1] = tostring(key)
		end
		table.sort(keys)
		for _, key in keys do
			query[#query + 1] = encodeComponent(key) .. "=" .. encodeComponent(name[key])
		end
	else
		query[#query + 1] = encodeComponent(name) .. "=" .. encodeComponent(value)
	end
	return derive(self, "query", { query = freeze(query) })
end

function Builder.header(self, name, value)
	return derive(self, "header", { headers = withHeader(stateOf(self, "header").headers, name, value) })
end

function Builder.headers(self, headers)
	local out = stateOf(self, "headers").headers
	for name, value in pairs(headers) do
		out = withHeader(out, name, value)
	end
	return derive(self, "headers", { headers = out })
end

function Builder.cookie(self, name, value)
	local cookies = copyOf(stateOf(self, "cookie").cookies)
	cookies[name] = value
	return derive(self, "cookie", { cookies = freeze(cookies) })
end

function Builder.method(self, method)
	stateOf(self, "method")
	return derive(self, "method", { method = string.upper(method) })
end

function Builder.body(self, body, contentType)
	local headers = stateOf(self, "body").headers
	if contentType ~= nil then
		headers = withHeader(headers, "Content-Type", contentType)
	end
	return derive(self, "body", { body = tostring(body), headers = headers })
end

function Builder.json(self, value)
	local headers = stateOf(self, "json").headers
	if type(value) == "function" then
		value = value(types)
	end
	if headers["content-type"] == nil then
		headers = withHeader(headers, "Content-Type", "application/json")
	end
	return derive(self, "json", { body = __JSON__.encode(value), headers = headers })
end

function Builder.cache(self, mode)
	stateOf(self, "cache")
	return derive(self, "cache", { cache = mode })
end

local function urlOf(state)
	local url = string.match(state.url, "^([^#]*)")
	if #state.query == 0 then
		return url
	end
	return url .. (string.find(url, "?", 1, true) and "&" or "?") .. table.concat(state.query, "&")
end

local function requestOf(state)
	local headers = {}
	for _, header in pairs(state.headers) do
		headers[header[1]] = header[2]
	end
	return {
		Url = urlOf(state),
		Method = state.method,
		-- Left out when there are none: see withoutEmptyHeaders
		Headers = next(headers) ~= nil and headers or nil,
		Body = state.body,
		Cookies = next(state.cookies) ~= nil and copyOf(state.cookies) or nil,
	}
end

function Builder.build(self)
	return requestOf(stateOf(self, "build"))
end

local function perform(state)
	local options = requestOf(state)
	local url = options.Url
	local method = options.Method
	local requestHeaders = lowerHeaders(options.Headers)
	local control = directives(requestHeaders["cache-control"])
	if requestHeaders["cache-control"] == nil and requestHeaders["pragma"]
		and string.find(string.lower(requestHeaders["pragma"]), "no-cache", 1, true) then
		control["no-cache"] = true
	end
	local mode = state.cache
	if control["no-store"] then
		mode = "no-store"
	elseif control["only-if-cached"] then
		mode = "only-if-cached"
	end

	local cacheable = method == "GET"
	local entry
	if cacheable and mode ~= "no-store" and mode ~= "reload" then
		entry = lookup(url)
		if entry and not varyMatches(entry, requestHeaders) then
			entry = nil
		end
	end
	if mode == "only-if-cached" then
		if entry then
			return fromEntry(entry, true)
		end
		return result(url, 504, "Gateway Timeout", {}, "", false)
	end

	local revalidating = false
	if entry then
		local decision = decide(entry, control, mode)
		if decision == "use" then
			return fromEntry(entry, true)
		elseif decision == "validate" then
			options.Headers = options.Headers or {}
			if entry.etag and requestHeaders["if-none-match"] == nil then
				options.Headers["If-None-Match"] = entry.etag
			end
			if entry.lastModified and requestHeaders["if-modified-since"] == nil then
				options.Headers["If-Modified-Since"] = entry.lastModified
			end
			revalidating = true
		end
	end

	local requestTime = os.time()
	local response = send(options)
	local responseTime = os.time()
	local status = tonumber(response.StatusCode) or 0
	local headers = lowerHeaders(response.Headers)

	if revalidating and status == 304 then
		-- Still good: what was kept, with the headers the 304 brought
		local merged = copyOf(entry.headers)
		-- The kept Date and Age were of the first answer, not of this one
		merged["date"], merged["age"] = nil, nil
		for name, value in pairs(headers) do
			merged[name] = value
		end
		local refreshed = makeEntry(url, requestHeaders, entry.status, entry.statusText, merged, entry.body, requestTime, responseTime)
		if refreshed then
			store(url, refreshed)
			return fromEntry(refreshed, true)
		end
		forget(url)
		return result(url, entry.status, entry.statusText, merged, entry.body, true)
	end

	local body = response.Body or ""
	if cacheable then
		local made = mode ~= "no-store" and CACHEABLE[status] and makeEntry(url, requestHeaders, status, response.StatusMessage, headers, body, requestTime, responseTime)
		if made then
			store(url, made)
		elseif entry or mode == "reload" then
			forget(url)
		end
	elseif UNSAFE[method] and status >= 200 and status < 400 then
		forget(url)
	end
	return result(url, status, response.StatusMessage, headers, body, false)
end

function Builder.send(self)
	return perform(stateOf(self, "send"))
end

for _, method in { "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS" } do
	local name = string.lower(method)
	Builder[name] = function(self)
		local state = copyOf(stateOf(self, name))
		state.method = method
		return perform(state)
	end
end

__NAME__.http.to = send and function(url)
	if type(url) ~= "string" then
		error("http.to: a URL is a string", 2)
	end
	return make({
		url = url,
		method = "GET",
		query = freeze({}),
		headers = freeze({}),
		cookies = freeze({}),
		cache = "default",
	})
end or nil

__NAME__.http.clearcache = clearCache

-- The executor's `WebSocket.connect` answers one connection, whose signals
-- die with it. `open` answers a socket that outlives its connections: the
-- handlers are its own, a connection under it is made in the background and
-- made again when it closes, and what is sent while there is none is kept
-- until there is one.

local connectSocket = __NAME__.websocket.connect

local Socket = {}
Socket.__index = Socket

-- Each socket's own state, under a key only this runtime has
local PRIVATE = newproxy()

local function socketOf(socket, method)
	local private = type(socket) == "table" and rawget(socket, PRIVATE) or nil
	if private == nil then
		error(("websocket:%s: call it with `:` on a socket"):format(method), 3)
	end
	return private
end

-- Handlers are replaced, never changed in place, so one removed while they
-- are called changes nothing for that call.
local function listen(private, event, method, handler)
	if type(handler) ~= "function" then
		error(("websocket:%s: a handler is a function"):format(method), 3)
	end
	local list = table.clone(private.handlers[event])
	table.insert(list, handler)
	private.handlers[event] = list
	return function()
		local now = private.handlers[event]
		local index = table.find(now, handler)
		if index ~= nil then
			local without = table.clone(now)
			table.remove(without, index)
			private.handlers[event] = without
		end
	end
end

-- Each handler in its own thread, as a signal calls them: one that errors or
-- yields holds up none of the others.
local function emit(private, event, ...)
	for _, handler in private.handlers[event] do
		task.spawn(handler, ...)
	end
end

local function setState(private, state)
	private.public.state = state
end

local function encodeMessage(private, value)
	if not private.json then
		if type(value) ~= "string" then
			error("websocket:send: a message is a string; open it with `json: true` to send other values", 3)
		end
		return value
	end
	if type(value) == "function" then
		value = value(types)
	end
	return __JSON__.encode(value)
end

local function receive(private, message)
	if not private.json then
		emit(private, "message", message)
		return
	end
	local ok, value = pcall(__JSON__.decode, message)
	if ok then
		emit(private, "message", value)
	else
		local shown = #message > 80 and string.sub(message, 1, 80) .. "..." or message
		emit(private, "error", "websocket: a message that is not JSON: " .. shown)
	end
end

local function disconnect(connection)
	pcall(function()
		connection:Disconnect()
	end)
end

-- Until the connection closes, or `close()` closes it
local function waitForClose(private, connection)
	local thread = coroutine.running()
	local woken = false
	local function wake()
		if not woken then
			woken = true
			task.spawn(thread)
		end
	end
	private.wake = wake
	local onMessage = connection.OnMessage:Connect(function(message)
		receive(private, message)
	end)
	local onClose = connection.OnClose:Connect(wake)

	setState(private, "open")
	-- What was kept, in order; past one the connection will not take, the
	-- rest waits for the next
	local queue = private.queue
	private.queue = {}
	for index, message in queue do
		local sent = pcall(function()
			connection:Send(message)
		end)
		if not sent then
			table.move(queue, index, #queue, #private.queue + 1, private.queue)
			break
		end
	end
	emit(private, "open")

	if not woken then
		coroutine.yield()
	end
	private.wake = nil
	disconnect(onMessage)
	disconnect(onClose)
end

local function run(private)
	local reconnect = private.reconnect
	local failures = 0
	local opened = false
	while not private.closed do
		setState(private, opened and "reconnecting" or "connecting")
		local ok, connection = pcall(connectSocket, private.url)
		if private.closed then
			if ok and connection ~= nil then
				pcall(function()
					connection:Close()
				end)
			end
			return
		end
		local wait
		if ok and connection ~= nil then
			opened = true
			failures = 0
			private.connection = connection
			waitForClose(private, connection)
			private.connection = nil
			-- `close()` has said so itself
			if private.closed then
				return
			end
			if reconnect == nil then
				private.closed = true
				private.queue = {}
				setState(private, "closed")
				emit(private, "close", false)
				return
			end
			setState(private, "reconnecting")
			emit(private, "close", true)
			wait = reconnect.delay
		else
			emit(private, "error", ok and "websocket: connect answered nothing" or tostring(connection))
			failures += 1
			if reconnect == nil or (reconnect.attempts ~= nil and failures >= reconnect.attempts) then
				private.closed = true
				private.queue = {}
				setState(private, "closed")
				emit(private, "close", false)
				return
			end
			wait = math.min(reconnect.maxDelay, reconnect.delay * 2 ^ (failures - 1))
		end
		task.wait(wait)
	end
end

function Socket.send(self, value)
	local private = socketOf(self, "send")
	if private.closed then
		error("websocket:send: the socket is closed", 2)
	end
	local message = encodeMessage(private, value)
	local connection = private.connection
	if connection ~= nil and self.state == "open" then
		local ok, problem = pcall(function()
			connection:Send(message)
		end)
		if ok then
			return
		end
		-- Closing, and not told yet: sent on the next open, if there is one
		if private.reconnect == nil then
			error(problem, 2)
		end
	end
	table.insert(private.queue, message)
end

function Socket.close(self)
	local private = socketOf(self, "close")
	if private.closed then
		return
	end
	private.closed = true
	private.queue = {}
	setState(private, "closed")
	local connection = private.connection
	private.connection = nil
	if connection ~= nil then
		pcall(function()
			connection:Close()
		end)
	end
	if private.wake ~= nil then
		private.wake()
	end
	emit(private, "close", false)
end

function Socket.onMessage(self, handler)
	return listen(socketOf(self, "onMessage"), "message", "onMessage", handler)
end

function Socket.onOpen(self, handler)
	return listen(socketOf(self, "onOpen"), "open", "onOpen", handler)
end

function Socket.onClose(self, handler)
	return listen(socketOf(self, "onClose"), "close", "onClose", handler)
end

function Socket.onError(self, handler)
	return listen(socketOf(self, "onError"), "error", "onError", handler)
end

local function reconnectOf(value)
	if value == nil or value == false then
		return nil
	end
	if value == true then
		value = {}
	end
	if type(value) ~= "table" then
		error("websocket.open: reconnect is a boolean or a table", 3)
	end
	local delay = value.delay or 1
	local maxDelay = value.maxDelay or 30
	return {
		delay = delay,
		maxDelay = math.max(maxDelay, delay),
		attempts = value.attempts,
	}
end

__NAME__.websocket.open = connectSocket and function(url, options)
	if type(url) ~= "string" then
		error("websocket.open: a URL is a string", 2)
	end
	options = options or {}
	local public = setmetatable({ url = url, state = "connecting" }, Socket)
	local private = {
		public = public,
		url = url,
		json = options.json == true,
		reconnect = reconnectOf(options.reconnect),
		handlers = { message = {}, open = {}, close = {}, error = {} },
		queue = {},
		closed = false,
	}
	rawset(public, PRIVATE, private)
	-- Deferred, so the handlers set after `open` are there before it opens
	task.defer(run, private)
	return public
end or nil
