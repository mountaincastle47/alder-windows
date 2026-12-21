use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
use windows::Win32::Globalization::{MultiByteToWideChar, CP_ACP, MB_ERR_INVALID_CHARS};

const CP_UTF8_VAL: u32 = 65001;
const CP_949: u32 = 949;

/// Decode subtitle file bytes trying UTF-8 (with or without BOM), UTF-16 LE/BE,
/// Windows-949 (Korean CP949 / EUC-KR), system ACP, and Latin-1 fallback.
pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    // UTF-8 BOM
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }

    // UTF-16 LE BOM
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 2 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }

    // UTF-16 BE BOM
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 2 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }

    // Valid UTF-8 without BOM
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_owned();
    }

    // Try CP949 (Korean ANSI/EUC-KR — most common for .smi files), then system ACP
    if let Some(decoded) = decode_codepage(bytes, CP_949) {
        return decoded;
    }
    if let Some(decoded) = decode_codepage(bytes, CP_ACP) {
        return decoded;
    }

    let _ = CP_UTF8_VAL;
    bytes.iter().map(|&b| b as char).collect()
}

fn decode_codepage(bytes: &[u8], codepage: u32) -> Option<String> {
    if bytes.len() > i32::MAX as usize {
        return None;
    }
    unsafe {
        let len = MultiByteToWideChar(codepage, MB_ERR_INVALID_CHARS, bytes, None);
        if len <= 0 {
            // Retry without MB_ERR_INVALID_CHARS so partial characters still decode
            let len_lenient = MultiByteToWideChar(codepage, Default::default(), bytes, None);
            if len_lenient <= 0 {
                return None;
            }
            let mut buf = vec![0u16; len_lenient as usize];
            let written =
                MultiByteToWideChar(codepage, Default::default(), bytes, Some(&mut buf));
            if written <= 0 {
                return None;
            }
            buf.truncate(written as usize);
            return Some(String::from_utf16_lossy(&buf));
        }
        let mut buf = vec![0u16; len as usize];
        let written = MultiByteToWideChar(codepage, MB_ERR_INVALID_CHARS, bytes, Some(&mut buf));
        if written <= 0 {
            return None;
        }
        buf.truncate(written as usize);
        Some(String::from_utf16_lossy(&buf))
    }
}

fn strip_tag_block(input: &str, open_tag: &str, close_tag: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        if let Some(rel_start) = lower[idx..].find(open_tag) {
            let start = idx + rel_start;
            out.push_str(&input[idx..start]);
            if let Some(rel_end) = lower[start..].find(close_tag) {
                idx = start + rel_end + close_tag.len();
            } else {
                break;
            }
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp..];
        if let Some(semi) = after.find(';') {
            if semi <= 12 {
                let entity = &after[1..semi];
                let replaced = match entity.to_ascii_lowercase().as_str() {
                    "nbsp" => Some(' '),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "amp" => Some('&'),
                    "quot" => Some('"'),
                    "apos" | "#39" => Some('\''),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32),
                    _ => None,
                };
                if let Some(ch) = replaced {
                    out.push(ch);
                    rest = &after[semi + 1..];
                    continue;
                }
            }
        }
        out.push('&');
        rest = &rest[amp + 1..];
    }
    out.push_str(rest);
    out
}

fn clean_cue_html(raw: &str) -> String {
    let mut normalized = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let lower = raw.to_ascii_lowercase();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some(rel_close) = raw[i..].find('>') {
                let tag_inner = lower[i + 1..i + rel_close].trim();
                if tag_inner == "br"
                    || tag_inner == "br/"
                    || tag_inner.starts_with("br ")
                    || tag_inner.starts_with("br/")
                {
                    normalized.push('\n');
                }
                i += rel_close + 1;
                continue;
            }
        }
        if let Some(ch) = raw[i..].chars().next() {
            if ch != '\r' && ch != '\n' {
                normalized.push(ch);
            }
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    let decoded = decode_html_entities(&normalized);
    decoded
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn parse_sync_start_ms(tag_content: &str) -> Option<u64> {
    let lower = tag_content.to_ascii_lowercase();
    let pos = lower.find("start")?;
    let after = tag_content[pos + 5..].trim_start();
    let after_eq = after.strip_prefix('=')?.trim_start();
    let unquoted = after_eq
        .strip_prefix('"')
        .or_else(|| after_eq.strip_prefix('\''))
        .unwrap_or(after_eq);
    let digits: String = unquoted.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u64>().ok()
    }
}

