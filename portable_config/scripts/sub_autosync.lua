-- Alder Ultra-Fast Full-Timeline Sequence Fingerprinting & Audio-VAD Live Subtitle Auto-Sync
-- Works across ANY audio/subtitle language pair (English+Korean, Foreign+English,
-- Foreign+Foreign) and handles large offsets (up to ±360s), split/merged translations,
-- continuous monologues, scene cuts, and PAL<->NTSC framerate drift.
--
-- Speed architecture:
--   0. Instant 0.00s Resume Cache: remembers locked offset per (media, subtitle) pair.
--   1. Progressive Tier 1 Lock:
--        - 2 cues (~3-5s of dialogue) -> ultra-fast snap over ±90s if match is unambiguous
--        - 3 cues (~5-9s of dialogue) -> full ±360s lock
--        - 4+ cues -> full ±360s lock + continuous refinement & PAL<->NTSC instant drift lock
--      Auto-cycles empty/forced embedded tracks within 8s (or 3 external cues with 0 embedded).
--   2. Fast Tier 2 Audio-VAD Fallback (~14-18s): when a video has NO embedded text subtitles,
--      attaches transparent pass-through lavfi astats and Pearson cross-correlates over ±120s.

local mp = require 'mp'
local utils = require 'mp.utils'

local FAST_MAX_SHIFT = 180.0
local EMB_MAX_SHIFT = 360.0
local VAD_MAX_SHIFT = 45.0
local HIST_BIN = 0.10
local MIN_APPLY_OFFSET = 0.08
local UPDATE_HYSTERESIS = 0.06
local MAX_OBS_CUES = 18
local MIN_OBS_CUES = 2
local VAD_STEP = 0.05
local VAD_MIN_SAMPLES = 240   -- 12s of playback at 20Hz (false-lock safe)
local VAD_MAX_SAMPLES = 600   -- 30s sliding window at 20Hz
local MAX_CACHE_ENTRIES = 160

-- Pre-allocated histogram buffers to avoid per-cue allocations
local MAX_HIST_BINS = math.floor((EMB_MAX_SHIFT * 2.0) / HIST_BIN) + 2
local HIST_BINS = {}
local HIST_SMOOTH = {}
for b = 1, MAX_HIST_BINS do
    HIST_BINS[b] = 0.0
    HIST_SMOOTH[b] = 0.0
end

local state = {
    ext_sid = nil,
    ext_path = nil,
    ext_cues = {},            -- sorted array of { s = start_sec, e = end_sec }
    ext_seen_cues = 0,        -- count of external cues observed while embedded anchor has 0
    last_ext_start = nil,
    anchor_sid = nil,
    anchor_is_bitmap = false,
    tried_anchors = {},       -- set of embedded sids already tried
    anchor_attached_pos = nil,
    obs_cues = {},            -- recent { s = start_sec, e = end_sec } from embedded track
    prev_top = nil,           -- { d = offset, n = cue_count } for consecutive-cue radar consensus
    locks = {},               -- history of high-confidence { t = mid_time, d = delay }
    applied_delay = nil,
    cached_lock = false,
    provisional_lock = false, -- true if locked on 2 cues and still open to 3-6 cue verification
    drift_slope = 0.0,
    drift_ref_t = nil,
    drift_ref_d = nil,
    user_overrode = false,
    internal_delay_write = false,
    cache_key = nil,
    -- Audio-VAD fallback state
    vad_active = false,
    vad_oneshot = false,
    vad_samples = {},         -- array of { t = time_pos, db = rms_db, ch = {c1,c2,c3} }
    vad_last_cand = nil,      -- { d = offset, t = time_pos }
    vad_locked = false,
    vad_locked_r = -1.0,
    vad_timer = nil,
    vad_warmup_timer = nil,
    drift_timer = nil,
    anchor_check_timer = nil,
}

local function set_status(msg)
    mp.set_property("user-data/sub-autosync-status", msg or "")
end

local function log_info(fmt, ...)
    mp.msg.info(string.format(fmt, ...))
end

local function set_sub_delay_internal(val)
    state.internal_delay_write = true
    mp.set_property_number("sub-delay", val)
    mp.add_timeout(0.25, function()
        state.internal_delay_write = false
    end)
end

-- ============================================================================
-- Persistent 0-Second Offset Cache (portable_config/sub_autosync_cache.json)
-- ============================================================================

local function get_cache_file()
    local expanded = mp.command_native({"expand-path", "~~/sub_autosync_cache_v2.json"})
    if expanded and expanded ~= "" and not expanded:find("~~") then
        return expanded
    end
    local tmp = os.getenv("TEMP") or os.getenv("TMP")
    if tmp and tmp ~= "" then
        return utils.join_path(tmp, "alder_sub_autosync_cache_v2.json")
    end
    return nil
end

local function load_cache()
    local path = get_cache_file()
    if not path then return {} end
    local f = io.open(path, "rb")
    if not f then return {} end
    local raw = f:read("*a")
    f:close()
    if not raw or #raw < 2 then return {} end
    local ok, tbl = pcall(utils.parse_json, raw)
    if ok and type(tbl) == "table" then return tbl end
    return {}
end

