"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import ThemeToggle from "@/components/theme-toggle";
import { templates, type DashboardData, type EgressEvent, type ProviderName, type Run, type Sandbox } from "@/lib/contracts";

type View = "sandboxes" | "templates" | "activity" | "settings";

function Icon({ name, size = 19 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    cube: <><path d="m12 3 9 5v8l-9 5-9-5V8zM3 8l9 5 9-5M12 13v8" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    activity: <path d="M2 12h5l3-8 4 16 3-8h5" />,
    settings: <><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M5.6 18.4l2.1-2.1m8.6-8.6 2.1-2.1" /><circle cx="12" cy="12" r="5" /></>,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    plus: <path d="M12 5v14M5 12h14" />,
    external: <><path d="M14 3h7v7m0-7L10 14" /><path d="M10 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5 8a8 8 0 0 1 13-3l2 2M4 17l2 2a8 8 0 0 0 13-3" /></>,
    leaf: <><path d="M20 3C9 3 3 7 4 14c1 7 12 8 16-11Z" /><path d="m4 20 10-10" /></>,
    terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    close: <path d="m6 6 12 12M6 18 18 6" />,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.cube}</svg>;
}

async function request<T>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined && method === "POST" ? "GET" : method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result as T;
}

const labels: Record<string, string> = {
  running: "En ejecución", stopped: "Detenido", sleeping: "En reposo", provisioning: "Creando",
  starting: "Iniciando", stopping: "Deteniendo", failed: "Fallido", waking: "Despertando",
  deleted: "Eliminado", completed: "Completado", unknown: "Sin confirmar", interrupted: "Interrumpido",
};
function Status({ status }: { status: string }) {
  return <span className={`status status-${status}`}><i />{labels[status] ?? status}</span>;
}

const specs: Record<ProviderName, string[]> = {
  agent37: ["2 vCPU", "4 GB RAM", "4 GB disk"],
  docker: ["2 CPU", "2 GB RAM", "disco local"],
};
const reasons: Record<string, string> = {
  allowlist: "en la allowlist", host_not_allowed: "dominio no permitido", port_not_allowed: "puerto no permitido",
  private_address: "dirección privada", dns_failed: "DNS sin respuesta", connect_failed: "conexión fallida",
  https_only: "solo HTTPS", invalid_target: "destino no válido",
};

