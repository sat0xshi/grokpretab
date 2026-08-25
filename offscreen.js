/**
 * Engine: tab capture, Grok Voice socket, playback, and ducking.
 *
 * An MV3 service worker cannot hold MediaStreams or WebSockets. This offscreen
 * document is created with USER_MEDIA + AUDIO_PLAYBACK so the run survives
 * the panel being closed.
 *
 *   tabStream ─┬─► ctxPass (native) ─► duckGain ─► speakers
 *              └─► ctxUp (16 kHz) ─► recorder ─► Grok Voice
 *   Grok audio ──► ctxDown (24 kHz) ─► player ─► speakers
 */

import { mintEphemeralToken } from "./lib/ephemeral.js";
import { GrokSession, UPLINK_RATE, DOWNLINK_RATE } from "./lib/grok-session.js";
import { LIVE_KEYS } from "./lib/settings.js";
import { floatToPcm16 } from "./lib/pcm.js";

const DUCK_RAMP_SEC = 0.12;
const VOICE_RELEASE_SEC = 0.4;
const HISTORY_LIMIT = 200;
const RECONNECT_MAX = 4;

const state = {
  settings: null,
  apiKey: null,
  token: null,
  ctxPass: null,
  ctxUp: null,
  ctxDown: null,
  duckGain: null,
  tabStream: null,
  session: null,
  player: null,
  recorder: null,
  playoutEndsAt: 0,
  duckTimer: null,
  ducked: false,
  lines: [],
  acc: { input: "", output: "" },
  openHistory: new Map(),
  active: false,
  failed: false,
  reconnecting: false,
  reconnectCount: 0,
  heardSpeech: false,
  hearTimer: null,
  forceTimer: null,
};

let contextsReady = null;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return false;
  const done = (result) => sendResponse({ ok: true, ...result });
  const fail = (err) => sendResponse({ ok: false, error: String(err?.message || err) });
  if (msg.type === "start") start(msg).then(done).catch(fail);
  else if (msg.type === "stop") stop().then(done).catch(fail);
  else if (msg.type === "live") {
    try {
      applyLive(msg.patch);
      done({});
    } catch (err) {
      fail(err);
    }
  } else if (msg.type === "history") done({ lines: history() });
  else return false;
  return true;
});

function applyLive(patch = {}) {
  if (!state.settings) return;
  for (const key of LIVE_KEYS) {
    if (key in patch) state.settings[key] = patch[key];
  }
  if ("duckLevel" in patch) applyDuck(state.ducked, true);
  if (patch.soundMuted) dropQueuedVoice();
}

function dropQueuedVoice() {
  state.player?.port.postMessage({ command: "endOfAudio" });
  state.playoutEndsAt = 0;
}

async function start({ apiKey, token, streamId, settings }) {
  await ensureContexts();
  await stop();
  state.settings = settings;
  state.apiKey = apiKey;
  state.token = token;
  state.failed = false;
  state.reconnectCount = 0;
  state.lines = [];
  state.acc = { input: "", output: "" };
  state.openHistory = new Map();

  try {
    if (!streamId) throw new Error("タブ音声の stream id がありません。ツールバーアイコンをクリックしてから Start してください。");
    state.tabStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
      },
    });
    startPassthrough(state.tabStream);
    await unlockAudio();
    await openSession(token);
    watchForTabAudio();
  } catch (err) {
    await stop();
    throw err;
  }

  startDuckLoop();
  state.active = true;
  post({ type: "state", running: true });
}

async function openSession(token) {
  const player = makePlayer(state.ctxDown);
  const session = new GrokSession({
    token,
    settings: state.settings,
    onStatus: (status, detail) => post({ type: "status", status, detail }),
    onEvent: (ev) => onEvent(ev, player),
  });
  state.player = player;
  state.session = session;
  await session.open();

  const node = makeRecorder(state.tabStream, (pcm, rms) => {
    const silent = rms < 0.008;
    if (!silent) {
      state.heardSpeech = true;
      post({ type: "status", status: "hearing" });
    }
    session.send(pcm, { silent });
  });
  state.recorder = node;
  startForceTurns();
}