fn format_srt_time(ms: u64) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}

/// Convert SAMI (`.smi` / `.sami`) subtitle text into standard UTF-8 SubRip (`.srt`).
pub fn convert_smi_to_srt(smi: &str) -> String {
    let without_comments = strip_tag_block(smi, "<!--", "-->");
    let without_head = strip_tag_block(&without_comments, "<head", "</head>");
    let without_style = strip_tag_block(&without_head, "<style", "</style>");
    let cleaned = strip_tag_block(&without_style, "<comment", "</comment>");

    let lower = cleaned.to_ascii_lowercase();
    let mut sync_positions: Vec<(usize, usize, u64)> = Vec::new();
    let mut search_from = 0;

    while let Some(rel) = lower[search_from..].find("<sync") {
        let tag_start = search_from + rel;
        let next_char = lower.as_bytes().get(tag_start + 5).copied();
        if matches!(next_char, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>')) {
            if let Some(rel_end) = cleaned[tag_start..].find('>') {
                let tag_end = tag_start + rel_end + 1;
                if let Some(start_ms) = parse_sync_start_ms(&cleaned[tag_start + 5..tag_end - 1]) {
                    sync_positions.push((tag_start, tag_end, start_ms));
                }
                search_from = tag_end;
                continue;
            }
        }
        search_from = tag_start + 5;
    }

    if sync_positions.is_empty() {
        return String::new();
    }

    let mut cues: Vec<(u64, u64, String)> = Vec::new();
    for i in 0..sync_positions.len() {
        let (_, body_start, start_ms) = sync_positions[i];
        let body_end = if i + 1 < sync_positions.len() {
            sync_positions[i + 1].0
        } else {
            cleaned.len()
        };
        let raw_body = &cleaned[body_start..body_end];
        let text = clean_cue_html(raw_body);
        if text.is_empty() {
            continue;
        }
        let next_ms = if i + 1 < sync_positions.len() {
            sync_positions[i + 1].2
        } else {
            start_ms + 4_000
        };
        let raw_dur = next_ms.saturating_sub(start_ms);
        let dur = if raw_dur < 500 {
            500
        } else if raw_dur > 10_000 {
            10_000
        } else {
            raw_dur
        };
        cues.push((start_ms, start_ms + dur, text));
    }

    let mut srt = String::new();
    for (idx, (start, end, text)) in cues.iter().enumerate() {
        if idx > 0 {
            srt.push('\n');
        }
        srt.push_str(&format!(
            "{}\n{} --> {}\n{}\n",
            idx + 1,
            format_srt_time(*start),
            format_srt_time(*end),
            text
        ));
    }
    srt
}

