-- tab-numbers.lua: puts each tab's 1-based position in front of its label
-- ("2: agent"), matching ctrl+1..9 in init.lua. session-watch.lua calls
-- apply() when a session's tabs change or a terminal's title changes.
local M = {}

local MAX = 128 -- Rex's label limit, in characters

-- Rex labels an unnamed tab after its window ID ("Window 89abcdef") and shows
-- the terminal's title instead. A label we set would hide that title, so such
-- a tab takes its focused terminal's title as the label and keeps following
-- it. The state file maps session -> window -> the label last set; a tab whose
-- label differs was renamed by hand and keeps that name from then on. It is a
-- file so a watcher restart (a Rex server restart) doesn't freeze the titles.
M.state_path = os.getenv("HOME") .. "/.local/state/rex-tab-numbers.json"
local state

local function load()
  local f = io.open(M.state_path)
  if not f then
    return {}
  end
  local ok, v = pcall(rex.json.decode, f:read("*a")) -- Lua 5.1 (Rex) needs the *
  f:close()
  return ok and type(v) == "table" and v or {}
end

local function save()
  local f = io.open(M.state_path, "w")
  if f then
    f:write(rex.json.encode(state))
    f:close()
  end
end

-- label(2, "3: agent") == "2: agent": replaces the number this module added.
-- shortcut: a hand-made name like "2024: plan" loses its "2024: " too; keep a list of owned labels if that bites.
function M.label(index, label)
  local out = index .. ": " .. label:gsub("^%d+: ", "", 1)
  if #out > MAX then -- bytes >= characters, so this keeps it under the limit
    out = out:sub(1, MAX):gsub("[\192-\255][\128-\191]*$", "") -- no half character
  end
  return (out:gsub("%s+$", "")) -- Rex trims labels; compare like it stores them
end

local function title(session_id, block_id)
  if not block_id then
    return nil
  end
  local r = rex.call("com.superlogical.terminal.title", { session_id = session_id, block_id = block_id, args = {} })
  return r and r.title ~= "" and r.title or nil
end

-- shortcut: a destroyed session's entry stays in the state file (a few bytes each); prune on session_destroyed if it grows.
function M.apply(session_id)
  local view = rex.session.view({ session_id = session_id })
  if not view then
    return
  end
  state = state or load()
  local old, new, dirty = state[session_id] or {}, {}, false
  for i, w in ipairs(view.windows or {}) do
    local label = w.label or ""
    local follow = label:match("^Window %x+$") ~= nil or old[w.window_id] == label
    local want = M.label(i, follow and title(session_id, w.focused_block_id) or label)
    if want ~= label then
      rex.session.set_window_label({ session_id = session_id, window_id = w.window_id, label = want })
    end
    new[w.window_id] = follow and want or nil
  end
  for k, v in pairs(old) do
    dirty = dirty or new[k] ~= v
  end
  for k, v in pairs(new) do
    dirty = dirty or old[k] ~= v
  end
  if dirty then
    state[session_id] = next(new) and new or nil
    save()
  end
end

return M
