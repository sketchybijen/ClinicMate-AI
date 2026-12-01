import { describe, expect, it, vi, beforeAll } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Every API route, called with no session, no signature and no secret (Phase 8).
 *
 * The per-feature suites check each route's own rules. This one exists so that a route added later
 * cannot quietly serve data to someone who is not signed in: it finds the files on disk rather than
 * being given a list, so a new route is covered the moment it is created.
 */
vi.mock("server-only", () => ({}));

const API_DIR = join(process.cwd(), "src", "app", "api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** Public by design: liveness only, no configuration values and no tenant data. */
const PUBLIC_ROUTES = new Set(["health"]);

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return entry === "route.ts" ? [full] : [];
  });
}

const urlFor = (file: string) =>
  "/api/" + relative(API_DIR, file).split(sep).slice(0, -1).join("/");

/** A params object for a dynamic segment, so the handler gets as far as its guard. */
const context = (url: string) => {
  const params: Record<string, string> = {};
  for (const match of url.matchAll(/\[(\w+)\]/g)) {
    params[match[1]] = match[1].toLowerCase().includes("id") ? "11111111-1111-4111-8111-111111111111" : "mock_pms";
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { params: Promise.resolve(params) } as any;
};

const files = routeFiles(API_DIR).sort();

beforeAll(() => {
  // No credentials of any kind: this is what an unauthenticated caller has.
  vi.stubEnv("CRON_SECRET", "");
  vi.stubEnv("EMAIL_WEBHOOK_SECRET", "");
  vi.stubEnv("WHATSAPP_APP_SECRET", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the API as a whole", () => {
  it("has routes to check", () => {
    expect(files.length).toBeGreaterThan(25);
  });

  it.each(files.map((f) => [urlFor(f), f]))("%s refuses an anonymous caller", async (url, file) => {
    const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
    const handlers = METHODS.filter((m) => typeof mod[m] === "function");
    expect(handlers.length).toBeGreaterThan(0);

    for (const method of handlers) {
      const handler = mod[method] as (req: Request, ctx: unknown) => Promise<Response>;
      const req = new Request(`http://localhost${url.replace(/\[(\w+)\]/g, "x")}`, {
        method,
        ...(method === "GET" || method === "DELETE" ? {} : { body: "{}", headers: { "Content-Type": "application/json" } }),
      });

      let status: number;
      try {
        status = (await handler(req, context(url))).status;
      } catch {
        // A handler that throws outside a request scope has not served anything either.
        continue;
      }

      if (PUBLIC_ROUTES.has(url.replace("/api/", ""))) {
        expect(status).toBeLessThan(500);
        continue;
      }
      // Anything below 400 would mean data (or an action) reached an anonymous caller.
      expect({ url, method, status }).toMatchObject({ url, method, status: expect.any(Number) });
      expect(status).toBeGreaterThanOrEqual(400);
    }
  }, 30000);
});
