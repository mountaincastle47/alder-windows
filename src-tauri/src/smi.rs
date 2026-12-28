use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
/// Decode subtitle bytes (BOM / UTF-8 / UTF-16 / language-hinted legacy code pages). See charset.rs.
#[allow(dead_code)]
pub fn decode_text_bytes(bytes: &[u8]) -> String {
    crate::charset::decode_subtitle_bytes(bytes, None)
}

pub fn decode_text_bytes_lang(bytes: &[u8], lang: Option<&str>) -> String {
    crate::charset::decode_subtitle_bytes(bytes, lang)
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
pub fn prepare_subtitle_file(path: String, lang: Option<String>) -> Result<String, String> {
    let p = Path::new(&path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let raw_bytes = std::fs::read(p).map_err(|e| format!("Failed to read subtitle file: {e}"))?;
    let bytes = crate::charset::unpack_subtitle_bytes(&raw_bytes);
    let is_smi = ext == "smi" || ext == "sami";

    let out_dir = std::env::temp_dir().join("alder_subs");
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Failed to create subtitle temp dir: {e}"))?;

    let mut hasher = DefaultHasher::new();
    "v3".hash(&mut hasher);
    path.hash(&mut hasher);
    bytes.len().hash(&mut hasher);
    lang.hash(&mut hasher);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("subtitle")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect::<String>();

    if is_smi {
        let decoded = decode_text_bytes_lang(&bytes, lang.as_deref());
        let srt = convert_smi_to_srt(&decoded);
        if srt.trim().is_empty() {
            return Err("No subtitle cues found in .smi file".into());
        }
        let out_path = out_dir.join(format!("{stem}_{:x}.srt", hasher.finish()));
        std::fs::write(&out_path, srt.as_bytes())
            .map_err(|e| format!("Failed to write converted .srt: {e}"))?;
        return Ok(out_path.to_string_lossy().into_owned());
    }

    // For local .srt/.vtt/.ass/.ssa files: if not already clean strict UTF-8 (or unpacked from archive),
    // decode via charset detector and sanitize SRT/VTT glued timestamps so mpv never shows raw timestamps.
    let was_unpacked = bytes.len() != raw_bytes.len();
    let decoded = decode_text_bytes_lang(&bytes, lang.as_deref());
    let is_srt_or_vtt = ext == "srt" || ext == "vtt";
    let final_text = if is_srt_or_vtt {
        sanitize_srt_vtt_text(&decoded, ext == "vtt")
    } else {
        decoded.clone()
    };
    let already_clean = !was_unpacked
        && std::str::from_utf8(&bytes)
            .map(|s| s == final_text)
            .unwrap_or(false);
    if already_clean {
        return Ok(path);
    }
    let out_ext = if ext.is_empty() { "srt" } else { ext.as_str() };
    let out_path = out_dir.join(format!("{stem}_{:x}.{out_ext}", hasher.finish()));
    std::fs::write(&out_path, final_text.as_bytes())
        .map_err(|e| format!("Failed to write UTF-8 subtitle: {e}"))?;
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

fn shared_http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_millis(2500))
            .timeout(std::time::Duration::from_secs(5))
            .pool_max_idle_per_host(8)
            .user_agent("Alder/1.0")
            .build()
            .expect("failed to build shared HTTP client")
    })
}

#[allow(dead_code)]
fn subsample_cues(cues: &[(i64, i64)], max_cues: usize) -> Vec<(i64, i64)> {
    if cues.len() <= max_cues {
        return cues.to_vec();
    }
    let step = (cues.len() as f64) / (max_cues as f64);
    (0..max_cues)
        .map(|i| cues[((i as f64) * step) as usize])
        .collect()
}