local function save_cache_entry(key, offset, slope, ref_t)
    if not key or key == "" then return end
    local path = get_cache_file()
    if not path then return end
    local tbl = load_cache()
    tbl[key] = {
        d = tonumber(string.format("%.3f", offset)) or offset,
        s = tonumber(string.format("%.5f", slope or 0.0)) or 0.0,
        rt = tonumber(string.format("%.1f", ref_t or 0.0)) or 0.0,
        ts = os.time(),
    }
    -- Prune oldest entries if cache grows large
    local keys = {}
    for k, v in pairs(tbl) do
        keys[#keys + 1] = { k = k, ts = (type(v) == "table" and tonumber(v.ts)) or 0 }
    end
    if #keys > MAX_CACHE_ENTRIES then
        table.sort(keys, function(a, b) return a.ts < b.ts end)
        for i = 1, (#keys - MAX_CACHE_ENTRIES) do
            tbl[keys[i].k] = nil
        end
    end
    local ok, encoded = pcall(utils.format_json, tbl)
    if ok and encoded then
        local f = io.open(path, "wb")
        if f then
            f:write(encoded)
            f:close()
        end
    end
end

local function delete_cache_entry(key)
    if not key or key == "" then return end
    local path = get_cache_file()
    if not path then return end
    local tbl = load_cache()
    if tbl[key] ~= nil then
        tbl[key] = nil
        local ok, encoded = pcall(utils.format_json, tbl)
        if ok and encoded then
            local f = io.open(path, "wb")
            if f then
                f:write(encoded)
                f:close()
            end
        end
    end
end

local function build_cache_key(ext_path)
    if not ext_path or ext_path == "" then return nil end
    local title = mp.get_property("media-title") or mp.get_property("filename") or ""
    local dur = math.floor((mp.get_property_number("duration", 0) or 0) / 5.0) * 5
    if title == "" or dur <= 0 then return nil end
    local base_sub = ext_path:match("([^/\\]+)$") or ext_path
    return title .. "|" .. tostring(dur) .. "|" .. base_sub
end

-- ============================================================================
-- External Subtitle File Parser (.srt, .vtt, .ass / .ssa)
-- ============================================================================

local function parse_srt_vtt_ts(str)
    if not str then return nil end
    local h, m, s, ms = str:match("(%d+):(%d+):(%d+)[,%.](%d+)")
    if h then
        local frac = tonumber(ms) or 0
        if #ms == 1 then frac = frac * 100
        elseif #ms == 2 then frac = frac * 10
        elseif #ms > 3 then frac = tonumber(ms:sub(1, 3)) or 0 end
        return tonumber(h) * 3600 + tonumber(m) * 60 + tonumber(s) + frac / 1000.0
    end
    m, s, ms = str:match("(%d+):(%d+)[,%.](%d+)")
    if m then
        local frac = tonumber(ms) or 0
        if #ms == 1 then frac = frac * 100
        elseif #ms == 2 then frac = frac * 10
        elseif #ms > 3 then frac = tonumber(ms:sub(1, 3)) or 0 end
        return tonumber(m) * 60 + tonumber(s) + frac / 1000.0
    end
    return nil
end

local function parse_ass_ts(str)
    if not str then return nil end
    local h, m, s, cs = str:match("(%d+):(%d+):(%d+)[%.%:](%d+)")
    if not h then return nil end
    local frac = tonumber(cs) or 0
    if #cs == 1 then frac = frac * 10
    elseif #cs > 2 then frac = tonumber(cs:sub(1, 2)) or 0 end
    return tonumber(h) * 3600 + tonumber(m) * 60 + tonumber(s) + frac / 100.0
end

local function parse_external_cues(path)
    if not path or path == "" then return {} end
    local f = io.open(path, "rb")
    if not f then return {} end
    local content = f:read("*a")
    f:close()
    if not content or #content < 10 then return {} end

    if content:sub(1, 3) == "\239\187\191" then
        content = content:sub(4)
    end

    local cues = {}
    local is_ass = content:find("%[Events%]") ~= nil or content:find("Dialogue:") ~= nil

    if is_ass then
        for line in content:gmatch("[^\r\n]+") do
            local body = line:match("^%s*[Dd]ialogue:%s*(.+)")
            if body then
                local parts = {}
                local idx = 1
                for part in (body .. ","):gmatch("([^,]*),") do
                    parts[idx] = part
                    idx = idx + 1
                    if idx > 4 then break end
                end
                local s = parse_ass_ts(parts[2])
                local e = parse_ass_ts(parts[3])
                if s and e and e > s + 0.08 and (e - s) <= 25.0 then
                    cues[#cues + 1] = { s = s, e = e }
                end
            end
        end
    end

    if #cues == 0 then
        for line in content:gmatch("[^\r\n]+") do
            local left, right = line:match("^(.-)%-%->(.+)$")
            if left and right then
                local s = parse_srt_vtt_ts(left)
                local e = parse_srt_vtt_ts(right)
                if s and e and e > s + 0.08 and (e - s) <= 25.0 then
                    cues[#cues + 1] = { s = s, e = e }
                end
            end
        end
    end

    table.sort(cues, function(a, b)
        if a.s ~= b.s then return a.s < b.s end
        return a.e < b.e
    end)
    return cues
end

-- ============================================================================
-- Core Interval Math & Ultra-Fast Progressive Sequence Fingerprinting Matcher
-- ============================================================================

local function merge_sorted_intervals(list)
    local n = #list
    if n == 0 then return {}, 0.0 end
    local out = { { s = list[1].s, e = list[1].e } }
    for i = 2, n do
        local cur = list[i]
        local last = out[#out]
        if cur.s <= last.e + 0.02 then
            if cur.e > last.e then last.e = cur.e end
        else
            out[#out + 1] = { s = cur.s, e = cur.e }
        end
    end
    local total = 0.0
    for i = 1, #out do
        total = total + (out[i].e - out[i].s)
    end
    return out, total
end

local function merge_intervals(list)
    local n = #list
    if n == 0 then return {}, 0.0 end
    local sorted = {}
    for i = 1, n do
        sorted[i] = { s = list[i].s, e = list[i].e }
    end
    table.sort(sorted, function(a, b) return a.s < b.s end)
    return merge_sorted_intervals(sorted)
end

local function lower_bound_cues(cues, target_s)
    local lo, hi = 1, #cues + 1
    while lo < hi do
        local mid = math.floor((lo + hi) / 2)
        if cues[mid].s < target_s then
            lo = mid + 1
        else
            hi = mid
        end
    end
    return lo
end

local function evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, ext_cues, delta)
    local k_lo = lower_bound_cues(ext_cues, win_lo - delta - 25.0)
    local shifted = {}
    local k_starts = {}
    local k_ends = {}
    local ext_n = #ext_cues
    for i = k_lo, ext_n do
        local k = ext_cues[i]
        local ks = k.s + delta
        if ks > win_hi then break end
        local ke = k.e + delta
        if ke >= win_lo then
            local idx = #k_starts + 1
            k_starts[idx] = ks
            k_ends[idx] = ke
            local cs = ks < win_lo and win_lo or ks
            local ce = ke > win_hi and win_hi or ke
            if ce > cs then
                shifted[#shifted + 1] = { s = cs, e = ce }
            end
        end
    end

    if #shifted == 0 then
        return 0.0, 0.0
    end

    local k_merged, k_total = merge_sorted_intervals(shifted)

    -- Exact two-pointer continuous interval intersection |obs_merged ∩ k_merged|
    local overlap = 0.0
    local i, j = 1, 1
    local om_n, km_n = #obs_merged, #k_merged
    while i <= om_n and j <= km_n do
        local a = obs_merged[i]
        local b = k_merged[j]
        local s = a.s > b.s and a.s or b.s
        local e = a.e < b.e and a.e or b.e
        if e > s then
            overlap = overlap + (e - s)
        end
        if a.e < b.e then i = i + 1 else j = j + 1 end
    end

    local f1 = (2.0 * overlap) / (obs_total + k_total + 1e-6)

    -- Speech-onset-weighted cue precision bonus (2x weight on speech-turn starts after >= 400ms silence)
    local start_sum = 0.0
    local start_w = 0.0
    local end_sum = 0.0
    local ks_idx = 1
    local ks_n = #k_starts
    local obs_n = #obs_cues
    for m = 1, obs_n do
        local es = obs_cues[m].s
        local ee = obs_cues[m].e
        local is_turn = (m == 1) or ((es - obs_cues[m - 1].e) >= 0.40)
        local w = is_turn and 2.0 or 1.0
        while ks_idx < ks_n and k_starts[ks_idx + 1] < es do
            ks_idx = ks_idx + 1
        end
        local best_s = 999.0
        local best_e = 999.0
        local lo_k = ks_idx > 1 and (ks_idx - 1) or 1
        local hi_k = ks_idx + 1 <= ks_n and (ks_idx + 1) or ks_n
        for kk = lo_k, hi_k do
            local ds = math.abs(es - k_starts[kk])
            if ds < best_s then best_s = ds end
            local de = math.abs(ee - k_ends[kk])
            if de < best_e then best_e = de end
        end
        if best_s < 0.45 then
            start_sum = start_sum + w * (1.0 - best_s / 0.45)
        end
        start_w = start_w + w
        if best_e < 0.48 then
            end_sum = end_sum + (1.0 - best_e / 0.48)
        end
    end
    local start_match = start_w > 0 and (start_sum / start_w) or 0.0
    local end_match = end_sum / obs_n
    local onset_match = 0.82 * start_match + 0.18 * end_match

    local score = 0.50 * f1 + 0.50 * onset_match
    return score, f1
end

-- Stage 3: Weighted-median onset residual refinement with MAD outlier rejection
local function refine_offset_weighted_median(obs_cues, work_ext, base_d)
    local residuals = {}
    local obs_n = #obs_cues
    local ext_n = #work_ext
    for m = 1, obs_n do
        local es = obs_cues[m].s
        local is_turn = (m == 1) or ((es - obs_cues[m - 1].e) >= 0.40)
        local w = is_turn and 2.0 or 1.0
        local target_k = es - base_d
        local k_lo = lower_bound_cues(work_ext, target_k - 0.6)
        local best_err = 999.0
        local best_r = nil
        for j = k_lo, ext_n do
            local ks = work_ext[j].s
            if ks > target_k + 0.6 then break end
            local r = es - ks - base_d
            local ae = math.abs(r)
            if ae < best_err then
                best_err = ae
                best_r = r
            end
        end
        if best_r and best_err <= 0.45 then
            residuals[#residuals + 1] = { r = best_r, w = w }
        end
    end
    if #residuals < 2 then return base_d end
    table.sort(residuals, function(a, b) return a.r < b.r end)
    local med = residuals[math.floor((#residuals + 1) / 2)].r
    local abs_devs = {}
    for i = 1, #residuals do
        abs_devs[i] = math.abs(residuals[i].r - med)
    end
    table.sort(abs_devs)
    local mad = abs_devs[math.floor((#abs_devs + 1) / 2)]
    local thresh = math.max(0.08, 2.5 * mad)
    local filtered = {}
    local total_w = 0.0
    for i = 1, #residuals do
        if math.abs(residuals[i].r - med) <= thresh then
            filtered[#filtered + 1] = residuals[i]
            total_w = total_w + residuals[i].w
        end
    end
    if #filtered == 0 or total_w <= 0 then return base_d end
    local acc = 0.0
    for i = 1, #filtered do
        acc = acc + filtered[i].w
        if acc >= total_w * 0.5 then
            return base_d + filtered[i].r
        end
    end
    return base_d + filtered[#filtered].r
end

local function find_best_offset_at_scale(obs_cues, ext_cues, current_delay, scale, max_shift)
    local n_obs = #obs_cues
    if n_obs < MIN_OBS_CUES or #ext_cues < 5 then
        return nil
    end

    local span = obs_cues[n_obs].e - obs_cues[1].s
    if n_obs == 2 and span < 2.2 then return nil end
    if n_obs == 3 and span < 3.5 then return nil end
    if n_obs >= 4 and span < 4.8 then return nil end

    local is_scaled = math.abs(scale - 1.0) > 0.005
    local work_ext = ext_cues
    if is_scaled then
        work_ext = {}
        for i = 1, #ext_cues do
            local ns = ext_cues[i].s * scale
            local ne = ext_cues[i].e * scale
            if ne < ns + 0.1 then ne = ns + 0.1 end
            work_ext[i] = { s = ns, e = ne }
        end
    end

    local num_bins = math.floor((max_shift * 2.0) / HIST_BIN) + 1
    for b = 1, num_bins do HIST_BINS[b] = 0.0 end

    local inv_bin = 1.0 / HIST_BIN
    local function vote(diff, weight)
        if diff < -max_shift or diff > max_shift then return end
        local idx = math.floor((diff + max_shift) * inv_bin + 0.5) + 1
        if idx >= 1 and idx <= num_bins then
            HIST_BINS[idx] = HIST_BINS[idx] + weight
        end
    end

    -- Stage 1: Multi-Anchor Pairwise Vote Histogram
    local work_n = #work_ext
    for i = 1, n_obs do
        local e = obs_cues[i]
        local em = (e.s + e.e) * 0.5
        local k_lo = lower_bound_cues(work_ext, e.s - max_shift - 5.0)
        local k_max = e.s + max_shift + 5.0
        for j = k_lo, work_n do
            local k = work_ext[j]
            if k.s > k_max then break end
            local km = (k.s + k.e) * 0.5
            vote(e.s - k.s, 2.0)
            vote(em - km, 1.5)
            vote(e.e - k.e, 1.0)
        end
    end

    -- 5-bin triangular smoothing (±200ms)
    for b = 1, num_bins do
        local v = HIST_BINS[b]
        if b > 1 then v = v + 0.75 * HIST_BINS[b - 1] end
        if b < num_bins then v = v + 0.75 * HIST_BINS[b + 1] end
        if b > 2 then v = v + 0.25 * HIST_BINS[b - 2] end
        if b < num_bins - 1 then v = v + 0.25 * HIST_BINS[b + 2] end
        HIST_SMOOTH[b] = v
    end

    -- Extract top 8 distinct local peaks separated by >= 1.2s
    local peak_list = {}
    local min_peak = (n_obs == 2) and 4.5 or 2.0
    for b = 2, num_bins - 1 do
        local v = HIST_SMOOTH[b]
        if v >= min_peak and v >= HIST_SMOOTH[b - 1] and v >= HIST_SMOOTH[b + 1] then
            local delta = (b - 1) * HIST_BIN - max_shift
            peak_list[#peak_list + 1] = { d = delta, v = v }
        end
    end
    table.sort(peak_list, function(a, b) return a.v > b.v end)

    local candidates = {}
    local function add_candidate(d)
        for i = 1, #candidates do
            if math.abs(candidates[i] - d) < 1.2 then return end
        end
        candidates[#candidates + 1] = d
    end

    for i = 1, #peak_list do
        add_candidate(peak_list[i].d)
        if #candidates >= 6 then break end
    end
    add_candidate(0.0)
    if current_delay and math.abs(current_delay) <= max_shift then
        add_candidate(current_delay)
    end

    -- Stage 2: Coarse-to-fine Continuous Speech-Activity F1 + Cue-Edge Precision Evaluation
    local obs_merged, obs_total = merge_intervals(obs_cues)
    if obs_total < 1.2 then return nil end
    local win_lo = obs_cues[1].s - 1.8
    local win_hi = obs_cues[n_obs].e + 1.8

    local coarse_evals = {}
    for c = 1, #candidates do
        local base_d = candidates[c]
        local best_d = base_d
        local best_sc = -1.0
        local best_f1 = 0.0
        for step = -3, 3 do
            local d = base_d + step * 0.10
            local sc, f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, d)
            if sc > best_sc then
                best_sc = sc
                best_f1 = f1
                best_d = d
            end
        end
        coarse_evals[#coarse_evals + 1] = { d = best_d, score = best_sc, f1 = best_f1 }
    end

    table.sort(coarse_evals, function(a, b) return a.score > b.score end)
    local evaluated = {}
    for idx = 1, #coarse_evals do
        local ce = coarse_evals[idx]
        if idx <= 2 then
            local best_d = ce.d
            local best_sc = ce.score
            local best_f1 = ce.f1
            for step = -3, 3 do
                local d = ce.d + step * 0.025
                local sc, f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, d)
                if sc > best_sc then
                    best_sc = sc
                    best_f1 = f1
                    best_d = d
                end
            end
            evaluated[idx] = { d = best_d, score = best_sc, f1 = best_f1 }
        else
            evaluated[idx] = ce
        end
    end

    table.sort(evaluated, function(a, b) return a.score > b.score end)
    local top = evaluated[1]
    if not top then return nil end

    -- Stage 3: Weighted-median onset residual polish + fine 10ms polish around the winning offset
    local med_d = refine_offset_weighted_median(obs_cues, work_ext, top.d)
    local med_sc, med_f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, med_d)
    local fine_d = top.d
    local fine_sc = top.score
    local fine_f1 = top.f1
    if med_sc >= fine_sc - 0.015 then
        fine_d = med_d
        fine_sc = math.max(fine_sc, med_sc)
        fine_f1 = med_f1
    end
    local polish_base = fine_d
    for step = -2, 2 do
        local d = polish_base + step * 0.01
        local sc, f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, d)
        if sc > fine_sc then
            fine_sc = sc
            fine_f1 = f1
            fine_d = d
        end
    end

    -- Find strongest distinct runner-up peak (>= 2.2s away)
    local second_sc = 0.0
    for i = 2, #evaluated do
        if math.abs(evaluated[i].d - fine_d) >= 2.2 then
            second_sc = evaluated[i].score
            break
        end
    end

    -- Stage 3: Progressive Peak-Dominance + Consecutive-Cue Consensus Gate
    local ratio = fine_sc / math.max(second_sc, 0.05)
    local margin = fine_sc - second_sc
    local agrees_prev = state.prev_top ~= nil
        and state.prev_top.n == (n_obs - 1)
        and math.abs(fine_d - state.prev_top.d) <= 0.30

    if not is_scaled then
        state.prev_top = { d = fine_d, n = n_obs }
    end

    local confident = false
    local extreme_off = math.abs(fine_d) > 180.0
    if is_scaled then
        if n_obs >= 6 and span >= 14.0 and fine_f1 >= 0.65 and fine_sc >= 0.62 and ratio >= 1.35 and margin >= 0.13 then
            confident = true
        end
    elseif extreme_off then
        -- Offsets beyond ±3 minutes require stronger multi-cue proof to prevent distant false snaps
        if n_obs >= 5 and agrees_prev and fine_f1 >= 0.54 and fine_sc >= 0.54 and ratio >= 1.22 and margin >= 0.09 then
            confident = true
        elseif n_obs >= 6 and fine_f1 >= 0.52 and fine_sc >= 0.52 and ratio >= 1.22 and margin >= 0.09 then
            confident = true
        elseif n_obs >= 9 and fine_f1 >= 0.46 and fine_sc >= 0.46 and ratio >= 1.16 and margin >= 0.075 then
            confident = true
        end
    elseif n_obs == 2 then
        -- 2 cues alone: lock quickly on a crisp match; otherwise seed prev_top for instant 3-cue lock
        if fine_f1 >= 0.74 and fine_sc >= 0.76 and ratio >= 1.48 and margin >= 0.20 then
            confident = true
        end
    elseif n_obs == 3 then
        -- Fast 3-cue cross-language lock via consecutive-cue consensus OR strong single-shot dominance
        if agrees_prev and fine_f1 >= 0.56 and fine_sc >= 0.58 and ratio >= 1.15 and margin >= 0.08 then
            confident = true
        elseif fine_f1 >= 0.62 and fine_sc >= 0.64 and ratio >= 1.32 and margin >= 0.14 then
            confident = true
        end
    elseif n_obs == 4 then
        if agrees_prev and fine_f1 >= 0.50 and fine_sc >= 0.52 and ratio >= 1.14 and margin >= 0.075 then
            confident = true
        elseif fine_f1 >= 0.50 and fine_sc >= 0.52 and ratio >= 1.26 and margin >= 0.11 then
            confident = true
        end
    elseif n_obs >= 5 then
        if agrees_prev and fine_f1 >= 0.46 and fine_sc >= 0.48 and ratio >= 1.12 and margin >= 0.07 then
            confident = true
        elseif fine_f1 >= 0.44 and fine_sc >= 0.48 and ratio >= 1.22 and margin >= 0.09 then
            confident = true
        elseif n_obs >= 7 and fine_f1 >= 0.40 and fine_sc >= 0.44 and ratio >= 1.16 and margin >= 0.065 then
            confident = true
        elseif n_obs >= 8 and fine_f1 >= 0.64 and fine_sc >= 0.58 and ratio >= 1.08 and margin >= 0.05 then
            confident = true
        elseif n_obs >= 10 and fine_f1 >= 0.38 and fine_sc >= 0.42 and ratio >= 1.12 and margin >= 0.055 then
            confident = true
        end
    end

    if not confident then
        return nil
    end

    local t_mid = (obs_cues[1].s + obs_cues[n_obs].e) * 0.5
    local slope = is_scaled and ((scale - 1.0) / scale) or 0.0
    local local_offset = is_scaled and (slope * t_mid + fine_d / scale) or fine_d

    return {
        offset = local_offset,
        score = fine_sc,
        f1 = fine_f1,
        second = second_sc,
        ratio = ratio,
        n_cues = n_obs,
        detected_slope = slope,
    }
end

local function find_best_offset_from_cues(obs_cues, ext_cues, current_delay)
    local n_obs = #obs_cues
    if n_obs < MIN_OBS_CUES then return nil end

    -- At 2 cues, search tight ±90s window for ultra-fast snap with minimal false-peak risk
    local search_win = (n_obs == 2) and FAST_MAX_SHIFT or EMB_MAX_SHIFT
    local res = find_best_offset_at_scale(obs_cues, ext_cues, current_delay, 1.0, search_win)
    if res then return res end

    -- Automatic PAL<->NTSC framerate mismatch fallback at >= 6 cues
    if n_obs >= 6 then
        local r1 = find_best_offset_at_scale(obs_cues, ext_cues, nil, 25.0 / 23.976, EMB_MAX_SHIFT)
        local r2 = find_best_offset_at_scale(obs_cues, ext_cues, nil, 23.976 / 25.0, EMB_MAX_SHIFT)
        if r1 and r2 then return (r1.score >= r2.score) and r1 or r2 end
        return r1 or r2
    end
    return nil
end

-- ============================================================================
-- Tier 2: Fast Audio-VAD Pearson Cross-Correlation (No Embedded Subtitles)
-- ============================================================================

local function find_best_offset_from_vad(vad_samples, ext_cues)
    local n = #vad_samples
    if n < VAD_MIN_SAMPLES or #ext_cues < 10 then
        return nil
    end

    local t0 = vad_samples[1].t
    local t1 = vad_samples[n].t
    if (t1 - t0) < 9.5 then return nil end

    local dbs = {}
    for i = 1, n do dbs[i] = vad_samples[i].db end
    table.sort(dbs)
    local p12 = dbs[math.max(1, math.floor(n * 0.12))]
    local p85 = dbs[math.max(1, math.floor(n * 0.85))]
    local dr = p85 - p12
    if dr < 6.0 then return nil end

    -- Continuous 0..1 normalized speech activity envelope + onset flux emphasis at 50ms resolution
    local grid_len = math.floor((t1 - t0) / VAD_STEP) + 1
    if grid_len < 180 or grid_len > 900 then return nil end
    local a_raw = {}
    for g = 1, grid_len do a_raw[g] = 0.0 end
    for i = 1, n do
        local g = math.floor((vad_samples[i].t - t0) / VAD_STEP + 0.5) + 1
        if g >= 1 and g <= grid_len then
            local norm = (vad_samples[i].db - p12) / dr
            if norm < 0.0 then norm = 0.0 elseif norm > 1.0 then norm = 1.0 end
            if norm > a_raw[g] then a_raw[g] = norm end
        end
    end

    local a = {}
    local sum_a = 0.0
    local sum_a2 = 0.0
    local active_bins = 0
    local bursts = 0
    local first_sp, last_sp = nil, nil
    local prev_on = false
    for g = 1, grid_len do
        local acc = 0.0
        local wsum = 0.0
        for d = -1, 1 do
            local idx = g + d
            if idx >= 1 and idx <= grid_len then
                local w = (d == 0) and 2.0 or 1.0
                acc = acc + w * a_raw[idx]
                wsum = wsum + w
            end
        end
        local base_v = acc / wsum
        local flux = 0.0
        if g > 2 then
            local diff = base_v - a_raw[g - 2]
            if diff > 0.12 then flux = math.min(0.45, diff * 0.8) end
        end
        local v = math.min(1.35, base_v + flux)
        a[g] = v
        sum_a = sum_a + v
        sum_a2 = sum_a2 + v * v
        local is_on = base_v >= 0.42
        if is_on then
            active_bins = active_bins + 1
            if not first_sp then first_sp = g end
            last_sp = g
            if not prev_on then bursts = bursts + 1 end
        end
        prev_on = is_on
    end

    local frac_a = active_bins / grid_len
    if frac_a < 0.12 or frac_a > 0.88 then return nil end

    -- Require >= 5 distinct speech bursts spanning >= 12.0s so intros/music never false-lock
    if bursts < 5 or not first_sp or not last_sp or ((last_sp - first_sp) * VAD_STEP) < 12.0 then
        return nil
    end

    local var_a = sum_a2 - (sum_a * sum_a) / grid_len
    if var_a < 1.2 then return nil end

    local k_origin = t0 - VAD_MAX_SHIFT
    local pad_steps = math.floor((VAD_MAX_SHIFT * 2.0) / VAD_STEP)
    local k_len = grid_len + pad_steps + 4
    local k_grid = {}
    for idx = 1, k_len do k_grid[idx] = 0.0 end

    -- Onset-weighted subtitle template: first 300ms of each cue weighted 1.5x
    local onset_steps = math.floor(0.30 / VAD_STEP)
    local start_i = lower_bound_cues(ext_cues, k_origin - 25.0)
    local k_end_time = t1 + VAD_MAX_SHIFT + 2.0
    for i = start_i, #ext_cues do
        local c = ext_cues[i]
        if c.s > k_end_time then break end
        local g1 = math.max(1, math.floor((c.s - k_origin) / VAD_STEP) + 1)
        local g2 = math.min(k_len, math.floor((c.e - k_origin) / VAD_STEP) + 1)
        local g_on = math.min(g2, g1 + onset_steps - 1)
        for g = g1, g_on do k_grid[g] = 1.5 end
        for g = g_on + 1, g2 do k_grid[g] = 1.0 end
    end

    local k_pref = { [0] = 0.0 }
    local k2_pref = { [0] = 0.0 }
    for idx = 1, k_len do
        local kv = k_grid[idx]
        k_pref[idx] = k_pref[idx - 1] + kv
        k2_pref[idx] = k2_pref[idx - 1] + kv * kv
    end

    local max_lag = math.floor(VAD_MAX_SHIFT / VAD_STEP)
    local scores = {}
    local function corr_at_lag(lag_steps)
        local base = max_lag - lag_steps
        if base < 0 or base + grid_len > k_len then return -1.0 end
        local sum_k = k_pref[base + grid_len] - k_pref[base]
        if sum_k < 12.0 then return -1.0 end
        local sum_k2 = k2_pref[base + grid_len] - k2_pref[base]
        local var_k = sum_k2 - (sum_k * sum_k) / grid_len
        if var_k < 1.5 then return -1.0 end
        local dot = 0.0
        for g = 1, grid_len do
            local kv = k_grid[base + g]
            if kv > 0.0 then
                dot = dot + a[g] * kv
            end
        end
        local cov = dot - (sum_a * sum_k) / grid_len
        return cov / math.sqrt(var_a * var_k)
    end

    local coarse_peaks = {}
    for lag = -max_lag, max_lag, 4 do
        local r = corr_at_lag(lag)
        scores[lag] = r
        coarse_peaks[#coarse_peaks + 1] = { lag = lag, r = r }
    end
    table.sort(coarse_peaks, function(x, y) return x.r > y.r end)

    local top_lags = {}
    for i = 1, #coarse_peaks do
        local cl = coarse_peaks[i].lag
        local distinct = true
        for j = 1, #top_lags do
            if math.abs(top_lags[j] - cl) < 40 then distinct = false; break end
        end
        if distinct then
            top_lags[#top_lags + 1] = cl
            if #top_lags >= 3 then break end
        end
    end

    local best_r = -1.0
    local best_lag = 0
    for i = 1, #top_lags do
        local center = top_lags[i]
        for lag = center - 4, center + 4 do
            local r = corr_at_lag(lag)
            if r > best_r then
                best_r = r
                best_lag = lag
            end
        end
    end

    -- Parabolic sub-bin interpolation (~15-25ms precision)
    local sub_lag = best_lag
    local r_prev = corr_at_lag(best_lag - 1)
    local r_next = corr_at_lag(best_lag + 1)
    local denom = (r_prev - 2.0 * best_r + r_next)
    if math.abs(denom) > 1e-6 then
        local frac = 0.5 * (r_prev - r_next) / denom
        if frac > -0.5 and frac < 0.5 then
            sub_lag = best_lag + frac
        end
    end

    local second_r = -1.0
    for lag = -max_lag, max_lag, 4 do
        if math.abs(lag - best_lag) >= 40 then
            local r = scores[lag] or -1.0
            if r > second_r then second_r = r end
        end
    end

    local zero_r = corr_at_lag(0)
    local best_delta = sub_lag * VAD_STEP
    -- Zero-bias check: if 0.0s is already nearly as good and strong, stay at 0.0s
    if zero_r >= best_r - 0.08 and zero_r >= 0.35 then
        best_delta = 0.0
        best_r = zero_r
    end
    local margin = best_r - math.max(second_r, 0.0)
    return {
        offset = best_delta,
        r = best_r,
        second_r = second_r,
        margin = margin,
        zero_r = zero_r,
        dur = t1 - t0,
    }
end

-- ============================================================================
-- Anchor Selection & Lifecycle Management
-- ============================================================================

local function stop_vad()
    if state.vad_timer then
        state.vad_timer:kill()
        state.vad_timer = nil
    end
    if state.vad_active then
        mp.command("no-osd af remove @aldervad")
        state.vad_active = false
    end
    state.vad_samples = {}
    state.vad_last_cand = nil
end

local function stop_timers()
    if state.drift_timer then
        state.drift_timer:kill()
        state.drift_timer = nil
    end
    if state.vad_warmup_timer then
        state.vad_warmup_timer:kill()
        state.vad_warmup_timer = nil
    end
    if state.anchor_check_timer then
        state.anchor_check_timer:kill()
        state.anchor_check_timer = nil
    end
    stop_vad()
end

local function ensure_drift_timer()
    if state.drift_timer then return end
    state.drift_timer = mp.add_periodic_timer(2.5, function()
        if state.user_overrode or not state.drift_ref_t or math.abs(state.drift_slope) < 0.008 then return end
        if mp.get_property_bool("pause", false) then return end
        local p = mp.get_property_number("time-pos")
        if not p then return end
        local target = state.drift_ref_d + state.drift_slope * (p - state.drift_ref_t)
        if not state.applied_delay or math.abs(target - state.applied_delay) >= 0.12 then
            state.applied_delay = target
            set_sub_delay_internal(target)
            set_status(string.format("Auto-Sync: %+.2fs (FPS drift locked)", target))
        end
    end)
end

local function rank_embedded_subs(exclude_id)
    local tracks = mp.get_property_native("track-list", {})
    local list = {}
    for _, t in ipairs(tracks) do
        if t.type == "sub" and t.id ~= exclude_id and not t.external and not state.tried_anchors[t.id] then
            local codec = (t.codec or ""):lower()
            local is_text = codec == "subrip" or codec == "ass" or codec == "ssa" or codec == "webvtt" or codec == "mov_text" or codec == "srt"
            local is_bitmap = codec == "hdmv_pgs_subtitle" or codec == "dvd_subtitle" or codec == "dvb_subtitle"
            if is_text or is_bitmap then
                local title = (t.title or ""):lower()
                local lang = (t.lang or ""):lower()
                local score = is_text and 100 or 0
                if t.forced or title:find("forced") or title:find("signs") or title:find("songs") then
                    score = score - 200
                end
                if title:find("sdh") or title:find("hearing") or title:find("commentary") then
                    score = score - 30
                end
                if title:find("full") then score = score + 30 end
                if lang == "eng" or lang == "en" then score = score + 50 end
                list[#list + 1] = { id = t.id, score = score, title = t.title or "", lang = lang, is_bitmap = is_bitmap }
            end
        end
    end
    table.sort(list, function(a, b)
        if a.score ~= b.score then return a.score > b.score end
        return a.id < b.id
    end)
    return list
end

local function start_vad_fallback()
    if state.vad_active or state.vad_locked or state.user_overrode or state.cached_lock then return end
    if #state.ext_cues < 10 then return end
    state.vad_active = true
    state.vad_samples = {}
    state.vad_last_cand = nil
    mp.command("no-osd af add @aldervad:lavfi=[astats=metadata=1:reset=1]")
    set_status("Auto-Sync: listening to audio speech…")
    log_info("Started Audio-VAD fallback sync (%d external cues)", #state.ext_cues)

    state.vad_timer = mp.add_periodic_timer(VAD_STEP, function()
        if not state.vad_active or state.user_overrode or state.vad_locked then
            stop_vad()
            return
        end
        if mp.get_property_bool("pause", false) then return end
        local raw_pos = mp.get_property_number("time-pos")
        if not raw_pos or raw_pos < 0 then return end
        local abuf = mp.get_property_number("audio-buffer", 0.2) or 0.2
        if abuf < 0 then abuf = 0 elseif abuf > 0.8 then abuf = 0.8 end
        local pos = raw_pos + abuf + 0.10

        if #state.vad_samples > 0 then
            local prev_t = state.vad_samples[#state.vad_samples].t
            if pos < prev_t - 0.5 or pos > prev_t + 3.0 then
                state.vad_samples = {}
                state.vad_last_cand = nil
                return
            end
        end

        local meta = mp.get_property_native("af-metadata/aldervad")
        local ch_count = mp.get_property_number("audio-params/channel-count", 2) or 2
        local ch1, ch2, ch3 = nil, nil, nil
        local rms = nil
        if meta then
            ch1 = tonumber(meta["lavfi.astats.1.RMS_level"])
            ch2 = tonumber(meta["lavfi.astats.2.RMS_level"])
            ch3 = tonumber(meta["lavfi.astats.3.RMS_level"])
            if ch_count >= 5 and ch1 and ch2 and ch3 then
                local function clamp_db(x)
                    if not x or x ~= x or x == -math.huge or x < -80.0 then return -80.0 end
                    if x > 0.0 then return 0.0 end
                    return x
                end
                ch1, ch2, ch3 = clamp_db(ch1), clamp_db(ch2), clamp_db(ch3)
                -- Dominance penalty in dBFS: avoids inverting negative dB values on quiet dialogue
                rms = (ch3 < -52.0) and -80.0 or (ch3 - 0.45 * math.max(0.0, math.max(ch1, ch2) - ch3))
            else
                rms = tonumber(meta["lavfi.astats.Overall.RMS_level"] or meta["lavfi.astats.1.RMS_level"])
            end
        end
        if not rms or rms ~= rms or rms == -math.huge or rms < -80.0 then
            rms = -80.0
        elseif rms > 0.0 then
            rms = 0.0
        end

        state.vad_samples[#state.vad_samples + 1] = { t = pos, db = rms, c1 = ch1, c2 = ch2, c3 = ch3 }
        if #state.vad_samples > VAD_MAX_SAMPLES then
            table.remove(state.vad_samples, 1)
        end

        -- Evaluate every 0.5s (10 samples at 20Hz) once >= 10s collected
        if #state.vad_samples >= VAD_MIN_SAMPLES and (#state.vad_samples % 10 == 0) then
            -- If 5.1/7.1 surround, dynamically pick whichever front channel (FL/FC/FR) has highest
            -- dynamic range (p85 - p12) so BOTH AC-3/DTS (FC=3) AND AAC (FC=2) work identically!
            local eval_samples = state.vad_samples
            if ch_count >= 5 and state.vad_samples[1].c1 and state.vad_samples[1].c2 and state.vad_samples[1].c3 then
                local function ch_dr(key)
                    local arr = {}
                    for k = 1, #state.vad_samples do arr[k] = state.vad_samples[k][key] or -80.0 end
                    table.sort(arr)
                    return arr[math.max(1, math.floor(#arr * 0.85))] - arr[math.max(1, math.floor(#arr * 0.12))]
                end
                local dr1, dr2, dr3 = ch_dr("c1"), ch_dr("c2"), ch_dr("c3")
                local best_k = "c3"
                local best_dr = dr3
                if dr2 > best_dr then best_k = "c2"; best_dr = dr2 end
                if dr1 > best_dr then best_k = "c1"; best_dr = dr1 end
                if best_dr >= 6.0 then
                    eval_samples = {}
                    for k = 1, #state.vad_samples do
                        local s = state.vad_samples[k]
                        local fc_v = s[best_k] or -80.0
                        local o1 = (best_k == "c1") and (s.c2 or -80.0) or (s.c1 or -80.0)
                        local o2 = (best_k == "c3") and (s.c2 or -80.0) or (s.c3 or -80.0)
                        local iso = (fc_v < -52.0) and -80.0 or (fc_v - 0.45 * math.max(0.0, math.max(o1, o2) - fc_v))
                        if iso < -80.0 then iso = -80.0 elseif iso > 0.0 then iso = 0.0 end
                        eval_samples[k] = { t = s.t, db = iso }
                    end
                end
            end
            local res = find_best_offset_from_vad(eval_samples, state.ext_cues)
            if res then
                log_info("Audio-VAD eval n=%d best=%+.2fs r=%.3f second=%.3f margin=%.3f",
                    #state.vad_samples, res.offset, res.r, res.second_r, res.margin)
                local abs_off = math.abs(res.offset)
                local strong, cand_r, cand_m, cand_dt
                if abs_off <= 15.0 then
                    strong = (res.r >= 0.50 and res.margin >= 0.14)
                    cand_r, cand_m, cand_dt = 0.42, 0.11, 3.0
                else
                    -- Large offsets (15s..45s) require very high correlation AND sustained confirmation
                    strong = false
                    cand_r, cand_m, cand_dt = 0.60, 0.18, 3.0
                end
                local confirmed = false
                if not strong and res.r >= cand_r and res.margin >= cand_m then
                    if state.vad_last_cand and (pos - state.vad_last_cand.t) >= cand_dt and math.abs(state.vad_last_cand.d - res.offset) <= 0.25 then
                        confirmed = true
                    elseif not state.vad_last_cand or math.abs(state.vad_last_cand.d - res.offset) > 0.25 then
                        state.vad_last_cand = { d = res.offset, t = pos }
                    end
                elseif not strong then
                    state.vad_last_cand = nil
                end
                if strong or confirmed then
                    local locked_n = #state.vad_samples
                    local prev_r = state.vad_locked_r
                    local should_update = (state.applied_delay == nil)
                        or (not state.vad_oneshot and res.r >= prev_r + 0.12 and math.abs(res.offset - (state.applied_delay or 0.0)) >= 0.25)
                    local is_final = state.vad_oneshot or (locked_n >= 440) or (res.r >= 0.58 and res.margin >= 0.16)
                    if should_update then
                        local final_off = (math.abs(res.offset) >= MIN_APPLY_OFFSET) and res.offset or 0.0
                        state.applied_delay = final_off
                        state.vad_locked_r = res.r
                        if final_off ~= 0.0 then
                            set_sub_delay_internal(final_off)
                            set_status(string.format("Auto-Sync: %+.2fs (audio)", final_off))
                            log_info("Audio-VAD locked offset=%+.2fs (n=%d r=%.3f margin=%.3f final=%s)", final_off, locked_n, res.r, res.margin, tostring(is_final))
                        else
                            set_status("Auto-Sync: in sync (audio)")
                            log_info("Audio-VAD confirmed in sync (offset=%+.2fs r=%.3f)", res.offset, res.r)
                        end
                        if res.r >= 0.50 and res.margin >= 0.14 then
                            save_cache_entry(state.cache_key, final_off, 0.0, pos)
                        end
                    end
                    if is_final then
                        state.vad_locked = true
                        state.vad_oneshot = false
                        stop_vad()
                    end
                end
            end
        end
    end)
end

local function attach_next_anchor()
    if state.user_overrode or not state.ext_sid or #state.ext_cues < 5 then return end

    local ranked = rank_embedded_subs(state.ext_sid)
    if #ranked == 0 then
        if state.anchor_sid then
            mp.set_property("secondary-sid", "no")
            state.anchor_sid = nil
        end
        if not state.cached_lock then
            start_vad_fallback()
        end
        return
    end

    local pick = ranked[1]
    state.anchor_sid = pick.id
    state.anchor_is_bitmap = pick.is_bitmap
    state.obs_cues = {}
    state.ext_seen_cues = 0
    state.last_ext_start = nil
    state.anchor_attached_pos = mp.get_property_number("time-pos", 0) or 0
    mp.set_property("secondary-sub-visibility", "no")
    mp.set_property_number("secondary-sid", pick.id)
    if state.applied_delay == nil and not state.cached_lock then
        set_status(pick.is_bitmap and "Auto-Sync: syncing to embedded PGS…" or "Auto-Sync: syncing to embedded track…")
    end
    log_info("Attached embedded anchor sid=%d (%s, bitmap=%s) for ext_sid=%d (%d cues)", pick.id, pick.title, tostring(pick.is_bitmap), state.ext_sid, #state.ext_cues)

    if state.vad_warmup_timer then state.vad_warmup_timer:kill(); state.vad_warmup_timer = nil end
    if not state.cached_lock and not state.vad_locked and not state.vad_active then
        if pick.is_bitmap or pick.score < -100 then
            start_vad_fallback()
        else
            state.vad_warmup_timer = mp.add_timeout(2.5, function()
                state.vad_warmup_timer = nil
                if state.anchor_sid == pick.id and #state.obs_cues == 0 and state.applied_delay == nil and not state.user_overrode then
                    start_vad_fallback()
                end
            end)
        end
    end

    if state.anchor_check_timer then state.anchor_check_timer:kill() end
    local wait_sec = pick.is_bitmap and 6.0 or ((pick.score < -100) and 5.0 or 10.0)
    state.anchor_check_timer = mp.add_timeout(wait_sec, function()
        if state.anchor_sid == pick.id and #state.obs_cues < 2 and not state.user_overrode then
            local cur_pos = mp.get_property_number("time-pos", 0) or 0
            if cur_pos - (state.anchor_attached_pos or 0) >= (wait_sec * 0.7) then
                log_info("Anchor sid=%d yielded %d cues after %.0fs; cycling anchor", pick.id, #state.obs_cues, wait_sec)
                state.tried_anchors[pick.id] = true
                state.anchor_sid = nil
                attach_next_anchor()
            end
        end
    end)
end

local function apply_lock_result(res)
    if state.vad_warmup_timer then state.vad_warmup_timer:kill(); state.vad_warmup_timer = nil end
    stop_vad()
    local offset = res.offset
    local t_mid = (state.obs_cues[1].s + state.obs_cues[#state.obs_cues].e) * 0.5

    if res.detected_slope and math.abs(res.detected_slope) >= 0.008 then
        state.drift_slope = res.detected_slope
        state.drift_ref_t = t_mid
        state.drift_ref_d = offset
        log_info("Instant PAL<->NTSC drift detected slope=%.5f at t=%.1fs", res.detected_slope, t_mid)
        ensure_drift_timer()
    end

    if #state.locks == 0 or math.abs(t_mid - state.locks[#state.locks].t) >= 45.0 then
        state.locks[#state.locks + 1] = { t = t_mid, d = offset }
        if #state.locks > 8 then table.remove(state.locks, 1) end
    else
        state.locks[#state.locks] = { t = t_mid, d = offset }
    end

    if #state.locks >= 2 then
        local first = state.locks[1]
        local last = state.locks[#state.locks]
        local dt = last.t - first.t
        local dd = last.d - first.d
        if math.abs(dt) >= 60.0 and math.abs(dd) >= 0.9 then
            local slope = dd / dt
            if math.abs(slope) >= 0.008 and math.abs(slope) <= 0.075 then
                state.drift_slope = slope
                state.drift_ref_t = last.t
                state.drift_ref_d = last.d
                log_info("Detected linear subtitle drift slope=%.5f (%.2f%%/min)", slope, slope * 100.0)
                ensure_drift_timer()
            end
        end
    end

    local cur = state.applied_delay
    local is_provisional = (res.n_cues == 2)
    if cur == nil then
        if math.abs(offset) < MIN_APPLY_OFFSET then
            state.applied_delay = 0.0
            state.provisional_lock = is_provisional
            set_status("Auto-Sync: in sync")
            log_info("Confirmed subtitle already in sync (offset=%+.3fs, F1=%.2f, ratio=%.2f, cues=%d)",
                offset, res.f1, res.ratio, res.n_cues)
            if not is_provisional then
                save_cache_entry(state.cache_key, 0.0, state.drift_slope, t_mid)
            end
        else
            state.applied_delay = offset
            state.provisional_lock = is_provisional
            set_sub_delay_internal(offset)
            local label = string.format("Auto-Sync: %+.2fs (locked)", offset)
            set_status(label)
            log_info("Locked subtitle delay=%+.3fs (F1=%.2f, score=%.2f, ratio=%.2f, cues=%d)",
                offset, res.f1, res.score, res.ratio, res.n_cues)
            if not is_provisional then
                save_cache_entry(state.cache_key, offset, state.drift_slope, t_mid)
            end
        end
    elseif not state.provisional_lock then
        -- Stable mid-stream drift guard: once locked, evaluate the CURRENT locked delay on the
        -- recent window. If it still matches reasonably, DO NOT degrade it with noisy jitter.
        local cur_merged, cur_total = merge_intervals(state.obs_cues)
        local cur_win_lo = state.obs_cues[1].s - 1.8
        local cur_win_hi = state.obs_cues[#state.obs_cues].e + 1.8
        local cur_sc, cur_f1 = 0.0, 0.0
        if cur_total >= 1.2 then
            cur_sc, cur_f1 = evaluate_offset(state.obs_cues, cur_merged, cur_total, cur_win_lo, cur_win_hi, state.ext_cues, cur)
        end
        if cur_sc >= 0.42 then
            return
        end
        local agrees_prev = state.prev_top ~= nil and math.abs(offset - state.prev_top.d) <= 0.30
        local margin = res.score - (res.second or 0.0)
        if math.abs(offset - cur) >= 0.60
            and res.n_cues >= 4
            and res.score >= cur_sc + 0.22 then
            state.cached_lock = false
            state.applied_delay = offset
            set_sub_delay_internal(offset)
            set_status(string.format("Auto-Sync: %+.2fs (refined)", offset))
            log_info("Mid-stream drift re-lock=%+.3fs (prev=%+.3fs, cur_f1=%.2f, new_f1=%.2f, ratio=%.2f, cues=%d)",
                offset, cur, cur_f1, res.f1, res.ratio, res.n_cues)
            save_cache_entry(state.cache_key, offset, state.drift_slope, t_mid)
        end
    elseif math.abs(offset - cur) >= UPDATE_HYSTERESIS or (state.provisional_lock and not is_provisional) then
        state.provisional_lock = is_provisional
        if math.abs(offset - cur) >= UPDATE_HYSTERESIS then
            state.cached_lock = false
            state.applied_delay = offset
            set_sub_delay_internal(offset)
            set_status(string.format("Auto-Sync: %+.2fs (locked)", offset))
            log_info("Upgraded provisional delay=%+.3fs (prev=%+.3fs, F1=%.2f, cues=%d)",
                offset, cur, res.f1, res.n_cues)
        end
        if not is_provisional then
            save_cache_entry(state.cache_key, state.applied_delay or offset, state.drift_slope, t_mid)
        end
    end
end

local function on_embedded_cue(es, ee)
    if state.user_overrode or not state.anchor_sid or #state.ext_cues < 5 then return end
    if not es or es < 0 then return end
    if not ee or ee <= es + 0.08 then ee = es + 1.8 end
    if (ee - es) > 25.0 then return end

    for i = #state.obs_cues, math.max(1, #state.obs_cues - 4), -1 do
        if math.abs(state.obs_cues[i].s - es) < 0.06 then
            if ee > state.obs_cues[i].e then state.obs_cues[i].e = ee end
            return
        end
    end

    if #state.obs_cues > 0 then
        local last_s = state.obs_cues[#state.obs_cues].s
        if es < last_s - 2.0 or es > last_s + 45.0 then
            state.obs_cues = {}
            state.prev_top = nil
        end
    end

    state.obs_cues[#state.obs_cues + 1] = { s = es, e = ee }
    if #state.obs_cues > MAX_OBS_CUES then
        table.remove(state.obs_cues, 1)
    end

    if #state.obs_cues >= MIN_OBS_CUES then
        local res = find_best_offset_from_cues(state.obs_cues, state.ext_cues, state.applied_delay)
        if res then
            apply_lock_result(res)
        end
    end
end

local function reset_for_new_track(force_resync)
    local sid = mp.get_property_number("sid")
    local tracks = mp.get_property_native("track-list", {})
    local active = nil
    if sid then
        for _, t in ipairs(tracks) do
            if t.type == "sub" and t.id == sid then
                active = t
                break
            end
        end
    end

    if not force_resync and sid and sid == state.ext_sid and active and active.external
        and active["external-filename"] == state.ext_path and #state.ext_cues >= 5 then
        return
    end

    stop_timers()
    if state.anchor_sid then
        mp.set_property("secondary-sid", "no")
        state.anchor_sid = nil
    end
    state.ext_sid = nil
    state.ext_path = nil
    state.ext_cues = {}
    state.ext_seen_cues = 0
    state.last_ext_start = nil
    state.tried_anchors = {}
    state.obs_cues = {}
    state.prev_top = nil
    state.locks = {}
    state.applied_delay = nil
    state.cached_lock = false
    state.provisional_lock = false
    state.drift_slope = 0.0
    state.drift_ref_t = nil
    state.drift_ref_d = nil
    state.user_overrode = false
    state.vad_locked = false
    state.vad_locked_r = -1.0
    state.cache_key = nil
    set_status("")

    if not active or not active.external then return end

    local path = active["external-filename"]
    if not path or path == "" then return end

    local cues = parse_external_cues(path)
    if #cues < 5 then
        log_info("External subtitle %s had only %d parseable cues; skipping auto-sync", path, #cues)
        return
    end

    state.ext_sid = sid
    state.ext_path = path
    state.ext_cues = cues
    state.cache_key = build_cache_key(path)

    -- 0.00-second instant cache restore (unless manual force_resync requested)
    if not force_resync and state.cache_key then
        local cached = load_cache()[state.cache_key]
        if type(cached) == "table" and type(cached.d) == "number" then
            local pos = mp.get_property_number("time-pos", 0) or 0
            local slope = tonumber(cached.s) or 0.0
            local ref_t = tonumber(cached.rt) or pos
            local d = cached.d
            if math.abs(slope) >= 0.008 then
                d = cached.d + slope * (pos - ref_t)
                state.drift_slope = slope
                state.drift_ref_t = ref_t
                state.drift_ref_d = cached.d
                ensure_drift_timer()
            end
            state.applied_delay = d
            state.cached_lock = true
            set_sub_delay_internal(d)
            if math.abs(d) >= MIN_APPLY_OFFSET then
                set_status(string.format("Auto-Sync: %+.2fs (cached)", d))
            else
                set_status("Auto-Sync: in sync (cached)")
            end
            log_info("Restored cached auto-sync delay=%+.3fs slope=%.5f in 0ms", d, slope)
        end
    elseif force_resync then
        delete_cache_entry(state.cache_key)
        set_sub_delay_internal(0.0)
    end

    attach_next_anchor()
end

-- ============================================================================
-- MPV Event & Property Hooks
-- ============================================================================

mp.register_event("file-loaded", function()
    reset_for_new_track(false)
end)

mp.register_event("end-file", function()
    stop_timers()
    state.ext_sid = nil
    state.anchor_sid = nil
    state.ext_cues = {}
    state.obs_cues = {}
    set_status("")
end)

mp.register_event("seek", function()
    state.obs_cues = {}
    state.prev_top = nil
    state.vad_samples = {}
    state.vad_last_cand = nil
end)

mp.observe_property("sid", "number", function(_, sid)
    if sid ~= state.ext_sid then
        reset_for_new_track(false)
    end
end)

mp.observe_property("track-list", "native", function()
    local sid = mp.get_property_number("sid")
    if sid and sid ~= state.ext_sid then
        reset_for_new_track(false)
    end
end)

mp.observe_property("sub-start", "number", function(_, val)
    if not val or not state.anchor_sid or #state.obs_cues > 0 or state.user_overrode then return end
    if state.last_ext_start and math.abs(val - state.last_ext_start) <= 0.2 then return end
    state.last_ext_start = val
    state.ext_seen_cues = state.ext_seen_cues + 1
    if state.ext_seen_cues >= 2 then
        local dead_sid = state.anchor_sid
        log_info("Anchor sid=%d yielded 0 cues while %d external cues played; cycling anchor", dead_sid, state.ext_seen_cues)
        state.tried_anchors[dead_sid] = true
        state.anchor_sid = nil
        attach_next_anchor()
    end
end)

mp.observe_property("secondary-sub-start", "number", function(_, val)
    if not val or not state.anchor_sid then return end
    local e = mp.get_property_number("secondary-sub-end")
    on_embedded_cue(val, e)
end)

mp.observe_property("sub-delay", "number", function(_, val)
    if not state.ext_sid or val == nil then return end
    if state.internal_delay_write then return end
    if state.applied_delay ~= nil and math.abs(val - state.applied_delay) < 0.05 then return end
    if state.applied_delay == nil and math.abs(val) < 0.05 then return end
    state.user_overrode = true
    stop_timers()
    if state.anchor_sid then
        mp.set_property("secondary-sid", "no")
        state.anchor_sid = nil
    end
    set_status(string.format("Manual delay: %+.1fs", val))
end)

mp.register_script_message("resync", function()
    log_info("Manual resync requested via script-message")
    if state.cache_key then delete_cache_entry(state.cache_key) end
    local sid = mp.get_property_number("sid")
    local tracks = mp.get_property_native("track-list", {})
    local active = nil
    if sid then
        for _, t in ipairs(tracks) do
            if t.type == "sub" and t.id == sid then
                active = t
                break
            end
        end
    end
    if active and not active.external then
        -- One-shot manual Audio-VAD sync preserved for embedded subtitles (stops immediately after lock)
        state.user_overrode = false
        state.vad_locked = false
        state.cached_lock = false
        state.vad_oneshot = true
        state.applied_delay = nil
        state.ext_cues = {}
        set_sub_delay_internal(0.0)
        set_status("Auto-Sync: manual one-shot on embedded track…")
        return
    end
    state.vad_oneshot = false
    reset_for_new_track(true)
end)

mp.register_script_message("reset", function()
    log_info("Manual delay reset to 0.0s requested via script-message")
    state.user_overrode = true
    state.cached_lock = false
    stop_timers()
    if state.anchor_sid then
        mp.set_property("secondary-sid", "no")
        state.anchor_sid = nil
    end
    if state.cache_key then delete_cache_entry(state.cache_key) end
    state.applied_delay = 0.0
    state.drift_slope = 0.0
    state.drift_ref_t = nil
    set_sub_delay_internal(0.0)
    set_status("Delay reset (0.0s)")
end)

mp.register_script_message("set-manual", function(val_str)
    local val = tonumber(val_str)
    if not val or val ~= val then return end
    if val < -360.0 then val = -360.0 elseif val > 360.0 then val = 360.0 end
    state.user_overrode = true
    state.cached_lock = false
    stop_timers()
    if state.anchor_sid then
        mp.set_property("secondary-sid", "no")
        state.anchor_sid = nil
    end
    if math.abs(val) < 0.01 and state.cache_key then
        delete_cache_entry(state.cache_key)
    end
    state.applied_delay = val
    state.drift_slope = 0.0
    state.drift_ref_t = nil
    set_sub_delay_internal(val)
    set_status(string.format("Manual delay: %+.2fs", val))
end)
