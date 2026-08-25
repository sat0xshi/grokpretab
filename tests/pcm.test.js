import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayToBase64, base64ToArray, extractAudioBase64, extractTranscriptText, floatToPcm16 } from "../lib/pcm.js";

test("round-trips PCM through base64", () => {
  const src = new Uint8Array([0, 1, 2, 127, 255, 16]).buffer;
  const back = new Uint8Array(base64ToArray(arrayToBase64(src)));
  assert.deepEqual([...back], [0, 1, 2, 127, 255, 16]);
});

test("accepts url-safe base64", () => {
  const src = new Uint8Array([251, 255, 0]).buffer;
  const raw = arrayToBase64(src);
  const urlSafe = raw.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const back = new Uint8Array(base64ToArray(urlSafe));
  assert.deepEqual([...back], [251, 255, 0]);
});

test("floatToPcm16 clamps and scales", () => {
  const pcm = new Int16Array(floatToPcm16(new Float32Array([0, 1, -1, 2, -3])));
  assert.equal(pcm[0], 0);
  assert.equal(pcm[1], 0x7fff);
  assert.equal(pcm[2], -0x8000);
  assert.equal(pcm[3], 0x7fff);
  assert.equal(pcm[4], -0x8000);
});

test("extracts audio and transcript from either field name", () => {
  assert.equal(extractAudioBase64({ delta: "abc" }), "abc");
  assert.equal(extractAudioBase64({ audio: "xyz" }), "xyz");
  assert.equal(extractTranscriptText({ delta: "こんにちは" }), "こんにちは");
  assert.equal(extractTranscriptText({ transcript: "hello" }), "hello");
});
