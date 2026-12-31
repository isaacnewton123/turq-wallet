(function () {
  try {
    const saved = localStorage.getItem("turq_pulse_theme");
    if (saved !== "light" && saved !== "dark") return;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", saved);
    }
    const color = saved === "dark" ? "#000000" : "#f5f7fa";
    const themeMetas =
      typeof document.querySelectorAll === "function"
        ? Array.from(document.querySelectorAll('meta[name="theme-color"]'))
        : [];
    if (themeMetas.length > 0) {
      themeMetas[0].removeAttribute("media");
      themeMetas[0].setAttribute("content", color);
      for (let i = 1; i < themeMetas.length; i += 1) {
        themeMetas[i].setAttribute("media", "not all");
        themeMetas[i].setAttribute("content", color);
      }
    } else if (document.head && typeof document.createElement === "function") {
      const tag = document.createElement("meta");
      tag.setAttribute("name", "theme-color");
      tag.setAttribute("content", color);
      document.head.appendChild(tag);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
})();
