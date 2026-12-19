import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

// Every test starts from empty storage and a freshly migrated database, so
// tests cannot depend on each other or on the order they run in.
beforeEach(async () => {
  await reset();
  const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
  await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);
});