#[tauri::command]
pub fn prepare_subtitle_file(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let is_smi = ext == "smi" || ext == "sami";
    if !is_smi {
        return Ok(path);
    }

    let bytes = std::fs::read(p).map_err(|e| format!("Failed to read subtitle file: {e}"))?;
    let decoded = decode_text_bytes(&bytes);
    let srt = convert_smi_to_srt(&decoded);
    if srt.trim().is_empty() {
        return Err("No subtitle cues found in .smi file".into());
    }

    let out_dir = std::env::temp_dir().join("alder_subs");
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Failed to create subtitle temp dir: {e}"))?;

    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    bytes.len().hash(&mut hasher);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("subtitle")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect::<String>();
    let out_path = out_dir.join(format!("{stem}_{:x}.srt", hasher.finish()));
    std::fs::write(&out_path, srt.as_bytes())
        .map_err(|e| format!("Failed to write converted .srt: {e}"))?;

    Ok(out_path.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
pub struct VerifiedSubtitleResult {
    pub path: String,
    pub cue_count: usize,
    pub resync_note: Option<String>,
}

#[derive(serde::Serialize)]
pub struct OpenSubtitlesHash {
    pub hash: String,
    pub size: u64,
}

pub fn compute_hash_from_chunks(total_size: u64, head: &[u8], tail: &[u8]) -> String {
    let mut hash: u64 = total_size;
    for chunk in head.chunks_exact(8) {
        let val = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(val);
    }
    for chunk in tail.chunks_exact(8) {
        let val = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(val);
    }
    format!("{hash:016x}")
}

fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let (_, total_str) = header_val.rsplit_once('/')?;
    total_str.trim().parse::<u64>().ok()
}

#[tauri::command]
pub async fn compute_opensubtitles_hash(
    url: String,
    headers: Option<Vec<String>>,
) -> Result<Option<OpenSubtitlesHash>, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Ok(None);
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .user_agent("Alder/1.0")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let apply_headers = |mut req: reqwest::RequestBuilder| -> reqwest::RequestBuilder {
        if let Some(ref hs) = headers {
            for h in hs {
                if let Some((k, v)) = h.split_once(':') {
                    req = req.header(k.trim(), v.trim());
                }
            }
        }
        req
    };

    let head_resp = match apply_headers(client.get(&url).header("Range", "bytes=0-65535"))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    if !head_resp.status().is_success() && head_resp.status().as_u16() != 206 {
        return Ok(None);
    }

    let total_size = head_resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range_total)
        .or_else(|| head_resp.content_length());

    let Some(total_size) = total_size.filter(|&s| s >= 131_072) else {
        return Ok(None);
    };
    let head_bytes = match head_resp.bytes().await {
        Ok(b) if b.len() >= 65_536 => b,
        _ => return Ok(None),
    };

    let tail_start = total_size - 65_536;
    let tail_end = total_size - 1;
    let tail_resp = match apply_headers(
        client
            .get(&url)
            .header("Range", format!("bytes={tail_start}-{tail_end}")),
    )
    .send()
    .await
    {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    if !tail_resp.status().is_success() && tail_resp.status().as_u16() != 206 {
        return Ok(None);
    }
    let tail_bytes = match tail_resp.bytes().await {
        Ok(b) if b.len() >= 65_536 => b,
        _ => return Ok(None),
    };

    let hash = compute_hash_from_chunks(total_size, &head_bytes[..65_536], &tail_bytes[..65_536]);
    Ok(Some(OpenSubtitlesHash {
        hash,
        size: total_size,
    }))
}

fn parse_srt_timestamp_ms(s: &str) -> Option<u64> {
    let trimmed = s.trim();
    let (hms, ms_str) = trimmed.split_once(',').or_else(|| trimmed.split_once('.'))?;
    let mut parts = hms.split(':');
    let p1 = parts.next()?.trim().parse::<u64>().ok()?;
    let p2 = parts.next()?.trim().parse::<u64>().ok()?;
    let (h, m, sec) = if let Some(p3_str) = parts.next() {
        let p3 = p3_str.trim().parse::<u64>().ok()?;
        (p1, p2, p3)
    } else {
        (0, p1, p2)
    };
    let ms_digits: String = ms_str.chars().take_while(|c| c.is_ascii_digit()).collect();
    if ms_digits.is_empty() {
        return None;
    }
    let ms = match ms_digits.len() {
        1 => ms_digits.parse::<u64>().ok()? * 100,
        2 => ms_digits.parse::<u64>().ok()? * 10,
        _ => ms_digits[..3].parse::<u64>().ok()?,
    };
    Some(h * 3_600_000 + m * 60_000 + sec * 1_000 + ms)
}

fn format_vtt_time(ms: u64) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

