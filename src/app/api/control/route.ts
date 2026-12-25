import { z } from "zod";
import { authenticated, missingConfiguration, requireAccess } from "@/lib/auth";
import { actionSchema } from "@/lib/contracts";
import { AppError, errorResponse } from "@/lib/errors";
import { providerReady } from "@/lib/provider";
import { act, dashboard } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET(request: Request) {
  const missing = missingConfiguration();
  if (!["", "agent37", "docker"].includes(process.env.HARBOR_PROVIDER ?? "")) missing.push("HARBOR_PROVIDER (agent37 o docker)");
  const allowed = authenticated(request);
  const base = {
    configured: !missing.length, authenticated: allowed, missing,
    provider: process.env.HARBOR_PROVIDER === "docker" ? "docker" : "agent37", providerReady: false,
    sandboxes: [], runs: [], limit: 3,
  };
  if (!allowed) return Response.json(base, { headers: { "Cache-Control": "no-store" } });
  try {
    return Response.json({ ...base, providerReady: await providerReady(), ...await dashboard() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    requireAccess(request, true);
    const text = await request.text();
    if (Buffer.byteLength(text) > 100_000) throw new AppError("Solicitud demasiado grande.", 413, "body_too_large");
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new AppError("JSON no valido.", 400, "invalid_json"); }
    const input = actionSchema.parse(body);
    return Response.json(await act(input), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message ?? "Solicitud no valida.", code: "invalid_request" }, { status: 400 });
    return errorResponse(error);
  }
}
