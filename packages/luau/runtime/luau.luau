-- Luau's globals that answer several values, as tilua has them: one.
local __NAME__ = {
	string_unpack = function(...)
		return { string.unpack(...) }
	end,
	-- `{ success, error }`, as `pcall` answers.
	coroutine_close = function(co)
		local ok, message = coroutine.close(co)
		if ok then
			return { success = true }
		end
		return { success = false, error = message }
	end,
	utf8_codepoint = function(...)
		return { utf8.codepoint(...) }
	end,
	-- An iteration — `{ step, state, first }` — whose steps answer one
	-- `{ position, code }` each, as a loop walks them.
	utf8_codes = function(s)
		local step, state, first = utf8.codes(s)
		return {
			function(_, previous)
				local position, code = step(state, previous ~= nil and previous[1] or first)
				if position == nil then
					return nil
				end
				return { position, code }
			end,
			s,
			nil,
		}
	end,
	utf8_graphemes = function(s, i, j)
		local step = utf8.graphemes(s, i, j)
		return function()
			local first, last = step()
			if first == nil then
				return nil
			end
			return { first, last }
		end
	end,
}