function onEvent(ev, player) {
  if (ev.type === "committed") {
    return;
  }
  if (ev.type === "speechStarted") {
    state.heardSpeech = true;
    post({ type: "status", status: "hearing" });
    return;
  }
  if (ev.type === "trace") {
    post({ type: "trace", detail: ev.detail });
    return;
  }
  if (ev.type === "speechStopped") {
    return;
  }
  if (ev.type === "audio") {
    state.heardSpeech = true;
    if (state.settings?.soundMuted) return;
    resume(state.ctxDown);
    const copy = ev.buffer.slice ? ev.buffer.slice(0) : ev.buffer;
    try {
      player.port.postMessage(copy, copy.byteLength ? [copy] : []);
    } catch {
      player.port.postMessage(copy);
    }
    noteVoiceAudio(copy.byteLength || 0);
    applyDuck(true);
    post({ type: "status", status: "speaking" });
    return;
  }
  if (ev.type === "error") {
    post({ type: "error", detail: ev.detail });
    return;
  }
  if (ev.type === "closed") {
    reconnect(ev.reason);
    return;
  }
  if (ev.type === "turnComplete") {
    endTurn();
    setTimeout(() => state.session?.forceTurn(), 400);
    return;
  }
  if (ev.type === "input" || ev.type === "output") {
    state.acc[ev.type] = ev.replace ? ev.text : state.acc[ev.type] + ev.text;
    const text = state.acc[ev.type];
    if (ev.finished) state.acc[ev.type] = "";
    post({
      type: "transcript",
      direction: "tab",
      side: ev.type,
      text,
      finished: !!ev.finished,
    });
  }
}

function endTurn() {
  state.acc.input = "";
  state.acc.output = "";
  post({ type: "turnComplete", direction: "tab" });
}

async function reconnect(reason) {
  if (!state.active || state.failed || state.reconnecting) return;
  if (state.reconnectCount >= RECONNECT_MAX) {
    failRun(reason || "Grok Voice との接続が切れ、再接続をあきらめました。");
    return;
  }
  state.reconnecting = true;
  state.reconnectCount += 1;
  post({
    type: "status",
    status: "reconnecting",
    detail: `再接続しています（${state.reconnectCount}/${RECONNECT_MAX}）…`,
  });
  try {
    state.session?.close();
    state.recorder?.disconnect();
    state.player?.disconnect();
    state.session = null;
    state.recorder = null;
    state.player = null;
    const minted = await mintEphemeralToken(state.apiKey);
    state.token = minted.token;
    await openSession(minted.token);
    post({ type: "status", status: "connected" });
  } catch (err) {
    failRun(err?.message || reason);
  } finally {
    state.reconnecting = false;
  }
}

function failRun(detail) {
  if (!state.active || state.failed) return;
  state.failed = true;
  post({ type: "error", detail });
  chrome.runtime.sendMessage({ target: "sw", type: "failed", detail }).catch(() => {});
}

function startForceTurns() {
  if (state.forceTimer) return;
  const kick = () => {
    if (!state.active || !state.session) return;
    state.session.forceTurn();
  };
  state.forceTimer = setTimeout(() => {
    kick();
    state.forceTimer = setInterval(kick, 2200);
  }, 1800);
}

function watchForTabAudio() {
  state.heardSpeech = false;
  clearTimeout(state.hearTimer);
  state.hearTimer = setTimeout(() => {
    if (!state.active || state.heardSpeech) return;
    post({
      type: "status",
      status: "connected",
      detail: "接続はできてるが、タブ音声が届いていない。動画タブの上でアイコンをクリックしたか、翻訳先と違う言語の動画かを確認して。",
    });
  }, 8000);
}

async function unlockAudio() {
  for (const ctx of [state.ctxUp, state.ctxDown, state.ctxPass]) {
    if (!ctx) continue;
    try {
      if (ctx.state !== "running") await ctx.resume();
    } catch {
      // offscreen may still refuse until the next frame
    }
  }
}

function startPassthrough(stream) {
  state.ctxPass = new AudioContext();
  resume(state.ctxPass);
  state.duckGain = state.ctxPass.createGain();
  state.duckGain.gain.value = passthroughLevel();
  state.ctxPass.createMediaStreamSource(stream).connect(state.duckGain);
  state.duckGain.connect(state.ctxPass.destination);
}