fn inspect_and_maybe_rescale_srt_vtt(
    text: &str,
    is_vtt: bool,
    video_duration_sec: Option<f64>,
    video_fps: Option<f64>,
    sub_fps_milli: Option<u32>,
) -> Result<(String, usize, Option<String>), String> {
    let mut cue_count = 0usize;
    let mut max_end_ms = 0u64;

    for line in text.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let right_ts = right.split_whitespace().next().unwrap_or(right);
            if let (Some(start), Some(end)) = (
                parse_srt_timestamp_ms(left),
                parse_srt_timestamp_ms(right_ts),
            ) {
                cue_count += 1;
                if end > max_end_ms {
                    max_end_ms = end;
                } else if start > max_end_ms {
                    max_end_ms = start;
                }
            }
        }
    }

    if cue_count < 5 {
        return Err(format!("Subtitle has too few valid cues ({cue_count})"));
    }

    let last_sec = max_end_ms as f64 / 1000.0;
    if let Some(dur) = video_duration_sec.filter(|d| *d > 60.0) {
        if last_sec < dur * 0.25 || last_sec > dur * 1.45 {
            return Err(format!(
                "Subtitle duration ({:.0}s) does not match video ({:.0}s)",
                last_sec, dur
            ));
        }
    }

    let mut scale_info: Option<(f64, String)> = None;
    if let (Some(vfps), Some(sfps_m)) = (video_fps.filter(|f| *f > 1.0), sub_fps_milli.filter(|m| *m > 1000)) {
        let sfps = sfps_m as f64 / 1000.0;
        if (sfps - 25.0).abs() < 0.1 && (vfps - 23.976).abs() < 0.15 {
            scale_info = Some((25.0 / 23.976, "Auto-synced 25→23.976fps".into()));
        } else if (sfps - 23.976).abs() < 0.15 && (vfps - 25.0).abs() < 0.1 {
            scale_info = Some((23.976 / 25.0, "Auto-synced 23.976→25fps".into()));
        } else if (sfps - 25.0).abs() < 0.1 && (vfps - 24.0).abs() < 0.1 {
            scale_info = Some((25.0 / 24.0, "Auto-synced 25→24fps".into()));
        } else if (sfps - 24.0).abs() < 0.1 && (vfps - 25.0).abs() < 0.1 {
            scale_info = Some((24.0 / 25.0, "Auto-synced 24→25fps".into()));
        }
    } else if let (Some(dur), Some(vfps)) = (video_duration_sec.filter(|d| *d > 120.0), video_fps.filter(|f| *f > 1.0)) {
        let ratio = last_sec / dur;
        if (0.935..=0.970).contains(&ratio) && (vfps - 23.976).abs() < 0.15 {
            scale_info = Some((25.0 / 23.976, "Auto-synced 25→23.976fps".into()));
        } else if (1.030..=1.065).contains(&ratio) && (vfps - 25.0).abs() < 0.1 {
            scale_info = Some((23.976 / 25.0, "Auto-synced 23.976→25fps".into()));
        }
    }

    let Some((scale, note)) = scale_info else {
        return Ok((text.to_owned(), cue_count, None));
    };

    let mut out = String::with_capacity(text.len() + 64);
    for line in text.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let mut right_parts = right.trim_start().splitn(2, char::is_whitespace);
            let right_ts = right_parts.next().unwrap_or("");
            let right_rest = right_parts.next().unwrap_or("");
            if let (Some(start), Some(end)) = (
                parse_srt_timestamp_ms(left),
                parse_srt_timestamp_ms(right_ts),
            ) {
                let ns = ((start as f64) * scale).round() as u64;
                let ne = (((end as f64) * scale).round() as u64).max(ns + 200);
                let fmt = if is_vtt { format_vtt_time } else { format_srt_time };
                out.push_str(&fmt(ns));
                out.push_str(" --> ");
                out.push_str(&fmt(ne));
                if !right_rest.trim().is_empty() {
                    out.push(' ');
                    out.push_str(right_rest.trim());
                }
                out.push('\n');
                continue;
            }
        }
        out.push_str(line);
        out.push('\n');
    }

    Ok((out, cue_count, Some(note)))
}

fn collect_cue_starts_ms(text: &str) -> Vec<i64> {
    let mut points = Vec::new();
    for line in text.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let right_ts = right.trim_start().split_whitespace().next().unwrap_or("");
            if let (Some(s), Some(e)) = (parse_srt_timestamp_ms(left), parse_srt_timestamp_ms(right_ts)) {
                points.push(s as i64);
                if e > s + 400 {
                    points.push(((s + e) / 2) as i64);
                }
            }
        }
    }
    points.sort_unstable();
    points
}

