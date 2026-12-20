import { db, schema } from "../src/lib/db";

async function main() {
  try {
    await db().query(schema);
    console.log("Harbor schema ready.");
  } finally {
    await db().end();
  }
}
main().catch((error: unknown) => {
  console.error("Harbor migration failed", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
});
