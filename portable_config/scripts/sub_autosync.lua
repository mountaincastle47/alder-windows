-- Alder Full-Timeline Sequence Fingerprinting & Audio-VAD Live Subtitle Auto-Sync
-- Works across ANY audio/subtitle language pair (English+Korean, Foreign+English,
-- Foreign+Foreign) and handles large offsets (up to ±180s), split/merged translations,
-- scene cuts, and PAL<->NTSC framerate drift.
--
-- Tier 1 (Primary): Silently attaches an embedded text subtitle track as secondary-sid
--   and fingerprints its live cue sequence against the ENTIRE external subtitle timeline
--   using a two-stage Multi-Anchor Histogram + Continuous Speech-Interval F1 matcher.
-- Tier 2 (Fallback): When a video has NO embedded text subtitle tracks (e.g. MP4/PGS-only),
--   attaches a transparent pass-through lavfi astats filter, builds an adaptive 10Hz audio
--   speech-activity envelope, and Pearson cross-correlates it against the external SRT.

local mp = require 'mp'

local EMB_MAX_SHIFT = 360.0
local VAD_MAX_SHIFT = 120.0
local HIST_BIN = 0.10
local MIN_APPLY_OFFSET = 0.28
local UPDATE_HYSTERESIS = 0.30
local MAX_OBS_CUES = 18
local MIN_OBS_CUES = 4
local MIN_OBS_SPAN = 10.0
local VAD_STEP = 0.10
local VAD_MIN_SAMPLES = 240   -- 24s of playback
local VAD_MAX_SAMPLES = 400   -- 40s sliding window

