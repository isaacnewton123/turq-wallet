/* global document, window, Event */
(function () {
  var key = "turq_theme";
  var apply = function (val) {
    var isPinned = val === "light" || val === "dark";
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", isPinned ? val : "light dark");
    }
    var themeMetas =
      typeof document.querySelectorAll === "function"
        ? Array.prototype.slice.call(document.querySelectorAll('meta[name="theme-color"]'))
        : [];
    if (isPinned) {
      var color = val === "dark" ? "#000000" : "#f5f7fa";
      if (themeMetas.length > 0) {
        themeMetas[0].removeAttribute("media");
        themeMetas[0].setAttribute("content", color);
        for (var i = 1; i < themeMetas.length; i += 1) {
          themeMetas[i].setAttribute("media", "not all");
          themeMetas[i].setAttribute("content", color);
        }
      } else if (document.head && typeof document.createElement === "function") {
        var tag = document.createElement("meta");
        tag.setAttribute("name", "theme-color");
        tag.setAttribute("content", color);
        document.head.appendChild(tag);
      }
      return;
    }
    var pairs = [
      ["(prefers-color-scheme: light)", "#f5f7fa"],
      ["(prefers-color-scheme: dark)", "#000000"],
    ];
    for (var j = pairs.length; j < themeMetas.length; j += 1) {
      themeMetas[j].setAttribute("media", "not all");
    }
    for (var k = 0; k < pairs.length; k += 1) {
      var pair = pairs[k];
      if (themeMetas[k]) {
        themeMetas[k].setAttribute("media", pair[0]);
        themeMetas[k].setAttribute("content", pair[1]);
      } else if (document.head && typeof document.createElement === "function") {
        var mediaTag = document.createElement("meta");
        mediaTag.setAttribute("name", "theme-color");
        mediaTag.setAttribute("media", pair[0]);
        mediaTag.setAttribute("content", pair[1]);
        document.head.appendChild(mediaTag);
      }
    }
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