export default function Home() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [view, setView] = useState<View>("sandboxes");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createId, setCreateId] = useState("");
  const [selected, setSelected] = useState<Sandbox | null>(null);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"terminal" | "files">("terminal");
  const [command, setCommand] = useState("pwd && node --version && python3 --version");
  const [filePath, setFilePath] = useState("hello.txt");
  const [fileContent, setFileContent] = useState("");
  const [port, setPort] = useState(3000);
  const [preview, setPreview] = useState("");
  const [output, setOutput] = useState<Run | null>(null);
  const [login, setLogin] = useState(false);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [egress, setEgress] = useState("");
  const [network, setNetwork] = useState<EgressEvent[] | null>(null);
  const [project, setProject] = useState("Mi proyecto");
  const [template, setTemplate] = useState<(typeof templates)[number]["id"]>("agent37-base");

  const reload = useCallback(async () => {
    const result = await request<DashboardData>("/api/control");
    setData(result);
    setSelected((previous) => previous ? result.sandboxes.find((item) => item.id === previous.id) ?? null : null);
  }, []);

  useEffect(() => {
    let mounted = true;
    request<DashboardData>("/api/control").then((result) => {
      if (mounted) setData(result);
    }).catch((problem: Error) => {
      if (mounted) setError(problem.message);
    });
    return () => { mounted = false; };
  }, []);

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "No se pudo completar la operación.");
    } finally {
      try { await reload(); } catch (problem) { setError((previous) => [previous, problem instanceof Error ? problem.message : "No se pudo actualizar el dashboard."].filter(Boolean).join(" ")); }
      setBusy(false);
    }
  }

  const sandboxes = data?.sandboxes ?? [];
  const runs = data?.runs ?? [];
  const local = data?.provider === "docker";
  const available = templates.filter((item) => !local || item.id === "agent37-base");
  const ready = Boolean(data?.authenticated && data.providerReady);
  const running = sandboxes.filter((item) => item.status === "running").length;
  const resting = sandboxes.filter((item) => ["sleeping", "stopped"].includes(item.status)).length;
  const filtered = sandboxes.filter((item) => `${item.name} ${item.project}`.toLowerCase().includes(filter.toLowerCase()));
  const selectedRuns = selected ? runs.filter((run) => run.sandbox_id === selected.id) : [];

  function select(sandbox: Sandbox) {
    setSelected(sandbox);
    setOutput(null);
    setPreview("");
    setNetwork(null);
  }

  function openCreate(value = template) {
    setCreateId(crypto.randomUUID());
    setTemplate(value);
    setCreating(true);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    await perform(async () => {
      const result = await request<Sandbox>("/api/control", { action: "create", requestId: createId, name, project, template, ...(local ? { egress: egress.split(/[\s,]+/).filter(Boolean) } : {}) });
      select(result);
      setCreating(false);
      setName("");
      setEgress("");
      setView("sandboxes");
      setNotice("Sandbox creado. Los archivos de ~/workspace se conservan al detenerlo.");
    });
  }

  async function lifecycle(sandbox: Sandbox, action: "start" | "stop" | "delete" | "inspect") {
    if (action === "delete" && !window.confirm(`Eliminar "${sandbox.name}" destruye sus archivos${sandbox.provider === "docker" ? "" : " y termina su consumo"}. ¿Continuar?`)) return;
    if (action === "stop" && !window.confirm("Detener interrumpe los procesos activos, pero conserva los archivos. ¿Continuar?")) return;
    await perform(async () => {
      await request("/api/control", { action, id: sandbox.id });
      setNotice(action === "inspect" ? "Estado consultado al proveedor." : "Operación confirmada por el proveedor.");
    });
  }

  async function run(action: "exec" | "read" | "write") {
    if (!selected) return;
    await perform(async () => {
      const body = action === "exec"
        ? { action, id: selected.id, requestId: crypto.randomUUID(), command }
        : { action, id: selected.id, path: filePath, ...(action === "write" ? { content: fileContent } : {}) };
      const result = await request<Run>("/api/control", body);
      setOutput(result);
      if (result.exit_code !== 0) throw new Error(`El comando terminó con código ${result.exit_code}. ${result.stderr}`);
      if (action === "read") setFileContent(result.stdout);
      if (action === "write") setNotice("Archivo guardado en el workspace persistente.");
    });
  }

  async function loadNetwork() {
    if (!selected) return;
    await perform(async () => {
      const result = await request<{ events: EgressEvent[] }>("/api/control", { action: "egress", id: selected.id });
      setNetwork(result.events);
    });
  }

  async function openPreview(value: number) {
    if (!selected) return;
    await perform(async () => {
      const result = await request<{ url: string }>("/api/control", { action: "preview", id: selected.id, port: value });
      setPreview(result.url);
      setNotice("Enlace privado listo; caduca en cinco minutos. Abrirlo puede despertar el sandbox.");
    });
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href="/"><span className="brand-mark"><Icon name="cube" size={25} /></span><span>agent<span className="brand-light">harbor</span></span></Link>
        <div className="workspace-switch"><span className="workspace-avatar">H</span><div><strong>Personal workspace</strong><small>Un operador · MVP</small></div><span className="muted">⌄</span></div>
        <span className="nav-label">WORKSPACE</span>
        <nav aria-label="Navegación principal">
          {([
            ["sandboxes", "cube", "Sandboxes"], ["templates", "grid", "Plantillas"],
            ["activity", "activity", "Actividad"], ["settings", "settings", "Configuración"],
          ] as const).map(([key, icon, label]) => <button key={key} className={`nav-item ${view === key ? "active" : ""}`} onClick={() => setView(key)}><Icon name={icon} />{label}{key === "sandboxes" && <span className="nav-count">{sandboxes.length}</span>}</button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="efficiency-tip"><Icon name="leaf" /><strong>{local ? "Tu host. Tus reglas." : "Menos idle. Más ideas."}</strong><p>{local ? "Sin red salvo los dominios que permitas. Detén lo que no uses." : "El cómputo descansa contigo. El almacenamiento se conserva y sigue teniendo coste."}</p></div>
          <a className="docs-link" href={local ? "https://docs.docker.com/engine/security/" : "https://www.agent37.com/docs"} target="_blank" rel="noreferrer">Documentación del runtime <Icon name="external" size={14} /></a>
          <button className="operator" onClick={() => data?.authenticated ? perform(async () => { await request("/api/session", undefined, "DELETE"); }) : setLogin(true)}><span className="operator-avatar"><Icon name="lock" size={16} /></span><span>{data?.authenticated ? "Operador conectado" : "Acceso del operador"}<small>{data?.authenticated ? "Cerrar sesión" : "Iniciar sesión"}</small></span></button>
        </div>
      </aside>

      <main>
        <header className="topbar"><span>Workspace <span className="separator">/</span> <strong>{({ sandboxes: "Sandboxes", templates: "Plantillas", activity: "Actividad", settings: "Configuración" })[view]}</strong></span><div className="topbar-right"><span className="runtime-indicator"><i className={ready ? "connected" : ""} />{ready ? "Runtime configurado" : "Runtime sin conectar"}</span><span className="beta">MVP</span><ThemeToggle /></div></header>
        <div className="content">
          {error && <div className="alert error" role="alert"><span>{error}</span><button aria-label="Cerrar error" onClick={() => setError("")}><Icon name="close" size={16} /></button></div>}
          {notice && <div className="alert notice" role="status">{notice}</div>}
          {data && !data.configured && <div className="setup-banner"><Icon name="lock" /><div><strong>Tu workspace está listo para configurar.</strong><p>Falta {data.missing.join(", ")}. Añade los valores en <code>.env.local</code>, ejecuta la migración y reinicia el servidor.</p></div><button className="button small" onClick={() => setView("settings")}>Ver configuración <Icon name="arrow" size={14} /></button></div>}
          {data?.configured && !data.authenticated && <div className="setup-banner"><Icon name="lock" /><div><strong>Conecta con tu workspace.</strong><p>Inicia sesión para consultar tus recursos. No se muestran datos de otros operadores.</p></div><button className="button primary small" onClick={() => setLogin(true)}>Iniciar sesión</button></div>}
          {data?.authenticated && !data.providerReady && <div className="setup-banner"><Icon name="settings" /><div><strong>{local ? "Docker no responde." : "Falta la credencial del proveedor."}</strong><p>{local ? "Inicia Docker o revisa DOCKER_SOCKET en el servidor." : "Configura AGENT37_API_KEY en el servidor."} No se crean recursos ni se simula ejecución.</p></div></div>}

          <div className="page-heading"><div><span className="eyebrow">BUILD SOMETHING THAT WORKS.</span><h1>{({ sandboxes: "Un hogar para tus agentes.", templates: "Empieza con lo esencial.", activity: "Cada ejecución, a la vista.", settings: "Pequeño por diseño." })[view]}</h1><p>{({ sandboxes: "Entornos aislados, archivos persistentes y cómputo bajo demanda.", templates: "Imágenes preinstaladas. Sin reinstalar herramientas en cada sesión.", activity: "Resultados reales y errores explícitos. Sin métricas inventadas.", settings: "Un servicio, una base de datos y un runtime intercambiable." })[view]}</p></div>{view === "sandboxes" && <button className="button primary" disabled={!ready || busy || sandboxes.length >= (data?.limit ?? 3)} onClick={() => openCreate()}><Icon name="plus" size={17} />Crear sandbox</button>}</div>

          {view === "sandboxes" && <>
            <div className="metrics">
              <Metric icon="cube" label="Sandboxes" value={String(sandboxes.length)} detail={`de ${data?.limit ?? 3} espacios disponibles`} />
              <Metric icon="activity" label="En ejecución" value={String(running)} detail="Estado observado; actualiza para consultar" />
              <Metric icon="leaf" label="En reposo" value={String(resting)} detail={local ? "Sin cómputo · archivos conservados" : "Sin cómputo · almacenamiento con coste"} />
              <Metric icon="terminal" label="Comandos recientes" value={String(runs.length)} detail="Últimos 30 resultados persistidos" />
            </div>
            <div className="resource-toolbar"><h2>Tus sandboxes <span>{sandboxes.length}</span></h2><div><input aria-label="Buscar sandboxes" placeholder="Buscar nombre o proyecto…" value={filter} onChange={(event) => setFilter(event.target.value)} /><button className="button small" disabled={busy} onClick={() => perform(reload)}><Icon name="refresh" size={15} />Actualizar lista</button></div></div>
            {filtered.length > 0 ? <div className="table-wrap"><table className="resource-table"><caption className="sr-only">Sandboxes del workspace</caption><thead><tr><th scope="col">Nombre / proyecto</th><th scope="col">Estado</th><th scope="col">Plantilla</th><th scope="col">Recursos</th><th scope="col">Acciones</th></tr></thead><tbody>{filtered.map((sandbox) => <tr className={selected?.id === sandbox.id ? "selected" : ""} key={sandbox.id}>
              <td><button className="name-button" onClick={() => select(sandbox)}>{sandbox.name}</button><small>{sandbox.project}</small>{sandbox.error && <p className="card-error">{sandbox.error}</p>}</td>
              <td><Status status={sandbox.status} /></td>
              <td>{templates.find((item) => item.id === sandbox.template)?.name}</td>
              <td><div className="resource-spec">{specs[sandbox.provider].map((item) => <span key={item}>{item}</span>)}</div></td>
              <td><button className="button small" aria-label={`Inspeccionar ${sandbox.name}`} onClick={() => select(sandbox)}>Inspeccionar <Icon name="arrow" size={14} /></button></td>
            </tr>)}</tbody></table></div> : <div className="empty-state"><div className="empty-illustration"><span><Icon name="cube" size={28} /></span></div><span className="eyebrow">PERSONAL WORKSPACE</span><h2>{filter ? "Ningún resultado." : "Tu próximo entorno empieza aquí."}</h2><p>{filter ? "Prueba otro nombre o proyecto." : "Crea un entorno, conecta tus herramientas y deja que tu agente trabaje. Tus archivos estarán aquí cuando vuelvas."}</p>{!filter && <button className="button primary" disabled={!ready || busy} onClick={() => openCreate()}><Icon name="plus" size={16} />Crear tu primer sandbox</button>}<div className="empty-features"><span><Icon name="lock" size={14} />{local ? "Red denegada por defecto" : "Aislamiento del proveedor"}</span><span><Icon name="leaf" size={14} />{local ? "Tu propio host" : "Auto-sleep"}</span><span><Icon name="terminal" size={14} />Tu harness</span></div></div>}

            {selected && <section className="detail-panel">
              <div className="detail-heading"><div><span className="eyebrow">{selected.project}</span><h2>{selected.name}</h2><code>{selected.provider_id ?? selected.id}</code></div><div className="detail-actions"><button className="button small" disabled={busy || !ready || !selected.provider_id} onClick={() => lifecycle(selected, "inspect")}><Icon name="refresh" size={14} />Consultar estado</button>{["stopped", "sleeping"].includes(selected.status) && <button className="button small" disabled={busy || !ready} onClick={() => lifecycle(selected, "start")}>Iniciar</button>}<button className="button small" disabled={busy || !ready || !selected.provider_id} onClick={() => lifecycle(selected, "stop")}>Detener</button><button className="button danger small" disabled={busy || !ready || (!selected.provider_id && selected.provider !== "docker")} onClick={() => lifecycle(selected, "delete")}>{selected.provider_id || selected.provider !== "docker" ? "Eliminar" : "Descartar"}</button></div></div>
              {!selected.provider_id ? <div className="pending-panel"><p>La creación no está confirmada. Recupera la misma solicitud sin duplicar recursos; no se libera su reserva a ciegas.</p><button className="button" disabled={busy || !ready} onClick={() => perform(async () => {
                await request("/api/control", { action: "create", requestId: selected.id, name: selected.name, project: selected.project, template: selected.template, ...(selected.egress.length ? { egress: selected.egress } : {}) });
              })}>Recuperar creación</button></div> : <>
                <div className="tabs"><button className={tab === "terminal" ? "active" : ""} onClick={() => setTab("terminal")}>Comandos</button><button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>Archivos</button></div>
                {tab === "terminal" ? <div className="terminal-panel"><div className="terminal-top"><span><i /><i /><i /></span><code>shell · límite de 120 s · salida al finalizar</code></div><form onSubmit={(event) => { event.preventDefault(); run("exec"); }}><label htmlFor="command">Comando remoto</label><div className="command-line"><span>$</span><input id="command" value={command} onChange={(event) => setCommand(event.target.value)} autoComplete="off" spellCheck={false} /><button className="button primary small" disabled={busy || !ready || !["running", "sleeping"].includes(selected.status) || !command.trim()}>{busy ? "Ejecutando…" : "Ejecutar"}</button></div></form><pre aria-live="polite">{output ? `${output.stdout}${output.stderr ? `\n[stderr]\n${output.stderr}` : ""}\n\n[exit ${output.exit_code ?? "sin confirmar"}${output.truncated ? " · salida truncada" : ""}]` : "La salida del comando aparecerá aquí.\nLos comandos se ejecutan en el sandbox, nunca en este servidor."}</pre></div> : <div className="files-panel"><label htmlFor="file-path">Ruta relativa a ~/workspace</label><input id="file-path" value={filePath} onChange={(event) => setFilePath(event.target.value)} /><label htmlFor="file-content">Contenido de texto · máximo 64 KiB</label><textarea id="file-content" rows={9} value={fileContent} onChange={(event) => setFileContent(event.target.value)} spellCheck={false} /><div><button className="button small" disabled={busy || !ready} onClick={() => run("read")}>Leer archivo</button><button className="button primary small" disabled={busy || !ready} onClick={() => run("write")}>Guardar archivo</button></div></div>}
                {selected.provider === "docker" ? <div className="network-panel"><div className="network-heading"><Icon name="lock" size={17} /><div><strong>{selected.egress.length ? "Salida HTTPS limitada" : "Sin acceso a la red"}</strong><p>{selected.egress.length ? selected.egress.join(", ") : "El sandbox solo tiene loopback. La política se fija al crearlo."}</p></div>{selected.egress.length > 0 && <button className="button small" disabled={busy || !ready} onClick={loadNetwork}>{network ? "Actualizar registro" : "Ver registro"}</button>}</div>{network && (network.length ? <ul>{network.map((event, index) => <li key={index}><span className={event.decision}>{event.decision === "allow" ? "Permitido" : "Bloqueado"}</span><code>{event.host || "—"}:{event.port}</code><small>{reasons[event.reason] ?? event.reason} · {new Date(event.time).toLocaleTimeString("es")}</small></li>)}</ul> : <p>Todavía no hay conexiones.</p>)}</div> : <>
                <div className="preview-toolbar"><Icon name="external" size={17} /><label htmlFor="port">Preview HTTPS</label><input id="port" type="number" min={1} max={65535} value={port} onChange={(event) => setPort(Number(event.target.value))} /><button className="button small" disabled={busy || !ready} onClick={() => openPreview(port)}>Generar enlace</button><button className="button small" disabled={busy || !ready} onClick={() => openPreview(7681)}>Terminal web</button>{preview && <a className="button primary small" href={preview} target="_blank" rel="noreferrer">Abrir enlace <Icon name="external" size={13} /></a>}</div>
                <p className="detail-note">La terminal web usa el runtime del proveedor. Inicia sesión allí con tu cuenta de Claude o Codex. Un trabajo autónomo de más de cinco minutos necesita otra política de reposo; este MVP no lo gestiona.</p></>}
                {selectedRuns.length > 0 && <div className="recent-runs"><h3>Ejecuciones recientes</h3>{selectedRuns.slice(0, 5).map((run) => <button key={run.id} onClick={() => { setOutput(run); setTab("terminal"); }}><code>{run.command.startsWith("python3 -c") ? "Operación de archivo" : run.command}</code><Status status={run.status} /></button>)}</div>}
              </>}
            </section>}
            <div className="bottom-note"><Icon name="leaf" size={17} /><span>Sin pools esperando trabajo. Sin Kubernetes. Sin procesos permanentes por agente.</span><span className="muted">{local ? "Docker en tu host" : "Powered by Agent37"}</span></div>
          </>}

          {view === "templates" && <div className="template-grid">{available.map((item) => <article className="template-card" key={item.id}><span className="template-mark large">{item.mark}</span><span className="eyebrow">PREINSTALLED HARNESS</span><h2>{item.name}</h2><p>{item.detail}. Los modelos se pagan con tu cuenta; el uso administrado está desactivado.</p><div className="resource-spec">{specs[data?.provider ?? "agent37"].slice(0, 2).map((spec) => <span key={spec}>{spec}</span>)}</div><button className="button" disabled={!ready || busy || sandboxes.length >= (data?.limit ?? 3)} onClick={() => openCreate(item.id)}>Usar plantilla <Icon name="arrow" size={16} /></button></article>)}</div>}

          {view === "activity" && <section className="activity-panel"><div className="resource-toolbar"><h2>Últimos resultados</h2><button className="button small" disabled={busy} onClick={() => perform(reload)}><Icon name="refresh" size={14} />Actualizar</button></div>{runs.length ? runs.map((run) => <article className="activity-row" key={run.id}><div><Status status={run.status} /><code>{run.command.startsWith("python3 -c") ? "Operación de archivo" : run.command}</code><small>{sandboxes.find((item) => item.id === run.sandbox_id)?.name ?? "Sandbox eliminado"} · {new Date(run.created_at).toLocaleString("es")} · {run.duration_ms === null ? "duración sin confirmar" : `${(run.duration_ms / 1000).toFixed(1)} s de petición, no facturación`}</small></div><details><summary>Ver salida</summary><pre>{run.stdout}{run.stderr && `\n${run.stderr}`}{run.truncated && "\n[Salida truncada]"}</pre></details></article>) : <div className="simple-empty"><Icon name="activity" size={32} /><h2>Aún no hay ejecuciones.</h2><p>Los resultados se guardan en PostgreSQL, incluso si cierras la pestaña.</p></div>}</section>}

          {view === "settings" && <div className="settings-grid"><section className="settings-card"><span className="eyebrow">SERVER CONFIGURATION</span><h2>Conexiones</h2><p>Los secretos permanecen en el servidor. Nunca se envían al navegador ni se guardan en el repositorio.</p>{["DATABASE_URL", "ADMIN_PASSWORD", "AUTH_SECRET", "APP_ORIGIN", local ? "DOCKER_SOCKET" : "AGENT37_API_KEY"].map((key) => <div className="config-row" key={key}><code>{key}</code><span className={["DOCKER_SOCKET", "AGENT37_API_KEY"].includes(key) ? data?.providerReady ? "config-ok" : "muted" : data?.configured ? "config-ok" : "muted"}>{["DOCKER_SOCKET", "AGENT37_API_KEY"].includes(key) ? data?.providerReady ? "Configurado" : "Pendiente" : data?.configured ? "Configurado" : "Revisa .env.local"}</span></div>)}<p>Consulta <code>README.md</code> para iniciar PostgreSQL, migrar el esquema y proteger el despliegue.</p></section><section className="settings-card"><span className="eyebrow">EFFICIENCY DEFAULTS</span><h2>Límites con intención.</h2><div className="config-row"><span>Máximo de sandboxes</span><strong>{data?.limit ?? 3}</strong></div><div className="config-row"><span>Suspensión por inactividad</span><strong>{local ? "Manual" : "5 minutos"}</strong></div><div className="config-row"><span>Duración máxima de comandos</span><strong>120 segundos</strong></div><div className="config-row"><span>{local ? "Red por defecto" : "Previews privados"}</span><strong>{local ? "Denegada" : "5 minutos"}</strong></div><div className="config-row"><span>Modelos administrados</span><strong>Desactivados</strong></div><p>La cuota incluye entornos detenidos y creaciones sin confirmar. Los tiempos de petición no representan consumo facturado{local ? "." : "; consulta la factura del proveedor."}</p></section></div>}

          <footer>Agent Harbor <span>Tu harness. Tu workspace. Menos infraestructura.</span><span>Un MVP funcional, no una plataforma multi-tenant.</span></footer>
        </div>
      </main>

      {creating && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="create-title"><button className="modal-close" aria-label="Cerrar" disabled={busy} onClick={() => setCreating(false)}><Icon name="close" /></button><span className="template-mark"><Icon name="cube" size={25} /></span><h2 id="create-title">Un nuevo espacio para construir.</h2><p>{specs[data?.provider ?? "agent37"].join(" · ")}.<br />{local ? "Se creará un contenedor endurecido en tu host." : "Se creará un recurso real y facturable en Agent37."}</p><form onSubmit={create}><label htmlFor="sandbox-name">Nombre del sandbox</label><input id="sandbox-name" required maxLength={60} placeholder="mi-coding-agent" value={name} onChange={(event) => setName(event.target.value)} disabled={busy} autoFocus /><label htmlFor="project">Proyecto</label><input id="project" required maxLength={60} value={project} onChange={(event) => setProject(event.target.value)} disabled={busy} /><label htmlFor="template">Plantilla</label><select id="template" value={template} onChange={(event) => setTemplate(event.target.value as typeof template)} disabled={busy}>{available.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>{local && <><label htmlFor="egress">Dominios HTTPS permitidos (opcional)</label><input id="egress" placeholder="registry.npmjs.org, api.github.com" value={egress} onChange={(event) => setEgress(event.target.value)} disabled={busy} autoComplete="off" spellCheck={false} /></>}<div className="modal-info"><Icon name="leaf" size={17} />{local ? "Vacío significa sin red. No se admiten comodines y no se puede cambiar después." : "Auto-sleep tras cinco minutos. El disco sigue teniendo coste en reposo."}</div><button className="button primary full-width" disabled={busy || !ready}>{busy ? "Creando entorno…" : "Crear sandbox"}<Icon name="arrow" size={17} /></button></form>{error && <p className="card-error" role="alert">{error} Revisa la reserva en la lista antes de crear otro.</p>}</section></div>}
      {login && <div className="modal-backdrop"><section className="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="login-title"><button className="modal-close" aria-label="Cerrar" onClick={() => { setLogin(false); setPassword(""); }}><Icon name="close" /></button><span className="template-mark"><Icon name="lock" size={25} /></span><h2 id="login-title">Acceso al workspace.</h2><p>Usa la contraseña del operador configurada en el servidor.</p><form onSubmit={(event) => { event.preventDefault(); perform(async () => { await request("/api/session", { password }); setPassword(""); setLogin(false); }); }}><label htmlFor="password">Contraseña</label><input id="password" type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus /><button className="button primary full-width" disabled={busy || !data?.configured}>{busy ? "Conectando…" : "Iniciar sesión"}<Icon name="arrow" size={17} /></button></form>{error && <p className="card-error" role="alert">{error}</p>}</section></div>}
    </div>
  );
}

function Metric({ icon, label, value, detail }: { icon: string; label: string; value: string; detail: string }) {
  return <article className="metric"><div><span>{label}</span><Icon name={icon} size={17} /></div><strong>{value}</strong><small>{detail}</small></article>;
}
