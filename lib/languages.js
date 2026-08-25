/**
 * Target languages Grok Voice speaks natively.
 * Codes follow the Speech-to-Speech table (BCP-47).
 */

export const LANGUAGES = [
  { code: "ja", name: "日本語", nameEn: "Japanese" },
  { code: "en", name: "English", nameEn: "English" },
  { code: "zh", name: "中文（简体）", nameEn: "Chinese (Simplified)" },
  { code: "ko", name: "한국어", nameEn: "Korean" },
  { code: "es-ES", name: "Español (España)", nameEn: "Spanish (Spain)" },
  { code: "es-MX", name: "Español (México)", nameEn: "Spanish (Mexico)" },
  { code: "fr", name: "Français", nameEn: "French" },
  { code: "de", name: "Deutsch", nameEn: "German" },
  { code: "pt-BR", name: "Português (Brasil)", nameEn: "Portuguese (Brazil)" },
  { code: "pt-PT", name: "Português (Portugal)", nameEn: "Portuguese (Portugal)" },
  { code: "it", name: "Italiano", nameEn: "Italian" },
  { code: "hi", name: "हिन्दी", nameEn: "Hindi" },
  { code: "id", name: "Bahasa Indonesia", nameEn: "Indonesian" },
  { code: "vi", name: "Tiếng Việt", nameEn: "Vietnamese" },
  { code: "tr", name: "Türkçe", nameEn: "Turkish" },
  { code: "ru", name: "Русский", nameEn: "Russian" },
  { code: "ar-EG", name: "العربية (مصر)", nameEn: "Arabic (Egypt)" },
  { code: "ar-SA", name: "العربية (السعودية)", nameEn: "Arabic (Saudi Arabia)" },
  { code: "ar-AE", name: "العربية (الإمارات)", nameEn: "Arabic (UAE)" },
  { code: "bn", name: "বাংলা", nameEn: "Bengali" },
];

/** Built-in Grok voices that work on session.update. */
export const VOICES = [
  { id: "eve", label: "Eve", hint: "標準・はっきり" },
  { id: "ara", label: "Ara", hint: "落ち着いた" },
  { id: "rex", label: "Rex", hint: "低め・落ち着き" },
  { id: "leo", label: "Leo", hint: "明るめ" },
];

export function languageByCode(code) {
  return LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];
}

export function languageDisplayName(code) {
  return languageByCode(code).name;
}

export function languageEnglishName(code) {
  return languageByCode(code).nameEn;
}
