import { DEFAULTS, LIVE_KEYS, loadSettings, saveSettings } from "./lib/settings.js";
import { LANGUAGES, VOICES } from "./lib/languages.js";

const el = (id) => document.getElementById(id);

let settings = { ...DEFAULTS };
let running = false;
let myTabId = null;
let runTabId = null;
let runTabTitle = "";
const openLines = new Map();

init();

async function init() {
  settings = await loadSettings();
  const myTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  myTabId = myTab?.id ?? null;
  fillSelects();
  bind();
  render();
  const state = await send({ type: "getState" });
  running = !!state?.running;
  restore(state);
  render();
}

function fillSelects() {
  const lang = el("targetLanguage");
  lang.replaceChildren();
  for (const item of LANGUAGES) {
    const opt = document.createElement("option");
    opt.value = item.code;
    opt.textContent = `${item.name} · ${item.nameEn}`;
    lang.appendChild(opt);
  }
  const voice = el("voice");
  voice.replaceChildren();
  for (const item of VOICES) {
    const opt = document.createElement("option");
    opt.value = item.id;
    opt.textContent = `${item.label}（${item.hint}）`;
    voice.appendChild(opt);
  }
}

function bind() {
  el("targetLanguage").addEventListener("change", async (e) => {
    settings.targetLanguage = e.target.value;
    await saveSettings({ targetLanguage: settings.targetLanguage });
    if (running && isOwner()) restartHint();
  });
  el("voice").addEventListener("change", async (e) => {
    settings.voice = e.target.value;
    await saveSettings({ voice: settings.voice });
    if (running && isOwner()) restartHint();
  });
  el("tabCaptions").addEventListener("change", async (e) => {
    settings.tabCaptions = e.target.checked;
    await saveSettings({ tabCaptions: settings.tabCaptions });
    patchLive({ tabCaptions: settings.tabCaptions });
  });
  el("duckLevel").addEventListener("input", async (e) => {
    settings.duckLevel = Number(e.target.value) / 100;
    el("duckLevelOut").textContent = `${e.target.value}%`;
    await saveSettings({ duckLevel: settings.duckLevel });
    patchLive({ duckLevel: settings.duckLevel });
  });
  el("toggle").addEventListener("click", onToggle);
  el("soundMute").addEventListener("click", async () => {
    settings.soundMuted = !settings.soundMuted;
    await saveSettings({ soundMuted: settings.soundMuted });
    patchLive({ soundMuted: settings.soundMuted });
    render();
  });
  el("optionsLink").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
  chrome.runtime.onMessage.addListener(onMessage);
}

function restartHint() {
  el("captionNote").hidden = false;
  el("captionNote").textContent = "言語や声の変更は、Stop してから Start し直すと反映されます。";
}

function patchLive(patch) {
  const live = {};
  for (const key of LIVE_KEYS) {
    if (key in patch) live[key] = patch[key];
  }
  if (!Object.keys(live).length) return;
  chrome.runtime.sendMessage({ target: "sw", type: "live", patch: live }).catch(() => {});
}

function restore(state) {
  runTabId = state?.runTabId ?? null;
  runTabTitle = state?.runTabTitle || "";
  if (state?.lastError) showError(state.lastError);
  if (state?.captionStatus && state.captionStatus !== "ok" && state.captionStatus !== "off") {
    const [, detail] = String(state.captionStatus).split(/:\s*/, 2);
    el("captionNote").hidden = false;
    el("captionNote").textContent = detail || state.captionStatus;
  }
  const box = el("transcript");
  box.replaceChildren();
  for (const line of state?.lines || []) {
    const node = appendLine(line);
    if (line.open) openLines.set(`${line.direction}:${line.side}`, node);
  }
  if (!box.children.length) showEmpty();
  box.scrollTop = box.scrollHeight;
}

function onMessage(msg) {
  if (msg?.target !== "ui") return;
  if (msg.type === "state") {
    running = !!msg.running;
    if (!running) {
      runTabId = null;
      runTabTitle = "";
    }
    render();
    return;
  }
  if (msg.type === "run") {
    runTabId = msg.runTabId ?? null;
    runTabTitle = msg.runTabTitle || "";
    render();
    return;
  }
  if (msg.type === "status") {
    setStatus(msg.status, msg.detail);
    return;
  }
  if (msg.type === "error") {
    showError(msg.detail);
    running = false;
    render();
    return;
  }
  if (msg.type === "captions") {
    if (msg.status === "ok" || msg.status === "off") {
      if (!el("captionNote").textContent.includes("言語や声")) el("captionNote").hidden = true;
      return;
    }
    el("captionNote").hidden = false;
    el("captionNote").textContent = msg.detail || msg.status;
    return;
  }
  if (msg.type === "trace") {
    el("captionNote").hidden = false;
    el("captionNote").textContent = `Grok: ${msg.detail}`;
    return;
  }
  if (msg.type === "transcript") {
    hideEmpty();
    const key = `${msg.direction}:${msg.side}`;
    let node = openLines.get(key);
    if (!node) {
      node = appendLine(msg);
      openLines.set(key, node);
    } else {
      node.textContent = msg.text;
    }
    if (msg.finished) openLines.delete(key);
    else node.classList.add("open");
    el("transcript").scrollTop = el("transcript").scrollHeight;
    return;
  }
  if (msg.type === "turnComplete") {
    for (const [key, node] of [...openLines]) {
      if (key.startsWith(`${msg.direction}:`)) {
        node.classList.remove("open");
        openLines.delete(key);
      }
    }
  }
}

