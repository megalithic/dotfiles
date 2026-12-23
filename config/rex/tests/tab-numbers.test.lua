-- Tab labels get their 1-based position in front (tab-numbers.lua).
-- Run from config/rex: mise exec -- lua tests/tab-numbers.test.lua
local tabs = dofile("tab-numbers.lua")

local failures = 0
local function eq(got, want, name)
  if got ~= want then
    failures = failures + 1
    print(("FAIL %s\n  got:  %q\n  want: %q"):format(name, got, want))
  end
end

eq(tabs.label(1, "agent"), "1: agent", "numbers a label")
eq(tabs.label(2, "3: agent"), "2: agent", "renumbers a moved tab")
eq(tabs.label(2, "2: agent"), "2: agent", "unchanged label is a no-op")
eq(tabs.label(1, "1: 2: agent"), "1: 2: agent", "strips only one number")
eq(tabs.label(1, "services:4174"), "1: services:4174", "a colon without a space is part of the name")
eq(tabs.label(4, ""), "4:", "empty label, trimmed like Rex stores it")

local long = tabs.label(1, string.rep("é", 100)) -- 200 bytes
eq(#long <= 128, true, "fits Rex's 128-character limit")
eq(long:match("[\192-\255]$"), nil, "never ends in half a character")

-- apply(): unnamed tabs follow their terminal's title; named ones keep their name.
local path = os.tmpname()
tabs.state_path = path
local saved -- stands in for JSON: the table last written
local set = {}
local view = { windows = {
  { window_id = "w1", label = "code", focused_block_id = "b1" },
  { window_id = "w2", label = "Window 89abcdef", focused_block_id = "b2" },
} }
_G.rex = {
  session = {
    view = function() return view end,
    set_window_label = function(a) set[a.window_id] = a.label end,
  },
  call = function(_, a) return { title = a.block_id == "b2" and "~/.dotfiles" or "fish" } end,
  json = {
    encode = function(t) saved = t; return "saved" end,
    decode = function() return saved end,
  },
}
tabs.apply("s")
eq(set.w1, "1: code", "named tab keeps its name")
eq(set.w2, "2: ~/.dotfiles", "unnamed tab shows its title")
view.windows[2].label = set.w2
rex.call = function() return { title = "nvim" } end
tabs.apply("s")
eq(set.w2, "2: nvim", "follows the next title")
view.windows[2].label = set.w2
tabs = dofile("tab-numbers.lua") -- a watcher restart
tabs.state_path = path
rex.call = function() return { title = "htop" } end
tabs.apply("s")
eq(set.w2, "2: htop", "still follows after a restart")
view.windows[2].label = set.w2
view.windows[2].label = "notes" -- renamed by hand
set = {}
tabs.apply("s")
eq(set.w2, "2: notes", "a hand rename stops following")

os.remove(path)
if failures > 0 then
  os.exit(1)
end
print("ok tab-numbers")