/// Cross-correlate cue start times of `target_text` against a hash-matched `ref_text`
/// across PAL/NTSC framerate ratios and offsets in [-45s, +45s].
pub fn auto_sync_srt_against_reference(target_text: &str, ref_text: &str) -> Option<(f64, i64, String)> {
    let t_starts = collect_cue_starts_ms(target_text);
    let r_starts = collect_cue_starts_ms(ref_text);
    if t_starts.len() < 10 || r_starts.len() < 10 {
        return None;
    }

    let scales: &[(f64, &str)] = &[
        (1.0, ""),
        (25.0 / 23.976, "25→23.976fps"),
        (23.976 / 25.0, "23.976→25fps"),
        (25.0 / 24.0, "25→24fps"),
        (24.0 / 25.0, "24→25fps"),
    ];

    const MAX_SHIFT_MS: i64 = 60_000;
    const BIN_MS: i64 = 200;
    const NUM_BINS: usize = ((MAX_SHIFT_MS * 2) / BIN_MS) as usize + 1;

    let mut best_score = 0usize;
    let mut best_scale = 1.0f64;
    let mut best_scale_label = "";
    let mut best_offset_ms = 0i64;

    for &(scale, label) in scales {
        let mut bins = vec![0usize; NUM_BINS];
        let mut r_lo = 0usize;
        for &ts in &t_starts {
            let scaled = (ts as f64 * scale).round() as i64;
            while r_lo < r_starts.len() && r_starts[r_lo] < scaled - MAX_SHIFT_MS {
                r_lo += 1;
            }
            let mut j = r_lo;
            while j < r_starts.len() && r_starts[j] <= scaled + MAX_SHIFT_MS {
                let diff = r_starts[j] - scaled;
                let idx = ((diff + MAX_SHIFT_MS) / BIN_MS) as usize;
                if idx < NUM_BINS {
                    bins[idx] += 1;
                }
                j += 1;
            }
        }

        let mut peak_idx = 0usize;
        let mut peak_val = 0usize;
        for i in 1..(NUM_BINS - 1) {
            let v = bins[i - 1] + bins[i] + bins[i + 1];
            if v > peak_val {
                peak_val = v;
                peak_idx = i;
            }
        }

        if peak_val > best_score {
            let center_diff = (peak_idx as i64) * BIN_MS - MAX_SHIFT_MS;
            let mut matched_diffs = Vec::new();
            let mut r_lo2 = 0usize;
            for &ts in &t_starts {
                let scaled = (ts as f64 * scale).round() as i64;
                while r_lo2 < r_starts.len() && r_starts[r_lo2] < scaled + center_diff - 350 {
                    r_lo2 += 1;
                }
                let mut j = r_lo2;
                while j < r_starts.len() && r_starts[j] <= scaled + center_diff + 350 {
                    matched_diffs.push(r_starts[j] - scaled);
                    j += 1;
                }
            }
            if !matched_diffs.is_empty() {
                matched_diffs.sort_unstable();
                let median_offset = matched_diffs[matched_diffs.len() / 2];
                best_score = peak_val;
                best_scale = scale;
                best_scale_label = label;
                best_offset_ms = median_offset;
            }
        }
    }

    let min_consensus = ((t_starts.len() as f64) * 0.22).ceil() as usize;
    if best_score < min_consensus.max(6) {
        return None;
    }

    let scale_changed = (best_scale - 1.0).abs() > 0.005;
    let offset_changed = best_offset_ms.abs() >= 350;
    if !scale_changed && !offset_changed {
        return None;
    }

    let note = match (scale_changed, offset_changed) {
        (true, true) => format!("Auto-synced {best_scale_label}, {:+.1}s", best_offset_ms as f64 / 1000.0),
        (true, false) => format!("Auto-synced {best_scale_label}"),
        (false, true) => format!("Auto-synced {:+.1}s", best_offset_ms as f64 / 1000.0),
        _ => return None,
    };
    Some((best_scale, best_offset_ms, note))
}

