export interface WorldLanguage {
  code: string;
  iso3: string;
  name: string;
  aliases: string[];
}

export const WORLD_LANGUAGES: WorldLanguage[] = [
  { code: "en", iso3: "eng", name: "English", aliases: ["en", "eng", "english"] },
  { code: "ko", iso3: "kor", name: "Korean", aliases: ["ko", "kor", "korean", "south korea", "korea"] },
  { code: "ja", iso3: "jpn", name: "Japanese", aliases: ["ja", "jpn", "japanese", "japan"] },
  { code: "zh", iso3: "chi", name: "Chinese", aliases: ["zh", "chi", "zho", "chinese", "china", "chs", "cht", "zht", "zhe", "zhc", "mandarin", "cantonese"] },
  { code: "es", iso3: "spa", name: "Spanish", aliases: ["es", "spa", "spl", "spanish", "spain", "mexico"] },
  { code: "fr", iso3: "fre", name: "French", aliases: ["fr", "fre", "fra", "french", "france"] },
  { code: "de", iso3: "ger", name: "German", aliases: ["de", "ger", "deu", "german", "germany"] },
  { code: "it", iso3: "ita", name: "Italian", aliases: ["it", "ita", "italian", "italy"] },
  { code: "pt-br", iso3: "pob", name: "Portuguese (BR)", aliases: ["pt-br", "pob", "pb", "brazil"] },
  { code: "pt", iso3: "por", name: "Portuguese", aliases: ["pt", "por", "portuguese", "portugal"] },
  { code: "ru", iso3: "rus", name: "Russian", aliases: ["ru", "rus", "russian", "russia"] },
  { code: "ar", iso3: "ara", name: "Arabic", aliases: ["ar", "ara", "arabic"] },
  { code: "hi", iso3: "hin", name: "Hindi", aliases: ["hi", "hin", "hindi", "india"] },
  { code: "af", iso3: "afr", name: "Afrikaans", aliases: ["af", "afr", "afrikaans"] },
  { code: "sq", iso3: "alb", name: "Albanian", aliases: ["sq", "alb", "sqi", "albanian"] },
  { code: "hy", iso3: "arm", name: "Armenian", aliases: ["hy", "arm", "hye", "armenian"] },
  { code: "az", iso3: "aze", name: "Azerbaijani", aliases: ["az", "aze", "azerbaijani"] },
  { code: "eu", iso3: "baq", name: "Basque", aliases: ["eu", "baq", "eus", "basque"] },
  { code: "bn", iso3: "ben", name: "Bengali", aliases: ["bn", "ben", "bengali"] },
  { code: "bs", iso3: "bos", name: "Bosnian", aliases: ["bs", "bos", "bosnian"] },
  { code: "bg", iso3: "bul", name: "Bulgarian", aliases: ["bg", "bul", "bulgarian"] },
  { code: "ca", iso3: "cat", name: "Catalan", aliases: ["ca", "cat", "catalan"] },
  { code: "hr", iso3: "hrv", name: "Croatian", aliases: ["hr", "hrv", "croatian"] },
  { code: "cs", iso3: "cze", name: "Czech", aliases: ["cs", "cze", "ces", "czech"] },
  { code: "da", iso3: "dan", name: "Danish", aliases: ["da", "dan", "danish", "denmark"] },
  { code: "nl", iso3: "dut", name: "Dutch", aliases: ["nl", "dut", "nld", "dutch", "netherlands"] },
  { code: "et", iso3: "est", name: "Estonian", aliases: ["et", "est", "estonian"] },
  { code: "fi", iso3: "fin", name: "Finnish", aliases: ["fi", "fin", "finnish", "finland"] },
  { code: "gl", iso3: "glg", name: "Galician", aliases: ["gl", "glg", "galician"] },
  { code: "ka", iso3: "geo", name: "Georgian", aliases: ["ka", "geo", "kat", "georgian"] },
  { code: "el", iso3: "gre", name: "Greek", aliases: ["el", "gre", "ell", "greek", "greece"] },
  { code: "he", iso3: "heb", name: "Hebrew", aliases: ["he", "heb", "hebrew", "israel"] },
  { code: "hu", iso3: "hun", name: "Hungarian", aliases: ["hu", "hun", "hungarian", "hungary"] },
  { code: "is", iso3: "ice", name: "Icelandic", aliases: ["is", "ice", "isl", "icelandic"] },
  { code: "id", iso3: "ind", name: "Indonesian", aliases: ["id", "ind", "indonesian", "indonesia"] },
  { code: "ga", iso3: "gle", name: "Irish", aliases: ["ga", "gle", "irish"] },
  { code: "kn", iso3: "kan", name: "Kannada", aliases: ["kn", "kan", "kannada"] },
  { code: "kk", iso3: "kaz", name: "Kazakh", aliases: ["kk", "kaz", "kazakh"] },
  { code: "lv", iso3: "lav", name: "Latvian", aliases: ["lv", "lav", "latvian"] },
  { code: "lt", iso3: "lit", name: "Lithuanian", aliases: ["lt", "lit", "lithuanian"] },
  { code: "mk", iso3: "mac", name: "Macedonian", aliases: ["mk", "mac", "mkd", "macedonian"] },
  { code: "ms", iso3: "may", name: "Malay", aliases: ["ms", "may", "msa", "malay"] },
  { code: "ml", iso3: "mal", name: "Malayalam", aliases: ["ml", "mal", "malayalam"] },
  { code: "mr", iso3: "mar", name: "Marathi", aliases: ["mr", "mar", "marathi"] },
  { code: "mn", iso3: "mon", name: "Mongolian", aliases: ["mn", "mon", "mongolian"] },
  { code: "no", iso3: "nor", name: "Norwegian", aliases: ["no", "nor", "nob", "nno", "norwegian", "norway"] },
  { code: "fa", iso3: "per", name: "Persian", aliases: ["fa", "per", "fas", "persian", "iran"] },
  { code: "pl", iso3: "pol", name: "Polish", aliases: ["pl", "pol", "polish", "poland"] },
  { code: "pa", iso3: "pan", name: "Punjabi", aliases: ["pa", "pan", "punjabi"] },
  { code: "ro", iso3: "rum", name: "Romanian", aliases: ["ro", "rum", "ron", "romanian", "romania"] },
  { code: "sr", iso3: "srp", name: "Serbian", aliases: ["sr", "srp", "serbian"] },
  { code: "sk", iso3: "slo", name: "Slovak", aliases: ["sk", "slo", "slk", "slovak"] },
  { code: "sl", iso3: "slv", name: "Slovenian", aliases: ["sl", "slv", "slovenian"] },
  { code: "sw", iso3: "swa", name: "Swahili", aliases: ["sw", "swa", "swahili"] },
  { code: "sv", iso3: "swe", name: "Swedish", aliases: ["sv", "swe", "swedish", "sweden"] },
  { code: "tl", iso3: "tgl", name: "Tagalog", aliases: ["tl", "tgl", "tagalog", "fil", "filipino"] },
  { code: "ta", iso3: "tam", name: "Tamil", aliases: ["ta", "tam", "tamil"] },
  { code: "te", iso3: "tel", name: "Telugu", aliases: ["te", "tel", "telugu"] },
  { code: "th", iso3: "tha", name: "Thai", aliases: ["th", "tha", "thai", "thailand"] },
  { code: "tr", iso3: "tur", name: "Turkish", aliases: ["tr", "tur", "turkish", "turkey"] },
  { code: "uk", iso3: "ukr", name: "Ukrainian", aliases: ["uk", "ukr", "ukrainian", "ukraine"] },
  { code: "ur", iso3: "urd", name: "Urdu", aliases: ["ur", "urd", "urdu"] },
  { code: "vi", iso3: "vie", name: "Vietnamese", aliases: ["vi", "vie", "vietnamese", "vietnam"] },
];

