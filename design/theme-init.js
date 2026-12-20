(() => {
  const key = "agent-harbor-theme";
  let theme = "dark";
  try {
    const saved = localStorage.getItem(key);
    if (saved === "dark" || saved === "light") theme = saved;
  } catch {
    console.warn("No se pudo leer la preferencia de tema.");
  }

  function apply(value) {
    document.documentElement.dataset.theme = value;
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      const label = `Cambiar a tema ${value === "dark" ? "claro" : "oscuro"}`;
      button.setAttribute("aria-label", label);
      button.title = label;
    });
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", value === "dark" ? "#08090a" : "#ffffff");
  }
  apply(theme);
  document.addEventListener("DOMContentLoaded", () => apply(document.documentElement.dataset.theme));
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-theme-toggle]")) return;
    theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    apply(theme);
    try {
      localStorage.setItem(key, theme);
    } catch {
      console.warn("No se pudo guardar la preferencia de tema.");
      const status = document.getElementById("theme-status");
      if (status) status.textContent = "Tema cambiado. El navegador no permite guardar tu preferencia.";
    }
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key) apply(event.newValue === "light" ? "light" : "dark");
  });
})();
