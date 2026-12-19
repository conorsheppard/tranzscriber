import { Hono } from "hono";
import type { Env } from "./env";
import { internalApi } from "./internal";
import { publicApi } from "./public";

const app = new Hono<{ Bindings: Env }>();

app.route("/v1", publicApi);
app.route("/internal/v1", internalApi);

app.notFound((c) => c.json({ reason: "not_found" }, 404));
app.onError((err, c) => {
  // Log the error, never request content: bodies are ciphertext, but headers hold tokens.
  console.error(JSON.stringify({ event: "unhandled_error", path: new URL(c.req.url).pathname, message: String(err) }));
  return c.json({ reason: "internal_error" }, 500);
});

export default app;
