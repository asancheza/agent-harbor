# Agent Harbor

MVP de un control plane para agentes: Next.js/TypeScript, PostgreSQL y un adaptador REST de Agent37. Marca e interfaz propias; no es infraestructura de sandbox independiente ni una plataforma multi-tenant.

## GitHub Pages

La pagina publica esta en `static-site/`: HTML y CSS sin framework, con scripts pequenos para tema y copia. Comparte los tokens de `src/styles/theme.css` con el dashboard: paletas Linear/Linear Light de kube-commander, Inter local, bordes finos y superficies neutras. Arranca en oscuro y permite guardar la eleccion de tema. La fuente conserva su licencia SIL OFL en `public/design/Inter-LICENSE.txt`. No carga fuentes o scripts externos y funciona bajo una ruta de repositorio como `https://asancheza.github.io/agent-harbor/`.

```sh
npm run test:pages
npm run build:pages
```

El resultado en `dist-pages/` contiene exclusivamente la pagina, los estilos compartidos, scripts y assets de `design/`, junto a `.nojekyll`; no incluye backend, dependencias ni `.env.local`. Publica ese contenido en la rama `gh-pages` y configura **Settings > Pages > Deploy from a branch > gh-pages > / (root)** en `github.com/asancheza/agent-harbor`. No necesita un workflow personalizado ni permisos de escritura de workflows. Cuando actualices el sitio, elimina de la rama de publicacion cualquier asset que ya no forme parte del build.

GitHub Pages no ejecuta Node.js, PostgreSQL ni la API. Las vistas de terminal son ilustrativas y estan etiquetadas como tales. El dashboard funcional se ejecuta por separado siguiendo la guia de abajo.

### Propuesta de valor y comparativas

El ahorro defendible es reducir horas de computo reservado en idle, no usar menos CPU por tarea ni tener una tarifa propia menor a Agent37. El calculador de la pagina compara el mismo runtime siempre encendido con una politica de reposo: incluye el disco retenido durante 730 horas, cinco minutos de idle por sesion y redondeo de minutos. La fuente y todas las exclusiones se muestran junto a los resultados.

`static-site/pricing.mjs` conserva una instantanea de tarifas publicas consultadas el 20 de diciembre de 2026. La tabla incluye Agent37 directo (mismo precio que el runtime de Harbor), E2B y Daytona, con limites de planes, sesiones y unidades GB/GiB visibles. No es una comparativa de throughput, de CPU ejecutada ni una factura completa; no incluye el control plane, modelos, trafico, herramientas o impuestos. Actualiza las tarifas desde sus fuentes antes de usarla para decidir una compra.

## Inicio

Necesitas Node.js 22.13+ y PostgreSQL 17+.

```sh
npm ci
cp .env.example .env.local
```

Edita `.env.local`:

- `DATABASE_URL`: conexion a PostgreSQL.
- `ADMIN_PASSWORD`: al menos 12 caracteres; usa una contrasena aleatoria.
- `AUTH_SECRET`: al menos 32 caracteres aleatorios. Puedes generar uno con `openssl rand -hex 32`.
- `APP_ORIGIN`: origen exacto del navegador, por ejemplo `http://localhost:3000`.
- `AGENT37_API_KEY`: clave de tu workspace de Agent37, con saldo para crear instancias.
- `CONTROL_API_KEY`: opcional, secreto distinto para clientes backend.
- `MAX_SANDBOXES`: cuota de instancias, predeterminada 3; incluye detenidas y creaciones no confirmadas.

Si usas Docker, configura `POSTGRES_PASSWORD` en tu shell y ejecuta `docker compose up -d postgres`. Haz coincidir la contrasena con `DATABASE_URL`. El puerto de PostgreSQL solo se publica en loopback. Tambien puedes usar tu PostgreSQL existente, con una base de datos dedicada.

```sh
npm run db:migrate
npm run dev
```

Abre `http://localhost:3000`. Sin configuracion, puedes ver el dashboard vacio y las instrucciones, pero no consultar datos ni ejecutar operaciones. No hay recursos, saldos, ejecuciones o ahorros simulados. Inicia sesion con la contrasena del operador para conectar el workspace.

## Flujo funcional

1. Crea un sandbox Linux, Claude Code o Codex. Es un recurso real y facturable: 2 vCPU, 4 GB RAM y 4 GB de disco en Estados Unidos.
2. Ejecuta un comando. El servidor llama al sandbox, nunca ejecuta la orden localmente. La salida aparece al finalizar, no en streaming.
3. Lee o guarda texto en `~/workspace`, con rutas relativas y un limite de 64 KiB. Los archivos sobreviven a stop/start.
4. Para Claude o Codex, genera el enlace de terminal web (7681), abrelo e inicia sesion en el harness con tu propia cuenta.
5. Inicia una aplicacion en el sandbox y genera un preview para su puerto. Los enlaces son autenticados y caducan en cinco minutos. No se crean puertos publicos.
6. Consulta el estado, deten o elimina la instancia. Detener interrumpe procesos y conserva archivos; eliminar destruye los datos y termina el consumo de esa instancia.

Ejemplo de servidor de preview, ejecutado **dentro del sandbox**:

```sh
mkdir -p ~/workspace/site
printf '<h1>Hello from Harbor</h1>' > ~/workspace/site/index.html
nohup python3 -m http.server 3000 --bind 0.0.0.0 --directory ~/workspace/site > ~/workspace/site/server.log 2>&1 < /dev/null &
```