async function onToggle() {
  hideError();
  if (running) {
    await send({ type: "stop" });
    running = false;
    render();
    return;
  }
  if (!(settings.apiKey || "").trim()) {
    showNext("xAI API キーがまだありません。オプションに貼り付けてください。");
    return;
  }
  try {
    el("toggle").disabled = true;
    setStatus("connecting");
    const res = await send({ type: "start", tabId: myTabId });
    if (!res?.ok) throw new Error(res?.error || "開始に失敗しました");
    running = true;
    runTabId = myTabId;
    hideNext();
  } catch (err) {
    showError(err.message);
    setStatus("disconnected");
  } finally {
    el("toggle").disabled = false;
    render();
  }
}

function isOwner() {
  return !running || runTabId == null || runTabId === myTabId;
}

function render() {
  el("targetLanguage").value = settings.targetLanguage;
  el("voice").value = settings.voice;
  el("tabCaptions").checked = settings.tabCaptions;
  el("duckLevel").value = String(Math.round((settings.duckLevel ?? 0.15) * 100));
  el("duckLevelOut").textContent = `${el("duckLevel").value}%`;
  el("soundMute").setAttribute("aria-pressed", String(!!settings.soundMuted));
  el("soundMute").textContent = settings.soundMuted ? "通訳音声オフ" : "通訳音声オン";

  const owner = isOwner();
  el("targetLanguage").disabled = running && !owner;
  el("voice").disabled = running && !owner;
  el("tabCaptions").disabled = running && !owner;
  el("duckLevel").disabled = running && !owner;
  el("soundMute").disabled = running && !owner;

  if (running && !owner) {
    el("elsewhereNote").hidden = false;
    el("elsewhereNote").textContent = runTabTitle
      ? `「${runTabTitle}」で通訳中です。Stop はこのタブからもできます。`
      : "別のタブで通訳中です。Stop はこのタブからもできます。";
  } else {
    el("elsewhereNote").hidden = true;
  }

  if (!(settings.apiKey || "").trim()) {
    showNext("xAI API キーがまだありません。オプションに貼り付けてください。");
  } else if (!running) {
    hideNext();
  }

  el("toggle").textContent = running ? "Stop" : "Start";
  el("toggle").classList.toggle("stop", running);
  if (!running) setStatus("disconnected");
}

function setStatus(status, detail) {
  const dot = el("statusDot");
  const text = el("statusText");
  const map = {
    connected: [detail || "接続中", ""],
    hearing: ["タブ音声を受信中", ""],
    speaking: ["通訳を再生中", ""],
    connecting: ["接続しています…", "connecting"],
    reconnecting: [detail || "再接続しています…", "connecting"],
    disconnected: ["待機中", "disconnected"],
  };
  const [label, cls] = map[status] || [detail || status, ""];
  text.textContent = label;
  dot.className = `dot ${cls || (status === "connected" ? "" : "disconnected")}`;
}

function showError(message) {
  el("error").hidden = false;
  el("error").textContent = message;
}

function hideError() {
  el("error").hidden = true;
  el("error").textContent = "";
}

function showNext(message) {
  const box = el("nextStep");
  box.hidden = false;
  if (box.dataset.msg === message) return;
  box.dataset.msg = message;
  box.replaceChildren(document.createTextNode(message + " "));
  const a = document.createElement("a");
  a.href = "#";
  a.textContent = "オプションを開く";
  a.addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
  box.appendChild(a);
}

function hideNext() {
  if ((settings.apiKey || "").trim()) {
    el("nextStep").hidden = true;
    el("nextStep").replaceChildren();
    delete el("nextStep").dataset.msg;
  }
}

function appendLine(line) {
  hideEmpty();
  const div = document.createElement("div");
  div.className = `line ${line.side}${line.open ? " open" : ""}`;
  div.dir = "auto";
  div.textContent = line.text;
  el("transcript").appendChild(div);
  return div;
}

function showEmpty() {
  if (el("empty")) return;
  const p = document.createElement("p");
  p.id = "empty";
  p.className = "empty";
  p.textContent = "ここに原文と訳文が流れます。";
  el("transcript").appendChild(p);
}

function hideEmpty() {
  el("empty")?.remove();
}

async function send(message) {
  return chrome.runtime.sendMessage({ target: "sw", ...message });
}
