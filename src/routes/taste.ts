import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { requireAuth, type AuthEnv } from "../lib/requireAuth.js";

// GET/PUT /api/taste — per-user personalization profile (taste v2).
// Auth is the existing better-auth session (requireAuth); the row is
// keyed by the session user id, so a user can only read/write their own.
const tasteRoute = new Hono<AuthEnv>();
tasteRoute.use("*", requireAuth);

let ensured: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  // Idempotent; also shipped as drizzle/0010_add_user_taste.sql.
  ensured ??= db
    .execute(
      sql`CREATE TABLE IF NOT EXISTS "user_taste" (
        "user_id" text PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
        "data" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "updated_at" timestamp DEFAULT now() NOT NULL
      )`,
    )
    .then(() => undefined);
  return ensured;
}

tasteRoute.get("/", async (c) => {
  try {
    await ensureTable();
    const rows = (await db.execute(
      sql`SELECT "data" FROM "user_taste" WHERE "user_id" = ${c.get("userId")}`,
    )) as unknown as { data: unknown }[];
    return c.json({ taste: rows[0]?.data ?? null });
  } catch (err) {
    console.error("taste get failed", err);
    return c.json({ error: "Failed to load taste" }, 500);
  }
});

tasteRoute.put("/", async (c) => {
  let body: { taste?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const taste = body?.taste;
  if (!taste || typeof taste !== "object" || Array.isArray(taste)) {
    return c.json({ error: "taste object required" }, 400);
  }
  if (JSON.stringify(taste).length > 64 * 1024) {
    return c.json({ error: "taste profile too large" }, 413);
  }
  try {
    await ensureTable();
    await db.execute(
      sql`INSERT INTO "user_taste" ("user_id", "data", "updated_at")
          VALUES (${c.get("userId")}, ${JSON.stringify(taste)}::jsonb, now())
          ON CONFLICT ("user_id") DO UPDATE
          SET "data" = EXCLUDED."data", "updated_at" = now()`,
    );
    return c.json({ ok: true });
  } catch (err) {
    console.error("taste put failed", err);
    return c.json({ error: "Failed to save taste" }, 500);
  }
});

export default tasteRoute;