Genera el enlace para el puerto 3000. Los procesos en segundo plano siguen la politica de auto-sleep; no cuentan como actividad por si solos.

## Eficiencia y limites

- Un servicio Next.js, sin Redis, Kubernetes, workers ni pools precalentados.
- Pool PostgreSQL de cinco conexiones y bloqueo por sandbox para serializar operaciones.
- Auto-sleep a los cinco minutos. El disco sigue facturandose mientras se conserve.
- Comandos envueltos en `timeout`: 120 segundos y cinco segundos para terminar procesos. Se requiere `timeout` de GNU coreutils en la plantilla.
- El limite aplica al comando y sus descendientes que permanezcan en su grupo. No controla procesos que el propio comando desacople ni trabajos iniciados desde la terminal web.
- **No uses este MVP para trabajos autonomos de mas de cinco minutos**: Agent37 puede dormirlos aun estando ocupados. Gestionar leases de trabajo y cambiar la politica de reposo es una ampliacion posterior.
- Modelos administrados desactivados con presupuesto cero. Tu cuenta de Claude/Codex o tus claves pagan sus propios tokens.
- Sin polling continuo: actualizar la lista consulta PostgreSQL; "Consultar estado" consulta el proveedor sin despertar la instancia.
- El historial muestra los ultimos 30 resultados; cada salida persistida se limita a 64 Ki caracteres por stream. El historial de comandos puede contener informacion sensible: evita introducir secretos en las ordenes y aplica una politica de retencion antes de produccion.
- Los tiempos registrados miden la peticion, **no** CPU consumida ni facturacion. El consumo monetario real se consulta en Agent37. No hay facturacion propia en este MVP.

## Errores y recuperacion

Las creaciones se reservan en PostgreSQL antes de llamar al proveedor. La cuota y la reserva son atomicas. El UUID local se envia como `Idempotency-Key`: si se pierde la respuesta, "Recuperar creacion" reutiliza el mismo UUID y cuerpo, sin solicitar otra instancia dentro de la ventana del proveedor. Tras 23 horas no se reintenta automaticamente: reconcilia la instancia con `metadata.harbor_id` en Agent37 y con la fila local antes de liberar reservas. No borres una reserva sin comprobar que no hay recursos remotos.

Los comandos tienen un UUID persistido enviado como `name` al proveedor. Una respuesta incierta deja el resultado como `unknown`; una caida del servidor puede dejarlo como `running`. Ambos bloquean nuevos comandos. Inspecciona la terminal web o deten el sandbox para interrumpir el trabajo y desbloquearlo. Nunca repitas un comando incierto a ciegas.

Las operaciones de ciclo de vida se pueden volver a consultar despues de una caida; no hay una transaccion distribuida entre PostgreSQL y el proveedor. Una instancia eliminada fuera de Harbor se marca como eliminada al consultar su estado (404).

## API

`GET /api/control`: configuracion publica minima; recursos e historial solamente con sesion o Bearer valido.

`POST /api/control`: JSON discriminado por `action`. Admite `create`, `inspect`, `start`, `stop`, `delete`, `exec`, `read`, `write` y `preview`.

Los clientes backend pueden usar `Authorization: Bearer <CONTROL_API_KEY>`. Los clientes de navegador usan cookie HttpOnly/SameSite=Strict y validacion del origen en las mutaciones. Nunca uses `AGENT37_API_KEY` en el navegador.

```sh
curl http://localhost:3000/api/control \
  -H "Authorization: Bearer $CONTROL_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"action":"exec","id":"UUID_LOCAL_DEL_SANDBOX","requestId":"UUID_NUEVO","command":"node --version"}'
```

## Verificacion

```sh
npm run lint
npm test
npm run build
```

Las pruebas unitarias usan un transporte HTTP falso, exclusivamente dentro de tests. Para probar persistencia, cuotas y recuperacion:

```sh
TEST_DATABASE_URL=postgresql://.../base_dedicada_de_tests npm test
```

Las pruebas de integracion crean y limpian solamente sus propios registros; usa una base dedicada. No crean recursos remotos ni realizan cargos.

## Despliegue

Usa un proceso Node persistente (`npm run build && npm start`) y PostgreSQL privado. Este MVP no esta pensado para funciones serverless con limites cortos: las operaciones pueden durar hasta 150 segundos. Aplica HTTPS y fija `APP_ORIGIN` a tu dominio para activar cookies Secure. Configura limites de cuerpo y de tasa en el reverse proxy. El login tiene limite global persistido de cinco fallos por quince minutos.

No publiques el runtime bajo el origen del control plane ni compartas el acceso del operador entre clientes. Para ofrecer un SaaS faltan organizaciones/RBAC, claves por cliente, ledger de consumo facturable, cuotas de ejecucion globales, retencion y reconciliacion automatica. La cuota de este MVP limita instancias y almacenamiento reservado, **no es un tope monetario**: los previews, terminales y procesos desacoplados pueden mantener computo activo.

El runtime usa los endpoints documentados de [Agent37](https://www.agent37.com/docs/quickstart.md). La interfaz `SandboxProvider` permite reemplazarlo sin cambiar el dashboard. Los contratos se validan en el servidor; cambios en la API del proveedor se muestran como error, no como exito.
