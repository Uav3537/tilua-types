-- Bridge probe, the server: makes the remotes, compares what the client sends,
-- sends every case back, and prints both ways once the client reports.
-- A Script in ServerScriptService; see BridgeProbeCases for the rest.

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local probe = require(ReplicatedStorage:WaitForChild("BridgeProbeCases"))

local folder = Instance.new("Folder")
folder.Name = "BridgeProbe"
local up = Instance.new("RemoteEvent")
up.Name = "Up"
up.Parent = folder
local down = Instance.new("RemoteEvent")
down.Name = "Down"
down.Parent = folder
local report = Instance.new("RemoteEvent")
report.Name = "Report"
report.Parent = folder
folder.Parent = ReplicatedStorage

local upResults = {}
local downErrors = {}

up.OnServerEvent:Connect(function(player, index, ...)
	if index == "done" then
		-- Every case the client sent has come: remotes keep their order
		downErrors = probe.sendAll(function(i, ...)
			down:FireClient(player, i, ...)
		end)
		down:FireClient(player, "done")
		return
	end
	upResults[index] = probe.compare(index, table.pack(...))
end)

report.OnServerEvent:Connect(function(_, upErrors: string, downResults: string)
	print(table.concat({
		"",
		"===== bridge probe =====",
		"--- client -> server (FireServer) ---",
		probe.lines(upResults),
		"--- client -> server: errors when sending ---",
		if upErrors == "" then "(none)" else upErrors,
		"--- server -> client (FireClient) ---",
		downResults,
		"--- server -> client: errors when sending ---",
		if #downErrors == 0 then "(none)" else table.concat(downErrors, "\n"),
		"===== end of bridge probe =====",
	}, "\n"))
end)
