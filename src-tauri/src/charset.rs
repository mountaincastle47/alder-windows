use chardetng::EncodingDetector;
use encoding_rs::{Encoding, UTF_8};
use flate2::read::{DeflateDecoder, GzDecoder};
use std::io::Read;

const MAX_UNPACKED_BYTES: usize = 16 * 1024 * 1024;

/// Extract an optional `?senc=<hint>` query parameter and, if the URL points at
/// Stremio's server-side `subencoding-*` transcoder (which corrupts legacy CP949/EUC-KR
/// and other non-UTF-8 subtitles into U+FFFD), strip the `/subencoding-[^/]+/` path segment
/// so we fetch untouched original bytes.
pub fn raw_subtitle_url(url: &str) -> (String, Option<String>) {
    let mut senc_hint: Option<String> = None;

    if let Some(q_idx) = url.find('?') {
        let query = &url[q_idx + 1..];
        let query_end = query.find('#').unwrap_or(query.len());
        for part in query[..query_end].split('&') {
            if let Some((k, v)) = part.split_once('=') {
                if k.eq_ignore_ascii_case("senc") && !v.trim().is_empty() {
                    let clean = v.trim().to_ascii_lowercase();
                    senc_hint = Some(clean);
                    break;
                }
            }
        }
    }

    let stripped = if let Some(pos) = url.find("/subencoding-") {
        let after = &url[pos + 1..];
        if let Some(slash) = after.find('/') {
            let mut out = String::with_capacity(url.len());
            out.push_str(&url[..pos]);
            out.push_str(&after[slash..]);
            out
        } else {
            url.to_owned()
        }
    } else {
        url.to_owned()
    };

    (stripped, senc_hint)
}

/// Unpack `.gz` or `.zip` subtitle archives (first `.srt`/`.vtt`/`.ass`/`.ssa`/`.smi` entry).
/// Returns raw bytes untouched when the input is not a supported archive.
pub fn unpack_subtitle_bytes(bytes: &[u8]) -> Vec<u8> {
    if bytes.len() >= 2 && bytes[0] == 0x1F && bytes[1] == 0x8B {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = Vec::new();
        if decoder
            .by_ref()
            .take(MAX_UNPACKED_BYTES as u64)
            .read_to_end(&mut out)
            .is_ok()
            && !out.is_empty()
        {
            return out;
        }
    }

    if bytes.len() >= 30 && bytes.starts_with(b"PK\x03\x04") {
        if let Some(extracted) = extract_first_subtitle_from_zip(bytes) {
            return extracted;
        }
    }

    bytes.to_vec()
}

