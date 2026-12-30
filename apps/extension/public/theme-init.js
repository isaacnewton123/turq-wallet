/* global document, window, Event */
(function () {
  var key = "turq_theme";
  var apply = function (val) {
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) return;
    meta.setAttribute("content", val === "light" || val === "dark" ? val : "light dark");
  };
  try {
    var saved = window.localStorage.getItem(key);
    if (saved === "light" || saved === "dark") {
      apply(saved);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  try {
    var storage =
      (globalThis.browser && globalThis.browser.storage && globalThis.browser.storage.local) ||
      (globalThis.chrome && globalThis.chrome.storage && globalThis.chrome.storage.local);
    if (storage && typeof storage.get === "function") {
      var reconcile = function (res) {
        var val = res && res[key];
        if (val === "light" || val === "dark") {
          apply(val);
          try {
            window.localStorage.setItem(key, val);
          } catch {
            // Ignore storage access errors.
          }
        } else {
          apply(null);
          try {
            window.localStorage.removeItem(key);
          } catch {
            // Ignore storage access errors.
          }
        }
        window.dispatchEvent(new Event("turq-theme-change"));
      };
      var maybePromise = storage.get(key, function (res) {
        if (!maybePromise || typeof maybePromise.then !== "function") {
          reconcile(res);
        }
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(reconcile, function () {});
      }
    }
  } catch {
    // Ignore extension storage reconciliation errors.
  }
})();
