/** Shared PCM / base64 helpers used by the Grok session and tests. */

export function arrayToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToArray(base64) {
  if (!base64) return new ArrayBuffer(0);
  let standard = String(base64).replace(/-/g, "+").replace(/_/g, "/");
  while (standard.length % 4) standard += "=";
  const binary = atob(standard);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function floatToPcm16(input) {
  const pcm16 = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm16.buffer;
}

export function extractAudioBase64(event) {
  if (!event || typeof event !== "object") return "";
  for (const value of [event.delta, event.audio, event.data]) {
    if (typeof value === "string" && value) return value;
    if (value && typeof value === "object") {
      if (typeof value.data === "string" && value.data) return value.data;
      if (typeof value.audio === "string" && value.audio) return value.audio;
      if (typeof value.delta === "string" && value.delta) return value.delta;
    }
  }
  return "";
}

export function extractTranscriptText(event) {
  if (typeof event?.delta === "string") return event.delta;
  if (typeof event?.transcript === "string") return event.transcript;
  if (typeof event?.text === "string") return event.text;
  return "";
}
