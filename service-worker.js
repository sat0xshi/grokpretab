/**
 * Switchboard. Owns no audio and no socket.
 *
 * An MV3 service worker is torn down after ~30s idle, so nothing here holds
 * MediaStreams or WebSockets. Those live in the offscreen document.
 *
 * This file mints ephemeral tokens (fetch can send Authorization), creates the
 * tabCapture stream id, and creates the offscreen document.
 */

import { loadSettings, requireApiKey } from "./lib/settings.js";
import { mintEphemeralToken } from "./lib/ephemeral.js";

const OFFSCREEN_URL = "offscreen.html";
const PANEL_URL = "sidepanel.html";
const TAB_MARK = "💬 ";

chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel
    .setOptions({ tabId: tab.id, path: PANEL_URL, enabled: true })
    .catch((err) => console.warn("Could not enable the side panel:", err));
  chrome.sidePanel.open({ tabId: tab.id }).catch((err) => {
    console.warn("Could not open the side panel:", err);
  });
  onIconClick(tab.id).catch((err) => console.warn("Icon click:", err));
});

async function onIconClick(tabId) {
  await chrome.storage.session.set({ invokedTabId: tabId });
  await remarkTab(tabId);
  await adoptCaptionTab(tabId);
}

async function adoptCaptionTab(tabId) {
  const { running, captionTabId, captionStatus } = await chrome.storage.session.get([
    "running",
    "captionTabId",
    "captionStatus",
  ]);
  if (!running) return;
  const settings = await loadSettings();
  if (!settings.tabCaptions) return;
  const working = captionStatus === "ok";
  if (working && tabId === captionTabId) return;
  if (!(await injectCaptions(tabId, !working))) return;
  if (captionTabId != null && captionTabId !== tabId) {
    await chrome.tabs
      .sendMessage(captionTabId, { target: "captions", type: "teardown" })
      .catch(() => {});
  }
  await chrome.storage.session.set({ captionTabId: tabId });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== "sw") return false;
  handle(msg, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true;
});

async function handle(msg) {
  switch (msg.type) {
    case "start":
      return start(msg.tabId ?? null);
    case "stop":
      return stop();
    case "getState":
      return getState();
    case "caption":
      await sendToCaptions(msg.payload);
      return {};
    case "failed":
      await chrome.storage.session.set({ lastError: msg.detail || "" });
      return stop();
    case "live":
      if (await hasOffscreen()) await toOffscreen({ type: "live", patch: msg.patch });
      return {};
    case "mint": {
      const settings = await loadSettings();
      const minted = await mintEphemeralToken(requireApiKey(settings));
      return { expiresAt: minted.expiresAt };
    }
    default:
      throw new Error(`不明なメッセージ: ${msg.type}`);
  }
}

async function getState() {
  const {
    running = false,
    capturedTabId = null,
    captionStatus = null,
    lastError = null,
    runTabId = null,
    runTabTitle = "",
  } = await chrome.storage.session.get([
    "running",
    "capturedTabId",
    "captionStatus",
    "lastError",
    "runTabId",
    "runTabTitle",
  ]);
  let lines = [];
  if (running && (await hasOffscreen())) {
    const reply = await toOffscreen({ type: "history" }).catch(() => null);
    lines = reply?.lines || [];
  }
  return {
    running,
    capturedTabId,
    captionStatus,
    lastError,
    runTabId,
    runTabTitle,
    lines,
  };
}

async function targetTab(preferredId = null) {
  const { invokedTabId } = await chrome.storage.session.get("invokedTabId");
  for (const id of [preferredId, invokedTabId]) {
    if (id == null) continue;
    try {
      return await chrome.tabs.get(id);
    } catch {
      // closed
    }
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!active) throw new Error("対象タブが見つかりません。ツールバーアイコンをクリックしてください。");
  return active;
}

async function refuseSecondRun(panelTabId) {
  const { running, runTabId, runTabTitle } = await chrome.storage.session.get([
    "running",
    "runTabId",
    "runTabTitle",
  ]);
  if (!running || (runTabId != null && runTabId === panelTabId)) return;
  throw new Error(
    runTabTitle
      ? `すでに「${runTabTitle}」で通訳中です。同時に動かせるタブは 1 つです。`
      : "別のタブで通訳中です。同時に動かせるタブは 1 つです。"
  );
}

