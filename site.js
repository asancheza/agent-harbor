const button = document.getElementById("copy-command");
const status = document.getElementById("copy-status");

button.addEventListener("click", async () => {
  try {
    if (!navigator.clipboard) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(document.getElementById("start-command").textContent);
    button.textContent = "Copiado ✓";
    status.textContent = "Comandos copiados.";
    setTimeout(() => { button.textContent = "Copiar ⧉"; }, 2000);
  } catch {
    button.textContent = "Selecciona el texto";
    status.textContent = "No se pudo copiar. Selecciona los comandos y cópialos manualmente.";
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("start-command"));
    selection.removeAllRanges();
    selection.addRange(range);
  }
});