function makeRecorder(stream, onPcm) {
  const ctx = state.ctxUp;
  const node = new AudioWorkletNode(ctx, "pcm-recorder-processor", {
    channelCount: 1,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
  });
  node.port.onmessage = (event) => {
    const samples = event.data;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
    onPcm(floatToPcm16(samples), rms);
  };
  // Worklets do not run unless they are in a live graph.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  return node;
}

function makePlayer(ctx) {
  const node = new AudioWorkletNode(ctx, "pcm-player-processor");
  node.connect(ctx.destination);
  return node;
}

function noteVoiceAudio(byteLength) {
  const seconds = byteLength / 2 / DOWNLINK_RATE;
  const now = performance.now() / 1000;
  state.playoutEndsAt = Math.max(state.playoutEndsAt || 0, now) + seconds;
}

function speaking() {
  return performance.now() / 1000 < state.playoutEndsAt + VOICE_RELEASE_SEC;
}

function passthroughLevel() {
  let level = Number(state.settings?.duckLevel ?? 0.15);
  if (level > 1) level = level / 100;
  return Math.min(1, Math.max(0, level));
}

function startDuckLoop() {
  applyDuck(true, true);
  clearInterval(state.duckTimer);
  state.duckTimer = setInterval(() => applyDuck(true, true), 800);
}

function applyDuck(_shouldDuck, _force = false) {
  if (!state.duckGain || !state.ctxPass) return;
  const level = passthroughLevel();
  const gain = state.duckGain.gain;
  gain.cancelScheduledValues(state.ctxPass.currentTime);
  gain.value = level;
  state.ducked = true;
}

async function stop() {
  clearInterval(state.duckTimer);
  clearTimeout(state.hearTimer);
  clearTimeout(state.forceTimer);
  clearInterval(state.forceTimer);
  state.duckTimer = null;
  state.hearTimer = null;
  state.forceTimer = null;
  state.session?.close();
  state.session = null;
  if (state.recorder) {
    state.recorder.port.onmessage = null;
    state.recorder.disconnect();
    state.recorder = null;
  }
  state.player?.disconnect();
  state.player = null;
  state.tabStream?.getTracks().forEach((t) => t.stop());
  state.tabStream = null;
  if (state.ctxPass) {
    await state.ctxPass.close().catch(() => {});
    state.ctxPass = null;
    state.duckGain = null;
  }
  state.playoutEndsAt = 0;
  state.ducked = false;
  state.apiKey = null;
  state.token = null;
  if (state.active) post({ type: "state", running: false });
  state.active = false;
  state.reconnecting = false;
}

function resume(ctx) {
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
}

function post(payload) {
  noteLine(payload);
  chrome.runtime.sendMessage({ target: "ui", ...payload }).catch(() => {});
  const perDirection =
    (payload.type === "transcript" && payload.side === "output") ||
    payload.type === "turnComplete";
  if (perDirection && !state.settings?.tabCaptions) return;
  if (perDirection || payload.type === "state") {
    chrome.runtime.sendMessage({ target: "sw", type: "caption", payload }).catch(() => {});
  }
}

function noteLine(payload) {
  if (payload.type === "turnComplete") {
    state.openHistory.clear();
    return;
  }
  if (payload.type !== "transcript") return;
  const { side, text, finished } = payload;
  let line = state.openHistory.get(side);
  if (!line) {
    line = { direction: "tab", side, text };
    state.lines.push(line);
    if (state.lines.length > HISTORY_LIMIT) state.lines.shift();
    state.openHistory.set(side, line);
  }
  line.text = text;
  if (finished) state.openHistory.delete(side);
}

function history() {
  const open = new Set(state.openHistory.values());
  return state.lines.map((line) => ({ ...line, open: open.has(line) }));
}

function ensureContexts() {
  if (!contextsReady) {
    contextsReady = initContexts().catch((err) => {
      contextsReady = null;
      throw err;
    });
  }
  return contextsReady;
}

async function initContexts() {
  state.ctxUp = new AudioContext({ sampleRate: UPLINK_RATE });
  state.ctxDown = new AudioContext({ sampleRate: DOWNLINK_RATE });
  resume(state.ctxUp);
  resume(state.ctxDown);
  await state.ctxUp.audioWorklet.addModule("audio/pcm-recorder-processor.js");
  await state.ctxDown.audioWorklet.addModule("audio/pcm-player-processor.js");
}