fn is_subtitle_ext(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".srt")
        || lower.ends_with(".vtt")
        || lower.ends_with(".ass")
        || lower.ends_with(".ssa")
        || lower.ends_with(".smi")
        || lower.ends_with(".sami")
}

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let slice = buf.get(off..off + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let slice = buf.get(off..off + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn extract_first_subtitle_from_zip(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut pos = 0usize;
    let mut fallback: Option<Vec<u8>> = None;

    while pos + 30 <= bytes.len() {
        if &bytes[pos..pos + 4] != b"PK\x03\x04" {
            break;
        }
        let method = read_u16_le(bytes, pos + 8)?;
        let comp_size = read_u32_le(bytes, pos + 18)? as usize;
        let name_len = read_u16_le(bytes, pos + 26)? as usize;
        let extra_len = read_u16_le(bytes, pos + 28)? as usize;

        let name_start = pos + 30;
        let name_end = name_start.checked_add(name_len)?;
        let data_start = name_end.checked_add(extra_len)?;
        if data_start > bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(bytes.get(name_start..name_end)?).into_owned();
        if comp_size == 0 {
            break;
        }
        let data_end = data_start.checked_add(comp_size)?;
        let comp = bytes.get(data_start..data_end)?;

        if !name.ends_with('/') {
            let decoded = match method {
                0 if comp.len() <= MAX_UNPACKED_BYTES => Some(comp.to_vec()),
                8 => {
                    let mut dec = DeflateDecoder::new(comp);
                    let mut out = Vec::new();
                    if dec
                        .by_ref()
                        .take(MAX_UNPACKED_BYTES as u64)
                        .read_to_end(&mut out)
                        .is_ok()
                        && !out.is_empty()
                    {
                        Some(out)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(d) = decoded {
                if is_subtitle_ext(&name) {
                    return Some(d);
                }
                if fallback.is_none() {
                    fallback = Some(d);
                }
            }
        }
        pos = data_end;
    }

    fallback
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Script {
    Hangul,
    Han,
    Kana,
    Cyrillic,
    Arabic,
    Hebrew,
    Greek,
    Thai,
    Latin,
    Other,
}

fn char_script(ch: char) -> Script {
    let cp = ch as u32;
    match cp {
        0x1100..=0x11FF | 0x3130..=0x318F | 0xAC00..=0xD7AF => Script::Hangul,
        0x3040..=0x30FF | 0x31F0..=0x31FF => Script::Kana,
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF => Script::Han,
        0x0400..=0x04FF | 0x0500..=0x052F => Script::Cyrillic,
        0x0600..=0x06FF | 0x0750..=0x077F | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF => Script::Arabic,
        0x0590..=0x05FF | 0xFB1D..=0xFB4F => Script::Hebrew,
        0x0370..=0x03FF | 0x1F00..=0x1FFF => Script::Greek,
        0x0E00..=0x0E7F => Script::Thai,
        0x00C0..=0x024F | 0x1E00..=0x1EFF => Script::Latin,
        _ => {
            if ch.is_alphabetic() {
                Script::Other
            } else {
                Script::Other
            }
        }
    }
}

struct LangProfile {
    expected: &'static [(Script, f64)],
    typical: &'static str,
    charsets: &'static [&'static str],
}

fn base_lang(lang: Option<&str>) -> Option<String> {
    let raw = lang?.trim().to_ascii_lowercase();
    if raw.is_empty() || raw == "und" {
        return None;
    }
    let first = raw.split(&['-', '_'][..]).next().unwrap_or(&raw);
    let mapped = match first {
        "kor" | "korean" => "ko",
        "jpn" | "japanese" => "ja",
        "zho" | "chi" | "chs" | "cht" | "zht" | "zhe" | "zhc" | "chinese" => "zh",
        "rus" | "russian" => "ru",
        "ukr" | "ukrainian" => "uk",
        "bul" | "bulgarian" => "bg",
        "srp" | "serbian" => "sr",
        "mkd" | "mac" | "macedonian" => "mk",
        "bel" | "belarusian" => "be",
        "ara" | "arabic" => "ar",
        "fas" | "per" | "persian" => "fa",
        "urd" | "urdu" => "ur",
        "heb" | "hebrew" => "he",
        "yid" | "yiddish" => "yi",
        "ell" | "gre" | "greek" => "el",
        "tur" | "turkish" => "tr",
        "aze" | "azerbaijani" => "az",
        "pol" | "polish" => "pl",
        "ces" | "cze" | "czech" => "cs",
        "slk" | "slo" | "slovak" => "sk",
        "hun" | "hungarian" => "hu",
        "ron" | "rum" | "romanian" => "ro",
        "hrv" | "croatian" => "hr",
        "slv" | "slovenian" => "sl",
        "bos" | "bosnian" => "bs",
        "sqi" | "alb" | "albanian" => "sq",
        "tha" | "thai" => "th",
        "vie" | "vietnamese" => "vi",
        "lit" | "lithuanian" => "lt",
        "lav" | "latvian" => "lv",
        "est" | "estonian" => "et",
        "spa" | "spl" | "spanish" => "es",
        "fra" | "fre" | "french" => "fr",
        "deu" | "ger" | "german" => "de",
        "ita" | "italian" => "it",
        "por" | "pob" | "portuguese" => "pt",
        "eng" | "english" => "en",
        other => other,
    };
    Some(mapped.to_owned())
}

fn is_traditional_chinese(lang: Option<&str>) -> bool {
    let raw = match lang {
        Some(l) => l.to_ascii_lowercase(),
        None => return false,
    };
    ["tw", "hk", "hant", "zht", "cht", "big5"]
        .iter()
        .any(|m| raw.contains(m))
}

fn profile_for(lang: Option<&str>) -> Option<LangProfile> {
    let base = base_lang(lang)?;
    Some(match base.as_str() {
        "ko" => LangProfile {
            expected: &[(Script::Hangul, 1.0), (Script::Han, 0.4)],
            typical: "이다는의에을를가고아니그하지요나도서어",
            charsets: &["euc-kr"],
        },
        "ja" => LangProfile {
            expected: &[(Script::Kana, 1.0), (Script::Han, 1.0)],
            typical: "のにをはがでたてとしいうるこれまな",
            charsets: &["shift_jis", "euc-jp", "iso-2022-jp"],
        },
        "zh" => {
            if is_traditional_chinese(lang) {
                LangProfile {
                    expected: &[(Script::Han, 1.0)],
                    typical: "這來個說們時會著過學對裡後麼國為點開關",
                    charsets: &["big5", "gb18030", "gbk"],
                }
            } else {
                LangProfile {
                    expected: &[(Script::Han, 1.0)],
                    typical: "的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多",
                    charsets: &["gb18030", "gbk", "big5"],
                }
            }
        }
        "uk" => LangProfile {
            expected: &[(Script::Cyrillic, 1.0)],
            typical: "оеаинтсрвлкмдпуяыьгзбчйхжшюцщіїєґ",
            charsets: &["windows-1251", "koi8-u", "koi8-r", "iso-8859-5", "ibm866"],
        },
        "ru" | "bg" | "sr" | "mk" | "be" => LangProfile {
            expected: &[(Script::Cyrillic, 1.0)],
            typical: "оеаинтсрвлкмдпуяыьгзбчйхжшюцщэф",
            charsets: &["windows-1251", "koi8-r", "iso-8859-5", "ibm866", "koi8-u"],
        },
        "ar" | "fa" | "ur" => LangProfile {
            expected: &[(Script::Arabic, 1.0)],
            typical: "اليمنهوبرتسكدفقعحجصشخزضطغظذثءةىئؤ",
            charsets: &["windows-1256", "iso-8859-6"],
        },
        "he" | "yi" => LangProfile {
            expected: &[(Script::Hebrew, 1.0)],
            typical: "אבגדהוזחטיכלמנסעפצקרשת",
            charsets: &["windows-1255", "iso-8859-8"],
        },
        "el" => LangProfile {
            expected: &[(Script::Greek, 1.0)],
            typical: "αεοιτνρσκμπυλδηγωθχφβξζψ",
            charsets: &["windows-1253", "iso-8859-7"],
        },
        "tr" | "az" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ğışİçöüĞŞÇÖÜ",
            charsets: &["windows-1254", "iso-8859-9"],
        },
        "pl" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ",
            charsets: &["windows-1250", "iso-8859-2"],
        },
        "cs" | "sk" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ěščřžýáíéúůďťňčľĺŕ",
            charsets: &["windows-1250", "iso-8859-2"],
        },
        "hu" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "őűéáíóöüú",
            charsets: &["windows-1250", "iso-8859-2"],
        },
        "ro" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ăâîșțşţ",
            charsets: &["windows-1250", "iso-8859-2"],
        },
        "hr" | "sl" | "bs" | "sq" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "čćžšđ",
            charsets: &["windows-1250", "iso-8859-2"],
        },
        "th" => LangProfile {
            expected: &[(Script::Thai, 1.0)],
            typical: "กขคงจดตนบปมยรลวสหอะาิีึืุูเแโใไ",
            charsets: &["windows-874"],
        },
        "vi" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệ",
            charsets: &["windows-1258"],
        },
        "lt" | "lv" | "et" => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "ąčęėįšųūžāēģīķļņ",
            charsets: &["windows-1257", "iso-8859-13", "iso-8859-4"],
        },
        _ => LangProfile {
            expected: &[(Script::Latin, 1.0)],
            typical: "éèêàâçùûôîïäöüßñáíóúãõ",
            charsets: &["windows-1252", "iso-8859-15"],
        },
    })
}

