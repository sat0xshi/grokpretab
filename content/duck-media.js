/**
 * Lower the page's own <video>/<audio> volume.
 * Brave often keeps playing the tab even after tabCapture, so passthrough
 * ducking alone is not enough.
 */
(() => {
  if (window.__grokpretabDuck) return;
  window.__grokpretabDuck = true;

  let on = false;
  let level = 1;

  const media = () => document.querySelectorAll("video, audio");

  const applyOne = (el) => {
    if (!el) return;
    if (el.dataset.gpOrigVol == null) el.dataset.gpOrigVol = String(el.volume);
    if (on) el.volume = level;
  };

  const applyAll = () => {
    media().forEach(applyOne);
  };

  const restore = () => {
    media().forEach((el) => {
      if (el.dataset.gpOrigVol != null) {
        try {
          el.volume = Number(el.dataset.gpOrigVol);
        } catch {}
        delete el.dataset.gpOrigVol;
      }
    });
    on = false;
  };

  const mo = new MutationObserver(applyAll);
  mo.observe(document.documentElement, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.target !== "duckMedia") return false;
    if (msg.type === "set") {
      on = true;
      level = Math.min(1, Math.max(0, Number(msg.level)));
      applyAll();
      sendResponse({ ok: true });
    } else if (msg.type === "restore") {
      restore();
      sendResponse({ ok: true });
    }
    return true;
  });
})();
