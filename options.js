import { DEFAULTS, CAPTION_SIZE_MIN, CAPTION_SIZE_MAX, loadSettings, saveSettings } from "./lib/settings.js";
import { LANGUAGES, VOICES } from "./lib/languages.js";
import { mintEphemeralToken } from "./lib/ephemeral.js";

const el = (id) => document.getElementById(id);

init();

async function init() {
  const settings = await loadSettings();
  fillSelect("targetLanguage", LANGUAGES.map((l) => [l.code, `${l.name} · ${l.nameEn}`]));
  fillSelect("voice", VOICES.map((v) => [v.id, `${v.label}（${v.hint}）`]));
  el("apiKey").value = settings.apiKey || "";
  el("targetLanguage").value = settings.targetLanguage || DEFAULTS.targetLanguage;
  el("voice").value = settings.voice || DEFAULTS.voice;
  el("tabCaptions").checked = settings.tabCaptions !== false;
  setRange("duckLevel", Math.round((settings.duckLevel ?? DEFAULTS.duckLevel) * 100), "%");
  setRange(
    "captionSize",
    clamp(settings.captionSize ?? DEFAULTS.captionSize, CAPTION_SIZE_MIN, CAPTION_SIZE_MAX),
    "px"
  );

  el("saveKey").addEventListener("click", saveKey);
  el("testKey").addEventListener("click", testKey);
  el("apiKey").addEventListener("change", saveKey);
  el("targetLanguage").addEventListener("change", (e) => saveSettings({ targetLanguage: e.target.value }));
  el("voice").addEventListener("change", (e) => saveSettings({ voice: e.target.value }));
  el("tabCaptions").addEventListener("change", (e) => saveSettings({ tabCaptions: e.target.checked }));
  el("duckLevel").addEventListener("input", (e) => {
    setRange("duckLevel", e.target.value, "%");
    saveSettings({ duckLevel: Number(e.target.value) / 100 });
  });
  el("captionSize").addEventListener("input", (e) => {
    setRange("captionSize", e.target.value, "px");
    saveSettings({ captionSize: Number(e.target.value) });
  });
}

function fillSelect(id, pairs) {
  const select = el(id);
  select.replaceChildren();
  for (const [value, label] of pairs) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  }
}

function setRange(id, value, suffix) {
  el(id).value = String(value);
  el(`${id}Out`).textContent = `${value}${suffix}`;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, Number(n) || min));
}

async function saveKey() {
  const apiKey = el("apiKey").value.trim();
  await saveSettings({ apiKey });
  status("キーを保存しました。", true);
}

async function testKey() {
  const apiKey = el("apiKey").value.trim();
  if (!apiKey) {
    status("キーが空です。", false);
    return;
  }
  await saveSettings({ apiKey });
  status("一時トークンを発行しています…", true);
  try {
    const minted = await mintEphemeralToken(apiKey);
    const until = minted.expiresAt
      ? new Date(minted.expiresAt * 1000).toLocaleTimeString()
      : "期限あり";
    status(`キーは使えます。一時トークンを発行できました（${until} まで）。`, true);
  } catch (err) {
    status(err.message, false);
  }
}

function status(text, ok) {
  const node = el("keyStatus");
  node.hidden = false;
  node.textContent = text;
  node.className = ok ? "ok" : "note warn";
}