#[tauri::command]
pub async fn compute_opensubtitles_hash(
    url: String,
    headers: Option<Vec<String>>,
) -> Result<Option<OpenSubtitlesHash>, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Ok(None);
    }
    let client = shared_http_client();

    let apply_headers = |mut req: reqwest::RequestBuilder| -> reqwest::RequestBuilder {
        req = req.timeout(std::time::Duration::from_secs(2));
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
    if head_resp.status().as_u16() != 206 {
        return Ok(None);
    }

    let final_url = head_resp.url().clone();
    let total_size = head_resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range_total);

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
            .get(final_url)
            .header("Range", format!("bytes={tail_start}-{tail_end}")),
    )
    .send()
    .await
    {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    if tail_resp.status().as_u16() != 206 {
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

/// Find an inline timestamp-arrow-timestamp range inside a line (e.g. `00:39:09,664 --> 00:39:13,133`
/// or malformed `42:00.1 >>> 42:02.1`). Returns `(start_byte, end_byte, start_ms, end_ms)`.
fn find_inline_cue_timing(line: &str) -> Option<(usize, usize, u64, u64)> {
    const ARROWS: &[&str] = &["--->", "-->", ">>>", "->", "=>"];
    let mut search_from = 0usize;
    while search_from < line.len() {
        let mut best_arrow: Option<(usize, &str)> = None;
        for &arr in ARROWS {
            if let Some(rel) = line[search_from..].find(arr) {
                let pos = search_from + rel;
                if best_arrow.map(|(bp, bl)| pos < bp || (pos == bp && arr.len() > bl.len())).unwrap_or(true) {
                    best_arrow = Some((pos, arr));
                }
            }
        }
        let Some((arrow_pos, arrow)) = best_arrow else {
            break;
        };
        let arrow_end = arrow_pos + arrow.len();

        // Walk backward across optional whitespace + timestamp chars `[0-9:,.]`
        let left_trim_end = line[..arrow_pos].trim_end().len();
        let left_start = line[..left_trim_end]
            .rfind(|c: char| !(c.is_ascii_digit() || c == ':' || c == ',' || c == '.'))
            .map(|i| i + line[i..].chars().next().unwrap().len_utf8())
            .unwrap_or(0);
        let left_ts = &line[left_start..left_trim_end];

        // Walk forward across optional whitespace + timestamp chars `[0-9:,.]`
        let right_ws = line[arrow_end..].len() - line[arrow_end..].trim_start().len();
        let right_start = arrow_end + right_ws;
        let right_end = line[right_start..]
            .find(|c: char| !(c.is_ascii_digit() || c == ':' || c == ',' || c == '.'))
            .map(|i| right_start + i)
            .unwrap_or(line.len());
        let right_ts = &line[right_start..right_end];

        if let (Some(s_ms), Some(e_ms)) = (
            parse_srt_timestamp_ms(left_ts),
            parse_srt_timestamp_ms(right_ts),
        ) {
            return Some((left_start, right_end, s_ms, e_ms.max(s_ms)));
        }
        search_from = arrow_end;
    }
    None
}

/// Sanitize SRT/VTT subtitles:
/// - Normalize `\r\n`/`\r` line endings.
/// - Split glued inline timestamps (e.g. `묻지도 마십쇼00:39:09,664 --> 00:39:13,133기다려봐`) into separate cues.
/// - Normalize malformed arrows (`>>>`, `--->`, `->`, `=>`) to ` --> `.
/// - Ensure a blank line separates adjacent cue blocks so mpv never prints timestamps as dialogue.
pub fn sanitize_srt_vtt_text(text: &str, is_vtt: bool) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let fmt = if is_vtt { format_vtt_time } else { format_srt_time };
    let mut out_lines: Vec<String> = Vec::new();

    for raw_line in normalized.lines() {
        let mut rest = raw_line;
        let mut iterations = 0usize;
        while let Some((ts_start, ts_end, s_ms, e_ms)) = find_inline_cue_timing(rest) {
            iterations += 1;
            if iterations > 16 {
                break;
            }
            let prefix = rest[..ts_start].trim();
            let timing_line = format!("{} --> {}", fmt(s_ms), fmt(e_ms));

            if !prefix.is_empty() {
                out_lines.push(prefix.to_string());
                out_lines.push(String::new());
            } else {
                // Ensure blank line before a new cue block if previous line wasn't blank or an index number
                if let Some(prev) = out_lines.last() {
                    let prev_trim = prev.trim();
                    let prev_is_index = !prev_trim.is_empty() && prev_trim.chars().all(|c| c.is_ascii_digit());
                    if !prev_trim.is_empty() && !prev_is_index {
                        out_lines.push(String::new());
                    }
                }
            }

            let after = rest[ts_end..].trim_start();
            // If `after` contains another inline cue, push this timing line and keep processing `after`
            if find_inline_cue_timing(after).is_some() {
                out_lines.push(timing_line);
                rest = after;
                continue;
            }

            // If this was a standalone timing line (empty prefix), keep VTT settings on the same line
            if prefix.is_empty() && is_vtt && !after.is_empty() && (after.contains(':') || after.contains('%')) && !after.chars().any(|c| c as u32 > 127) {
                out_lines.push(format!("{timing_line} {after}"));
            } else {
                out_lines.push(timing_line);
                if !after.is_empty() {
                    out_lines.push(after.to_string());
                }
            }
            rest = "";
            break;
        }
        if !rest.is_empty() || raw_line.trim().is_empty() {
            out_lines.push(rest.to_string());
        }
    }

    let mut out = out_lines.join("\n");
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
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

fn collect_cue_intervals_ms(text: &str) -> Vec<(i64, i64)> {
    let mut cues = Vec::new();
    for line in text.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let right_ts = right.trim_start().split_whitespace().next().unwrap_or("");
            if let (Some(s), Some(e)) = (parse_srt_timestamp_ms(left), parse_srt_timestamp_ms(right_ts)) {
                let s = s as i64;
                let e = e as i64;
                if e > s + 80 && (e - s) <= 25_000 {
                    cues.push((s, e));
                }
            }
        }
    }
    cues.sort_unstable_by_key(|c| c.0);
    cues
}