const FALLBACK_CHARSETS: &[&str] = &[
    "windows-1252",
    "euc-kr",
    "shift_jis",
    "gb18030",
    "big5",
    "windows-1251",
    "koi8-r",
    "windows-1256",
    "windows-1255",
    "windows-1253",
    "windows-1254",
    "windows-1250",
    "windows-874",
    "windows-1258",
    "windows-1257",
    "euc-jp",
    "iso-8859-15",
    "iso-8859-2",
    "iso-8859-7",
];

fn ok_symbol(ch: char) -> bool {
    matches!(
        ch,
        '♪' | '♫'
            | '€'
            | '£'
            | '¥'
            | '©'
            | '®'
            | '°'
            | '™'
            | '±'
            | '×'
            | '÷'
            | '§'
            | '¶'
            | '•'
            | '·'
            | '–'
            | '—'
            | '‘'
            | '’'
            | '“'
            | '”'
            | '„'
            | '…'
            | '«'
            | '»'
            | '¿'
            | '¡'
            | '¢'
            | '½'
            | '¼'
            | '¾'
            | '²'
            | '³'
            | '¹'
            | 'ª'
            | 'º'
    )
}

fn weird_symbol(ch: char) -> bool {
    matches!(ch, '¤' | '¦' | '¸')
}

