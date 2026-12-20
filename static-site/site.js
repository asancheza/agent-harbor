import { estimate } from "./pricing.mjs";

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

const calculator = document.getElementById("cost-calculator");
const currency = new Intl.NumberFormat("es", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });
function updateEstimate() {
  try {
    const values = new FormData(calculator);
    const result = estimate({
      hoursPerDay: Number(values.get("hours")),
      sessionsPerDay: Number(values.get("sessions")),
      instances: Number(values.get("instances")),
    });
    document.getElementById("hours-value").textContent = `${values.get("hours")} h/día`;
    document.getElementById("always-on-cost").textContent = currency.format(result.alwaysOn);
    document.getElementById("on-demand-cost").textContent = currency.format(result.onDemand);
    document.getElementById("saved-cost").textContent = currency.format(result.saved);
    document.getElementById("saved-percent").textContent = `${number.format(result.savingsPercent)} %`;
    document.getElementById("billable-hours").textContent = `${number.format(result.runningHours)} h despierto/mes por entorno`;
    document.getElementById("cpu-hours").textContent = `${number.format(result.provisionedCpuHours)} vs ${number.format(result.alwaysOnCpuHours)} vCPU·h reservadas`;
    document.getElementById("cost-bar").style.width = `${Math.max(2, result.onDemand / result.alwaysOn * 100)}%`;
    for (const [provider, cost] of Object.entries(result.references)) {
      document.getElementById(`reference-${provider}`).textContent = currency.format(cost);
    }
    document.getElementById("calculator-error").textContent = "";
  } catch (error) {
    document.getElementById("calculator-error").textContent = error instanceof Error ? error.message : "No se pudo calcular la estimación.";
  }
}
calculator.addEventListener("input", updateEstimate);
calculator.addEventListener("submit", (event) => { event.preventDefault(); updateEstimate(); });
updateEstimate();
