import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { AppError } from "./errors";

export const SESSION_COOKIE = "harbor_session";
const lifetime = 8 * 60 * 60;

export function missingConfiguration(): string[] {
  const missing = ["DATABASE_URL", "ADMIN_PASSWORD", "AUTH_SECRET", "APP_ORIGIN"].filter((key) => !process.env[key]);
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length < 32) missing.push("AUTH_SECRET (minimo 32 caracteres)");
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 12) missing.push("ADMIN_PASSWORD (minimo 12 caracteres)");
  return missing;
}

export function equalSecret(left: string, right: string): boolean {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(left), hash(right));
}

function signature(payload: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new AppError("Configura AUTH_SECRET.", 503, "setup_required");
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function sessionToken(now = Date.now()): string {
  const payload = String(Math.floor(now / 1000) + lifetime);
  return `${payload}.${signature(payload)}`;
}

export function validSession(token: string, now = Date.now()): boolean {
  const parts = token.split(".");
  if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !process.env.AUTH_SECRET) return false;
  const expires = Number(parts[0]);
  const seconds = Math.floor(now / 1000);
  return expires > seconds && expires <= seconds + lifetime && equalSecret(parts[1], signature(parts[0]));
}

export function authenticated(request: Request): boolean {
  if (missingConfiguration().length) return false;
  const apiKey = process.env.CONTROL_API_KEY;
  const authorization = request.headers.get("authorization");
  if (apiKey && authorization?.startsWith("Bearer ") && equalSecret(authorization.slice(7), apiKey)) return true;
  const token = request.headers.get("cookie")?.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  return token ? validSession(token) : false;
}

export function requireAccess(request: Request, mutation = false): void {
  if (missingConfiguration().length) throw new AppError("Configuracion incompleta.", 503, "setup_required");
  if (!authenticated(request)) throw new AppError("Inicia sesion para continuar.", 401, "unauthorized");
  const apiKey = process.env.CONTROL_API_KEY;
  const isApiRequest = apiKey && equalSecret(request.headers.get("authorization") ?? "", `Bearer ${apiKey}`);
  if (mutation && !isApiRequest) requireOrigin(request);
}

export function requireOrigin(request: Request): void {
  if (!process.env.APP_ORIGIN || request.headers.get("origin") !== new URL(process.env.APP_ORIGIN).origin) {
    throw new AppError("Origen no permitido.", 403, "forbidden_origin");
  }
}

export function cookie(value: string, clear = false): string {
  const secure = process.env.APP_ORIGIN?.startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${clear ? 0 : lifetime}${secure}`;
}