async function start(panelTabId = null) {
  await refuseSecondRun(panelTabId);
  const settings = await loadSettings();
  const apiKey = requireApiKey(settings);

  const minted = await mintEphemeralToken(apiKey);

  const tab = await targetTab(panelTabId);
  const tabId = tab.id;
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (err) {
    throw new Error(
      `このタブの音声を取れません。ツールバーの Grokpretab アイコンを、通訳したいタブの上でクリックしてから Start してください。（${err.message}）`
    );
  }

  await ensureOffscreen();
  const started = await toOffscreen({
    type: "start",
    apiKey,
    token: minted.token,
    streamId,
    settings,
  });
  if (!started.ok) throw new Error(started.error);

  await chrome.storage.session.set({
    running: true,
    capturedTabId: tabId,
    runTabId: tabId,
    runTabTitle: tab.title || "",
    captionStatus: null,
    lastError: null,
  });
  announceRun(tabId, tab.title || "");
  await markTab(tabId);
  await muteCapturedTab(tabId);
  await restorePageDuck(tabId);
  await ensureCaptionTab(settings, tabId);
  return { capturedTabId: tabId };
}

async function muteCapturedTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.storage.session.set({
      mutedTabId: tabId,
      mutedWasMuted: !!tab.mutedInfo?.muted,
    });
    if (!tab.mutedInfo?.muted) await chrome.tabs.update(tabId, { muted: true });
  } catch (err) {
    console.warn("Could not mute the tab:", err.message);
  }
}

async function restoreCapturedTab() {
  const { mutedTabId, mutedWasMuted } = await chrome.storage.session.get([
    "mutedTabId",
    "mutedWasMuted",
  ]);
  if (mutedTabId == null) return;
  if (!mutedWasMuted) {
    await chrome.tabs.update(mutedTabId, { muted: false }).catch(() => {});
  }
  await chrome.storage.session.set({ mutedTabId: null, mutedWasMuted: null });
}

async function restorePageDuck(tabId) {
  if (tabId == null) {
    const stored = await chrome.storage.session.get(["capturedTabId", "mutedTabId"]);
    tabId = stored.capturedTabId ?? stored.mutedTabId;
  }
  if (tabId == null) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        document.querySelectorAll("video, audio").forEach((el) => {
          if (el.dataset.gpOrigVol != null) {
            el.volume = Number(el.dataset.gpOrigVol);
          }
          delete el.dataset.gpOrigVol;
          delete el.dataset.gpDuck;
        });
      },
    });
  } catch (err) {
    console.warn("Could not restore page media volume:", err.message);
  }
}

function announceRun(runTabId, runTabTitle) {
  chrome.runtime.sendMessage({ target: "ui", type: "run", runTabId, runTabTitle }).catch(() => {});
}

async function markTab(tabId) {
  await chrome.storage.session.set({ markedTabId: tabId, tabMarkPrefix: TAB_MARK });
  await applyTabMark(tabId, TAB_MARK);
}

async function applyTabMark(tabId, prefix) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/tab-marker.js"] });
    await chrome.tabs.sendMessage(tabId, { target: "tabMark", type: "mark", prefix });
  } catch (err) {
    console.warn("Could not mark the tab:", err.message);
  }
}

async function remarkTab(tabId) {
  const { running, markedTabId, tabMarkPrefix } = await chrome.storage.session.get([
    "running",
    "markedTabId",
    "tabMarkPrefix",
  ]);
  if (!running || tabId !== markedTabId || !tabMarkPrefix) return;
  await applyTabMark(tabId, tabMarkPrefix);
}

async function ensureCaptionTab(settings, tabId) {
  if (!settings.tabCaptions) return reportCaptions("off");
  const existing = (await chrome.storage.session.get("captionTabId")).captionTabId;
  if (existing != null) {
    const { captionStatus } = await chrome.storage.session.get("captionStatus");
    if (captionStatus === "off") await reportCaptions("ok");
    return;
  }
  await chrome.storage.session.set({ captionTabId: tabId });
  await injectCaptions(tabId);
}