fn score_text(text: &str, profile: Option<&LangProfile>) -> (f64, usize, usize) {
    let mut sc = 0.0f64;
    let mut non_ascii = 0usize;
    let mut bad_chars = 0usize;
    let mut typical_hits = 0usize;
    let mut counts = [0usize; 10];

    for ch in text.chars() {
        let cp = ch as u32;
        if cp < 0x80 {
            continue;
        }
        non_ascii += 1;
        if ch == '\u{FFFD}' {
            sc -= 50.0;
            bad_chars += 1;
            continue;
        }
        if (0x80..=0x9F).contains(&cp) {
            sc -= 30.0;
            bad_chars += 1;
            continue;
        }
        if (0xFF61..=0xFF9F).contains(&cp) {
            sc -= 2.0;
            bad_chars += 1;
            continue;
        }
        if (0xE000..=0xF8FF).contains(&cp) {
            sc -= 20.0;
            bad_chars += 1;
            continue;
        }
        if ch.is_alphabetic() {
            let s = char_script(ch);
            let idx = s as usize;
            if idx < counts.len() {
                counts[idx] += 1;
            }
            if let Some(p) = profile {
                if p.typical.contains(ch) {
                    typical_hits += 1;
                }
            }
        } else if weird_symbol(ch) {
            sc -= 2.0;
            bad_chars += 1;
        } else if ok_symbol(ch) {
            // benign punctuation
        } else if !ch.is_whitespace() && !ch.is_numeric() {
            sc -= 0.5;
        }
    }

    let total_letters: usize = counts.iter().sum();
    if total_letters > 0 {
        if let Some(p) = profile {
            for (idx, &c) in counts.iter().enumerate() {
                if c == 0 {
                    continue;
                }
                let script = match idx {
                    0 => Script::Hangul,
                    1 => Script::Han,
                    2 => Script::Kana,
                    3 => Script::Cyrillic,
                    4 => Script::Arabic,
                    5 => Script::Hebrew,
                    6 => Script::Greek,
                    7 => Script::Thai,
                    8 => Script::Latin,
                    _ => Script::Other,
                };
                if let Some(&(_, w)) = p.expected.iter().find(|&&(es, _)| es == script) {
                    sc += (c as f64) * w;
                } else {
                    sc -= 4.0 * (c as f64);
                    bad_chars += c;
                }
            }
            sc += 0.5 * (typical_hits as f64);
        } else {
            let dominant = counts
                .iter()
                .enumerate()
                .max_by_key(|&(_, &c)| c)
                .map(|(i, _)| i)
                .unwrap_or(0);
            for (idx, &c) in counts.iter().enumerate() {
                if idx == dominant {
                    // Weight multi-byte CJK scripts at 2.2 per char to match 2-byte density vs single-byte garbage
                    let weight = if matches!(idx, 0 | 1 | 2) { 2.2 } else { 1.0 };
                    sc += (c as f64) * weight;
                } else {
                    sc -= 4.0 * (c as f64);
                    bad_chars += c;
                }
            }
            if dominant == Script::Cyrillic as usize {
                let rare_cyr = text
                    .chars()
                    .filter(|&c| matches!(c, 'ѕ' | 'Ѕ' | 'і' | 'І' | 'ї' | 'Ї' | 'є' | 'Є' | 'ґ' | 'Ґ' | 'ј' | 'Ј' | 'љ' | 'њ' | 'ћ' | 'ђ' | 'џ'))
                    .count();
                if rare_cyr > 0 {
                    sc -= (rare_cyr as f64) * 3.0;
                }
            }
            // Penalize adjacent non-ASCII lower->UPPER case flips (common in mis-decoded Latin-1/CP125x)
            let mut prev_non_ascii_lower = false;
            for ch in text.chars() {
                if (ch as u32) >= 0x80 && ch.is_alphabetic() {
                    if prev_non_ascii_lower && ch.is_uppercase() {
                        sc -= 3.0;
                    }
                    prev_non_ascii_lower = ch.is_lowercase();
                } else {
                    prev_non_ascii_lower = false;
                }
            }
        }
    }

    (sc, non_ascii, bad_chars)
}

