-- Copy and hints modes over a pane. Captures the pane and
-- opens Neovim (snap/view.lua) in a floating layer exactly over it.
-- Capture and layer code adapted from CJNE/rex-copy-mode (MIT, see snap/LICENSE).
local common = require("snap.common")

local M = {}
local TERMINAL = "com.superlogical.terminal"
local CHUNK = 983040
local root = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*/)") .. "snap/"

local function checked(result, err)
  if not result then error(err or "Rex call failed", 0) end
  return result
end

local function exec(argv)
  local result = checked(rex.exec(argv, { timeout = 5 }))
  if not result.ok then error("snap: " .. argv[1] .. " failed: " .. result.stderr, 0) end
  return result.stdout
end

local function block_call(ctx, method, args)
  return checked(rex.block.call(TERMINAL, method, {
    session_id = ctx.session_id, block_id = ctx.block_id, args = args or {},
  }))
end

-- Write the pane's screen and scrollback to path, reading it in chunks. With
-- tail, skip to the last tail bytes after the first chunk; the viewer keeps
-- only the last lines, so the seam is never shown.
local function write_capture(ctx, path, args, tail)
  args.max_bytes = CHUNK
  local part = block_call(ctx, "format", args)
  local file = assert(io.open(path, "wb"))
  local ok, err = pcall(function()
    local offset, content = 0, part.content
    while true do
      assert(file:write(content))
      offset = offset + #content
      if offset > 128 * 1024 * 1024 then error("capture exceeds 128 MiB", 0) end
      if not part.id or part.eof == true or (part.total and offset >= part.total) then break end
      if tail and part.total then offset = math.max(offset, part.total - tail) end
      part = block_call(ctx, "blob_read", { id = part.id, offset = offset, max_bytes = CHUNK })
      content = part.data
      if #content == 0 then error("incomplete capture", 0) end
    end
  end)
  file:close()
  if not ok then error(err, 0) end
end

