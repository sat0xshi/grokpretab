/**
 * Rolling captions over the page being interpreted.
 * Adapted from Interpretab (Apache-2.0): shadow root, fullscreen reparent,
 * replace-on-reinject so an extension reload does not leave a dead overlay.
 */
(() => {
  const MARK = "__grokpretabCaptions";
  const HOST_ID = "grokpretab-captions";

  try {
    window[MARK]?.teardown?.();
  } catch {
    // orphan
  }
  document.getElementById(HOST_ID)?.remove();

  const MAX_LINES = 3;
  const FADE_DELAY_MS = 8000;
  const DEFAULT_SIZE_PX = 32;
  const MIN_SIZE_PX = 16;
  const MAX_SIZE_PX = 64;

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText = "position:fixed;inset:auto 0 0 0;z-index:2147483647;pointer-events:none;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { all: initial; --max-rows: 3; --caption-size: 32px; }
      #lines {
        display: flex; flex-direction: column; align-items: center;
        gap: 0.25em; padding: 0 32px 40px; pointer-events: none;
        font-family: "Noto Sans JP", "Noto Sans", "Hiragino Sans", sans-serif;
        font-size: var(--caption-size);
      }
      .line {
        line-height: 1.4; color: #fff;
        background: rgba(12, 10, 8, 0.78);
        padding: 0.16em 0.5em; border-radius: 0.25em;
        max-width: 90%; text-align: center; word-wrap: break-word;
        animation: line-in 0.25s ease-out;
        display: flex; align-items: flex-end; overflow: hidden;
        max-height: calc(var(--max-rows) * 1.4em);
      }
      .text { flex: 1 1 auto; min-width: 0; }
      .line.fade-out { animation: line-out 0.8s ease-in forwards; }
      .dot {
        display: inline-block; width: 0.3em; height: 0.3em;
        background: rgba(255, 214, 160, 0.9); border-radius: 50%;
        margin-inline-start: 0.2em; vertical-align: middle;
        animation: blink 0.8s infinite;
      }
      @keyframes blink { 0%, 100% { opacity: 1 } 50% { opacity: 0.2 } }
      @keyframes line-in { from { opacity: 0; transform: translateY(0.3em) } to { opacity: 1; transform: none } }
      @keyframes line-out { from { opacity: 1 } to { opacity: 0 } }
    </style>
    <div id="lines"></div>
  `;
  const linesEl = root.getElementById("lines");
  document.documentElement.appendChild(host);

  function applySize(px) {
    const size = Number(px);
    if (!Number.isFinite(size)) return;
    const clamped = Math.min(MAX_SIZE_PX, Math.max(MIN_SIZE_PX, Math.round(size)));
    host.style.setProperty("--caption-size", `${clamped}px`);
  }
  chrome.storage.local.get("captionSize").then(({ captionSize = DEFAULT_SIZE_PX }) => {
    applySize(captionSize);
  });
  function onStorageChanged(changes, area) {
    if (area === "local" && changes.captionSize) applySize(changes.captionSize.newValue);
  }
  chrome.storage.onChanged.addListener(onStorageChanged);

  const openLines = new Map();

  function addLine(direction, text, partial) {
    const div = document.createElement("div");
    div.className = `line ${direction}`;
    const span = document.createElement("span");
    span.className = "text";
    span.dir = "auto";
    div.appendChild(span);
    linesEl.appendChild(div);
    openLines.set(direction, div);
    while (linesEl.children.length > MAX_LINES) {
      const dropped = linesEl.firstChild;
      linesEl.removeChild(dropped);
      for (const [key, line] of openLines) if (line === dropped) openLines.delete(key);
    }
    setText(div, text, partial);
    if (!partial) scheduleFade(div);
  }

  function updateLine(direction, text, partial) {
    const line = openLines.get(direction);
    if (!line) return addLine(direction, text, partial);
    setText(line, text, partial);
    if (!partial) scheduleFade(line);
  }

  function setText(line, text, partial) {
    const span = line.querySelector(".text");
    span.textContent = text;
    if (partial) span.appendChild(dot());
  }

  function dot() {
    const d = document.createElement("span");
    d.className = "dot";
    return d;
  }

  function clear(direction) {
    if (direction !== "tab" && direction !== "mic") return;
    for (const line of [...linesEl.children]) {
      if (line.classList.contains(direction)) line.remove();
    }
    openLines.delete(direction);
  }

  function finalize(direction) {
    const line = openLines.get(direction);
    if (line) {
      line.querySelector(".dot")?.remove();
      scheduleFade(line);
    }
    openLines.delete(direction);
  }

  function scheduleFade(el) {
    setTimeout(() => {
      el.classList.add("fade-out");
      el.addEventListener("animationend", () => el.remove());
    }, FADE_DELAY_MS);
  }

  function teardown() {
    delete window[MARK];
    host.remove();
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    chrome.runtime.onMessage.removeListener(onMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
  }

  function onFullscreenChange() {
    (document.fullscreenElement || document.documentElement).appendChild(host);
  }
  document.addEventListener("fullscreenchange", onFullscreenChange);

  function onMessage(msg) {
    if (msg?.target !== "captions") return;
    if (msg.type === "teardown" || (msg.type === "state" && msg.running === false)) {
      teardown();
    } else if (msg.type === "clear") {
      clear(msg.direction);
    } else if (msg.type === "turnComplete") {
      finalize(msg.direction);
    } else if (msg.type === "transcript") {
      updateLine(msg.direction, msg.text, !msg.finished);
      if (msg.finished) openLines.delete(msg.direction);
    }
  }
  chrome.runtime.onMessage.addListener(onMessage);
  window[MARK] = { teardown };
})();
