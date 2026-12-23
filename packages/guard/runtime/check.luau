-- @tilua-types/guard: the check at the top of every file a client loads — each
-- module, each client script, and tilua's runtime — before anything else in it.
--
-- The game loads a file on a thread of its own and at the game's permissions,
-- so a file the game loaded has no caller and cannot see into CoreGui. A file
-- an executor runs again (`getscriptclosure(module)()`) is called by the
-- executor's script, on its thread and at its permissions: either gives it away.
--
-- What it does then is plain on purpose: fire the remote the server made in
-- ReplicatedStorage, which nothing fair fires, give the event the time it takes
-- to arrive, and leave. The server answers (runtime/guard.luau). In Studio it
-- only warns: the command bar and plugins run at more than the game's
-- permissions, and Studio is where a false alarm shows before it bans anyone.
--
-- Top level, not a function: `debug.info(2, ...)` is the file's caller only
-- from the file's own chunk.
do
	local RunService = game:GetService("RunService")
	if not RunService:IsServer() then
		local code
		if debug.info(2, "f") ~= nil then
			code = "s"
		elseif pcall(function()
			local CoreGui = game:GetService("CoreGui")
			CoreGui:GetChildren()
			return CoreGui:FindFirstChild("RobloxGui")
		end) then
			code = "i"
		end
		if code ~= nil then
			if RunService:IsStudio() then
				warn(
					"[guard] "
						.. (code == "s" and "this file was run by another script" or "this file ran with more permissions than the game's")
						.. ": a client would be reported and kicked here; Studio only warns"
				)
			else
				local remote = game:GetService("ReplicatedStorage"):FindFirstChild(__REMOTE__)
				if remote ~= nil and remote:IsA("RemoteEvent") then
					remote:FireServer(code)
				end
				local player = game:GetService("Players").LocalPlayer
				-- At least a second: the ping is -1 until it is measured
				task.wait(math.max(1, player:GetNetworkPing()))
				player:Kick()
				while true do
					task.wait(60)
				end
			end
		end
	end
end
