/**
 * Prefix the tab title so the translating tab is visible in the strip.
 * Injected under activeTab, same pattern as captions.js.
 */
(() => {
  const MARK = "__grokpretabTabMark";

  try {
    window[MARK]?.teardown?.();
  } catch {
    // orphan after extension reload
  }

  const MARK_RE = /^💬\s/u;
  let prefix = "";
  let observer = null;
  const strip = (title) => title.replace(MARK_RE, "");

  function apply() {
    const wanted = prefix + strip(document.title);
    if (document.title !== wanted) document.title = wanted;
  }

  function watch() {
    if (observer) return;
    observer = new MutationObserver(apply);
    observer.observe(document.head || document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function teardown() {
    delete window[MARK];
    prefix = "";
    apply();
    observer?.disconnect();
    observer = null;
    chrome.runtime.onMessage.removeListener(onMessage);
  }

  function onMessage(msg) {
    if (msg?.target !== "tabMark") return;
    if (msg.type === "mark") {
      prefix = msg.prefix || "";
      apply();
      watch();
    } else if (msg.type === "teardown") {
      teardown();
    }
  }
  chrome.runtime.onMessage.addListener(onMessage);
  window[MARK] = { teardown };
})();