local state = {
    ext_sid = nil,
    ext_path = nil,
    ext_cues = {},            -- sorted array of { s = start_sec, e = end_sec }
    anchor_sid = nil,
    tried_anchors = {},       -- set of embedded sids already tried
    anchor_attached_pos = nil,
    obs_cues = {},            -- recent { s = start_sec, e = end_sec } from embedded track
    locks = {},               -- history of high-confidence { t = mid_time, d = delay }
    applied_delay = nil,
    drift_slope = 0.0,
    drift_ref_t = nil,
    drift_ref_d = nil,
    user_overrode = false,
    internal_delay_write = false,
    last_time_pos = nil,
    -- Audio-VAD fallback state
    vad_active = false,
    vad_samples = {},         -- array of { t = time_pos, db = rms_db }
    vad_last_cand = nil,      -- { d = offset, t = time_pos }
    vad_locked = false,
    vad_timer = nil,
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
    -- Clear guard shortly after so async property observer sees it
    mp.add_timeout(0.25, function()
        state.internal_delay_write = false
    end)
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

    -- Strip UTF-8 BOM if present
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
-- Core Interval Math & Full-Timeline Sequence Fingerprinting Matcher
-- ============================================================================

local function merge_intervals(list)
    if #list == 0 then return {}, 0.0 end
    local sorted = {}
    for i = 1, #list do
        sorted[i] = { s = list[i].s, e = list[i].e }
    end
    table.sort(sorted, function(a, b) return a.s < b.s end)
    local out = { sorted[1] }
    for i = 2, #sorted do
        local cur = sorted[i]
        local last = out[#out]
        if cur.s <= last.e + 0.02 then
            if cur.e > last.e then last.e = cur.e end
        else
            out[#out + 1] = cur
        end
    end
    local total = 0.0
    for i = 1, #out do
        total = total + (out[i].e - out[i].s)
    end
    return out, total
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
    -- Extract shifted external intervals intersecting [win_lo, win_hi]
    local k_lo = lower_bound_cues(ext_cues, win_lo - delta - 25.0)
    local shifted = {}
    local k_starts = {}
    for i = k_lo, #ext_cues do
        local k = ext_cues[i]
        local ks = k.s + delta
        if ks > win_hi then break end
        local ke = k.e + delta
        if ke >= win_lo then
            k_starts[#k_starts + 1] = ks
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

    local k_merged, k_total = merge_intervals(shifted)

    -- Exact two-pointer continuous interval intersection |obs_merged ∩ k_merged|
    local overlap = 0.0
    local i, j = 1, 1
    while i <= #obs_merged and j <= #k_merged do
        local a = obs_merged[i]
        local b = k_merged[j]
        local s = a.s > b.s and a.s or b.s
        local e = a.e < b.e and a.e or b.e
        if e > s then
            overlap = overlap + (e - s)
        end
        if a.e < b.e then
            i = i + 1
        else
            j = j + 1
        end
    end

    local f1 = (2.0 * overlap) / (obs_total + k_total + 1e-6)

    -- Cue-start + cue-end edge precision bonus (razor-sharp even inside continuous monologues!)
    local start_sum = 0.0
    local ks_idx = 1
    local ks_n = #k_starts
    for m = 1, #obs_cues do
        local es = obs_cues[m].s
        while ks_idx < ks_n and k_starts[ks_idx + 1] < es do
            ks_idx = ks_idx + 1
        end
        local best_err = 999.0
        if ks_idx <= ks_n then
            local d1 = math.abs(es - k_starts[ks_idx])
            if d1 < best_err then best_err = d1 end
        end
        if ks_idx + 1 <= ks_n then
            local d2 = math.abs(es - k_starts[ks_idx + 1])
            if d2 < best_err then best_err = d2 end
        end
        if best_err < 0.42 then
            start_sum = start_sum + (1.0 - best_err / 0.42)
        end
    end
    local start_match = start_sum / #obs_cues

    local score = 0.62 * f1 + 0.38 * start_match
    return score, f1
end

local function find_best_offset_at_scale(obs_cues, ext_cues, current_delay, scale)
    local n_obs = #obs_cues
    if n_obs < MIN_OBS_CUES or #ext_cues < 5 then
        return nil
    end

    local span = obs_cues[n_obs].e - obs_cues[1].s
    if span < MIN_OBS_SPAN then
        return nil
    end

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

    local num_bins = math.floor((EMB_MAX_SHIFT * 2.0) / HIST_BIN) + 1
    local bins = {}
    for b = 1, num_bins do bins[b] = 0.0 end

    local function vote(diff, weight)
        if diff < -EMB_MAX_SHIFT or diff > EMB_MAX_SHIFT then return end
        local idx = math.floor((diff + EMB_MAX_SHIFT) / HIST_BIN + 0.5) + 1
        if idx >= 1 and idx <= num_bins then
            bins[idx] = bins[idx] + weight
        end
    end

    -- Stage 1: Multi-Anchor Pairwise Vote Histogram
    for i = 1, n_obs do
        local e = obs_cues[i]
        local em = (e.s + e.e) * 0.5
        local k_lo = lower_bound_cues(work_ext, e.s - EMB_MAX_SHIFT - 5.0)
        for j = k_lo, #work_ext do
            local k = work_ext[j]
            if k.s > e.s + EMB_MAX_SHIFT + 5.0 then break end
            local km = (k.s + k.e) * 0.5
            vote(e.s - k.s, 2.0)
            vote(em - km, 1.5)
            vote(e.e - k.e, 1.0)
        end
    end

    -- 5-bin triangular smoothing (±200ms)
    local smooth = {}
    for b = 1, num_bins do
        local v = bins[b]
        if b > 1 then v = v + 0.75 * bins[b - 1] end
        if b < num_bins then v = v + 0.75 * bins[b + 1] end
        if b > 2 then v = v + 0.25 * bins[b - 2] end
        if b < num_bins - 1 then v = v + 0.25 * bins[b + 2] end
        smooth[b] = v
    end

    -- Extract top 12 distinct local peaks separated by >= 1.2s
    local peak_list = {}
    for b = 2, num_bins - 1 do
        local v = smooth[b]
        if v > 1.5 and v >= smooth[b - 1] and v >= smooth[b + 1] then
            local delta = (b - 1) * HIST_BIN - EMB_MAX_SHIFT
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
        if #candidates >= 12 then break end
    end
    add_candidate(0.0)
    if current_delay and math.abs(current_delay) <= EMB_MAX_SHIFT then
        add_candidate(current_delay)
    end

    -- Stage 2: Continuous Speech-Activity F1 + Cue-Start Precision Evaluation
    local obs_merged, obs_total = merge_intervals(obs_cues)
    if obs_total < 1.5 then return nil end
    local win_lo = obs_cues[1].s - 2.0
    local win_hi = obs_cues[n_obs].e + 2.0

    local evaluated = {}
    for c = 1, #candidates do
        local base_d = candidates[c]
        local best_d = base_d
        local best_sc = -1.0
        local best_f1 = 0.0
        for step = -10, 10 do
            local d = base_d + step * 0.05
            local sc, f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, d)
            if sc > best_sc then
                best_sc = sc
                best_f1 = f1
                best_d = d
            end
        end
        evaluated[#evaluated + 1] = { d = best_d, score = best_sc, f1 = best_f1 }
    end

    table.sort(evaluated, function(a, b) return a.score > b.score end)
    local top = evaluated[1]
    if not top then return nil end

    -- Fine 10ms polish around the winning offset
    local fine_d = top.d
    local fine_sc = top.score
    local fine_f1 = top.f1
    for step = -6, 6 do
        local d = top.d + step * 0.01
        local sc, f1 = evaluate_offset(obs_cues, obs_merged, obs_total, win_lo, win_hi, work_ext, d)
        if sc > fine_sc then
            fine_sc = sc
            fine_f1 = f1
            fine_d = d
        end
    end

    -- Find strongest distinct runner-up peak (>= 2.5s away — beyond single-cue monologue overlap)
    local second_sc = 0.0
    for i = 2, #evaluated do
        if math.abs(evaluated[i].d - fine_d) >= 2.5 then
            second_sc = evaluated[i].score
            break
        end
    end

    -- Stage 3: Strict Peak-Dominance Confidence Gate
    local ratio = fine_sc / math.max(second_sc, 0.05)
    local margin = fine_sc - second_sc

    local confident = false
    if is_scaled then
        if fine_f1 >= 0.55 and fine_sc >= 0.54 and ratio >= 1.25 and margin >= 0.10 then
            confident = true
        end
    elseif fine_f1 >= 0.42 then
        if n_obs == 4 and fine_f1 >= 0.62 and fine_sc >= 0.60 and ratio >= 1.48 and margin >= 0.15 then
            confident = true
        elseif n_obs >= 5 and fine_sc >= 0.52 and ratio >= 1.30 and margin >= 0.11 then
            confident = true
        elseif n_obs >= 7 and fine_sc >= 0.46 and ratio >= 1.18 and margin >= 0.07 then
            confident = true
        elseif n_obs >= 8 and fine_f1 >= 0.70 and fine_sc >= 0.62 and ratio >= 1.07 and margin >= 0.045 then
            confident = true
        elseif n_obs >= 11 and fine_sc >= 0.43 and ratio >= 1.12 and margin >= 0.055 then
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
    local res = find_best_offset_at_scale(obs_cues, ext_cues, current_delay, 1.0)
    if res then return res end
    -- Automatic PAL<->NTSC framerate mismatch fallback (25fps <-> 23.976fps)
    if #obs_cues >= 7 then
        local r1 = find_best_offset_at_scale(obs_cues, ext_cues, nil, 25.0 / 23.976)
        local r2 = find_best_offset_at_scale(obs_cues, ext_cues, nil, 23.976 / 25.0)
        if r1 and r2 then return (r1.score >= r2.score) and r1 or r2 end
        return r1 or r2
    end
    return nil
end

-- ============================================================================
-- Tier 2: Audio-VAD Pearson Cross-Correlation (No Embedded Subtitles Fallback)
-- ============================================================================

local function find_best_offset_from_vad(vad_samples, ext_cues)
    local n = #vad_samples
    if n < VAD_MIN_SAMPLES or #ext_cues < 10 then
        return nil
    end

    local t0 = vad_samples[1].t
    local t1 = vad_samples[n].t
    if (t1 - t0) < 22.0 then return nil end

    -- Sort dB values to estimate noise floor (p20) and speech energy (p85)
    local dbs = {}
    for i = 1, n do dbs[i] = vad_samples[i].db end
    table.sort(dbs)
    local p20 = dbs[math.max(1, math.floor(n * 0.20))]
    local p85 = dbs[math.max(1, math.floor(n * 0.85))]
    local dr = p85 - p20
    if dr < 6.0 then return nil end
    local thr = math.max(-48.0, p20 + 0.42 * dr)

    -- Build uniform 10Hz binary audio speech grid over [t0, t1]
    local grid_len = math.floor((t1 - t0) / VAD_STEP) + 1
    if grid_len < 200 or grid_len > 500 then return nil end
    local a_raw = {}
    for g = 1, grid_len do a_raw[g] = 0 end
    for i = 1, n do
        local g = math.floor((vad_samples[i].t - t0) / VAD_STEP + 0.5) + 1
        if g >= 1 and g <= grid_len and vad_samples[i].db >= thr then
            a_raw[g] = 1
        end
    end

    -- Morphological close (fill <= 0.3s gaps) + open (remove <= 0.2s blips)
    local a = {}
    for g = 1, grid_len do
        local cnt = 0
        for d = -1, 1 do
            local idx = g + d
            if idx >= 1 and idx <= grid_len and a_raw[idx] == 1 then cnt = cnt + 1 end
        end
        a[g] = (cnt >= 2) and 1 or 0
    end

    local sum_a = 0.0
    for g = 1, grid_len do sum_a = sum_a + a[g] end
    local frac_a = sum_a / grid_len
    if frac_a < 0.08 or frac_a > 0.88 then return nil end
    local mean_a = frac_a
    local var_a = 0.0
    for g = 1, grid_len do
        local da = a[g] - mean_a
        var_a = var_a + da * da
    end
    if var_a < 1.0 then return nil end

    -- Rasterize external cues onto 10Hz grid covering [t0 - VAD_MAX_SHIFT, t1 + VAD_MAX_SHIFT]
    local k_origin = t0 - VAD_MAX_SHIFT
    local pad_steps = math.floor((VAD_MAX_SHIFT * 2.0) / VAD_STEP)
    local k_len = grid_len + pad_steps + 4
    local k_grid = {}
    for idx = 1, k_len do k_grid[idx] = 0 end

    local start_i = lower_bound_cues(ext_cues, k_origin - 25.0)
    local k_end_time = t1 + VAD_MAX_SHIFT + 2.0
    for i = start_i, #ext_cues do
        local c = ext_cues[i]
        if c.s > k_end_time then break end
        local g1 = math.max(1, math.floor((c.s - k_origin) / VAD_STEP) + 1)
        local g2 = math.min(k_len, math.floor((c.e - k_origin) / VAD_STEP) + 1)
        for g = g1, g2 do k_grid[g] = 1 end
    end

    -- Prefix sums on k_grid for O(1) mean/variance per lag
    local k_pref = { [0] = 0 }
    for idx = 1, k_len do
        k_pref[idx] = k_pref[idx - 1] + k_grid[idx]
    end

    -- Scan lags at 0.20s steps first, then refine top peaks at 0.10s
    -- If external subtitle needs delay delta, audio at t matches external cue at (t - delta):
    -- k_time = t0 + (g - 1)*step - delta => k_idx = (t0 - delta - k_origin)/step + g = (VAD_MAX_SHIFT - delta)/step + g
    local max_lag = math.floor(VAD_MAX_SHIFT / VAD_STEP)
    local scores = {}
    local function corr_at_lag(lag_steps)
        -- delta = lag_steps * VAD_STEP
        local base = max_lag - lag_steps
        if base < 0 or base + grid_len > k_len then return -1.0 end
        local sum_k = k_pref[base + grid_len] - k_pref[base]
        if sum_k < 10 or sum_k > grid_len - 10 then return -1.0 end
        local dot = 0
        for g = 1, grid_len do
            if a[g] == 1 and k_grid[base + g] == 1 then
                dot = dot + 1
            end
        end
        local cov = dot - (sum_a * sum_k) / grid_len
        local var_k = sum_k - (sum_k * sum_k) / grid_len
        if var_k < 1.0 then return -1.0 end
        return cov / math.sqrt(var_a * var_k)
    end

    local best_r = -1.0
    local best_lag = 0
    for lag = -max_lag, max_lag, 2 do
        local r = corr_at_lag(lag)
        scores[lag] = r
        if r > best_r then
            best_r = r
            best_lag = lag
        end
    end

    -- Refine ±2 steps around best_lag at 1-step (0.10s) resolution
    for lag = best_lag - 2, best_lag + 2 do
        local r = corr_at_lag(lag)
        if r > best_r then
            best_r = r
            best_lag = lag
        end
    end

    -- Find runner-up at least 2.0s (20 steps) away
    local second_r = -1.0
    for lag = -max_lag, max_lag, 2 do
        if math.abs(lag - best_lag) >= 20 then
            local r = scores[lag] or -1.0
            if r > second_r then second_r = r end
        end
    end

    local best_delta = best_lag * VAD_STEP
    local margin = best_r - math.max(second_r, 0.0)
    return {
        offset = best_delta,
        r = best_r,
        second_r = second_r,
        margin = margin,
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
        mp.command("af remove @aldervad")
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
    if state.anchor_check_timer then
        state.anchor_check_timer:kill()
        state.anchor_check_timer = nil
    end
    stop_vad()
end

local function rank_embedded_text_subs(exclude_id)
    local tracks = mp.get_property_native("track-list", {})
    local list = {}
    for _, t in ipairs(tracks) do
        if t.type == "sub" and t.id ~= exclude_id and not t.external and not state.tried_anchors[t.id] then
            local codec = (t.codec or ""):lower()
            if codec == "subrip" or codec == "ass" or codec == "ssa" or codec == "webvtt" or codec == "mov_text" or codec == "srt" then
                local title = (t.title or ""):lower()
                local lang = (t.lang or ""):lower()
                local score = 0
                if t.forced or title:find("forced") or title:find("signs") or title:find("songs") then
                    score = score - 200
                end
                if title:find("sdh") or title:find("hearing") or title:find("commentary") then
                    score = score - 30
                end
                if title:find("full") then score = score + 30 end
                if lang == "eng" or lang == "en" then score = score + 50 end
                list[#list + 1] = { id = t.id, score = score, title = t.title or "", lang = lang }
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
    if state.vad_active or state.vad_locked or state.user_overrode then return end
    if #state.ext_cues < 10 then return end
    state.vad_active = true
    state.vad_samples = {}
    state.vad_last_cand = nil
    mp.command("af add @aldervad:lavfi=[astats=metadata=1:reset=1]")
    set_status("Auto-Sync: listening to audio speech…")
    log_info("Started Audio-VAD fallback sync (%d external cues)", #state.ext_cues)

    state.vad_timer = mp.add_periodic_timer(VAD_STEP, function()
        if not state.vad_active or state.user_overrode or state.vad_locked then
            stop_vad()
            return
        end
        if mp.get_property_bool("pause", false) then return end
        local pos = mp.get_property_number("time-pos")
        if not pos or pos < 0 then return end

        -- Detect seeks in VAD mode
        if #state.vad_samples > 0 then
            local prev_t = state.vad_samples[#state.vad_samples].t
            if pos < prev_t - 0.5 or pos > prev_t + 3.0 then
                state.vad_samples = {}
                state.vad_last_cand = nil
                return
            end
        end

        local meta = mp.get_property_native("af-metadata/aldervad")
        local rms_str = meta and (meta["lavfi.astats.Overall.RMS_level"] or meta["lavfi.astats.1.RMS_level"])
        local rms = tonumber(rms_str)
        -- Guard against "-inf" (-math.huge) or NaN from lavfi astats on digital silence!
        if not rms or rms ~= rms or rms == -math.huge or rms < -80.0 then
            rms = -80.0
        elseif rms > 0.0 then
            rms = 0.0
        end

        state.vad_samples[#state.vad_samples + 1] = { t = pos, db = rms }
        if #state.vad_samples > VAD_MAX_SAMPLES then
            table.remove(state.vad_samples, 1)
        end

        if #state.vad_samples >= VAD_MIN_SAMPLES and (#state.vad_samples % 20 == 0) then
            local res = find_best_offset_from_vad(state.vad_samples, state.ext_cues)
            if res then
                log_info("Audio-VAD eval n=%d best=%+.2fs r=%.3f second=%.3f margin=%.3f",
                    #state.vad_samples, res.offset, res.r, res.second_r, res.margin)
                local strong = (res.r >= 0.30 and res.margin >= 0.09)
                local confirmed = false
                if not strong and res.r >= 0.22 and res.margin >= 0.05 then
                    if state.vad_last_cand and math.abs(state.vad_last_cand.d - res.offset) <= 0.55 then
                        confirmed = true
                    else
                        state.vad_last_cand = { d = res.offset, t = pos }
                    end
                end
                if strong or confirmed then
                    state.vad_locked = true
                    stop_vad()
                    if math.abs(res.offset) >= MIN_APPLY_OFFSET then
                        state.applied_delay = res.offset
                        set_sub_delay_internal(res.offset)
                        local label = string.format("Auto-Sync: %+.2fs (audio)", res.offset)
                        set_status(label)
                        mp.osd_message("Alder " .. label, 3.5)
                        log_info("Audio-VAD locked offset=%+.2fs (r=%.3f margin=%.3f)", res.offset, res.r, res.margin)
                    else
                        state.applied_delay = 0.0
                        set_status("Auto-Sync: in sync (audio)")
                        log_info("Audio-VAD confirmed in sync (offset=%+.2fs r=%.3f)", res.offset, res.r)
                    end
                end
            end
        end
    end)
end

local function attach_next_anchor()
    if state.user_overrode or not state.ext_sid or #state.ext_cues < 5 then return end

    local ranked = rank_embedded_text_subs(state.ext_sid)
    if #ranked == 0 then
        -- No embedded text subtitles left to try -> fall back to Audio-VAD!
        if state.anchor_sid then
            mp.set_property("secondary-sid", "no")
            state.anchor_sid = nil
        end
        start_vad_fallback()
        return
    end

    local pick = ranked[1]
    state.anchor_sid = pick.id
    state.obs_cues = {}
    state.anchor_attached_pos = mp.get_property_number("time-pos", 0) or 0
    mp.set_property("secondary-sub-visibility", "no")
    mp.set_property_number("secondary-sid", pick.id)
    set_status("Auto-Sync: syncing to embedded track…")
    log_info("Attached embedded anchor sid=%d (%s) for ext_sid=%d (%d cues)", pick.id, pick.title, state.ext_sid, #state.ext_cues)

    if state.anchor_check_timer then state.anchor_check_timer:kill() end
    state.anchor_check_timer = mp.add_timeout(22.0, function()
        -- If this embedded track produced < 2 cues after 22s of playback (e.g., forced/empty track), try next track
        if state.anchor_sid == pick.id and #state.obs_cues < 2 and not state.user_overrode then
            local cur_pos = mp.get_property_number("time-pos", 0) or 0
            if cur_pos - (state.anchor_attached_pos or 0) >= 15.0 then
                log_info("Anchor sid=%d yielded %d cues after 22s; cycling anchor", pick.id, #state.obs_cues)
                state.tried_anchors[pick.id] = true
                state.anchor_sid = nil
                attach_next_anchor()
            end
        end
    end)
end

local function apply_lock_result(res)
    local offset = res.offset
    local t_mid = (state.obs_cues[1].s + state.obs_cues[#state.obs_cues].e) * 0.5

    if res.detected_slope and math.abs(res.detected_slope) >= 0.008 then
        state.drift_slope = res.detected_slope
        state.drift_ref_t = t_mid
        state.drift_ref_d = offset
        log_info("Instant PAL<->NTSC drift detected slope=%.5f at t=%.1fs", res.detected_slope, t_mid)
        if not state.drift_timer then
            state.drift_timer = mp.add_periodic_timer(3.0, function()
                if state.user_overrode or not state.drift_ref_t or math.abs(state.drift_slope) < 0.008 then return end
                if mp.get_property_bool("pause", false) then return end
                local p = mp.get_property_number("time-pos")
                if not p then return end
                local target = state.drift_ref_d + state.drift_slope * (p - state.drift_ref_t)
                if not state.applied_delay or math.abs(target - state.applied_delay) >= 0.15 then
                    state.applied_delay = target
                    set_sub_delay_internal(target)
                    set_status(string.format("Auto-Sync: %+.2fs (FPS drift locked)", target))
                end
            end)
        end
    end

    -- Record anchor for continuous linear FPS drift detection
    if #state.locks == 0 or math.abs(t_mid - state.locks[#state.locks].t) >= 45.0 then
        state.locks[#state.locks + 1] = { t = t_mid, d = offset }
        if #state.locks > 8 then table.remove(state.locks, 1) end
    else
        state.locks[#state.locks] = { t = t_mid, d = offset }
    end

    -- Check for steady linear FPS drift (e.g. PAL 25fps <-> NTSC 23.976fps)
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
                if not state.drift_timer then
                    state.drift_timer = mp.add_periodic_timer(3.0, function()
                        if state.user_overrode or not state.drift_ref_t or math.abs(state.drift_slope) < 0.008 then return end
                        if mp.get_property_bool("pause", false) then return end
                        local p = mp.get_property_number("time-pos")
                        if not p then return end
                        local target = state.drift_ref_d + state.drift_slope * (p - state.drift_ref_t)
                        if not state.applied_delay or math.abs(target - state.applied_delay) >= 0.15 then
                            state.applied_delay = target
                            set_sub_delay_internal(target)
                            set_status(string.format("Auto-Sync: %+.2fs (FPS drift locked)", target))
                        end
                    end)
                end
            end
        end
    end

    local cur = state.applied_delay
    if cur == nil then
        if math.abs(offset) < MIN_APPLY_OFFSET then
            state.applied_delay = 0.0
            set_status("Auto-Sync: in sync")
            log_info("Confirmed subtitle already in sync (offset=%+.3fs, F1=%.2f, ratio=%.2f, cues=%d)",
                offset, res.f1, res.ratio, res.n_cues)
        else
            state.applied_delay = offset
            set_sub_delay_internal(offset)
            local label = string.format("Auto-Sync: %+.2fs (locked)", offset)
            set_status(label)
            mp.osd_message("Alder " .. label, 3.5)
            log_info("Locked subtitle delay=%+.3fs (F1=%.2f, score=%.2f, ratio=%.2f, cues=%d)",
                offset, res.f1, res.score, res.ratio, res.n_cues)
        end
    elseif math.abs(offset - cur) >= UPDATE_HYSTERESIS then
        state.applied_delay = offset
        set_sub_delay_internal(offset)
        local label = string.format("Auto-Sync: %+.2fs (refined)", offset)
        set_status(label)
        mp.osd_message("Alder " .. label, 2.5)
        log_info("Refined subtitle delay=%+.3fs (prev=%+.3fs, F1=%.2f, cues=%d)",
            offset, cur, res.f1, res.n_cues)
    end
end

local function on_embedded_cue(es, ee)
    if state.user_overrode or not state.anchor_sid or #state.ext_cues < 5 then return end
    if not es or es < 0 then return end
    if not ee or ee <= es + 0.08 then ee = es + 1.8 end
    if (ee - es) > 25.0 then return end

    -- Deduplicate identical cue starts
    for i = #state.obs_cues, math.max(1, #state.obs_cues - 4), -1 do
        if math.abs(state.obs_cues[i].s - es) < 0.06 then
            if ee > state.obs_cues[i].e then state.obs_cues[i].e = ee end
            return
        end
    end

    -- If playback jumped far from the previous observed cue (seek), reset window cleanly
    if #state.obs_cues > 0 then
        local last_s = state.obs_cues[#state.obs_cues].s
        if es < last_s - 2.0 or es > last_s + 45.0 then
            state.obs_cues = {}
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

    -- Avoid duplicate reset when track-list / file-loaded fires for the exact same already-active external track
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
    state.tried_anchors = {}
    state.obs_cues = {}
    state.locks = {}
    state.applied_delay = nil
    state.drift_slope = 0.0
    state.drift_ref_t = nil
    state.drift_ref_d = nil
    state.user_overrode = false
    state.vad_locked = false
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
    if force_resync then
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
    -- User manually adjusted subtitle delay: pause auto-sync for this track so we never fight them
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
    reset_for_new_track(true)
end)
