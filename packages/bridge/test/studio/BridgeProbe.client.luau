-- Bridge probe, the client: sends every case to the server, compares what the
-- server sends back, and reports. A LocalScript in StarterPlayerScripts; see
-- BridgeProbeCases for the rest.

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local probe = require(ReplicatedStorage:WaitForChild("BridgeProbeCases"))
local folder = ReplicatedStorage:WaitForChild("BridgeProbe")
local up = folder:WaitForChild("Up")
local down = folder:WaitForChild("Down")
local report = folder:WaitForChild("Report")

local downResults = {}
local upErrors

down.OnClientEvent:Connect(function(index, ...)
	if index == "done" then
		report:FireServer(table.concat(upErrors, "\n"), probe.lines(downResults))
		return
	end
	downResults[index] = probe.compare(index, table.pack(...))
end)

upErrors = probe.sendAll(function(index, ...)
	up:FireServer(index, ...)
end)
up:FireServer("done")
