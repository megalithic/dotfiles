-- Tidewave links reach bin/tidewave-open (focus the port's tab or open one), nothing else does.
-- Run from config/hammerspoon: mise exec -- lua tests/url-tidewave.test.lua
package.path = "./?.lua;./?/init.lua;" .. package.path

local passes, failures = 0, 0
local function check(value, message)
  if value then
    passes = passes + 1
  else
    failures = failures + 1
    print("FAIL: " .. message)
  end
end

local tasks, opened = {}, {}
_G.BROWSER = "net.imput.helium"
_G.U = { log = setmetatable({}, { __index = function() return function() end end }) }
_G.hs = {
  fnutils = {
    find = function(list, fn)
      for _, item in ipairs(list) do
        if fn(item) then return item end
      end
    end,
  },
  application = {
    get = function() return nil end,
    frontmostApplication = function() return nil end,
    applicationForPID = function() return nil end,
  },
  urlevent = {
    openURLWithBundle = function(url, bundle) table.insert(opened, { url, bundle }) end,
    getDefaultHandler = function() return "org.hammerspoon.Hammerspoon" end,
  },
  task = {
    new = function(path, callback, args)
      local task = { path = path, callback = callback, args = args }
      function task:start()
        table.insert(tasks, self)
        return self
      end
      return task
    end,
  },
}
package.loaded["hs.fnutils"] = hs.fnutils

local url = require("watchers.url")

for _, link in ipairs({
  "http://localhost:25840/tidewave/connect",
  "http://localhost:2584/tidewave",
  "http://admin.localhost:4000/tidewave/connect?x=1",
  "http://127.0.0.1:4000/tidewave/connect",
  "http://[::1]:4000/tidewave/",
}) do
  check(url.isTidewaveUrl(link), "Tidewave link: " .. link)
end

for _, link in ipairs({
  "http://localhost:4749/?conversation=1",
  "http://localhost:4000/tidewavex",
  "http://localhost:4000/app/tidewave",
  "https://localhost:4000/tidewave",
  "http://example.com:4000/tidewave",
  "http://localhost.example.com:4000/tidewave",
  "http://localhost/tidewave",
  "http://example.invalid\\.localhost:4000/tidewave",
}) do
  check(not url.isTidewaveUrl(link), "not a Tidewave link: " .. link)
end

-- The registered callback routes a Tidewave link to tidewave-open with the URL as one argument.
url.registerNvimOpenHandler = function() end
url:start()
hs.urlevent.httpCallback("http", "localhost", {}, "http://localhost:31877/tidewave/connect", 0)
check(#tasks == 1, "one tidewave-open task")
check(tasks[1] and tasks[1].path:match("/bin/tidewave%-open$"), "runs bin/tidewave-open")
check(tasks[1] and tasks[1].args[1] == "http://localhost:31877/tidewave/connect", "passes the URL")
check(#opened == 0, "no plain open while tidewave-open runs")

-- A failure falls back to the browser, so a click is never lost.
tasks[1].callback(1, "", "no CDP")
check(#opened == 1 and opened[1][1] == "http://localhost:31877/tidewave/connect", "falls back to the browser")

-- Other links keep the plain browser path.
hs.urlevent.httpCallback("http", "localhost", {}, "http://localhost:4749/", 0)
check(#tasks == 1, "other localhost links do not run tidewave-open")

print(("%d passed, %d failed"):format(passes, failures))
os.exit(failures == 0 and 0 or 1)