fn is_clean(non_ascii: usize, bad_chars: usize, text: &str) -> bool {
    if text.contains('\u{FFFD}') {
        return false;
    }
    let allowed = ((non_ascii as f64) * 0.02).ceil() as usize;
    bad_chars <= allowed.max(2)
}

fn decode_with_encoding(bytes: &[u8], enc: &'static Encoding) -> String {
    let (cow, _, _) = enc.decode(bytes);
    cow.into_owned()
}

fn lookup_encoding(label: &str) -> Option<&'static Encoding> {
    let norm = label.trim().to_ascii_lowercase();
    let mapped = match norm.as_str() {
        "cp949" | "ms949" | "windows-949" | "x-windows-949" | "ks_c_5601-1987" => "euc-kr",
        "cp1250" => "windows-1250",
        "cp1251" => "windows-1251",
        "cp1252" => "windows-1252",
        "cp1253" => "windows-1253",
        "cp1254" => "windows-1254",
        "cp1255" => "windows-1255",
        "cp1256" => "windows-1256",
        "cp1257" => "windows-1257",
        "cp1258" => "windows-1258",
        "cp932" | "ms932" | "windows-31j" | "sjis" => "shift_jis",
        "cp936" | "ms936" | "gb2312" | "gbk" => "gb18030",
        "cp950" | "ms950" => "big5",
        "cp874" | "tis-620" => "windows-874",
        other => other,
    };
    Encoding::for_label(mapped.as_bytes())
}

fn detect_bomless_utf16(bytes: &[u8]) -> Option<String> {
    let n = bytes.len().min(400) & !1;
    if n < 8 {
        return None;
    }
    let mut even = 0usize;
    let mut odd = 0usize;
    for (i, &b) in bytes[..n].iter().enumerate() {
        if b == 0 {
            if i % 2 == 0 {
                even += 1;
            } else {
                odd += 1;
            }
        }
    }
    let half = n / 2;
    if odd >= (half * 3) / 10 && even == 0 {
        let u16s: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return Some(String::from_utf16_lossy(&u16s));
    }
    if even >= (half * 3) / 10 && odd == 0 {
        let u16s: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return Some(String::from_utf16_lossy(&u16s));
    }
    None
}

