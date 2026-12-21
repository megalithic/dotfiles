-- Pure Lua 5.1 helpers shared by Rex (snap.lua) and the Neovim viewer.
-- sanitize_vt, find_rect and pane_bounds are adapted from CJNE/rex-copy-mode
-- (MIT, Copyright (c) 2026 Johan Isacsson). See snap/LICENSE.
local M = {}
local ESC = string.char(27)

-- Keep printable text and SGR styling. Drop OSC/DCS, cursor controls and
-- device queries, so a capture can't make the viewer do anything.
function M.sanitize_vt(text)
  local c1 = { [144] = "P", [152] = "X", [155] = "[", [156] = "\\", [157] = "]", [158] = "^", [159] = "_" }
  text = text:gsub("\194[\128-\159]", function(pair)
    local suffix = c1[pair:byte(2)]
    return suffix and ESC .. suffix or ""
  end)
  local output, i = {}, 1
  while i <= #text do
    local first, last = text:find("[^%z\1-\8\11\12\14-\31\127]+", i)
    if first == i then
      output[#output + 1] = text:sub(first, last)
      i = last + 1
    elseif text:byte(i) == 27 then
      local start, kind = i, text:sub(i + 1, i + 1)
      i = i + 2
      if kind == "[" then
        local final = text:find("[@-~]", i)
        if not final then break end
        local params, cmd = text:sub(i, final - 1), text:sub(final, final)
        if cmd == "m" and params:match("^[0-9;:]*$") then
          output[#output + 1] = text:sub(start, final)
        elseif cmd == "C" and params:match("^%d*$") then
          -- Cursor forward (e.g. a right prompt) as spaces keeps columns.
          output[#output + 1] = string.rep(" ", math.min(math.max(tonumber(params) or 1, 1), 1000))
        end
        i = final + 1
      elseif kind ~= "" and ("]PX^_"):find(kind, 1, true) then
        local stop = text:find(ESC .. "\\", i, true)
        local bell = kind == "]" and text:find("\7", i, true) or nil
        if bell and (not stop or bell < stop) then i = bell + 1
        elseif stop then i = stop + 2
        else break end
      elseif kind >= " " and kind <= "/" then
        while i <= #text and text:byte(i) >= 32 and text:byte(i) <= 47 do i = i + 1 end
        i = i + 1
      end
    else
      i = i + 1
    end
  end
  return (table.concat(output):gsub("\r\n", "\n"):gsub("\r", "\n"))
end

-- Vertical box glyphs TUIs (Pi, composer) draw as a box's left or right edge.
local VERTICAL = { "│", "┃", "║", "╎", "╏", "┆", "┇", "┊", "┋", "▏", "▕" }

local function cut(s, at_end)
  for _, g in ipairs(VERTICAL) do
    if at_end and s:sub(-#g) == g then return s:sub(1, -#g - 1) end
    if not at_end and s:sub(1, #g) == g then return s:sub(#g + 1) end
  end
end

-- The line without trailing whitespace and right border glyphs with the
-- padding before them, and whether it had a right border.
function M.strip_right(line)
  local s, boxed = line:gsub("%s+$", ""), false
  local rest = cut(s, true)
  while rest do
    s, boxed = rest:gsub("%s+$", ""), true
    rest = cut(s, true)
  end
  return s, boxed
end

local OPEN, CLOSE = "╭┌┏╔╰└┗╚", "╮┐┓╗╯┘┛╝"

-- A border row's title, "" when it has none, or nil for any other row. A
-- border row is box glyphs and spaces with a horizontal piece (a rule), or
-- runs from an opening corner to a closing one (╭─ title ─╮).
local function border_row(line)
  local s = line:match("^%s*(.-)%s*$")
  local bare = s
  for _, g in ipairs(VERTICAL) do bare = bare:gsub(g, "") end
  local rule = bare:find("\226[\148\149]") and not bare:gsub("\226[\148\149][\128-\191]", ""):find("%S")
  local framed = #s >= 6 and OPEN:find(s:sub(1, 3), 1, true) and CLOSE:find(s:sub(-3), 1, true)
  if not (rule or framed) then return nil end
  local n
  repeat s, n = s:gsub("^%s*\226[\148\149][\128-\191]", "") until n == 0
  repeat s, n = s:gsub("\226[\148\149][\128-\191]%s*$", "") until n == 0
  return (s:match("^%s*(.-)%s*$"))
end

-- A left border: a vertical glyph in column 1, then a space, then anything but
-- another box glyph, so tree rows (│   └── x) keep theirs.
local function strip_left(line)
  local rest = cut(line, false)
  if rest and (rest == "" or rest:match("^%s")) and not rest:match("^%s*\226[\148\149]") then return rest end
end

-- Copied text without box borders: border rows become their title or go,
-- left and right borders go with the padding next to them, then the indent
-- all other rows share, which is the box's inner padding.
function M.strip_borders(text)
  local out, titles, changed = {}, {}, false
  for line in (text .. "\n"):gmatch("(.-)\n") do
    local title = border_row(line)
    if title then
      changed = true
      if title ~= "" then
        out[#out + 1] = title
        titles[#out] = true
      end
    else
      local s, boxed = M.strip_right(line)
      local left = strip_left(s)
      out[#out + 1] = left or s
      changed = changed or boxed or left ~= nil
    end
  end
  if changed then
    local indent
    for i, l in ipairs(out) do
      local lead = not titles[i] and l:match("^( *)%S")
      if lead and (not indent or #lead < indent) then indent = #lead end
    end
    for i, l in ipairs(out) do
      if not titles[i] then out[i] = l:sub((indent or 0) + 1) end
    end
  end
  return table.concat(out, "\n")
end

-- The visible screen of a sanitized capture: its last rows lines.
function M.screen(snapshot, rows)
  local lines = {}
  for line in (snapshot .. "\n"):gmatch("(.-)\n") do lines[#lines + 1] = line end
  return { unpack(lines, math.max(1, #lines - rows + 1)) }
end

function M.find_rect(node, block_id)
  if not node then return nil end
  if node.block_id == block_id then return node.rect end
  if node.split then
    return M.find_rect(node.split.before, block_id) or M.find_rect(node.split.after, block_id)
  end
end

-- The pane's rectangle as window fractions {x, y, w, h}, and whether it is zoomed.
function M.pane_bounds(view, window_id, block_id)
  for _, window in ipairs(view.windows or {}) do
    if window.window_id == window_id then
      if window.zoomed_block_id == block_id then return { 0, 0, 1, 1 }, true end
      for _, layer in ipairs(window.layers or {}) do
        local rect = M.find_rect(layer.layout, block_id)
        if rect then
          local x, y = math.max(0, rect[1]), math.max(0, rect[2])
          return { x, y, math.min(rect[3], 1 - x), math.min(rect[4], 1 - y) }, false
        end
      end
    end
  end
  error("Cannot find the pane in the current layout", 0)
end

return M