export function findWorldLang(token: string): WorldLanguage | undefined {
  const clean = token.trim().toLowerCase();
  if (!clean) return undefined;
  return (
    WORLD_LANGUAGES.find((l) => l.code === clean || l.iso3 === clean || l.aliases.includes(clean)) ??
    WORLD_LANGUAGES.find((l) => l.aliases.includes(clean.split(/[-_]/)[0]))
  );
}

export function parseLangPrefs(csv: string): string[] {
  const out: string[] = [];
  for (const part of (csv || "").split(",")) {
    const found = findWorldLang(part);
    if (found && !out.includes(found.code)) {
      out.push(found.code);
    }
  }
  return out.length > 0 ? out : ["en"];
}

export function serializeLangPrefs(codes: string[]): string {
  const tokens: string[] = [];
  for (const code of codes) {
    const found = findWorldLang(code);
    if (found) {
      if (!tokens.includes(found.iso3)) tokens.push(found.iso3);
      if (!tokens.includes(found.code)) tokens.push(found.code);
    }
  }
  return tokens.length > 0 ? tokens.join(",") : "eng,en";
}

export function formatLangPrefsLabel(csv: string): string {
  const codes = parseLangPrefs(csv);
  return codes
    .map((c) => WORLD_LANGUAGES.find((l) => l.code === c)?.name || c.toUpperCase())
    .join(", ");
}

