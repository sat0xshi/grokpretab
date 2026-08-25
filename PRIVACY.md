# Privacy

Grokpretab runs entirely in your browser. There is no Grokpretab server.

## What leaves the machine

- The **xAI API key** you paste is stored in `chrome.storage.local` on this Chrome profile. It is sent only to `https://api.x.ai/v1/realtime/client_secrets` as an `Authorization: Bearer` header, to mint a short-lived client secret.
- **Tab audio** captured after you click Start is sent to `wss://api.x.ai/v1/realtime` as PCM, authenticated with that ephemeral token (WebSocket protocol `xai-client-secret.…`).
- Transcripts of what Grok hears and says are displayed locally (side panel and optional page overlay). They are not uploaded anywhere else by this extension.

## What does not happen

- No analytics, crash reports, or remote config.
- No Gemini / Google Generative Language calls.
- No host permission except `https://api.x.ai/*`.
- The key is never written into a WebSocket URL query string.

See [xAI’s own privacy and data terms](https://x.ai) for how audio sent to the Voice API is handled on their side.
