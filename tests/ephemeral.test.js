import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLIENT_SECRETS_URL,
  extractExpiresAt,
  extractToken,
  mintEphemeralToken,
} from "../lib/ephemeral.js";

test("reads the documented { value, expires_at } shape", () => {
  assert.equal(extractToken({ value: "xai-realtime-client-secret-abc" }), "xai-realtime-client-secret-abc");
  assert.equal(extractExpiresAt({ expires_at: 1774274445 }), 1774274445);
});

test("also accepts a nested client_secret", () => {
  assert.equal(extractToken({ client_secret: { value: "nested" } }), "nested");
  assert.equal(extractToken({ client_secret: "plain" }), "plain");
});

test("mints with Authorization and expires_after.seconds", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ value: "tok_1", expires_at: 99 }),
    };
  };
  const minted = await mintEphemeralToken("xai-test-key", { fetchImpl, ttlSec: 1800 });
  assert.equal(minted.token, "tok_1");
  assert.equal(minted.expiresAt, 99);
  assert.equal(calls[0].url, CLIENT_SECRETS_URL);
  assert.equal(calls[0].init.headers.Authorization, "Bearer xai-test-key");
  assert.deepEqual(JSON.parse(calls[0].init.body), { expires_after: { seconds: 1800 } });
});

test("falls back to 300s if a long TTL is rejected", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const seconds = JSON.parse(init.body).expires_after.seconds;
    calls.push(seconds);
    if (seconds === 1800) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: "ttl" }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ value: "tok_short" }) };
  };
  const minted = await mintEphemeralToken("key", { fetchImpl, ttlSec: 1800 });
  assert.deepEqual(calls, [1800, 300]);
  assert.equal(minted.token, "tok_short");
});

test("explains a rejected API key", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ error: { message: "invalid" } }),
  });
  await assert.rejects(() => mintEphemeralToken("bad", { fetchImpl }), /API キーが拒否/);
});