export function inferOriginalLanguage(
  meta?: { language?: string; country?: string } | null
): string | null {
  if (!meta) return null;
  const candidates = [meta.language, meta.country]
    .filter(Boolean)
    .flatMap((v) => String(v).split(/[,/]+/))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const c of candidates) {
    const found = findWorldLang(c);
    if (found) {
      return `${found.iso3},${found.code}`;
    }
  }
  return null;
}

export interface MetadataLanguage {
  tag: string;
  name: string;
  aliases: string[];
}

export const METADATA_LANGUAGES: MetadataLanguage[] = [
  { tag: "en-US", name: "English (US)", aliases: ["en", "eng", "english", "us", "usa"] },
  { tag: "en-GB", name: "English (UK)", aliases: ["en-gb", "uk", "british", "english"] },
  { tag: "ko-KR", name: "Korean", aliases: ["ko", "kor", "korean", "korea"] },
  { tag: "ja-JP", name: "Japanese", aliases: ["ja", "jpn", "japanese", "japan"] },
  { tag: "zh-CN", name: "Chinese (Simplified)", aliases: ["zh", "chi", "zho", "chinese", "chs", "simplified", "china"] },
  { tag: "zh-TW", name: "Chinese (Traditional)", aliases: ["zh-tw", "cht", "zht", "traditional", "taiwan", "hk"] },
  { tag: "es-ES", name: "Spanish (Spain)", aliases: ["es", "spa", "spanish", "spain"] },
  { tag: "es-MX", name: "Spanish (Latin America)", aliases: ["es-mx", "es-419", "spanish", "mexico", "latam"] },
  { tag: "fr-FR", name: "French", aliases: ["fr", "fre", "fra", "french", "france"] },
  { tag: "de-DE", name: "German", aliases: ["de", "ger", "deu", "german", "germany"] },
  { tag: "it-IT", name: "Italian", aliases: ["it", "ita", "italian", "italy"] },
  { tag: "pt-BR", name: "Portuguese (BR)", aliases: ["pt-br", "pob", "portuguese", "brazil"] },
  { tag: "pt-PT", name: "Portuguese (PT)", aliases: ["pt", "por", "portuguese", "portugal"] },
  { tag: "ru-RU", name: "Russian", aliases: ["ru", "rus", "russian", "russia"] },
  { tag: "ar-SA", name: "Arabic", aliases: ["ar", "ara", "arabic"] },
  { tag: "hi-IN", name: "Hindi", aliases: ["hi", "hin", "hindi", "india"] },
  { tag: "nl-NL", name: "Dutch", aliases: ["nl", "dut", "nld", "dutch", "netherlands"] },
  { tag: "sv-SE", name: "Swedish", aliases: ["sv", "swe", "swedish", "sweden"] },
  { tag: "no-NO", name: "Norwegian", aliases: ["no", "nor", "nob", "norwegian", "norway"] },
  { tag: "da-DK", name: "Danish", aliases: ["da", "dan", "danish", "denmark"] },
  { tag: "fi-FI", name: "Finnish", aliases: ["fi", "fin", "finnish", "finland"] },
  { tag: "pl-PL", name: "Polish", aliases: ["pl", "pol", "polish", "poland"] },
  { tag: "tr-TR", name: "Turkish", aliases: ["tr", "tur", "turkish", "turkey"] },
  { tag: "vi-VN", name: "Vietnamese", aliases: ["vi", "vie", "vietnamese", "vietnam"] },
  { tag: "th-TH", name: "Thai", aliases: ["th", "tha", "thai", "thailand"] },
  { tag: "id-ID", name: "Indonesian", aliases: ["id", "ind", "indonesian", "indonesia"] },
  { tag: "uk-UA", name: "Ukrainian", aliases: ["uk", "ukr", "ukrainian", "ukraine"] },
  { tag: "he-IL", name: "Hebrew", aliases: ["he", "heb", "hebrew", "israel"] },
  { tag: "el-GR", name: "Greek", aliases: ["el", "gre", "ell", "greek", "greece"] },
  { tag: "cs-CZ", name: "Czech", aliases: ["cs", "cze", "ces", "czech"] },
  { tag: "hu-HU", name: "Hungarian", aliases: ["hu", "hun", "hungarian", "hungary"] },
  { tag: "ro-RO", name: "Romanian", aliases: ["ro", "rum", "ron", "romanian", "romania"] },
  { tag: "sk-SK", name: "Slovak", aliases: ["sk", "slo", "slk", "slovak"] },
  { tag: "hr-HR", name: "Croatian", aliases: ["hr", "hrv", "croatian"] },
  { tag: "sr-RS", name: "Serbian", aliases: ["sr", "srp", "serbian"] },
  { tag: "bg-BG", name: "Bulgarian", aliases: ["bg", "bul", "bulgarian"] },
  { tag: "ca-ES", name: "Catalan", aliases: ["ca", "cat", "catalan"] },
  { tag: "eu-ES", name: "Basque", aliases: ["eu", "baq", "eus", "basque"] },
  { tag: "gl-ES", name: "Galician", aliases: ["gl", "glg", "galician"] },
  { tag: "ms-MY", name: "Malay", aliases: ["ms", "may", "msa", "malay"] },
  { tag: "tl-PH", name: "Tagalog", aliases: ["tl", "tgl", "fil", "tagalog", "filipino"] },
  { tag: "fa-IR", name: "Persian", aliases: ["fa", "per", "fas", "persian", "iran"] },
  { tag: "bn-BD", name: "Bengali", aliases: ["bn", "ben", "bengali"] },
  { tag: "ta-IN", name: "Tamil", aliases: ["ta", "tam", "tamil"] },
  { tag: "te-IN", name: "Telugu", aliases: ["te", "tel", "telugu"] },
  { tag: "ur-PK", name: "Urdu", aliases: ["ur", "urd", "urdu"] },
];

export function findMetadataLanguage(tag: string): MetadataLanguage | undefined {
  const clean = (tag || "").trim().toLowerCase().replace("_", "-");
  if (!clean) return METADATA_LANGUAGES[0];
  return (
    METADATA_LANGUAGES.find((l) => l.tag.toLowerCase() === clean) ??
    METADATA_LANGUAGES.find((l) => l.aliases.includes(clean)) ??
    METADATA_LANGUAGES.find((l) => l.tag.toLowerCase().split("-")[0] === clean.split("-")[0])
  );
}

export function formatMetadataLanguageLabel(tag: string): string {
  const found = findMetadataLanguage(tag);
  return found ? `${found.name} (${found.tag})` : tag || "English (US) (en-US)";
}
