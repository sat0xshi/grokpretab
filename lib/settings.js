/**
 * Settings live in chrome.storage.local so every context can read them.
 * The xAI API key is stored only on this machine and is used solely to mint
 * ephemeral tokens against https://api.x.ai/v1/realtime/client_secrets.
 */

export const DEFAULTS = {
  apiKey: "",
  targetLanguage: "ja",
  voice: "eve",
  tabCaptions: true,
  captionSize: 32,
  duckLevel: 0.15,
  soundMuted: false,
};

export const CAPTION_SIZE_MIN = 16;
export const CAPTION_SIZE_MAX = 64;

/** Mid-run knobs that do not need a reconnect. */
export const LIVE_KEYS = ["duckLevel", "tabCaptions", "soundMuted"];

export async function loadSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export async function saveSettings(patch) {
  await chrome.storage.local.set(patch);
}

export function requireApiKey(settings) {
  const key = (settings.apiKey || "").trim();
  if (!key) {
    throw new Error("xAI API キーが未設定です。オプションで貼り付けてください。");
  }
  return key;
}
