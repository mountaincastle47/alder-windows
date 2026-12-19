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
}
