-- Settings for a "Live View" scene: the Program picture with captions on top, shown
-- on a projector only, so the stream and recording stay free of captions.
--
-- In OBS, under Tools > Scripts: choose the scenes that hide the captions while they
-- are live (such as worship with song lyrics), or open Live View on a display again.
--
-- The server's /control.html page, docked in OBS, turns the captions on and off too. They
-- talk through two files beside the caption file: this script writes live-view.json every
-- 2 seconds, and carries out and deletes live-view-request.json.
--
-- Captions are only switched when the answer changes, so captions hidden by hand stay
-- hidden until the next change to or from one of the chosen scenes.

local obs = obslua

local DISPLAYS = 8
local CHECK_MS = 250
local REPORT_EVERY = 8 -- checks
local HIDE = "hide:" -- one setting per scene: HIDE .. scene name

local settings_now = nil
local last_shown = nil -- nil = not applied yet
local checks = 0

local function text(name) return obs.obs_data_get_string(settings_now, name) end

local function program_scene()
  local source = obs.obs_frontend_get_current_scene()
  if not source then return nil end
  local name = obs.obs_source_get_name(source)
  obs.obs_source_release(source)
  return name
end

local function live_view_exists()
  local scene = obs.obs_get_scene_by_name(text("live_view"))
  if not scene then return false end
  obs.obs_scene_release(scene)
  return true
end

local function apply()
  local program = program_scene()
  if not program or not settings_now then return end
  local show = obs.obs_data_get_bool(settings_now, "show")
    and not obs.obs_data_get_bool(settings_now, HIDE .. program)
  if show == last_shown then return end

  local scene = obs.obs_get_scene_by_name(text("live_view"))
  if not scene then return end -- another scene collection, or still loading
  local item = obs.obs_scene_find_source(scene, text("captions"))
  if item then
    obs.obs_sceneitem_set_visible(item, show)
    last_shown = show
    obs.script_log(obs.LOG_INFO, (show and "Showing" or "Hiding") .. " captions for '" .. program .. "'")
  end
  obs.obs_scene_release(scene)
end

-- What is really on, including captions hidden by hand with the eye.
local function captions_visible()
  local scene = obs.obs_get_scene_by_name(text("live_view"))
  if not scene then return nil end
  local item = obs.obs_scene_find_source(scene, text("captions"))
  local visible = nil
  if item then visible = obs.obs_sceneitem_visible(item) end
  obs.obs_scene_release(scene)
  return visible
end

local function shared_file(name)
  return (text("folder"):gsub("\\", "/"):gsub("/+$", "")) .. "/" .. name
end

local function report()
  local visible = captions_visible()
  local data = obs.obs_data_create()
  obs.obs_data_set_bool(data, "show", obs.obs_data_get_bool(settings_now, "show"))
  obs.obs_data_set_bool(data, "visible", visible == true)
  -- 0 is never fresh: with no Live View in this scene collection there is nothing to switch.
  obs.obs_data_set_int(data, "updatedAt", visible == nil and 0 or os.time())
  obs.obs_data_save_json_safe(data, shared_file("live-view.json"), "tmp", "")
  obs.obs_data_release(data)
end

local function check()
  if not settings_now then return end
  checks = checks + 1
  local request = shared_file("live-view-request.json")
  if obs.os_file_exists(request) then
    local data = obs.obs_data_create_from_json_file(request)
    obs.os_unlink(request)
    if data then
      obs.obs_data_set_bool(settings_now, "show", obs.obs_data_get_bool(data, "show"))
      obs.obs_data_release(data)
      last_shown = nil -- also undoes captions hidden by hand
      apply()
      checks = 0
    end
  end
  if checks % REPORT_EVERY == 0 then report() end
end

