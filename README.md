# Grokpretab

**Based on [Interpretab](https://github.com/kazunori279/interpretab) by [kazunori279](https://github.com/kazunori279), Apache License 2.0.**

Interpretab はタブ音声を [Gemini Live](https://ai.google.dev/gemini-api/docs/live-api) に流す Chrome 拡張です。Grokpretab はそのキャプチャ / offscreen / サイドパネル / 字幕の骨格を残し、接続先を [xAI Grok Voice](https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech) に差し替えた派生です。元リポジトリへのクレジットは `NOTICE` と `LICENSE` にあります。Gemini のクライアントは含みません。

A Chrome extension (Manifest V3) that listens to **whatever the current tab is playing** and speaks a translation through Grok Voice. Rolling captions land on the page; a transcript fills the side panel. The only remote host is `https://api.x.ai/*`.

## What changed from Interpretab

- **Backend:** Gemini Live WebSocket → xAI Grok Voice (`grok-voice-latest`), authenticated with an ephemeral client secret.
- **Turns:** Grok Voice is conversational. Continuous video never goes quiet, so this build turns `turn_detection` off and commits a chunk about every two seconds, then holds the uplink while Grok speaks so the next clip does not barge in.
- **Ducking:** The captured tab is muted. You hear a passthrough of the original at the panel slider. The page's own `<video>` volume is left alone so capture stays full-level.
- **Scope:** v1 is tab audio → spoken translation. No microphone direction.

## Install (Load unpacked)

1. Clone this repository.
2. Open `chrome://extensions` (or `brave://extensions`), turn on **Developer mode**, click **Load unpacked**, and pick the folder that contains `manifest.json`.
3. Get an **xAI API key** from [console.x.ai](https://console.x.ai) → API keys. Paste it into **Grokpretab → Options**.
4. Open a video tab. Click the **Grokpretab toolbar icon on that tab**, then Start.

Chrome 116 or newer. Brave works.

A **SuperGrok or Grok-app subscription is not an API key.** You need a key from the xAI developer console, with Voice API access, plus API credits.

## What happens on Start

1. The service worker `POST`s `https://api.x.ai/v1/realtime/client_secrets` with your key and mints a client secret (about 30 minutes).
2. The offscreen engine opens `wss://api.x.ai/v1/realtime?model=grok-voice-latest` as `new WebSocket(url, ['xai-client-secret.' + token])`.
3. `session.update` sets voice, 24 kHz PCM, `turn_detection: null`, `reasoning.effort: "none"`, and an interpreter-only prompt.
4. Tab PCM goes up as `input_audio_buffer.append`. About every two seconds the client commits and asks for a spoken translation.
5. The original tab is muted; passthrough plays it at the duck slider.

## Settings

| Setting | Where | Default |
|---|---|---|
| xAI API key | Options | (empty) |
| Target language | Options / panel | Japanese (`ja`) |
| Voice | Options / panel | Eve |
| Original volume while interpreting | Panel slider | 15% |
| Page captions | Panel checkbox | on |

## Known limits

- **Not true simultaneous interpretation.** Grok Voice answers in turns. This build fakes a cadence by committing ~2 s chunks. There is a buffer before you hear the translation.
- **The model will try to be a chatbot** unless the interpreter prompt holds. If it greets you or answers a question in the video, Stop and Start again.
- **One tab at a time.**
- **Some pages refuse captions** (`chrome://`, Web Store, PDFs). The side-panel transcript still fills.
- **Tokens expire.** If the socket dies, the engine remints and reconnects a few times.

## Architecture

```
toolbar click  →  service-worker.js   mint token, tabCapture stream id, inject captions
                      ↓
               offscreen.js           AudioContexts, worklets, Grok Voice WebSocket
                      ↓
               side panel + overlay   transcript and rolling captions
```

Permissions: `activeTab`, `tabCapture`, `offscreen` (`USER_MEDIA` + `AUDIO_PLAYBACK`), `sidePanel`, `storage`, `scripting`. Host permission: `https://api.x.ai/*` only. No remote code.

## License

Apache License 2.0. This is a **derivative of [Interpretab](https://github.com/kazunori279/interpretab)** (Apache-2.0). See `LICENSE` and `NOTICE`.