fn cp1252_char_to_byte(ch: char) -> Option<u8> {
    let cp = ch as u32;
    if cp <= 0xFF {
        return Some(cp as u8);
    }
    match ch {
        '€' => Some(0x80),
        '‚' => Some(0x82),
        'ƒ' => Some(0x83),
        '„' => Some(0x84),
        '…' => Some(0x85),
        '†' => Some(0x86),
        '‡' => Some(0x87),
        'ˆ' => Some(0x88),
        '‰' => Some(0x89),
        'Š' => Some(0x8A),
        '‹' => Some(0x8B),
        'Œ' => Some(0x8C),
        'Ž' => Some(0x8E),
        '‘' => Some(0x91),
        '’' => Some(0x92),
        '“' => Some(0x93),
        '”' => Some(0x94),
        '•' => Some(0x95),
        '–' => Some(0x96),
        '—' => Some(0x97),
        '˜' => Some(0x98),
        '™' => Some(0x99),
        'š' => Some(0x9A),
        '›' => Some(0x9B),
        'œ' => Some(0x9C),
        'ž' => Some(0x9E),
        'Ÿ' => Some(0x9F),
        _ => None,
    }
}

fn maybe_repair_mojibake(text: &str, profile: Option<&LangProfile>) -> String {
    let has_high = text.chars().any(|c| (c as u32) >= 0x80);
    if !has_high {
        return text.to_owned();
    }
    // Check if text looks like UTF-8/legacy bytes wrongly decoded as Windows-1252/Latin-1
    let mut raw = Vec::with_capacity(text.len());
    for ch in text.chars() {
        match cp1252_char_to_byte(ch) {
            Some(b) => raw.push(b),
            None => return text.to_owned(),
        }
    }

    let (orig_sc, _, _) = score_text(text, profile);

    if let Ok(re_utf8) = std::str::from_utf8(&raw) {
        let (re_sc, _, _) = score_text(re_utf8, profile);
        if !re_utf8.contains('\u{FFFD}') && re_sc > orig_sc + 5.0 {
            return re_utf8.to_owned();
        }
    }

    if let Some(p) = profile {
        let non_latin = p.expected.iter().any(|&(s, _)| s != Script::Latin);
        if non_latin {
            if let Some(enc) = p.charsets.first().and_then(|l| lookup_encoding(l)) {
                let re_leg = decode_with_encoding(&raw, enc);
                let (re_sc, _, _) = score_text(&re_leg, profile);
                if !re_leg.contains('\u{FFFD}') && re_sc > orig_sc + 10.0 {
                    return re_leg;
                }
            }
        }
    }

    text.to_owned()
}

fn choose_legacy_encoding(
    bytes: &[u8],
    profile: Option<&LangProfile>,
    senc_hint: Option<&str>,
) -> (&'static Encoding, String) {
    let mut tried: Vec<&'static Encoding> = Vec::new();
    let mut best: Option<(&'static Encoding, String, f64, usize, usize)> = None;

    let mut eval = |enc: &'static Encoding, cur_best: &mut Option<(&'static Encoding, String, f64, usize, usize)>| {
        if tried.contains(&enc) {
            return;
        }
        tried.push(enc);
        let text = decode_with_encoding(bytes, enc);
        let (sc, na, bad) = score_text(&text, profile);
        let better = match cur_best {
            None => true,
            Some((_, _, best_sc, _, _)) => sc > *best_sc,
        };
        if better {
            *cur_best = Some((enc, text, sc, na, bad));
        }
    };

    if let Some(hint_enc) = senc_hint.and_then(lookup_encoding) {
        if hint_enc != UTF_8 {
            eval(hint_enc, &mut best);
            if let Some((enc, ref text, sc, na, bad)) = best {
                if sc >= 0.0 && is_clean(na, bad, text) {
                    return (enc, text.clone());
                }
            }
        }
    }

    if let Some(p) = profile {
        for &label in p.charsets {
            if let Some(enc) = lookup_encoding(label) {
                eval(enc, &mut best);
            }
        }
        if let Some((enc, ref text, sc, na, bad)) = best {
            if sc >= 0.0 && is_clean(na, bad, text) {
                return (enc, text.clone());
            }
        }
    }

    // Add chardetng guess
    let mut det = EncodingDetector::new();
    det.feed(bytes, true);
    let guessed = det.guess(None, true);
    if guessed != UTF_8 {
        eval(guessed, &mut best);
    }

    for &label in FALLBACK_CHARSETS {
        if let Some(enc) = lookup_encoding(label) {
            eval(enc, &mut best);
        }
    }

    match best {
        Some((enc, text, _, _, _)) => (enc, text),
        None => (encoding_rs::WINDOWS_1252, decode_with_encoding(bytes, encoding_rs::WINDOWS_1252)),
    }
}

