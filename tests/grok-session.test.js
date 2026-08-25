import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInterpreterInstructions } from "../lib/instructions.js";
import { buildSessionUpdate, MODEL, REALTIME_URL, websocketProtocols } from "../lib/grok-session.js";

test("session.update is an interpreter, not a chat agent", () => {
  const frame = buildSessionUpdate({ targetLanguage: "ja", voice: "Eve" });
  assert.equal(frame.type, "session.update");
  assert.equal(frame.session.voice, "eve");
  assert.equal(frame.session.reasoning.effort, "none");
  assert.equal(frame.session.turn_detection.type, "server_vad");
  assert.ok(frame.session.turn_detection.silence_duration_ms <= 500);
  assert.equal(frame.session.audio.input.format.rate, 16000);
  assert.equal(frame.session.audio.output.format.rate, 24000);
  assert.equal(frame.session.audio.input.transcription.model, "grok-transcribe");
  assert.match(frame.session.instructions, /Japanese/);
  assert.match(frame.session.instructions, /NEVER greet/i);
  assert.match(frame.session.instructions, /do not answer/i);
});

test("interpreter prompt names the chosen language", () => {
  const text = buildInterpreterInstructions("ko");
  assert.match(text, /Korean/);
  assert.match(text, /한국어/);
  assert.match(text, /## CRITICAL INSTRUCTIONS/);
});

test("browser auth uses the xai-client-secret protocol, not a header", () => {
  assert.deepEqual(websocketProtocols("abc"), ["xai-client-secret.abc"]);
  assert.match(REALTIME_URL, /^wss:\/\/api\.x\.ai\/v1\/realtime\?model=/);
  assert.equal(MODEL, "grok-voice-latest");
});

test("shipping files do not mention Gemini", async () => {
  const { readFile } = await import("node:fs/promises");
  const files = [
    "manifest.json",
    "service-worker.js",
    "offscreen.js",
    "options.html",
    "options.js",
    "sidepanel.html",
    "sidepanel.js",
  ];
  for (const file of files) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /gemini|generativelanguage|aistudio\.google/i, file);
  }
});
