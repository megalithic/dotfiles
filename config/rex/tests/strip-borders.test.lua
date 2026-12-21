-- Copy mode and hints drop TUI box borders from copied text (snap/common.lua).
-- Run from config/rex: mise exec -- lua tests/strip-borders.test.lua
local common = dofile("snap/common.lua")

local failures = 0
local function eq(got, want, name)
  if got ~= want then
    failures = failures + 1
    print(("FAIL %s\n  got:  %q\n  want: %q"):format(name, got, want))
  end
end
local strip = common.strip_borders
local pad = string.rep(" ", 40)

-- Pi messages: one space of left padding, a right border after a wide gap.
eq(strip(" Hello world" .. pad .. "│\n - item one" .. pad .. "┃"), "Hello world\n- item one", "pi message")
-- Composer input box: rule rows dropped, both borders and inner padding gone.
eq(strip("╭──────────╮\n│ ❯ foo    │\n│   bar    │\n│          │\n╰──────────╯"), "❯ foo\n  bar\n", "composer box")
-- A titled top border keeps only its title.
eq(strip("╭─── Make sure ─╮\n│ ❯ foo   │\n╰──────────╯"), "Make sure\n❯ foo", "titled frame")
-- A plain rule row goes.
eq(strip("above\n" .. string.rep("─", 20) .. "\nbelow"), "above\nbelow", "rule row")
-- Nested: Pi's border outside a box drawn inside the message.
eq(strip("│ x │" .. pad .. "┃"), "x", "nested borders")
-- A charwise yL on a composer row has no right border left to see.
eq(strip("│ ❯ foo"), "❯ foo", "left border only")
-- Tree output keeps its glyphs: the │ is followed by another box glyph.
eq(strip("├── a\n│   └── b\n│   │   └── c\n└── d"), "├── a\n│   └── b\n│   │   └── c\n└── d", "tree")
-- A │ glued to text is content.
eq(strip("│foo"), "│foo", "glued left glyph")
-- Tree rows that start or end in a corner are not frames.
eq(strip("└── c"), "└── c", "tree corner row")
-- A tree inside a Pi message keeps its leading │ too.
eq(strip(" ├── a" .. pad .. "│\n │   └── b" .. pad .. "│"), "├── a\n│   └── b", "tree in pi message")
-- Separators in the middle of a row are content.
eq(strip("a │ b │ c"), "a │ b │ c", "middle separators")
-- Plain text keeps its indentation; only trailing spaces go.
eq(strip("  foo  \n    bar"), "  foo\n    bar", "plain text")
eq(strip("ctx ━╌╌╌ 7%"), "ctx ━╌╌╌ 7%", "box glyphs with text are not a rule")

-- L target in copy mode.
eq((common.strip_right("text" .. pad .. "┃")), "text", "strip_right border")
eq((common.strip_right("text   ")), "text", "strip_right spaces")
eq((common.strip_right("│  │")), "", "strip_right empty box row")
eq((common.strip_right("")), "", "strip_right empty")

if failures > 0 then os.exit(1) end
print("strip-borders: ok")