async function reportCaptions(status, detail = "") {
  const line = detail ? `${status}: ${detail}` : status;
  const { captionStatus } = await chrome.storage.session.get("captionStatus");
  if (captionStatus === line) return;
  await chrome.storage.session.set({ captionStatus: line });
  chrome.runtime.sendMessage({ target: "ui", type: "captions", status, detail }).catch(() => {});
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes.tabCaptions) return;
  const { running, runTabId } = await chrome.storage.session.get(["running", "runTabId"]);
  if (!running) return;
  if (changes.tabCaptions && !changes.tabCaptions.newValue) await clearCaptions();
  if (runTabId != null) await ensureCaptionTab(await loadSettings(), runTabId);
});

async function clearCaptions() {
  const { captionTabId } = await chrome.storage.session.get("captionTabId");
  if (captionTabId == null) return;
  await chrome.tabs
    .sendMessage(captionTabId, { target: "captions", type: "clear", direction: "tab" })
    .catch(() => {});
}

async function toOffscreen(message, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await chrome.runtime.sendMessage({ target: "offscreen", ...message });
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

async function stop() {
  if (await hasOffscreen()) {
    await toOffscreen({ type: "stop" }).catch(() => {});
    await chrome.offscreen.closeDocument();
  }
  await sendToCaptions({ type: "teardown" }).catch(() => {});
  const { markedTabId } = await chrome.storage.session.get("markedTabId");
  if (markedTabId != null) {
    await chrome.tabs
      .sendMessage(markedTabId, { target: "tabMark", type: "teardown" })
      .catch(() => {});
  }
  await restoreCapturedTab();
  await restorePageDuck();
  await chrome.storage.session.set({
    running: false,
    capturedTabId: null,
    runTabId: null,
    runTabTitle: "",
    captionTabId: null,
    captionRetryAt: 0,
    captionStatus: null,
    markedTabId: null,
    tabMarkPrefix: null,
  });
  announceRun(null, "");
  return {};
}

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
    justification:
      "Capture the current tab's audio, stream it to xAI Grok Voice, and play the spoken translation.",
  });
}

async function injectCaptions(tabId, reportFailure = true) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/captions.js"],
    });
    await reportCaptions("ok");
    return true;
  } catch (err) {
    console.warn("Captions unavailable on this page:", err.message);
    if (reportFailure) await reportCaptions("unavailable", explainInjection(err.message));
    return false;
  }
}

function explainInjection(message) {
  if (/chrome:\/\/ URL|chrome-untrusted|extensions gallery/i.test(message)) {
    return "Chrome の内部ページには字幕を出せません。動画などの通常のサイトでアイコンをクリックしてください。";
  }
  if (!/cannot access|request permission|cannot be scripted/i.test(message)) return message;
  return "このページに字幕を出すには、そのタブでツールバーアイコンをもう一度クリックしてください。";
}

const REINJECT_INTERVAL_MS = 3000;

async function sendToCaptions(payload) {
  const { captionTabId } = await chrome.storage.session.get("captionTabId");
  if (captionTabId == null) return;
  const message = { target: "captions", ...payload };
  try {
    await chrome.tabs.sendMessage(captionTabId, message);
  } catch {
    if (!(await reinjectDue())) return;
    if (!(await injectCaptions(captionTabId))) return;
    try {
      await chrome.tabs.sendMessage(captionTabId, message);
    } catch (err) {
      await reportCaptions("undelivered", err.message);
    }
  }
}

async function reinjectDue() {
  const { captionRetryAt = 0 } = await chrome.storage.session.get("captionRetryAt");
  const now = Date.now();
  if (now - captionRetryAt < REINJECT_INTERVAL_MS) return false;
  await chrome.storage.session.set({ captionRetryAt: now });
  return true;
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { captionTabId, runTabId } = await chrome.storage.session.get(["captionTabId", "runTabId"]);
  if (tabId === captionTabId) await chrome.storage.session.set({ captionTabId: null });
  if (tabId === runTabId) await stop();
});
