/**
 * One WebSocket to xAI Grok Speech-to-Speech.
 *
 * Browser / extension clients cannot set WebSocket headers. Auth is:
 *   new WebSocket(url, [`xai-client-secret.${ephemeralToken}`])
 * The API key is used only to mint that token (see lib/ephemeral.js).
 *
 * Docs: https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech
 */

import { buildInterpreterInstructions } from "./instructions.js";
import { arrayToBase64, base64ToArray, extractAudioBase64, extractTranscriptText } from "./pcm.js";

export const MODEL = "grok-voice-latest";
export const REALTIME_URL = `wss://api.x.ai/v1/realtime?model=${MODEL}`;

export const UPLINK_RATE = 24000;
export const DOWNLINK_RATE = 24000;

const UPLINK_CHUNK_MS = 80;
const UPLINK_CHUNK_BYTES = Math.round((UPLINK_RATE * 2 * UPLINK_CHUNK_MS) / 1000);

export function buildSessionUpdate(settings) {
  const voice = (settings.voice || "eve").toLowerCase();
  const target = settings.targetLanguage || "ja";
  return {
    type: "session.update",
    session: {
      voice,
      instructions: buildInterpreterInstructions(target),
      reasoning: { effort: "none" },
      // Must be null at this level. { type: null } is ignored and VAD stays on.
      turn_detection: null,
      audio: {
        input: {
          format: { type: "audio/pcm", rate: UPLINK_RATE },
          transport: "json",
          transcription: {
            model: "grok-transcribe",
          },
        },
        output: {
          format: { type: "audio/pcm", rate: DOWNLINK_RATE },
          transport: "json",
        },
      },
    },
  };
}

export function websocketProtocols(token) {
  return [`xai-client-secret.${token}`];
}

export class GrokSession {
  /**
   * @param {object} opts
   * @param {string} opts.token
   * @param {object} opts.settings
   * @param {(ev: object) => void} opts.onEvent
   * @param {(status: string, detail?: string) => void} [opts.onStatus]
   */
  constructor({ token, settings, onEvent, onStatus }) {
    this._token = token;
    this._settings = settings;
    this._onEvent = onEvent || (() => {});
    this._onStatus = onStatus || (() => {});
    this._ws = null;
    this._closed = false;
    this._ready = false;
    this._pending = [];
    this._pendingBytes = 0;
    this._settleOpen = null;
    this._early = [];
    this._readyTimer = null;
    this._responseOpen = false;
    this._sentSinceCommit = 0;
    this._heardSinceCommit = 0;
    this._commitPending = false;
    this._responseTimer = null;
    this._backlog = [];
    this._backlogBytes = 0;
  }

  get ready() {
    return this._ready && !!this._ws && this._ws.readyState === WebSocket.OPEN;
  }