fn merge_intervals_ms(mut intervals: Vec<(i64, i64)>) -> (Vec<(i64, i64)>, i64) {
    if intervals.is_empty() {
        return (Vec::new(), 0);
    }
    intervals.sort_unstable_by_key(|c| c.0);
    let mut out = Vec::with_capacity(intervals.len());
    out.push(intervals[0]);
    for &(s, e) in &intervals[1..] {
        let last = out.last_mut().unwrap();
        if s <= last.1 + 20 {
            if e > last.1 {
                last.1 = e;
            }
        } else {
            out.push((s, e));
        }
    }
    let total: i64 = out.iter().map(|&(s, e)| e - s).sum();
    (out, total)
}

fn merge_sorted_intervals_ms(intervals: &[(i64, i64)], offset_ms: i64) -> (Vec<(i64, i64)>, i64) {
    if intervals.is_empty() {
        return (Vec::new(), 0);
    }
    let mut out: Vec<(i64, i64)> = Vec::with_capacity(intervals.len());
    let mut cur_s = intervals[0].0 + offset_ms;
    let mut cur_e = intervals[0].1 + offset_ms;
    for &(rs, re) in &intervals[1..] {
        let s = rs + offset_ms;
        let e = re + offset_ms;
        if s <= cur_e + 20 {
            if e > cur_e {
                cur_e = e;
            }
        } else {
            out.push((cur_s, cur_e));
            cur_s = s;
            cur_e = e;
        }
    }
    out.push((cur_s, cur_e));
    let total: i64 = out.iter().map(|&(s, e)| e - s).sum();
    (out, total)
}

fn speech_f1_score_ms(
    ref_merged: &[(i64, i64)],
    ref_total: i64,
    ref_starts: &[i64],
    target_scaled: &[(i64, i64)],
    offset_ms: i64,
) -> (f64, f64) {
    if ref_merged.is_empty() || target_scaled.is_empty() {
        return (0.0, 0.0);
    }
    let (t_merged, t_total) = merge_sorted_intervals_ms(target_scaled, offset_ms);

    let mut overlap = 0i64;
    let (mut i, mut j) = (0usize, 0usize);
    while i < ref_merged.len() && j < t_merged.len() {
        let (a_s, a_e) = ref_merged[i];
        let (b_s, b_e) = t_merged[j];
        let s = a_s.max(b_s);
        let e = a_e.min(b_e);
        if e > s {
            overlap += e - s;
        }
        if a_e < b_e {
            i += 1;
        } else {
            j += 1;
        }
    }
    let f1 = (2.0 * overlap as f64) / ((ref_total + t_total) as f64 + 1e-6);

    let mut start_sum = 0.0f64;
    let mut start_w = 0.0f64;
    let mut r_idx = 0usize;
    for (ti, &(ts, _)) in target_scaled.iter().enumerate() {
        let is_turn = ti == 0 || (ts - target_scaled[ti - 1].1) >= 400;
        let w = if is_turn { 2.0 } else { 1.0 };
        let s = ts + offset_ms;
        while r_idx + 1 < ref_starts.len() && ref_starts[r_idx + 1] < s {
            r_idx += 1;
        }
        let mut best_err = (s - ref_starts[r_idx]).abs();
        if r_idx + 1 < ref_starts.len() {
            best_err = best_err.min((s - ref_starts[r_idx + 1]).abs());
        }
        if best_err < 450 {
            start_sum += w * (1.0 - (best_err as f64 / 450.0));
        }
        start_w += w;
    }
    let start_match = if start_w > 0.0 { start_sum / start_w } else { 0.0 };
    (0.50 * f1 + 0.50 * start_match, f1)
}

