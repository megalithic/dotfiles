-- session-watch.lua: reacts to changes in every Rex session. Runs as
-- `rex do --all session-watch.lua` from mise/scripts/rex-session-watch-launchd
-- (launchd agent com.megadots.rex-session-watch).
--
-- session_view_changed fires on any change to a session's tabs or panes:
-- a split, a close, a focus move, a zoom, a tab reorder or rename. On each one
-- this applies golden-ratio sizing (golden.lua) and tab numbers
-- (tab-numbers.lua). Both are idempotent, so the change their own calls cause
-- leads to no further calls.
package.path = os.getenv("HOME") .. "/.config/rex/?.lua;" .. package.path
local golden = require("golden")
local tabs = require("tab-numbers")

rex.on("session_view_changed", function(ctx)
  if golden.enabled() then
    golden.apply(ctx.session_id)
  end
  tabs.apply(ctx.session_id)
end)

-- An unnamed tab shows its terminal's title, so follow title changes too.
-- Titles change in bursts (a prompt, a spinner): one update per quiet 0.3 s.
local pending = {}
rex.on("terminal.title_changed", function(ctx)
  local sid = ctx.session_id
  if pending[sid] then
    pending[sid]:cancel()
  end
  pending[sid] = rex.after(0.3, function()
    pending[sid] = nil
    tabs.apply(sid)
  end)
end)

-- Number the tabs that already exist when the watcher starts. In a timer:
-- until the top level returns, --all hasn't attached, and calls into another
-- session fail with conflict.
rex.after(0, function()
  for _, s in ipairs((rex.call("session.list") or {}).sessions or {}) do
    tabs.apply(s.session_id)
  end
end)
