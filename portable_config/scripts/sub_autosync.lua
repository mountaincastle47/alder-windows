-- Live Embedded-Track Anchor Auto-Sync for Alder
-- When an external/addon subtitle is active on a video that also contains an embedded
-- text subtitle track, silently attach the embedded track as secondary-sid and align
-- sub-delay using live cue-start deltas.

local mp = require 'mp'

local SAMPLES_NEEDED = 3
local MIN_OFFSET = 0.40
local MAX_OFFSET = 30.0
local AGREE_WINDOW = 0.45

local state = {
    enabled = true,
    applied = false,
    samples = {},
    anchor_sid = nil,
    last_ext_start = nil,
    last_emb_start = nil,
}

local function reset_state()
    state.enabled = true
    state.applied = false
    state.samples = {}
    state.anchor_sid = nil
    state.last_ext_start = nil
    state.last_emb_start = nil
end

local function find_embedded_text_sub(exclude_id)
    local tracks = mp.get_property_native("track-list", {})
    local preferred = nil
    for _, t in ipairs(tracks) do
        if t.type == "sub" and t.id ~= exclude_id and not t.external then
            local codec = (t.codec or ""):lower()
            if codec == "subrip" or codec == "ass" or codec == "ssa" or codec == "webvtt" or codec == "mov_text" or codec == "srt" then
                if t.lang and (t.lang:lower() == "eng" or t.lang:lower() == "en") then
                    return t.id
                end
                if not preferred then
                    preferred = t.id
                end
            end
        end
    end
    return preferred
end

local function try_attach_anchor()
    if not state.enabled or state.applied then return end
    local sid = mp.get_property_number("sid")
    if not sid then return end
    local tracks = mp.get_property_native("track-list", {})
    local active_is_external = false
    for _, t in ipairs(tracks) do
        if t.type == "sub" and t.id == sid and t.external then
            active_is_external = true
            break
        end
    end
    if not active_is_external then
        if state.anchor_sid then
            mp.set_property("secondary-sid", "no")
            state.anchor_sid = nil
        end
        return
    end
    local emb_id = find_embedded_text_sub(sid)
    if not emb_id then return end
    if state.anchor_sid ~= emb_id then
        state.anchor_sid = emb_id
        state.samples = {}
        mp.set_property("secondary-sub-visibility", "no")
        mp.set_property_number("secondary-sid", emb_id)
    end
end

local function record_pair(ext_start, emb_start)
    if not state.enabled or state.applied or not state.anchor_sid then return end
    if not ext_start or not emb_start then return end
    local diff = emb_start - ext_start
    if math.abs(diff) > MAX_OFFSET then return end

    table.insert(state.samples, diff)
    if #state.samples > 8 then
        table.remove(state.samples, 1)
    end
    if #state.samples < SAMPLES_NEEDED then return end

    -- Check consensus cluster
    local best_cluster = {}
    for _, ref in ipairs(state.samples) do
        local cluster = {}
        for _, v in ipairs(state.samples) do
            if math.abs(v - ref) <= AGREE_WINDOW then
                table.insert(cluster, v)
            end
        end
        if #cluster > #best_cluster then
            best_cluster = cluster
        end
    end

    if #best_cluster >= SAMPLES_NEEDED then
        table.sort(best_cluster)
        local median = best_cluster[math.ceil(#best_cluster / 2)]
        state.applied = true
        mp.set_property("secondary-sid", "no")
        state.anchor_sid = nil
        if math.abs(median) >= MIN_OFFSET then
            local cur_delay = mp.get_property_number("sub-delay", 0)
            local next_delay = cur_delay + median
            mp.set_property_number("sub-delay", next_delay)
            mp.osd_message(string.format("Alder Auto-Sync: adjusted subtitle by %+.2fs", median), 3.0)
        end
    end
end

mp.register_event("file-loaded", reset_state)
mp.observe_property("sid", "number", function()
    state.applied = false
    state.samples = {}
    state.last_ext_start = nil
    state.last_emb_start = nil
    try_attach_anchor()
end)
mp.observe_property("track-list", "native", try_attach_anchor)
mp.observe_property("sub-start", "number", function(_, val)
    if not val then return end
    state.last_ext_start = val
    if state.last_emb_start then
        record_pair(val, state.last_emb_start)
    end
end)
mp.observe_property("secondary-sub-start", "number", function(_, val)
    if not val then return end
    state.last_emb_start = val
    if state.last_ext_start then
        record_pair(state.last_ext_start, val)
    end
end)