fn decode_mixed_lines(
    bytes: &[u8],
    profile: Option<&LangProfile>,
    senc_hint: Option<&str>,
) -> Option<String> {
    let mut good_non_ascii = 0usize;
    let mut bad_lines = 0usize;
    let mut bad_bytes = Vec::new();
    let mut lines: Vec<(bool, &[u8])> = Vec::new();

    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            let slice = &bytes[start..=i];
            if let Ok(s) = std::str::from_utf8(slice) {
                if slice.iter().any(|&c| c >= 0x80) {
                    good_non_ascii += 1;
                }
                lines.push((true, slice));
                let _ = s;
            } else {
                bad_lines += 1;
                bad_bytes.extend_from_slice(slice);
                lines.push((false, slice));
            }
            start = i + 1;
        }
    }
    if start < bytes.len() {
        let slice = &bytes[start..];
        if std::str::from_utf8(slice).is_ok() {
            if slice.iter().any(|&c| c >= 0x80) {
                good_non_ascii += 1;
            }
            lines.push((true, slice));
        } else {
            bad_lines += 1;
            bad_bytes.extend_from_slice(slice);
            lines.push((false, slice));
        }
    }

    if bad_lines == 0 || good_non_ascii < 2 * bad_lines {
        return None;
    }

    let (enc, _) = choose_legacy_encoding(&bad_bytes, profile, senc_hint);
    let mut out = String::with_capacity(bytes.len());
    for (is_utf8, slice) in lines {
        if is_utf8 {
            out.push_str(std::str::from_utf8(slice).unwrap_or(""));
        } else {
            out.push_str(&decode_with_encoding(slice, enc));
        }
    }
    Some(out)
}

pub fn decode_subtitle_bytes(bytes: &[u8], lang: Option<&str>) -> String {
    decode_subtitle_bytes_with_hint(bytes, lang, None)
}

pub fn decode_subtitle_bytes_with_hint(
    bytes: &[u8],
    lang: Option<&str>,
    senc_hint: Option<&str>,
) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    if bytes.starts_with(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s)
            .trim_start_matches('\u{FEFF}')
            .to_owned();
    }

    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s)
            .trim_start_matches('\u{FEFF}')
            .to_owned();
    }

    let body = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &bytes[3..]
    } else {
        bytes
    };

    if let Some(u16_text) = detect_bomless_utf16(body) {
        return u16_text.trim_start_matches('\u{FEFF}').to_owned();
    }

    let profile = profile_for(lang);

    // Strict UTF-8 check (never blindly lossy on BOM+CP949)
    if let Ok(utf8_text) = std::str::from_utf8(body) {
        let repaired = maybe_repair_mojibake(utf8_text, profile.as_ref());
        return repaired.trim_start_matches('\u{FEFF}').to_owned();
    }

    if let Some(mixed) = decode_mixed_lines(body, profile.as_ref(), senc_hint) {
        return mixed.trim_start_matches('\u{FEFF}').to_owned();
    }

    let (_, decoded) = choose_legacy_encoding(body, profile.as_ref(), senc_hint);
    decoded.trim_start_matches('\u{FEFF}').to_owned()
}

