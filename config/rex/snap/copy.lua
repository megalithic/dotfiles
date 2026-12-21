-- Copy mode: Vim motions over the snapshot, s jumps with flash, any yank
-- copies to the clipboard and closes. q or Esc closes without copying.
local M = {}
local root = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*/)")
local common = dofile(root .. "common.lua")

-- L lands on the row's last content cell, before a right border and its
-- padding. o-mode adds v, since | is exclusive and yL should take that cell.
local function line_end(op)
  local text = common.strip_right(vim.api.nvim_get_current_line())
  if text == "" then return "g_" end
  return (op and "v" or "") .. vim.fn.strdisplaywidth(text) .. "|"
end

function M.start(buf, meta)
  vim.pack.add({ { src = "https://github.com/folke/flash.nvim", version = "5f0f270fdc7c5b0c21d903ee85b9cb06f2ac636a" } }, { confirm = false })
  require("flash").setup({})

  local function map(mode, lhs, rhs, expr)
    vim.keymap.set(mode, lhs, rhs, { buffer = buf, nowait = true, silent = true, expr = expr })
  end
  map({ "n", "x", "o" }, "s", function() require("flash").jump() end)
  -- H goes to column 0 (yanks strip a left border); L stops before box borders.
  map({ "n", "x" }, "H", "0")
  map({ "n", "x" }, "L", function() return line_end(false) end, true)
  map("o", "L", function() return line_end(true) end, true)
  map("n", "q", "<Cmd>qa!<CR>")
  map("n", "<Esc>", "<Cmd>qa!<CR>")
  map("t", "<Esc>", [[<C-\><C-n>]])

  vim.api.nvim_create_autocmd("TextYankPost", {
    buffer = buf,
    callback = function()
      local event = vim.v.event
      if event.operator ~= "y" then return end
      -- Without box borders, and charwise, so a V yank drops its final newline.
      local text = common.strip_borders(table.concat(event.regcontents, "\n"))
      vim.schedule(function()
        vim.fn.setreg("+", text, "v")
        vim.cmd("qa!")
      end)
    end,
  })

  if meta.jump then vim.schedule(function() require("flash").jump() end) end
end

return M