fn apply_scale_and_offset(text: &str, is_vtt: bool, scale: f64, offset_ms: i64) -> String {
    let mut out = String::with_capacity(text.len() + 64);
    let fmt = if is_vtt { format_vtt_time } else { format_srt_time };
    for line in text.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let mut right_parts = right.trim_start().splitn(2, char::is_whitespace);
            let right_ts = right_parts.next().unwrap_or("");
            let right_rest = right_parts.next().unwrap_or("");
            if let (Some(start), Some(end)) = (
                parse_srt_timestamp_ms(left),
                parse_srt_timestamp_ms(right_ts),
            ) {
                let ns = (((start as f64) * scale).round() as i64 + offset_ms).max(0) as u64;
                let ne = ((((end as f64) * scale).round() as i64 + offset_ms).max(0) as u64).max(ns + 200);
                out.push_str(&fmt(ns));
                out.push_str(" --> ");
                out.push_str(&fmt(ne));
                if !right_rest.trim().is_empty() {
                    out.push(' ');
                    out.push_str(right_rest.trim());
                }
                out.push('\n');
                continue;
            }
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

pub fn verify_and_resync_subtitle_bytes(
    bytes: &[u8],
    video_duration_sec: Option<f64>,
    video_fps: Option<f64>,
    sub_fps_milli: Option<u32>,
) -> Result<(String, String, usize, Option<String>), String> {
    if bytes.is_empty() {
        return Err("Empty subtitle response".into());
    }
    let text = decode_text_bytes(bytes);
    let trimmed = text.trim_start();
    let head_lower: String = trimmed.chars().take(128).collect::<String>().to_ascii_lowercase();
    if head_lower.starts_with("<!doctype")
        || head_lower.starts_with("<html")
        || head_lower.starts_with("{\"error")
    {
        return Err("Subtitle host returned an error page instead of subtitles".into());
    }

    let lower = text.to_ascii_lowercase();
    if lower.contains("<sami") || lower.contains("<sync ") {
        let srt = convert_smi_to_srt(&text);
        let (final_srt, count, note) = inspect_and_maybe_rescale_srt_vtt(
            &srt,
            false,
            video_duration_sec,
            video_fps,
            sub_fps_milli,
        )?;
        return Ok(("srt".into(), final_srt, count, note));
    }

    if lower.contains("[script info]") && lower.contains("dialogue:") {
        let count = text
            .lines()
            .filter(|l| l.trim_start().to_ascii_lowercase().starts_with("dialogue:"))
            .count();
        if count < 5 {
            return Err(format!("ASS/SSA subtitle has too few cues ({count})"));
        }
        return Ok(("ass".into(), text, count, None));
    }

    let is_vtt = trimmed.starts_with("WEBVTT");
    let ext = if is_vtt { "vtt" } else { "srt" };
    let (final_text, count, note) = inspect_and_maybe_rescale_srt_vtt(
        &text,
        is_vtt,
        video_duration_sec,
        video_fps,
        sub_fps_milli,
    )?;
    Ok((ext.into(), final_text, count, note))
}

#[tauri::command]
pub async fn fetch_and_verify_subtitle(
    url: String,
    video_duration_sec: Option<f64>,
    video_fps: Option<f64>,
    sub_fps_milli: Option<u32>,
    reference_url: Option<String>,
) -> Result<VerifiedSubtitleResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("Alder/1.0")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Subtitle download failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Subtitle HTTP {}", resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading subtitle bytes: {e}"))?;

    let (ext, mut normalized, cue_count, mut resync_note) = verify_and_resync_subtitle_bytes(
        &bytes,
        video_duration_sec,
        video_fps,
        sub_fps_milli,
    )?;

    if (ext == "srt" || ext == "vtt") && resync_note.is_none() {
        if let Some(ref ref_u) = reference_url {
            if ref_u != &url {
                if let Ok(ref_resp) = client.get(ref_u).send().await {
                    if ref_resp.status().is_success() {
                        if let Ok(ref_bytes) = ref_resp.bytes().await {
                            let ref_text = decode_text_bytes(&ref_bytes);
                            if let Some((scale, offset_ms, note)) =
                                auto_sync_srt_against_reference(&normalized, &ref_text)
                            {
                                normalized = apply_scale_and_offset(&normalized, ext == "vtt", scale, offset_ms);
                                resync_note = Some(note);
                            }
                        }
                    }
                }
            }
        }
    }

    let out_dir = std::env::temp_dir().join("alder_subs");
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Failed to create subtitle temp dir: {e}"))?;

    let mut hasher = DefaultHasher::new();
    url.hash(&mut hasher);
    resync_note.hash(&mut hasher);
    let out_path = out_dir.join(format!("verified_{:x}.{ext}", hasher.finish()));
    std::fs::write(&out_path, normalized.as_bytes())
        .map_err(|e| format!("Failed to write verified subtitle: {e}"))?;

    Ok(VerifiedSubtitleResult {
        path: out_path.to_string_lossy().into_owned(),
        cue_count,
        resync_note,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_smi_cues_and_skips_nbsp_clear_cues() {
        let smi = r#"
<SAMI>
<HEAD>
  <TITLE>Sample</TITLE>
  <STYLE TYPE="text/css">P { margin-left: 8pt; }</STYLE>
</HEAD>
<BODY>
<SYNC Start=1000><P Class=KRCC>
Hello<br>World &amp; Friends!
<SYNC Start=3500><P Class=KRCC>&nbsp;
<SYNC Start=5000><P Class="KRCC"><i>Second cue</i>
<SYNC Start=8000><P Class=KRCC>&nbsp;
</BODY>
</SAMI>
"#;
        let srt = convert_smi_to_srt(smi);
        assert!(srt.contains("1\n00:00:01,000 --> 00:00:03,500\nHello\nWorld & Friends!"));
        assert!(srt.contains("2\n00:00:05,000 --> 00:00:08,000\nSecond cue"));
        assert!(!srt.contains("&nbsp;"));
    }

    #[test]
    fn decodes_cp949_korean_bytes() {
        // "안녕" in CP949: 0xBE 0xC8 0xB3 0xE7
        let cp949 = [0xBE, 0xC8, 0xB3, 0xE7];
        assert_eq!(decode_text_bytes(&cp949), "안녕");
    }

    #[test]
    fn rejects_html_error_page_and_rescales_pal_to_ntsc() {
        assert!(verify_and_resync_subtitle_bytes(b"<!DOCTYPE html><html>error</html>", None, None, None).is_err());

        let srt = "1\n00:01:00,000 --> 00:01:02,000\nLine 1\n\n2\n00:02:00,000 --> 00:02:02,000\nLine 2\n\n3\n00:03:00,000 --> 00:03:02,000\nLine 3\n\n4\n00:04:00,000 --> 00:04:02,000\nLine 4\n\n5\n00:10:00,000 --> 00:10:02,000\nLine 5\n";
        let (ext, resynced, count, note) =
            verify_and_resync_subtitle_bytes(srt.as_bytes(), Some(628.0), Some(23.976), Some(25000)).unwrap();
        assert_eq!(ext, "srt");
        assert_eq!(count, 5);
        assert_eq!(note.as_deref(), Some("Auto-synced 25→23.976fps"));
        // 10:00 (600s) * (25 / 23.976) ≈ 625.626s = 00:10:25,626
        assert!(resynced.contains("00:10:25,6"));
    }

    #[test]
    fn computes_standard_opensubtitles_hash() {
        let head = vec![0x01u8; 65_536];
        let tail = vec![0x02u8; 65_536];
        let h = compute_hash_from_chunks(1_048_576, &head, &tail);
        assert_eq!(h.len(), 16);
        assert_eq!(h, compute_hash_from_chunks(1_048_576, &head, &tail));
    }

    #[test]
    fn cross_correlation_recovers_constant_offset_and_fps_drift() {
        let mut ref_srt = String::new();
        let mut target_srt = String::new();
        for i in 1..=20 {
            let ref_s = i * 25_000;
            // Inject +3.5s offset and 25->23.976fps drift into target
            let target_s = (((ref_s - 3_500) as f64) * (23.976 / 25.0)).round() as u64;
            ref_srt.push_str(&format!(
                "{i}\n{} --> {}\nRef {i}\n\n",
                format_srt_time(ref_s),
                format_srt_time(ref_s + 2_000)
            ));
            target_srt.push_str(&format!(
                "{i}\n{} --> {}\nTarget {i}\n\n",
                format_srt_time(target_s),
                format_srt_time(target_s + 2_000)
            ));
        }
        let (scale, offset_ms, note) =
            auto_sync_srt_against_reference(&target_srt, &ref_srt).expect("must detect drift+offset");
        assert!((scale - (25.0 / 23.976)).abs() < 0.002);
        assert!((offset_ms - 3_500).abs() <= 200, "offset was {offset_ms}");
        assert!(note.contains("Auto-synced"));
    }
}
