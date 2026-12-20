import { z } from "zod";
import { cookie, equalSecret, missingConfiguration, requireOrigin, sessionToken } from "@/lib/auth";
import { withLock } from "@/lib/db";
import { AppError, errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    if (missingConfiguration().length) throw new AppError("Completa la configuracion del servidor.", 503, "setup_required");
    requireOrigin(request);
    const text = await request.text();
    if (text.length > 1024) throw new AppError("Solicitud demasiado grande.", 413);
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new AppError("JSON no valido.", 400); }
    const input = z.object({ password: z.string().max(256) }).strict().parse(body);
    // A global database-backed limit cannot be bypassed by spoofing forwarded IP headers.
    return await withLock("operator-login", async (client) => {
      const result = await client.query<{ failures: number; retry_at: Date }>("SELECT * FROM harbor_login_attempts WHERE identity='operator'");
      const previous = result.rows[0];
      if (previous && previous.failures >= 5 && previous.retry_at.getTime() > Date.now()) {
        throw new AppError("Demasiados intentos. Espera quince minutos.", 429, "rate_limited");
      }
      if (!equalSecret(input.password, process.env.ADMIN_PASSWORD ?? "")) {
        await client.query(
          `INSERT INTO harbor_login_attempts(identity,failures,retry_at) VALUES('operator',1,now()+interval '15 minutes')
           ON CONFLICT(identity) DO UPDATE SET failures=CASE WHEN harbor_login_attempts.retry_at<=now() THEN 1 ELSE harbor_login_attempts.failures+1 END,
           retry_at=CASE WHEN harbor_login_attempts.retry_at<=now() THEN now()+interval '15 minutes' ELSE harbor_login_attempts.retry_at END`,
        );
        throw new AppError("Contrasena incorrecta.", 401, "unauthorized");
      }
      await client.query("DELETE FROM harbor_login_attempts WHERE identity='operator'");
      return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie(sessionToken()), "Cache-Control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: "Contrasena no valida." }, { status: 400 });
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    requireOrigin(request);
    return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie("", true) } });
  } catch (error) {
    return errorResponse(error);
  }
}
