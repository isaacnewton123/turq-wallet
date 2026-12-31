(function () {
  try {
    const saved = localStorage.getItem("turq_pulse_theme");
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta && (saved === "light" || saved === "dark")) {
      meta.setAttribute("content", saved);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
})();
