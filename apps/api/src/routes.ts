import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { ABI_VERSION } from "@clause/abi3";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { PruvRunner } from "./runner.js";
import {
  MAX_BODY_BYTES,
  ValidationError,
  validateCompileRequest,
  validateEncodeRequest,
} from "./validation.js";

interface RateBucket {
  count: number;
  resetAt: number;
}

export const MAX_RPC_PROXY_BODY_BYTES = 2_237_632;

export const PROXY_ALLOWED_RPC_METHODS = [
  "paranoid_getContractProtocol",
  "paranoid_createObject",
  "paranoid_getObjectStatus",
  "paranoid_getObjectInstances",
  "paranoid_verifyReceipt",
  "paranoid_verifyObjectReceipt",
  "paranoid_walletWatchObject",
  "paranoid_walletFundObject",
  "paranoid_previewObjectCall",
  "paranoid_walletCallObject",
] as const;

const PROXY_ALLOWED_RPC_SET = new Set<string>(PROXY_ALLOWED_RPC_METHODS);

/**
 * Strictly validates an opt-in local RPC proxy target URL:
 * - Only http:// or https://
 * - Hostname must strictly be 127.0.0.1, localhost, or [::1]
 * - Explicit numeric port required (1..65535)
 * - No credentials, path (other than empty or "/"), query string, or hash fragment
 */
export function validateLoopbackProxyTarget(
  raw: string | undefined,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Missing X-Clause-Rpc-Target header" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Malformed RPC target URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "RPC target must use http:// or https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "RPC target must not embed credentials" };
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      error: "RPC target must not contain query strings or hash fragments",
    };
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    return { ok: false, error: "RPC target must not contain a non-root path" };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
    return {
      ok: false,
      error: `RPC proxy target host "${host}" is blocked; only 127.0.0.1, localhost, or [::1] is permitted`,
    };
  }
  if (!parsed.port) {
    return {
      ok: false,
      error: "RPC target must include an explicit loopback port",
    };
  }
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: "RPC target port must be between 1 and 65535" };
  }
  return { ok: true, url: `${parsed.protocol}//${parsed.host}` };
}

export interface ApiOptions {
  runner?: PruvRunner;
  rateLimitPerMinute?: number;
  /** Comma-separated CORS origin allowlist (defaults to CLAUSE_CORS_ORIGIN env or "*"). */
  corsOrigin?: string;
  /** Optional directory containing built SvelteKit static assets (defaults to CLAUSE_STATIC_DIR env). */
  staticDir?: string;
  /** Opt-in local loopback-only RPC proxy (defaults to CLAUSE_ENABLE_LOCAL_RPC_PROXY === "1"). */
  enableLocalRpcProxy?: boolean;
  /** Optional fetch implementation override for unit tests. */
  rpcFetchImpl?: typeof fetch;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export function parseCorsAllowlist(raw: string | undefined): string[] | "*" {
  if (!raw || !raw.trim()) return "*";
  const list = raw
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (list.length === 0 || list.includes("*")) return "*";
  return list;
}

async function resolveStaticFile(
  staticRoot: string,
  reqPath: string,
): Promise<{ filePath: string; cacheControl: string } | null> {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    return null;
  }
  const normalized = decodedPath.replace(/^\/+/, "");
  const candidate = resolve(staticRoot, normalized);
  if (candidate !== staticRoot && !candidate.startsWith(staticRoot + sep)) {
    return null;
  }

  try {
    const info = await stat(candidate);
    if (info.isFile()) {
      const immutable = decodedPath.startsWith("/_app/immutable/");
      return {
        filePath: candidate,
        cacheControl: immutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      };
    }
    if (info.isDirectory()) {
      const nestedIndex = resolve(candidate, "index.html");
      const indexInfo = await stat(nestedIndex);
      if (indexInfo.isFile()) {
        return { filePath: nestedIndex, cacheControl: "no-cache" };
      }
    }
  } catch {
    // Fall through to SPA fallback for extension-less routes
  }

  // Do not serve SPA HTML for missing static assets with explicit file extensions
  const ext = extname(normalized);
  if (ext && ext !== ".html") {
    return null;
  }

