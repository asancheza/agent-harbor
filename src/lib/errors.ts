export class AppError extends Error {
  constructor(message: string, public status = 500, public code = "internal_error") {
    super(message);
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.status });
  }
  // Database/network errors can contain credentials; never forward or log their raw messages.
  console.error("Harbor request failed", error instanceof Error ? error.name : "UnknownError");
  return Response.json({ error: "Error interno. Comprueba PostgreSQL y la configuracion del servidor.", code: "internal_error" }, { status: 500 });
}