-- Replaces whatever projector is on that display, so copies do not pile up.
local function open_live_view()
  if not live_view_exists() then
    obs.script_log(obs.LOG_WARNING, "There is no scene named '" .. text("live_view") .. "'")
    return true -- redraws the panel, which says so too
  end
  local config = obs.obs_frontend_get_user_config()
  local before = obs.config_get_bool(config, "BasicWindow", "CloseExistingProjectors")
  obs.config_set_bool(config, "BasicWindow", "CloseExistingProjectors", true)
  local ok, err = pcall(obs.obs_frontend_open_projector, "Scene",
    obs.obs_data_get_int(settings_now, "display"), "", text("live_view"))
  obs.config_set_bool(config, "BasicWindow", "CloseExistingProjectors", before)
  if ok then obs.script_log(obs.LOG_INFO, "Opened Live View on display " .. obs.obs_data_get_int(settings_now, "display") + 1)
  else obs.script_log(obs.LOG_WARNING, "Could not open Live View: " .. tostring(err)) end
  return true
end

local function on_event(event)
  if event == obs.OBS_FRONTEND_EVENT_FINISHED_LOADING
    or event == obs.OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGED then
    last_shown = nil -- the saved scenes may not match what is live now
    apply()
  elseif event == obs.OBS_FRONTEND_EVENT_SCENE_CHANGED then
    apply()
  end
end

function script_description()
  return "<b>Live View</b><br>The Program picture with captions, for a projector. "
    .. "The stream and recording do not get these captions.<br>"
    .. "Never put the Live View scene itself on Program."
end

function script_properties()
  local props = obs.obs_properties_create()
  if settings_now and not live_view_exists() then
    obs.obs_properties_add_text(props, "missing",
      "There is no scene named '" .. text("live_view") .. "' in this scene collection.", obs.OBS_TEXT_INFO)
  end

  local display = obs.obs_properties_add_list(props, "display", "Display",
    obs.OBS_COMBO_TYPE_LIST, obs.OBS_COMBO_FORMAT_INT)
  for i = 1, DISPLAYS do obs.obs_property_list_add_int(display, "Display " .. i, i - 1) end
  obs.obs_property_set_long_description(display, "Same order as OBS's own projector menus")
  obs.obs_properties_add_button(props, "open", "Open Live View", open_live_view)

  obs.obs_properties_add_bool(props, "show", "Show captions in Live View")
  local scenes = obs.obs_properties_create()
  for _, name in ipairs(obs.obs_frontend_get_scene_names() or {}) do
    if not settings_now or name ~= text("live_view") then
      obs.obs_properties_add_bool(scenes, HIDE .. name, name)
    end
  end
  obs.obs_properties_add_group(props, "hide_group", "Hide captions while these scenes are live",
    obs.OBS_GROUP_NORMAL, scenes)

  obs.obs_properties_add_text(props, "live_view", "Live View scene", obs.OBS_TEXT_DEFAULT)
  obs.obs_properties_add_text(props, "captions", "Captions source", obs.OBS_TEXT_DEFAULT)
  obs.obs_properties_add_text(props, "folder", "Folder of the caption file", obs.OBS_TEXT_DEFAULT)
  return props
end

function script_defaults(settings)
  obs.obs_data_set_default_string(settings, "live_view", "Live View")
  obs.obs_data_set_default_string(settings, "captions", "LocalVocal Subtitles")
  obs.obs_data_set_default_string(settings, "folder",
    (os.getenv("USERPROFILE") or os.getenv("HOME") or "."):gsub("\\", "/") .. "/live-captions")
  obs.obs_data_set_default_bool(settings, "show", true)
  obs.obs_data_set_default_int(settings, "display", 1)
end

function script_update(settings)
  settings_now = settings
  last_shown = nil
  apply()
  checks = -1 -- report at the next check
end

function script_load(settings)
  settings_now = settings
  obs.os_unlink(shared_file("live-view-request.json")) -- left over from an earlier session
  obs.obs_frontend_add_event_callback(on_event)
  obs.timer_add(check, CHECK_MS)
end