/// Returns true if decoded text appears corrupted (replacement chars or wrong script for target language).
pub fn text_looks_corrupted(text: &str, lang: Option<&str>) -> bool {
    let mut non_ascii = 0usize;
    let mut fffd = 0usize;
    let mut expected_hits = 0usize;
    let mut letter_non_ascii = 0usize;

    let profile = profile_for(lang);
    let check_non_latin = profile
        .as_ref()
        .map(|p| p.expected.iter().any(|&(s, _)| s != Script::Latin))
        .unwrap_or(false);

    for ch in text.chars() {
        if (ch as u32) < 0x80 {
            continue;
        }
        non_ascii += 1;
        if ch == '\u{FFFD}' {
            fffd += 1;
            continue;
        }
        if ch.is_alphabetic() {
            letter_non_ascii += 1;
            if let Some(ref p) = profile {
                let s = char_script(ch);
                if p.expected.iter().any(|&(es, _)| es == s) {
                    expected_hits += 1;
                }
            }
        }
    }

    if fffd >= 2 || (non_ascii > 0 && (fffd as f64) / (non_ascii as f64) >= 0.01) {
        return true;
    }

    if check_non_latin && letter_non_ascii >= 20 {
        if (expected_hits as f64) / (letter_non_ascii as f64) < 0.20 {
            return true;
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_subencoding_segment_and_extracts_senc() {
        let (raw, hint) = raw_subtitle_url(
            "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/1956021262",
        );
        assert_eq!(raw, "https://subs5.strem.io/en/download/src-api/file/1956021262");
        assert_eq!(hint, None);

        let (raw2, hint2) = raw_subtitle_url(
            "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/1953518321?senc=cp1250",
        );
        assert_eq!(raw2, "https://subs5.strem.io/en/download/src-api/file/1953518321?senc=cp1250");
        assert_eq!(hint2.as_deref(), Some("cp1250"));
    }

    #[test]
    fn decodes_korean_cp949_even_with_utf8_bom_trap() {
        // "밴쉬 지난 이야기" in CP949
        let cp949 = [
            0xB9, 0xEA, 0xBD, 0xAC, 0x20, 0xC1, 0xF6, 0xB3, 0xAD, 0x20, 0xC0, 0xCC, 0xBE, 0xDF,
            0xB1, 0xE2,
        ];
        assert_eq!(decode_subtitle_bytes(&cp949, Some("ko")), "밴쉬 지난 이야기");

        let mut trapped = vec![0xEF, 0xBB, 0xBF];
        trapped.extend_from_slice(&cp949);
        assert_eq!(decode_subtitle_bytes(&trapped, Some("ko")), "밴쉬 지난 이야기");
    }

    #[test]
    fn decodes_multiple_world_languages() {
        // Polish CP1250: "złoty"
        let pl_bytes = [0x7A, 0xB3, 0x6F, 0x74, 0x79];
        assert_eq!(decode_subtitle_bytes(&pl_bytes, Some("pl")), "złoty");

        // Russian CP1251: "Привет"
        let ru_bytes = [0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2];
        assert_eq!(decode_subtitle_bytes(&ru_bytes, Some("ru")), "Привет");

        // Japanese Shift-JIS: "こんにちは"
        let ja_bytes = [0x82, 0xB1, 0x82, 0xF1, 0x82, 0xC9, 0x82, 0xBF, 0x82, 0xCD];
        assert_eq!(decode_subtitle_bytes(&ja_bytes, Some("ja")), "こんにちは");

        // Chinese GB18030/GBK: "你好"
        let zh_bytes = [0xC4, 0xE3, 0xBA, 0xC3];
        assert_eq!(decode_subtitle_bytes(&zh_bytes, Some("zh")), "你好");
    }

    #[test]
    fn repairs_latin1_double_encoded_mojibake() {
        // "Привет" UTF-8 encoded, then mis-decoded as Windows-1252
        let orig = "Привет мир, это тест субтитров";
        let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(orig.as_bytes());
        let mojibake = cow.into_owned();
        assert_eq!(decode_subtitle_bytes(mojibake.as_bytes(), Some("ru")), orig);
    }

    #[test]
    fn unpacks_gzip_subtitles() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;
        let sample = "1\n00:00:01,000 --> 00:00:02,000\nHello gzip\n";
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(sample.as_bytes()).unwrap();
        let gz = enc.finish().unwrap();
        assert_eq!(unpack_subtitle_bytes(&gz), sample.as_bytes());
    }

    #[test]
    fn flags_corrupted_fffd_text() {
        assert!(text_looks_corrupted("ψل by Ŭ\u{FFFD}\u{FFFD}\u{FFFD} jinubeck@naver.com", Some("ko")));
        assert!(!text_looks_corrupted("밴쉬 지난 이야기 피드백은 jinubeck@naver.com", Some("ko")));
    }
}