  open() {
    this._closed = false;
    this._onStatus("connecting");
    return new Promise((resolve, reject) => {
      this._settleOpen = (err) => {
        this._settleOpen = null;
        if (err) reject(err);
        else resolve(this);
      };

      const ws = new WebSocket(REALTIME_URL, websocketProtocols(this._token));
      ws.binaryType = "arraybuffer";
      this._ws = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify(buildSessionUpdate(this._settings)));
      };

      ws.onmessage = async (event) => {
        if (event.data instanceof ArrayBuffer) {
          this._onEvent({ type: "audio", buffer: event.data });
          return;
        }
        const msg = await parseFrame(event.data);
        if (!msg) return;
        this._dispatch(msg);
      };

      ws.onerror = () => {};

      ws.onclose = (event) => {
        this._ws = null;
        this._ready = false;
        const reason = closeReason(event);
        if (this._settleOpen) this._settleOpen(new Error(reason));
        else if (!this._closed) this._onEvent({ type: "closed", code: event.code, reason });
      };
    });
  }

  _markReady() {
    if (this._ready) return;
    clearTimeout(this._readyTimer);
    this._readyTimer = null;
    this._responseOpen = false;
    this._ready = true;
    this._onStatus("connected");
    this._settleOpen?.(null);
    if (this._early.length) {
      for (const buf of this._early) this.send(buf);
      this._early = [];
    }
  }

  _dispatch(msg) {
    const type = msg.type || "";

    if (type === "ping") {
      try { this._ws?.send(JSON.stringify({ type: "pong" })); } catch {}
      return;
    }

    if (type && !type.endsWith(".delta")) {
      this._onEvent({ type: "trace", detail: type });
    }

    if (type === "error") {
      const detail = msg.error?.message || msg.message || "Grok Voice がエラーを返しました";
      this._responseOpen = false;
      this._onEvent({ type: "error", detail });
      return;
    }

    if (type === "response.created") {
      this._responseOpen = true;
      this._commitPending = false;
      this._armResponseWatch();
      return;
    }

    if (type === "session.created") {
      // session.update is already in flight from onopen. If the server never
      // echoes session.updated, still go live so tab audio is not dropped.
      if (!this._readyTimer) {
        this._readyTimer = setTimeout(() => this._markReady(), 1500);
      }
      return;
    }

    if (type === "session.updated") {
      const vad = msg.session?.turn_detection;
      const vadType = vad == null ? "off" : vad.type || JSON.stringify(vad);
      this._onEvent({ type: "trace", detail: `session.updated vad=${vadType}` });
      this._markReady();
      return;
    }

    if (type === "input_audio_buffer.committed") {
      this._commitPending = false;
      this._onEvent({ type: "committed" });
      setTimeout(() => this._requestResponse(), 150);
      return;
    }

    if (type === "input_audio_buffer.speech_started") {
      this._onEvent({ type: "speechStarted" });
      return;
    }

    if (type === "input_audio_buffer.speech_stopped") {
      this._onEvent({ type: "speechStopped" });
      return;
    }

    if (
      type === "conversation.item.input_audio_transcription.updated" ||
      type === "conversation.item.input_audio_transcription.completed" ||
      type === "conversation.item.input_audio_transcription.delta"
    ) {
      const text = extractTranscriptText(msg);
      if (text) {
        this._onEvent({
          type: "input",
          text,
          finished: type.endsWith(".completed"),
          replace: type.endsWith(".updated") || type.endsWith(".completed"),
        });
      }
      return;
    }

    if (
      type === "response.output_audio.delta" ||
      type === "response.audio.delta" ||
      type === "response.output_audio.delta.delta"
    ) {
      const b64 = extractAudioBase64(msg);
      if (b64) this._onEvent({ type: "audio", buffer: base64ToArray(b64) });
      return;
    }

    if (
      type === "response.output_audio_transcript.delta" ||
      type === "response.audio_transcript.delta" ||
      type === "response.output_text.delta" ||
      type === "response.text.delta"
    ) {
      const text = extractTranscriptText(msg);
      if (text) this._onEvent({ type: "output", text, finished: false, replace: false });
      return;
    }

    if (
      type === "response.output_audio_transcript.done" ||
      type === "response.audio_transcript.done"
    ) {
      const text = extractTranscriptText(msg);
      if (text) this._onEvent({ type: "output", text, finished: true, replace: true });
      return;
    }

    if (type === "response.output_audio.done") {
      return;
    }
    if (type === "response.done") {
      this._responseOpen = false;
      this._commitPending = false;
      clearTimeout(this._responseTimer);
      this._flushBacklog();
      this._onEvent({ type: "turnComplete" });
      return;
    }

  }

  /**
   * VAD is off. Cut a turn ourselves: commit whatever we have heard, then
   * ask Grok to speak the translation. Skip empty / silent windows so it
   * does not recite the system prompt.
   */
  forceTurn() {
    if (!this.ready || this._responseOpen || this._commitPending) return false;
    this.flush();
    const minHeard = UPLINK_RATE * 2 * 0.4;
    if (this._heardSinceCommit < minHeard) {
      if (this._sentSinceCommit > 0) {
        try {
          this._ws.send(JSON.stringify({ type: "input_audio_buffer.clear" }));
        } catch {}
      }
      this._sentSinceCommit = 0;
      this._heardSinceCommit = 0;
      return false;
    }
    this._commitPending = true;
    try {
      this._ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    } catch {
      this._commitPending = false;
      return false;
    }
    this._sentSinceCommit = 0;
    this._heardSinceCommit = 0;
    this._onEvent({ type: "trace", detail: "forceTurn" });
    return true;
  }

  _requestResponse() {
    if (!this.ready || this._responseOpen) return;
    try {
      this._ws.send(JSON.stringify({ type: "response.create" }));
    } catch {
      return;
    }
    this._armResponseWatch();
  }

  _armResponseWatch() {
    clearTimeout(this._responseTimer);
    this._responseTimer = setTimeout(() => {
      this._responseOpen = false;
      this._commitPending = false;
      this._flushBacklog();
    }, 8000);
  }

  send(pcmBuffer, { silent = false } = {}) {
    if (!pcmBuffer || !pcmBuffer.byteLength) return;
    if (!this.ready) {
      this._early.push(pcmBuffer);
      return;
    }
    // Continuous video barges in and cancels the translation mid-response.
    if (this._responseOpen || this._commitPending) {
      if (!silent) this._park(pcmBuffer);
      return;
    }
    this._pending.push(new Uint8Array(pcmBuffer));
    this._pendingBytes += pcmBuffer.byteLength;
    if (!silent) this._heardSinceCommit += pcmBuffer.byteLength;
    if (this._pendingBytes >= UPLINK_CHUNK_BYTES) this.flush();
  }

  _park(pcmBuffer) {
    const bytes = new Uint8Array(pcmBuffer);
    this._backlog.push(bytes);
    this._backlogBytes += bytes.byteLength;
    const limit = UPLINK_RATE * 2 * 3;
    while (this._backlogBytes > limit && this._backlog.length) {
      this._backlogBytes -= this._backlog.shift().byteLength;
    }
  }

  _flushBacklog() {
    if (!this._backlog.length) return;
    for (const part of this._backlog) {
      this._pending.push(part);
      this._pendingBytes += part.byteLength;
      this._heardSinceCommit += part.byteLength;
    }
    this._backlog = [];
    this._backlogBytes = 0;
    if (this._pendingBytes >= UPLINK_CHUNK_BYTES) this.flush();
  }

  flush() {
    if (!this._pendingBytes || !this.ready) return;
    const merged = new Uint8Array(this._pendingBytes);
    let offset = 0;
    for (const part of this._pending) {
      merged.set(part, offset);
      offset += part.length;
    }
    this._pending = [];
    this._pendingBytes = 0;
    this._sentSinceCommit += merged.byteLength;
    this._ws.send(
      JSON.stringify({
        type: "input_audio_buffer.append",
        audio: arrayToBase64(merged),
      })
    );
  }

  close() {
    this._closed = true;
    this._ready = false;
    this._pending = [];
    this._pendingBytes = 0;
    this._early = [];
    clearTimeout(this._readyTimer);
    this._readyTimer = null;
    this._responseOpen = false;
    this._sentSinceCommit = 0;
    this._heardSinceCommit = 0;
    this._commitPending = false;
    this._backlog = [];
    this._backlogBytes = 0;
    clearTimeout(this._responseTimer);
    this._settleOpen?.(new Error("接続が開始前に閉じられました。"));
    if (this._ws) {
      this._ws.onclose = null;
      this._ws.onmessage = null;
      this._ws.close();
      this._ws = null;
    }
  }
}

async function parseFrame(data) {
  let text = data;
  if (data instanceof Blob) text = await data.text();
  else if (data instanceof ArrayBuffer) text = new TextDecoder().decode(data);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function closeReason(event) {
  if (event.reason) return event.reason;
  if (event.code === 1006) {
    return "WebSocket が切断されました（1006）。一時トークンの期限切れ、キー、またはネットワークを確認してください。";
  }
  if (event.code) return `接続が閉じられました（${event.code}）`;
  return "接続が閉じられました。";
}