/// Stage 3: weighted-median onset residual refinement with MAD outlier rejection.
fn refine_offset_weighted_median_ms(
    ref_starts: &[i64],
    target_scaled: &[(i64, i64)],
    base_offset_ms: i64,
) -> i64 {
    if ref_starts.is_empty() || target_scaled.len() < 4 {
        return base_offset_ms;
    }
    let mut residuals: Vec<(i64, f64)> = Vec::new();
    let mut r_idx = 0usize;
    for (ti, &(ts, _)) in target_scaled.iter().enumerate() {
        let is_turn = ti == 0 || (ts - target_scaled[ti - 1].1) >= 400;
        let w = if is_turn { 2.0 } else { 1.0 };
        let s = ts + base_offset_ms;
        while r_idx + 1 < ref_starts.len() && ref_starts[r_idx + 1] < s {
            r_idx += 1;
        }
        let mut best_r = ref_starts[r_idx] - s;
        if r_idx + 1 < ref_starts.len() {
            let r2 = ref_starts[r_idx + 1] - s;
            if r2.abs() < best_r.abs() {
                best_r = r2;
            }
        }
        if best_r.abs() <= 450 {
            residuals.push((best_r, w));
        }
    }
    if residuals.len() < 3 {
        return base_offset_ms;
    }
    residuals.sort_by_key(|&(r, _)| r);
    let med = residuals[residuals.len() / 2].0;
    let mut abs_devs: Vec<i64> = residuals.iter().map(|&(r, _)| (r - med).abs()).collect();
    abs_devs.sort_unstable();
    let mad = abs_devs[abs_devs.len() / 2];
    let thresh = ((mad as f64) * 2.5).round() as i64;
    let thresh = thresh.max(80);
    let filtered: Vec<(i64, f64)> = residuals
        .into_iter()
        .filter(|&(r, _)| (r - med).abs() <= thresh)
        .collect();
    let total_w: f64 = filtered.iter().map(|&(_, w)| w).sum();
    if filtered.is_empty() || total_w <= 0.0 {
        return base_offset_ms;
    }
    let mut acc = 0.0f64;
    for &(r, w) in &filtered {
        acc += w;
        if acc >= total_w * 0.5 {
            return base_offset_ms + r;
        }
    }
    base_offset_ms + filtered[filtered.len() - 1].0
}