-- The app's config loader has a narrower PATH than a shell, so fall back to
-- mise and to the Rex Server bundle.
local function which(name)
  local home = os.getenv("HOME")
  for _, argv in ipairs({
    { "which", name },
    { home .. "/.local/bin/mise", "which", name },
    { "test", "-x", home .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/" .. name },
  }) do
    local result = rex.exec(argv, { timeout = 5 })
    if result and result.ok then
      return argv[1] == "test" and argv[3] or result.stdout:match("[^\r\n]+")
    end
  end
  error("snap: cannot find " .. name, 0)
end

-- Capture one pane as dir/{capture,unwrap,meta}.<i>.* and return the bounds
-- of the layer that covers it.
local function prepare(ctx, view, window_id, dir, i, meta)
  local hints = meta.mode == "hints"
  local bounds, zoomed = common.pane_bounds(view, window_id, ctx.block_id)
  local size = block_call(ctx, "size")
  -- A float is one row (its title bar) and one column smaller than the pane.
  -- Grow it by a cell each way and lift the title bar above the pane, so the
  -- overlay's cells sit on the pane's cells.
  local cw, ch = bounds[3] / size.columns, bounds[4] / size.rows
  local y = math.max(0, bounds[2] - ch)
  bounds = { bounds[1], y, math.min(bounds[3] + cw, 1 - bounds[1]), math.min(bounds[4] + (bounds[2] - y), 1 - y) }
  -- Hints work on the visible screen only: the last rows lines, unwrapped
  -- as text too to find soft-wrapped rows. 64 bytes per cell covers SGR.
  local tail = hints and (size.rows + 1) * (size.columns + 1) * 64 or nil
  write_capture(ctx, dir .. "/capture." .. i .. ".vt", { format = "vt", trim = true }, tail)
  if hints then
    write_capture(ctx, dir .. "/unwrap." .. i .. ".txt", { format = "text", trim = true, unwrap = true }, tail)
    local process = block_call(ctx, "process")
    meta.cwd = process.foreground and process.foreground.cwd
    meta.alt = block_call(ctx, "modes").screen == "alternate"
  end
  meta.source_block, meta.source_zoomed = ctx.block_id, zoomed
  meta.rows, meta.cols = size.rows, size.columns
  local file = assert(io.open(dir .. "/meta." .. i .. ".json", "wb"))
  assert(file:write(checked(rex.json.encode(meta))))
  file:close()
  return bounds
end

-- Opens the mode over the focused pane, or with window over every terminal
-- pane of the window: one layer per pane, the focused pane's last. It leads,
-- taking the keys; the others follow it through files in the shared dir.
-- land = { line, query } puts copy mode's cursor on a capture row (snap_land).
local function open(ctx, mode, jump, window, land)
  if not ctx.session_id or not ctx.block_id then error("snap needs a focused pane", 0) end
  -- Resolved on first use, not at config load, so a missing binary can only
  -- break this action, never the whole config. The layer's launcher has a
  -- narrower PATH still, so it gets absolute paths.
  M.nvim = M.nvim or which("nvim")
  M.rex = M.rex or which("rex")
  local source = checked(rex.session.describe_block{ session_id = ctx.session_id, block_id = ctx.block_id })
  if source.block.creator_name ~= TERMINAL then error("snap needs a terminal pane", 0) end
  local window_id = assert(source.block.window_id, "pane is not in a window")
  local view = checked(rex.session.view{ session_id = ctx.session_id })
  local blocks = {}
  for _, w in ipairs(window and view.windows or {}) do
    if w.window_id == window_id and not w.zoomed_block_id then
      for _, layer in ipairs(w.layers or {}) do
        for _, block in ipairs(layer.kind == "tiled" and layer.blocks or {}) do
          if block.creator_name == TERMINAL and block.block_id ~= ctx.block_id then
            blocks[#blocks + 1] = block.block_id
          end
        end
      end
    end
  end
  blocks[#blocks + 1] = ctx.block_id

  local tmp = (os.getenv("TMPDIR") or "/tmp"):gsub("/+$", "")
  local dir = exec({ "mktemp", "-d", tmp .. "/rex-snap-XXXXXXXX" }):gsub("%s+$", "")
  local ok, err = pcall(function()
    local bounds = {}
    for i, block in ipairs(blocks) do
      bounds[i] = prepare({ session_id = ctx.session_id, block_id = block }, view, window_id, dir, i, {
        mode = mode, jump = jump, rex = M.rex, session = ctx.session_id, source_window = window_id,
        lead = i == #blocks, panes = #blocks,
        line = land and land.line, query = land and land.query,
      })
    end
    exec({ "chmod", "-R", "go-rwx", dir })
    for i in ipairs(blocks) do
      checked(rex.session.new_layer{
        session_id = ctx.session_id, window_id = window_id, bounds = bounds[i], focus = i == #blocks,
        layout = rex.layout.block{
          flavor = "com.superlogical.terminal.shell", label = "snap " .. mode,
          options = {
            shell = "none",
            command = {
              "/usr/bin/env", "NVIM_APPNAME=rex-snap", M.nvim, "-u", "NONE", "-i", "NONE", "-n",
              "--cmd", "set nomodeline",
              "--cmd", "lua vim.g.rex_snap_dir = " .. string.format("%q", dir) .. "; vim.g.rex_snap_pane = " .. i,
              "-c", "lua dofile(" .. string.format("%q", root .. "view.lua") .. ")",
            },
            exit = { on_completion = true, quick_exit_threshold_ms = 0 },
          },
        },
      })
    end
  end)
  -- Once the lead's layer is up, the viewers own cleanup. Before that, removing
  -- the dir also closes any follower already open.
  if not ok then
    pcall(rex.exec, { "rm", "-rf", dir }, { timeout = 2 })
    error(err, 0)
  end
end

-- Captures every terminal pane of the session as text, focused pane first,
-- and runs fzf over them in a float (snap/search.sh). Its pick runs snap_land.
local function search(ctx)
  if not ctx.session_id then error("snap search needs a session", 0) end
  M.rex = M.rex or which("rex")
  M.fzf = M.fzf or which("fzf")
  local view = checked(rex.session.view{ session_id = ctx.session_id })
  local panes = {}
  for wi, w in ipairs(view.windows or {}) do
    for _, layer in ipairs(w.layers or {}) do
      for _, block in ipairs(layer.kind == "tiled" and layer.blocks or {}) do
        if block.creator_name == TERMINAL then
          table.insert(panes, block.block_id == ctx.block_id and 1 or #panes + 1,
            { id = block.block_id, tab = wi, label = block.label })
        end
      end
    end
  end

  local tmp = (os.getenv("TMPDIR") or "/tmp"):gsub("/+$", "")
  local dir = exec({ "mktemp", "-d", tmp .. "/rex-snap-XXXXXXXX" }):gsub("%s+$", "")
  local ok, err = pcall(function()
    local index = {}
    for i, pane in ipairs(panes) do
      local pctx = { session_id = ctx.session_id, block_id = pane.id }
      -- Same rows as copy mode's vt capture, so a row number lands there.
      write_capture(pctx, dir .. "/text." .. i .. ".txt", { format = "text", trim = true })
      local fg = block_call(pctx, "process").foreground
      local label = (pane.tab .. ":" .. (fg and fg.name or pane.label or "?")):gsub("%s+", " ")
      index[#index + 1] = i .. "\t" .. pane.id .. "\t" .. label .. "\n"
    end
    local file = assert(io.open(dir .. "/index.tsv", "wb"))
    assert(file:write(table.concat(index)))
    file:close()
    exec({ "chmod", "-R", "go-rwx", dir })
    checked(rex.session.new_layer{
      session_id = ctx.session_id, window_id = view.active_window_id,
      bounds = { 0.04, 0.04, 0.92, 0.92 }, focus = true,
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell", label = "snap search",
        options = {
          shell = "none",
          command = { "/bin/sh", root .. "search.sh", dir, M.rex, M.fzf, ctx.session_id },
          exit = { on_completion = true, quick_exit_threshold_ms = 0 },
        },
      },
    })
  end)
  -- Once the picker is up, it removes the dir when it exits.
  if not ok then
    pcall(rex.exec, { "rm", "-rf", dir }, { timeout = 2 })
    error(err, 0)
  end
end

function M.setup()
  rex.action{
    name = "snap_copy",
    title = "Copy Mode",
    description = "Vim motions, flash jump and yank over the pane's scrollback",
    category = "Pane",
    keywords = "copy mode scrollback vim flash yank",
    run = function(ctx) open(ctx, "copy") end,
  }
  rex.action{
    name = "snap_jump",
    title = "Copy Mode Jump",
    description = "Copy mode with a flash jump already started",
    category = "Pane",
    keywords = "copy mode flash jump",
    run = function(ctx) open(ctx, "copy", true) end,
  }
  rex.action{
    name = "snap_hints",
    title = "Hints",
    description = "Label URLs, paths, SHAs, code and IDs on screen; type a label to copy, Shift to open",
    category = "Pane",
    keywords = "hints fingers thumbs copy open url path",
    run = function(ctx) open(ctx, "hints") end,
  }
  rex.action{
    name = "snap_hints_window",
    title = "Hints in Window",
    description = "Hints across every pane of the window",
    category = "Pane",
    keywords = "hints fingers thumbs copy open url path window",
    run = function(ctx) open(ctx, "hints", nil, true) end,
  }
  rex.action{
    name = "snap_search",
    title = "Search Session Scrollback",
    description = "fzf over every pane's scrollback in this session; Enter opens copy mode at the match",
    category = "Pane",
    keywords = "search find grep scrollback history all panes splits tabs fzf",
    run = search,
  }
  rex.action{
    name = "snap_land",
    title = "Copy Mode at Line",
    description = "Focus a pane and open copy mode on a capture row, with the query highlighted",
    category = "Pane",
    args = { block_id = "string", line = "integer", query = "string?", session_id = "string?" },
    run = function(ctx, args)
      local target = { session_id = args.session_id or ctx.session_id, block_id = args.block_id }
      -- Switches tab if needed, and ends another pane's zoom.
      checked(rex.session.focus_block(target))
      open(target, "copy", nil, nil, { line = args.line, query = args.query })
    end,
  }
end

return M