  for (const fallbackName of ["index.html", "404.html"]) {
    const fallbackPath = resolve(staticRoot, fallbackName);
    try {
      const info = await stat(fallbackPath);
      if (info.isFile()) {
        return { filePath: fallbackPath, cacheControl: "no-cache" };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function createApp(options: ApiOptions = {}) {
  const app = new Hono();
  const runner = options.runner ?? new PruvRunner();
  const maxPerMinute = options.rateLimitPerMinute ?? 60;
  const buckets = new Map<string, RateBucket>();

  const allowlist = parseCorsAllowlist(
    options.corsOrigin ?? process.env.CLAUSE_CORS_ORIGIN,
  );
  const staticDirRaw = (
    options.staticDir ??
    process.env.CLAUSE_STATIC_DIR ??
    ""
  ).trim();
  const staticRoot = staticDirRaw ? resolve(staticDirRaw) : null;
  const localRpcProxyEnabled =
    options.enableLocalRpcProxy ??
    process.env.CLAUSE_ENABLE_LOCAL_RPC_PROXY === "1";
  const rpcFetchImpl = options.rpcFetchImpl ?? fetch;

  app.use(
    "/api/*",
    cors({
      origin:
        allowlist === "*"
          ? "*"
          : (origin) => {
              const normalized = origin.replace(/\/+$/, "");
              return allowlist.includes(normalized) ? origin : null;
            },
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type", "X-Clause-Rpc-Target"],
    }),
  );

  // Simple in-memory per-IP rate limiter for POST solver routes
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST") {
      const ip =
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
      const now = Date.now();
      const existing = buckets.get(ip);
      if (!existing || now > existing.resetAt) {
        buckets.set(ip, { count: 1, resetAt: now + 60_000 });
      } else {
        existing.count += 1;
        if (existing.count > maxPerMinute) {
          return c.json({ ok: false, error: "Rate limit exceeded" }, 429);
        }
      }
    }
    await next();
  });

  app.get("/api/health", async (c) => {
    const status = await runner.getStatus();
    return c.json({
      ok: true,
      pruvAvailable: status.pruvAvailable,
      z3Available: status.z3Available,
      encoderAvailable: status.encoderAvailable,
      pruvVersion: status.pruvVersion,
      z3Version: status.z3Version,
      abiVersion: ABI_VERSION,
      localRpcProxyAvailable: localRpcProxyEnabled,
    });
  });

  app.post("/api/rpc-proxy", async (c) => {
    if (!localRpcProxyEnabled) {
      return c.json(
        {
          ok: false,
          error:
            "Local RPC proxy is disabled. Start Clause with CLAUSE_ENABLE_LOCAL_RPC_PROXY=1 on a local host to enable loopback RPC proxying.",
        },
        403,
      );
    }

    const targetCheck = validateLoopbackProxyTarget(
      c.req.header("x-clause-rpc-target"),
    );
    if (!targetCheck.ok) {
      return c.json({ ok: false, error: targetCheck.error }, 400);
    }

    const contentLength = Number(c.req.header("content-length") ?? "0");
    if (contentLength > MAX_RPC_PROXY_BODY_BYTES) {
      return c.json(
        {
          ok: false,
          error: `RPC proxy request exceeds ${MAX_RPC_PROXY_BODY_BYTES} bytes`,
        },
        413,
      );
    }

    const rawBody = await c.req.raw.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_RPC_PROXY_BODY_BYTES) {
      return c.json(
        {
          ok: false,
          error: `RPC proxy request exceeds ${MAX_RPC_PROXY_BODY_BYTES} bytes`,
        },
        413,
      );
    }

    // Parse only to inspect & allowlist the JSON-RPC method; forward rawBody verbatim
    let parsedMeta: unknown;
    try {
      parsedMeta = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: "Invalid JSON-RPC request body" }, 400);
    }
    if (
      !parsedMeta ||
      typeof parsedMeta !== "object" ||
      Array.isArray(parsedMeta)
    ) {
      return c.json(
        { ok: false, error: "JSON-RPC batch or non-object payloads are blocked" },
        400,
      );
    }
    const method = (parsedMeta as Record<string, unknown>).method;
    if (typeof method !== "string" || !PROXY_ALLOWED_RPC_SET.has(method)) {
      return c.json(
        {
          ok: false,
          error: `RPC method "${String(method)}" is not in the proxy allowlist`,
        },
        403,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const upstream = await rpcFetchImpl(targetCheck.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawBody,
        redirect: "manual",
        signal: controller.signal,
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        return c.json(
          { ok: false, error: "Upstream RPC redirect rejected" },
          502,
        );
      }
      const upstreamText = await upstream.text();
      return new Response(upstreamText, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("content-type") ?? "application/json",
          "Cache-Control": "no-store",
        },
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to reach loopback RPC";
      return c.json({ ok: false, error: `RPC proxy upstream error: ${message}` }, 502);
    } finally {
      clearTimeout(timer);
    }
  });

  async function readJsonBody(req: Request): Promise<unknown> {
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BODY_BYTES) {
      throw new ValidationError(`Request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    const text = await req.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
      throw new ValidationError(`Request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new ValidationError("Invalid JSON request body");
    }
  }

  app.post("/api/compile", async (c) => {
    try {
      const req = validateCompileRequest(await readJsonBody(c.req.raw));
      const result = await runner.compile(req.source, req.params);
      return c.json(result, result.ok ? 200 : 422);
    } catch (err) {
      if (err instanceof ValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      return c.json({ ok: false, error: "Internal compiler error" }, 500);
    }
  });

  app.post("/api/verify", async (c) => {
    try {
      const req = validateCompileRequest(await readJsonBody(c.req.raw));
      const result = await runner.verify(req.source, req.params);
      return c.json(result, result.ok ? 200 : 422);
    } catch (err) {
      if (err instanceof ValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      return c.json({ ok: false, error: "Internal verifier error" }, 500);
    }
  });

  app.post("/api/smt", async (c) => {
    try {
      const req = validateCompileRequest(await readJsonBody(c.req.raw));
      const result = await runner.smt(req.source, req.params);
      return c.json(result, result.ok ? 200 : 422);
    } catch (err) {
      if (err instanceof ValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      return c.json({ ok: false, error: "Internal SMT export error" }, 500);
    }
  });

  app.post("/api/encode", async (c) => {
    try {
      const def = validateEncodeRequest(await readJsonBody(c.req.raw));
      const result = await runner.encodeDefinition(def);
      return c.json(result, result.ok ? 200 : 422);
    } catch (err) {
      if (err instanceof ValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      return c.json({ ok: false, error: "Internal encoder error" }, 500);
    }
  });

  if (staticRoot) {
    app.get("*", async (c) => {
      if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
        return c.json({ ok: false, error: "Not found" }, 404);
      }
      const resolved = await resolveStaticFile(staticRoot, c.req.path);
      if (!resolved) {
        return c.text("Not found", 404);
      }
      const ext = extname(resolved.filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      const body = await readFile(resolved.filePath);
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": resolved.cacheControl,
        },
      });
    });
  }

  return app;
}
