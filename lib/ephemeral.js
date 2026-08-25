/**
 * Mint a short-lived xAI Realtime client secret.
 *
 * Browsers and extension WebSockets cannot set an Authorization header, so
 * Start POSTs here (fetch can) and the offscreen document opens the socket
 * with `xai-client-secret.${token}` as the WebSocket protocol.
 *
 * Docs: POST https://api.x.ai/v1/realtime/client_secrets
 * Body: { expires_after: { seconds } } — session / expires_after.anchor unsupported.
 * Response: { value, expires_at }
 */

export const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";

/** Prefer a 30-minute token so a video watch is not cut off at 5 minutes. */
export const PREFERRED_TTL_SEC = 1800;
export const FALLBACK_TTL_SEC = 300;

export function extractToken(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.value === "string" && payload.value) return payload.value;
  const nested = payload.client_secret;
  if (typeof nested === "string" && nested) return nested;
  if (nested && typeof nested.value === "string" && nested.value) return nested.value;
  return "";
}

export function extractExpiresAt(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (typeof payload.expires_at === "number") return payload.expires_at;
  const nested = payload.client_secret;
  if (nested && typeof nested.expires_at === "number") return nested.expires_at;
  return null;
}

function errorFromBody(status, body) {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
  }
  const msg =
    parsed?.error?.message ||
    parsed?.message ||
    parsed?.error ||
    (typeof body === "string" && body.trim()) ||
    `HTTP ${status}`;
  if (status === 401 || status === 403) {
    return new Error(
      `xAI API キーが拒否されました（${status}）。console.x.ai の API キーか確認してください。SuperGrok / Grok アプリの契約とは別です。`
    );
  }
  if (status === 429) {
    return new Error("xAI のレート制限に達しました。少し待ってからもう一度 Start してください。");
  }
  return new Error(`一時トークンの発行に失敗しました（${status}）: ${msg}`);
}

export async function mintEphemeralToken(apiKey, { ttlSec = PREFERRED_TTL_SEC, fetchImpl = fetch } = {}) {
  const key = (apiKey || "").trim();
  if (!key) throw new Error("xAI API キーが未設定です。オプションで貼り付けてください。");

  const attempt = async (seconds) => {
    const res = await fetchImpl(CLIENT_SECRETS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_after: { seconds } }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { res, text, json };
  };

  let { res, text, json } = await attempt(ttlSec);
  if (!res.ok && ttlSec !== FALLBACK_TTL_SEC && (res.status === 400 || res.status === 422)) {
    ({ res, text, json } = await attempt(FALLBACK_TTL_SEC));
  }
  if (!res.ok) throw errorFromBody(res.status, json || text);

  const token = extractToken(json);
  if (!token) {
    throw new Error("xAI が一時トークンを返しませんでした。キーとネットワークを確認してください。");
  }
  return {
    token,
    expiresAt: extractExpiresAt(json),
  };
}