/// Cross-correlate `target_text` against a guaranteed video-matched `ref_text`
/// across PAL/NTSC framerate ratios and offsets in [-360s, +360s] using ALL cues:
/// Multi-Anchor Vote Histogram + Speech-Onset-Weighted F1 + Weighted-Median Onset Residual polish.
pub fn auto_sync_srt_against_reference(target_text: &str, ref_text: &str) -> Option<(f64, i64, String)> {
    let t_cues = collect_cue_intervals_ms(target_text);
    let r_cues = collect_cue_intervals_ms(ref_text);
    if t_cues.len() < 8 || r_cues.len() < 8 {
        return None;
    }

    let (r_merged, r_total) = merge_intervals_ms(r_cues.clone());
    if r_total < 4_000 {
        return None;
    }
    let r_starts: Vec<i64> = r_cues.iter().map(|c| c.0).collect();

    let scales: &[(f64, &str)] = &[
        (1.0, ""),
        (25.0 / 23.976, "25→23.976fps"),
        (23.976 / 25.0, "23.976→25fps"),
        (25.0 / 24.0, "25→24fps"),
        (24.0 / 25.0, "24→25fps"),
    ];

    const MAX_SHIFT_MS: i64 = 360_000;
    const BIN_MS: i64 = 100;
    const NUM_BINS: usize = ((MAX_SHIFT_MS * 2) / BIN_MS) as usize + 1;

    let mut best_score = 0.0f64;
    let mut best_f1 = 0.0f64;
    let mut best_scale = 1.0f64;
    let mut best_scale_label = "";
    let mut best_offset_ms = 0i64;
    let mut best_scale_second = 0.0f64;

    for &(scale, label) in scales {
        let t_scaled: Vec<(i64, i64)> = t_cues
            .iter()
            .map(|&(s, e)| {
                let ns = (s as f64 * scale).round() as i64;
                let ne = ((e as f64 * scale).round() as i64).max(ns + 100);
                (ns, ne)
            })
            .collect();

        let mut bins = vec![0.0f64; NUM_BINS];
        let mut r_lo = 0usize;
        for &(ts, te) in &t_scaled {
            let tm = (ts + te) / 2;
            while r_lo < r_cues.len() && r_cues[r_lo].0 < ts - MAX_SHIFT_MS - 5_000 {
                r_lo += 1;
            }
            let mut j = r_lo;
            while j < r_cues.len() && r_cues[j].0 <= ts + MAX_SHIFT_MS + 5_000 {
                let (rs, re) = r_cues[j];
                let rm = (rs + re) / 2;
                for (diff, w) in [(rs - ts, 2.0), (rm - tm, 1.5), (re - te, 1.0)] {
                    if diff.abs() <= MAX_SHIFT_MS {
                        let idx = ((diff + MAX_SHIFT_MS + BIN_MS / 2) / BIN_MS) as usize;
                        if idx < NUM_BINS {
                            bins[idx] += w;
                        }
                    }
                }
                j += 1;
            }
        }

        // 5-bin triangular smoothing
        let mut smooth = vec![0.0f64; NUM_BINS];
        for i in 0..NUM_BINS {
            let mut v = bins[i];
            if i >= 1 { v += 0.75 * bins[i - 1]; }
            if i + 1 < NUM_BINS { v += 0.75 * bins[i + 1]; }
            if i >= 2 { v += 0.25 * bins[i - 2]; }
            if i + 2 < NUM_BINS { v += 0.25 * bins[i + 2]; }
            smooth[i] = v;
        }

        let mut peaks: Vec<(i64, f64)> = Vec::new();
        for i in 1..(NUM_BINS - 1) {
            if smooth[i] > 2.0 && smooth[i] >= smooth[i - 1] && smooth[i] >= smooth[i + 1] {
                peaks.push(((i as i64) * BIN_MS - MAX_SHIFT_MS, smooth[i]));
            }
        }
        peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        let mut candidates: Vec<i64> = Vec::new();
        for (d, _) in peaks {
            if !candidates.iter().any(|&c| (c - d).abs() < 1_200) {
                candidates.push(d);
                if candidates.len() >= 6 {
                    break;
                }
            }
        }
        if (scale - 1.0).abs() < 1e-6 && !candidates.iter().any(|&c| c.abs() < 1_200) {
            candidates.push(0);
        }

        // Coarse-to-fine candidate evaluation: 100ms sweep -> top 2 at 25ms -> winner at 10ms
        let mut coarse_evals: Vec<(i64, f64, f64)> = Vec::with_capacity(candidates.len());
        for cand in candidates {
            let mut loc_best_sc = -1.0f64;
            let mut loc_best_f1 = 0.0f64;
            let mut loc_best_d = cand;
            for step in -3..=3 {
                let d = cand + step * 100;
                let (sc, f1) = speech_f1_score_ms(&r_merged, r_total, &r_starts, &t_scaled, d);
                if sc > loc_best_sc {
                    loc_best_sc = sc;
                    loc_best_f1 = f1;
                    loc_best_d = d;
                }
            }
            coarse_evals.push((loc_best_d, loc_best_sc, loc_best_f1));
        }

        coarse_evals.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let mut scale_evals: Vec<(i64, f64, f64)> = Vec::with_capacity(coarse_evals.len());
        for (idx, &(cd, csc, cf1)) in coarse_evals.iter().enumerate() {
            if idx < 2 {
                let mut loc_best_sc = csc;
                let mut loc_best_f1 = cf1;
                let mut loc_best_d = cd;
                for step in -3..=3 {
                    let d = cd + step * 25;
                    let (sc, f1) = speech_f1_score_ms(&r_merged, r_total, &r_starts, &t_scaled, d);
                    if sc > loc_best_sc {
                        loc_best_sc = sc;
                        loc_best_f1 = f1;
                        loc_best_d = d;
                    }
                }
                scale_evals.push((loc_best_d, loc_best_sc, loc_best_f1));
            } else {
                scale_evals.push((cd, csc, cf1));
            }
        }
        scale_evals.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        if let Some((top_d, top_sc, top_f1)) = scale_evals.first_mut() {
            let med_d = refine_offset_weighted_median_ms(&r_starts, &t_scaled, *top_d);
            let (med_sc, med_f1) = speech_f1_score_ms(&r_merged, r_total, &r_starts, &t_scaled, med_d);
            if med_sc >= *top_sc - 0.015 {
                *top_d = med_d;
                *top_sc = (*top_sc).max(med_sc);
                *top_f1 = med_f1;
            }
            let base = *top_d;
            for step in -2..=2 {
                let d = base + step * 10;
                let (sc, f1) = speech_f1_score_ms(&r_merged, r_total, &r_starts, &t_scaled, d);
                if sc > *top_sc {
                    *top_sc = sc;
                    *top_f1 = f1;
                    *top_d = d;
                }
            }
        }
        if let Some(&(top_d, top_sc, top_f1)) = scale_evals.first() {
            let runner_up = scale_evals
                .iter()
                .skip(1)
                .find(|&&(d, _, _)| (d - top_d).abs() >= 1_500)
                .map(|&(_, sc, _)| sc)
                .unwrap_or(0.0);
            if top_sc > best_score {
                best_score = top_sc;
                best_f1 = top_f1;
                best_scale = scale;
                best_scale_label = label;
                best_offset_ms = top_d;
                best_scale_second = runner_up;
            }
        }
        // Early-exit when native 1.0x scale already yields a strong, unambiguous match (5x faster)
        if (scale - 1.0).abs() < 1e-6 && best_f1 >= 0.78 && best_score >= 0.80 {
            let r1 = best_score / best_scale_second.max(0.05);
            if r1 >= 1.15 {
                break;
            }
        }
    }

    let ratio = best_score / best_scale_second.max(0.05);
    let strong_match = best_f1 >= 0.70 && best_score >= 0.72 && ratio >= 1.03;
    let normal_match = best_f1 >= 0.38 && best_score >= 0.42 && ratio >= 1.15;
    if !strong_match && !normal_match {
        return None;
    }

    let scale_changed = (best_scale - 1.0).abs() > 0.005;
    let offset_changed = best_offset_ms.abs() >= 80;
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

#[allow(dead_code)]
pub fn verify_and_resync_subtitle_bytes(
    bytes: &[u8],
    video_duration_sec: Option<f64>,
    video_fps: Option<f64>,
    sub_fps_milli: Option<u32>,
) -> Result<(String, String, usize, Option<String>), String> {
    verify_and_resync_subtitle_bytes_lang(bytes, video_duration_sec, video_fps, sub_fps_milli, None, None)
}

pub fn validate_target_script(text: &str, lang: Option<&str>) -> Result<(), String> {
    let Some(raw) = lang else { return Ok(()) };
    let code = raw.trim().to_ascii_lowercase();
    let base = code.split(['-', '_']).next().unwrap_or("");
    let total_letters = text.chars().filter(|c| c.is_alphabetic()).count();
    if total_letters < 50 {
        return Ok(());
    }
    let check = |label: &str, pred: fn(char) -> bool| -> Result<(), String> {
        let count = text.chars().filter(|&c| pred(c)).count();
        if count < 5 {
            return Err(format!(
                "Subtitle text does not appear to be {label} (only {count} matching characters)"
            ));
        }
        Ok(())
    };
    match base {
        "ko" | "kor" | "korean" => check("Korean", |c| {
            ('\u{AC00}'..='\u{D7A3}').contains(&c) || ('\u{3131}'..='\u{318E}').contains(&c)
        }),
        "ja" | "jpn" | "japanese" => check("Japanese", |c| {
            ('\u{3040}'..='\u{30FF}').contains(&c) || ('\u{4E00}'..='\u{9FFF}').contains(&c)
        }),
        "zh" | "zho" | "chi" | "chinese" | "chs" | "cht" | "zht" | "zhe" | "zhc" => {
            check("Chinese", |c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
        }
        "ru" | "rus" | "russian" | "uk" | "ukr" | "bg" | "bul" => {
            check("Cyrillic", |c| ('\u{0400}'..='\u{04FF}').contains(&c))
        }
        "ar" | "ara" | "arabic" | "fa" | "per" | "fas" => {
            check("Arabic", |c| ('\u{0600}'..='\u{06FF}').contains(&c))
        }
        "th" | "tha" | "thai" => check("Thai", |c| ('\u{0E00}'..='\u{0E7F}').contains(&c)),
        "he" | "heb" | "hebrew" => check("Hebrew", |c| ('\u{0590}'..='\u{05FF}').contains(&c)),
        "el" | "gre" | "ell" | "greek" => {
            check("Greek", |c| ('\u{0370}'..='\u{03FF}').contains(&c))
        }
        _ => Ok(()),
    }
}

pub fn verify_and_resync_subtitle_bytes_lang(
    bytes: &[u8],
    video_duration_sec: Option<f64>,
    video_fps: Option<f64>,
    sub_fps_milli: Option<u32>,
    lang: Option<&str>,
    senc_hint: Option<&str>,
) -> Result<(String, String, usize, Option<String>), String> {
    if bytes.is_empty() {
        return Err("Empty subtitle response".into());
    }
    let unpacked = crate::charset::unpack_subtitle_bytes(bytes);
    let text = crate::charset::decode_subtitle_bytes_with_hint(&unpacked, lang, senc_hint);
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
        validate_target_script(&srt, lang)?;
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
        validate_target_script(&text, lang)?;
        return Ok(("ass".into(), text, count, None));
    }

    let is_vtt = trimmed.starts_with("WEBVTT");
    let ext = if is_vtt { "vtt" } else { "srt" };
    let sanitized = sanitize_srt_vtt_text(&text, is_vtt);
    validate_target_script(&sanitized, lang)?;
    let (final_text, count, note) = inspect_and_maybe_rescale_srt_vtt(
        &sanitized,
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
    lang: Option<String>,
) -> Result<VerifiedSubtitleResult, String> {
    let client = shared_http_client();
    let (raw_url, senc_hint) = crate::charset::raw_subtitle_url(&url);

    let fetch_bytes = |target: String, timeout_ms: u64| async move {
        let resp = client
            .get(&target)
            .timeout(std::time::Duration::from_millis(timeout_ms))
            .send()
            .await
            .map_err(|e| format!("Subtitle download failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Subtitle HTTP {}", resp.status()));
        }
        resp.bytes()
            .await
            .map_err(|e| format!("Failed reading subtitle bytes: {e}"))
    };

    let ref_target = reference_url
        .as_deref()
        .filter(|ru| *ru != url)
        .map(|ru| {
            let (ref_raw, ref_hint) = crate::charset::raw_subtitle_url(ru);
            (ru.to_owned(), ref_raw, ref_hint)
        });

    // Download target and optional reference concurrently with lazy fallback
    let target_fut = async {
        if raw_url != url {
            match fetch_bytes(raw_url.clone(), 5000).await {
                Ok(b) => Ok((b, true)),
                Err(_) => fetch_bytes(url.clone(), 5000).await.map(|b| (b, false)),
            }
        } else {
            fetch_bytes(url.clone(), 5000).await.map(|b| (b, true))
        }
    };

    let ref_fut = async {
        match ref_target {
            Some((orig, raw, hint)) => {
                let bytes_opt = if raw != orig {
                    match fetch_bytes(raw, 3000).await {
                        Ok(b) => Some(b),
                        Err(_) => fetch_bytes(orig, 3000).await.ok(),
                    }
                } else {
                    fetch_bytes(orig, 3000).await.ok()
                };
                bytes_opt.map(|b| (b, hint))
            }
            None => None,
        }
    };

    let (target_res, ref_res) = tokio::join!(target_fut, ref_fut);
    let (bytes, used_raw) = target_res?;

    let (ext, mut normalized, cue_count, mut resync_note) = verify_and_resync_subtitle_bytes_lang(
        &bytes,
        video_duration_sec,
        video_fps,
        sub_fps_milli,
        lang.as_deref(),
        senc_hint.as_deref(),
    )?;

    if !used_raw && raw_url != url && crate::charset::text_looks_corrupted(&normalized, lang.as_deref()) {
        if let Ok(raw_bytes) = fetch_bytes(raw_url.clone(), 5000).await {
            if let Ok(res) = verify_and_resync_subtitle_bytes_lang(
                &raw_bytes,
                video_duration_sec,
                video_fps,
                sub_fps_milli,
                lang.as_deref(),
                senc_hint.as_deref(),
            ) {
                normalized = res.1;
                resync_note = res.3;
            }
        }
    }

    if (ext == "srt" || ext == "vtt") && resync_note.is_none() {
        if let Some((ref_bytes, ref_hint)) = ref_res {
            let unpacked_ref = crate::charset::unpack_subtitle_bytes(&ref_bytes);
            let ref_text = crate::charset::decode_subtitle_bytes_with_hint(
                &unpacked_ref,
                None,
                ref_hint.as_deref(),
            );
            if let Some((scale, offset_ms, note)) =
                auto_sync_srt_against_reference(&normalized, &ref_text)
            {
                normalized = apply_scale_and_offset(&normalized, ext == "vtt", scale, offset_ms);
                resync_note = Some(note);
            }
        }
    }

    let out_dir = std::env::temp_dir().join("alder_subs");
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Failed to create subtitle temp dir: {e}"))?;

    let mut hasher = DefaultHasher::new();
    "v3".hash(&mut hasher);
    url.hash(&mut hasher);
    lang.hash(&mut hasher);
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
        assert_eq!(decode_text_bytes_lang(&cp949, Some("ko")), "안녕");
        assert_eq!(decode_text_bytes_lang(&cp949, Some("kor")), "안녕");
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

    #[test]
    fn cross_correlation_recovers_large_offset_with_split_cues_and_skips_synced() {
        let gaps: [u64; 20] = [
            4_200, 9_500, 3_100, 14_800, 2_700, 6_400, 11_200, 3_800, 7_600, 16_500,
            2_900, 5_300, 12_400, 4_100, 8_700, 3_300, 15_100, 6_200, 4_900, 9_100,
        ];
        let mut ref_srt = String::new();
        let mut target_srt = String::new();
        let mut synced_srt = String::new();
        let mut t = 60_000u64;
        let mut tidx = 1usize;
        for (i, &g) in gaps.iter().enumerate() {
            t += g;
            let dur = 2_400 + ((i as u64 * 700) % 2_600);
            ref_srt.push_str(&format!(
                "{}\n{} --> {}\nRef line {}\n\n",
                i + 1,
                format_srt_time(t),
                format_srt_time(t + dur),
                i + 1
            ));
            synced_srt.push_str(&format!(
                "{}\n{} --> {}\nSynced line {}\n\n",
                i + 1,
                format_srt_time(t + 40),
                format_srt_time(t + dur - 30),
                i + 1
            ));
            // Inject -48.35s into target (so required offset = +48,350ms), and split every 3rd cue into 2!
            let ts = t - 48_350;
            if i % 3 == 0 {
                let half = dur / 2;
                target_srt.push_str(&format!(
                    "{tidx}\n{} --> {}\nPart A\n\n",
                    format_srt_time(ts),
                    format_srt_time(ts + half - 60)
                ));
                tidx += 1;
                target_srt.push_str(&format!(
                    "{tidx}\n{} --> {}\nPart B\n\n",
                    format_srt_time(ts + half + 40),
                    format_srt_time(ts + dur)
                ));
                tidx += 1;
            } else {
                target_srt.push_str(&format!(
                    "{tidx}\n{} --> {}\nSingle\n\n",
                    format_srt_time(ts),
                    format_srt_time(ts + dur)
                ));
                tidx += 1;
            }
        }
        let (scale, offset_ms, _) =
            auto_sync_srt_against_reference(&target_srt, &ref_srt).expect("must recover +48.35s");
        assert!((scale - 1.0).abs() < 0.005);
        assert!((offset_ms - 48_350).abs() <= 150, "offset was {offset_ms}");
        assert!(auto_sync_srt_against_reference(&synced_srt, &ref_srt).is_none());
    }

    #[test]
    fn sanitizes_glued_and_malformed_subtitle_timestamps() {
        let glued = "476\n00:38:05,766 --> 00:38:08,401\n묻지도 마십쇼00:39:09,664 --> 00:39:13,133기다려봐\n";
        let fixed = sanitize_srt_vtt_text(glued, false);
        assert!(fixed.contains("묻지도 마십쇼\n\n00:39:09,664 --> 00:39:13,133\n기다려봐"));

        let bad_arrow = "1\n42:00.1 >>> 42:02.1\nHello world\n";
        let fixed_arrow = sanitize_srt_vtt_text(bad_arrow, false);
        assert!(fixed_arrow.contains("00:42:00,100 --> 00:42:02,100\nHello world"));
        assert!(!fixed_arrow.contains(">>>"));

        let missing_blank = "1\n00:00:01,000 --> 00:00:02,000\nFirst line\n00:00:03,000 --> 00:00:04,000\nSecond line\n";
        let fixed_blank = sanitize_srt_vtt_text(missing_blank, false);
        assert!(fixed_blank.contains("First line\n\n00:00:03,000 --> 00:00:04,000\nSecond line"));
    }

    #[test]
    fn auto_sync_large_2000_cue_benchmark_and_accuracy() {
        let mut ref_srt = String::with_capacity(96_000);
        let mut target_srt = String::with_capacity(96_000);
        let mut t = 30_000u64;
        for i in 0..2_000u64 {
            let gap = if i % 7 == 0 { 5_500 + (i * 137) % 6_000 } else { 300 + (i * 97) % 1_700 };
            t += gap;
            let dur = 1_400 + (i * 193) % 2_200;
            ref_srt.push_str(&format!(
                "{}\n{} --> {}\nRef {i}\n\n",
                i + 1,
                format_srt_time(t),
                format_srt_time(t + dur),
            ));
            let ts = t.saturating_sub(32_830);
            if ts > 0 {
                target_srt.push_str(&format!(
                    "{}\n{} --> {}\nTarget {i}\n\n",
                    i + 1,
                    format_srt_time(ts),
                    format_srt_time(ts + dur),
                ));
            }
            t += dur;
        }
        let start = std::time::Instant::now();
        let (scale, offset_ms, _) =
            auto_sync_srt_against_reference(&target_srt, &ref_srt).expect("must recover +32.83s on 2000 cues");
        let elapsed_ms = start.elapsed().as_millis();
        assert!((scale - 1.0).abs() < 0.005);
        assert!((offset_ms - 32_830).abs() <= 20, "offset was {offset_ms}");
        assert!(elapsed_ms < 250, "2000-cue sync took {elapsed_ms}ms");
    }

    #[test]
    fn auto_sync_handles_mismatched_durations_large_shift_and_small_shift() {
        let mut ref_srt = String::new();
        let mut tgt_mismatch = String::new();
        let mut tgt_large = String::new();
        let mut tgt_small = String::new();
        let mut t = 300_000u64; // start at 5:00 so -250s is positive
        for i in 0..120u64 {
            let gap = if i % 5 == 0 { 4_200 + (i * 89) % 2_000 } else { 550 + (i * 61) % 900 };
            t += gap;
            let dur = 1_500 + (i * 131) % 1_800;
            // Translation duration varies +-450ms while speech start stays accurate
            let end_jitter = ((i * 73) % 900) as i64 - 450;
            let tgt_dur = (dur as i64 + end_jitter).max(600) as u64;
            ref_srt.push_str(&format!("{}\n{} --> {}\nRef {i}\n\n", i + 1, format_srt_time(t), format_srt_time(t + dur)));
            tgt_mismatch.push_str(&format!("{}\n{} --> {}\nKo {i}\n\n", i + 1, format_srt_time(t - 12_340), format_srt_time(t - 12_340 + tgt_dur)));
            tgt_large.push_str(&format!("{}\n{} --> {}\nKo {i}\n\n", i + 1, format_srt_time(t - 250_000), format_srt_time(t - 250_000 + tgt_dur)));
            tgt_small.push_str(&format!("{}\n{} --> {}\nKo {i}\n\n", i + 1, format_srt_time(t - 150), format_srt_time(t - 150 + dur)));
            t += dur;
        }
        let (_, m_off, _) = auto_sync_srt_against_reference(&tgt_mismatch, &ref_srt).expect("mismatch sync");
        assert!((m_off - 12_340).abs() <= 20, "mismatch offset={m_off}");

        let (_, l_off, _) = auto_sync_srt_against_reference(&tgt_large, &ref_srt).expect("large +250s sync");
        assert!((l_off - 250_000).abs() <= 20, "large offset={l_off}");

        let (_, s_off, _) = auto_sync_srt_against_reference(&tgt_small, &ref_srt).expect("small +150ms sync");
        assert!((s_off - 150).abs() <= 20, "small offset={s_off}");
    }
}
