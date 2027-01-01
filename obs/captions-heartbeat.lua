-- Tells the caption web server that OBS is open.
--
-- Writes obs-status.json next to the caption file every 2 seconds:
--   {"running":true,"updatedAt":<unix seconds>,
--    "startedAt":<unix seconds>,"captionStartBytes":<bytes>}
-- and writes "running":false when OBS closes (or this script is removed).
-- If OBS crashes, updatedAt simply stops moving.
--
-- LocalVocal only ever adds to the caption file, so captionStartBytes (its size
-- when OBS opened) marks where this session's captions begin. OBS loads scripts
-- before audio inputs, so the size is read before LocalVocal can write.
--
-- It also keeps OBS's "Crash Detected" question from appearing at the next start
-- after a crash or power cut; see forget_unclean_shutdown below.

local obs = obslua

local INTERVAL_MS = 2000
local SECTION = "LiveCaptions"
local status_path = nil
local started_at = 0
local caption_start_bytes = 0
local write_failed = false

-- OBS keeps a run_* file in its .sentinel folder while it is open, and deletes it
-- on a clean exit. If one is left over, the next start stops at a question
-- ("Run in Safe Mode / Normal Mode") and captions wait until someone answers.
-- Nobody may be there to answer, so delete the file as soon as OBS is up.
-- Real crash messages and crash reports are not affected.
local function forget_unclean_shutdown()
  -- Any plugin's settings path shows where this OBS (normal or portable) keeps its own.
  local plugin = obs.obs_get_module("frontend-tools")
  local plugin_path = plugin and obs.obs_module_get_config_path(plugin, "")
  local config = plugin_path and plugin_path:gsub("\\", "/"):match("^(.*)/plugin_config/")
  if not config then error("OBS settings folder not found") end
  local folder = config .. "/.sentinel"
  local dir = obs.os_opendir(folder)
  if not dir then return end
  local names = {}
  local entry = obs.os_readdir(dir)
  while entry do
    if not entry.directory and entry.d_name:match("^run_") then names[#names + 1] = entry.d_name end
    entry = obs.os_readdir(dir)
  end
  obs.os_closedir(dir)
  for _, name in ipairs(names) do obs.os_unlink(folder .. "/" .. name) end
end

local function default_caption_file()
  local home = os.getenv("USERPROFILE") or os.getenv("HOME") or "."
  return home:gsub("\\", "/") .. "/live-captions/captions.txt"
end

-- Returns a value that stays the same until OBS exits, even if this script is
-- reloaded or the scene collection changes. Config *defaults* live in memory for
-- as long as OBS runs and are never saved, so a restarted OBS starts afresh.
local function once_per_session(name, compute)
  local config = obs.obs_frontend_get_user_config()
  -- Stored plus one, because reading a missing value gives 0.
  local stored = tonumber(obs.config_get_default_int(config, SECTION, name))
  if stored > 0 then return stored - 1 end
  local value = compute()
  obs.config_set_default_int(config, SECTION, name, value + 1)
  return value
end

local function write_status(running)
  if not status_path then return end
  local json = string.format(
    '{"running":%s,"updatedAt":%d,"startedAt":%d,"captionStartBytes":%d}\n',
    tostring(running), os.time(), started_at, caption_start_bytes)
  -- Writes a temporary file, then swaps it in, so readers never see half a file.
  local ok = obs.os_quick_write_utf8_file_safe(status_path, json, #json, false, "tmp", "")
  if not ok and not write_failed then
    obs.script_log(obs.LOG_WARNING, "Cannot write " .. status_path)
  end
  write_failed = not ok
end

local function tick()
  write_status(true)
end

function script_description()
  return "Live captions: tells the caption web server that OBS is open. "
    .. "Leave this script in the list; there is nothing to click."
end

function script_properties()
  local props = obs.obs_properties_create()
  obs.obs_properties_add_text(props, "caption_file",
    "Caption file (must match LocalVocal's output file)", obs.OBS_TEXT_DEFAULT)
  return props
end

function script_defaults(settings)
  obs.obs_data_set_default_string(settings, "caption_file", default_caption_file())
end

function script_update(settings)
  local file = obs.obs_data_get_string(settings, "caption_file"):gsub("\\", "/")
  local dir = file:match("^(.*)/[^/]*$")
  if not dir then
    obs.script_log(obs.LOG_WARNING, "Caption file needs a full path, got: " .. file)
    status_path = nil
    return
  end
  local new_path = dir .. "/obs-status.json"
  if status_path and status_path ~= new_path then write_status(false) end
  status_path = new_path
  started_at = once_per_session("StartedAt", os.time)
  caption_start_bytes = once_per_session("StartBytes " .. file, function()
    return math.max(0, tonumber(obs.os_get_file_size(file)) or 0) -- -1 if missing
  end)
  -- LocalVocal does not create missing folders; without this it saves nothing.
  obs.os_mkdirs(dir)
  write_status(true)
end

function script_load()
  obs.timer_add(tick, INTERVAL_MS)
  -- pcall: an OBS update that changes this must not stop the heartbeat.
  local ok, err = pcall(forget_unclean_shutdown)
  if not ok then obs.script_log(obs.LOG_WARNING, "Crash question not disabled: " .. tostring(err)) end
end

function script_unload()
  write_status(false)
end
