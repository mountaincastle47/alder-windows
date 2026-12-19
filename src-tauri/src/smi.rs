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

    let (ext, normalized, cue_count, resync_note) = verify_and_resync_subtitle_bytes(
        &bytes,
        video_duration_sec,
        video_fps,
        sub_fps_milli,
    )?;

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
}
