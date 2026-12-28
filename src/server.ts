import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { LRUCache } from "./cache.js";
import { DEFAULT_CONFIG, type BridgeConfig } from "./config.js";
import { MailwomanClient, MailwomanUpstreamError } from "./mailwoman.js";
import {
  buildExtendResponse,
  DEFAULT_TYPES,
  proposeProperties,
  suggestProperties,
  suggestTypes,
} from "./properties.js";
import { reconcileBatch } from "./reconcile.js";
import type {
  CachedAddressRecord,
  ExtendRequest,
  ReconciliationManifest,
  ReconciliationQueryBatch,
} from "./types.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const JSONP_CALLBACK_RE = /^[A-Za-z_$][0-9A-Za-z_$.]*$/;
export const PACKAGE_VERSION = "0.1.0";

export interface ReconciliationServerHandle {
  server: Server;
  cache: LRUCache<string, CachedAddressRecord>;
  client: MailwomanClient;
  config: BridgeConfig;
  start(): Promise<{ host: string; port: number; url: string }>;
  close(): Promise<void>;
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  callback: string | null = null,
): void {
  setCorsHeaders(res);
  const json = JSON.stringify(payload);

  if (callback !== null) {
    if (!JSONP_CALLBACK_RE.test(callback)) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Invalid JSONP callback identifier" }));
      return;
    }
    res.statusCode = statusCode;
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(`/**/${callback}(${json});`);
    return;
  }

  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(json);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sendHtml(res: ServerResponse, statusCode: number, html: string): void {
  setCorsHeaders(res);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
}

function resolveServiceOrigin(req: IncomingMessage, config: BridgeConfig): string {
  if (config.publicUrl !== undefined) {
    return config.publicUrl;
  }
  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto =
    typeof forwardedProto === "string" && forwardedProto.trim() !== ""
      ? forwardedProto.split(",")[0]?.trim() || "http"
      : "http";
  const hostHeader = req.headers["x-forwarded-host"] ?? req.headers.host;
  const host =
    typeof hostHeader === "string" && hostHeader.trim() !== ""
      ? hostHeader.split(",")[0]?.trim()
      : `${config.host}:${config.port}`;
  return `${proto}://${host}`;
}

export function buildManifest(origin: string, serviceName: string): ReconciliationManifest {
  const base = origin.replace(/\/+$/, "");
  return {
    versions: ["0.2"],
    name: serviceName,
    identifierSpace: "https://mailwoman.post/entity/",
    schemaSpace: "https://mailwoman.post/schema/",
    defaultTypes: [...DEFAULT_TYPES],
    view: {
      url: `${base}/view/{{id}}`,
    },
    suggest: {
      property: {
        service_url: base,
        service_path: "/suggest/property",
      },
      type: {
        service_url: base,
        service_path: "/suggest/type",
      },
    },
    extend: {
      propose_properties: {
        service_url: base,
        service_path: "/propose_properties",
      },
      property_settings: [],
    },
  };
}

class RequestBodyError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "RequestBodyError";
    this.statusCode = statusCode;
  }
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new RequestBodyError("Request body exceeds 2 MiB limit", 413);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonParam<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new RequestBodyError(`Invalid JSON in "${label}" parameter`, 400);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateExtendRequest(payload: unknown): ExtendRequest {
  if (!isPlainObject(payload)) {
    throw new RequestBodyError("extend payload must be a JSON object", 400);
  }
  const { ids, properties } = payload;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    throw new RequestBodyError("extend.ids must be an array of strings", 400);
  }
  if (
    !Array.isArray(properties) ||
    !properties.every((p) => isPlainObject(p) && typeof p.id === "string")
  ) {
    throw new RequestBodyError("extend.properties must be an array of { id: string } objects", 400);
  }
  return {
    ids,
    properties: properties.map((p) => ({
      id: p.id as string,
      ...(isPlainObject(p.settings) ? { settings: p.settings } : {}),
    })),
  };
}

function validateQueryBatch(payload: unknown): ReconciliationQueryBatch {
  if (!isPlainObject(payload)) {
    throw new RequestBodyError("queries payload must be a JSON object mapping keys to query objects", 400);
  }
  const batch: ReconciliationQueryBatch = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!isPlainObject(value) || typeof value.query !== "string") {
      throw new RequestBodyError(`queries["${key}"] must be an object with a string "query" field`, 400);
    }
    batch[key] = value as unknown as ReconciliationQueryBatch[string];
  }
  return batch;
}

function renderViewPage(record: CachedAddressRecord): string {
  const rows: Array<[string, string | number | null]> = [
    ["Standardized", record.standardized],
    ["Input", record.input],
    ["Latitude", record.latitude],
    ["Longitude", record.longitude],
    ["House Number", record.house_number],
    ["Street", record.street],
    ["Unit", record.unit],
    ["Locality", record.locality],
    ["Region", record.region],
    ["Postal Code", record.postcode],
    ["Country", record.country],
    ["Resolution Tier", record.resolution_tier],
    ["Epistemic Status", record.epistemic_status],
    ["Uncertainty (m)", record.uncertainty_m],
    ["Coordinate Source", record.coordinate_source],
  ];

  const tableRows = rows
    .filter(([, value]) => value !== null && value !== "")
    .map(
      ([label, value]) =>
        `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(String(value))}</td></tr>`,
    )
    .join("");

  const osmLink =
    record.latitude !== null && record.longitude !== null
      ? `<p><a href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(record.latitude))}&amp;mlon=${encodeURIComponent(String(record.longitude))}#map=17/${encodeURIComponent(String(record.latitude))}/${encodeURIComponent(String(record.longitude))}" target="_blank" rel="noopener noreferrer">View on OpenStreetMap</a></p>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(record.name)} — Mailwoman</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; color: #111; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid #e5e7eb; }
  th { width: 180px; color: #4b5563; }
</style>
</head>
<body>
  <h1>${escapeHtml(record.name)}</h1>
  ${osmLink}
  <table>${tableRows}</table>
</body>
</html>`;
}

export function createReconciliationServer(
  partialConfig: Partial<BridgeConfig> = {},
): ReconciliationServerHandle {
  const config: BridgeConfig = { ...DEFAULT_CONFIG, ...partialConfig };
  const cache = new LRUCache<string, CachedAddressRecord>(config.cacheMaxSize);
  const client = new MailwomanClient({
    baseUrl: config.mailwomanUrl,
    timeoutMs: config.requestTimeoutMs,
    ...(config.mailwomanApiKey !== undefined ? { apiKey: config.mailwomanApiKey } : {}),
  });

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";

      if (method === "OPTIONS") {
        setCorsHeaders(res);
        res.statusCode = 204;
        res.end();
        return;
      }

      const rawUrl = req.url ?? "/";
      const parsedUrl = new URL(rawUrl, "http://localhost");
      const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
      const callback = parsedUrl.searchParams.get("callback");

      if (pathname === "/health" && method === "GET") {
        try {
          const upstream = await client.health();
          sendJson(
            res,
            200,
            {
              status: "ok",
              service: "openrefine-mailwoman",
              version: PACKAGE_VERSION,
              upstream: {
                url: client.baseUrl,
                ...upstream,
              },
              cache: {
                size: cache.size,
                max_size: cache.maxSize,
              },
            },
            callback,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(
            res,
            503,
            {
              status: "degraded",
              service: "openrefine-mailwoman",
              version: PACKAGE_VERSION,
              upstream: {
                url: client.baseUrl,
                status: "unreachable",
                error: message,
              },
              cache: {
                size: cache.size,
                max_size: cache.maxSize,
              },
            },
            callback,
          );
        }
        return;
      }

      if (pathname === "/propose_properties" && (method === "GET" || method === "POST")) {
        let type = parsedUrl.searchParams.get("type") ?? undefined;
        let limitRaw = parsedUrl.searchParams.get("limit");

        if (method === "POST") {
          const body = await readRequestBody(req);
          if (body.trim() !== "") {
            const contentType = (req.headers["content-type"] ?? "").toLowerCase();
            if (contentType.includes("application/json")) {
              const json = parseJsonParam<Record<string, unknown>>(body, "body");
              if (typeof json.type === "string") type = json.type;
              if (typeof json.limit === "number" || typeof json.limit === "string") {
                limitRaw = String(json.limit);
              }
            } else {
              const params = new URLSearchParams(body);
              type = params.get("type") ?? type;
              limitRaw = params.get("limit") ?? limitRaw;
            }
          }
        }

        const limit = limitRaw !== null ? Number.parseInt(limitRaw, 10) : undefined;
        sendJson(res, 200, proposeProperties(type, limit), callback);
        return;
      }

      if (pathname === "/suggest/property" && method === "GET") {
        const prefix = parsedUrl.searchParams.get("prefix") ?? "";
        const cursor = Number.parseInt(parsedUrl.searchParams.get("cursor") ?? "0", 10) || 0;
        sendJson(res, 200, suggestProperties(prefix, cursor), callback);
        return;
      }

      if (pathname === "/suggest/type" && method === "GET") {
        const prefix = parsedUrl.searchParams.get("prefix") ?? "";
        sendJson(res, 200, suggestTypes(prefix), callback);
        return;
      }

      if (pathname.startsWith("/view/") && method === "GET") {
        const id = decodeURIComponent(pathname.slice("/view/".length));
        const record = cache.get(id);
        if (record === undefined) {
          sendHtml(
            res,
            404,
            `<!doctype html><html lang="en"><body><h1>Not Found</h1><p>No cached address found for ID ${escapeHtml(id)}.</p></body></html>`,
          );
          return;
        }
        sendHtml(res, 200, renderViewPage(record));
        return;
      }

      if (pathname === "/reconcile" || pathname === "/") {
        if (method === "GET") {
          const queriesParam = parsedUrl.searchParams.get("queries");
          const extendParam = parsedUrl.searchParams.get("extend");

          if (queriesParam !== null) {
            const batch = validateQueryBatch(parseJsonParam(queriesParam, "queries"));
            const result = await reconcileBatch(batch, client, cache, {
              matchThreshold: config.matchThreshold,
              concurrency: config.concurrency,
            });
            sendJson(res, 200, result, callback);
            return;
          }

          if (extendParam !== null) {
            const extendReq = validateExtendRequest(parseJsonParam(extendParam, "extend"));
            const result = buildExtendResponse(extendReq, cache);
            sendJson(res, 200, result, callback);
            return;
          }

          const origin = resolveServiceOrigin(req, config);
          sendJson(res, 200, buildManifest(origin, config.serviceName), callback);
          return;
        }

        if (method === "POST") {
          const body = await readRequestBody(req);
          const contentType = (req.headers["content-type"] ?? "").toLowerCase();

          let queriesPayload: unknown;
          let extendPayload: unknown;

          if (contentType.includes("application/json")) {
            const parsed = parseJsonParam<unknown>(body, "body");
            if (isPlainObject(parsed)) {
              if ("extend" in parsed) {
                extendPayload =
                  typeof parsed.extend === "string"
                    ? parseJsonParam(parsed.extend, "extend")
                    : parsed.extend;
              } else if ("ids" in parsed && "properties" in parsed) {
                extendPayload = parsed;
              } else if ("queries" in parsed) {
                queriesPayload =
                  typeof parsed.queries === "string"
                    ? parseJsonParam(parsed.queries, "queries")
                    : parsed.queries;
              } else {
                queriesPayload = parsed;
              }
            } else {
              throw new RequestBodyError("JSON request body must be an object", 400);
            }
          } else {
            const params = new URLSearchParams(body);
            const queriesRaw = params.get("queries") ?? parsedUrl.searchParams.get("queries");
            const extendRaw = params.get("extend") ?? parsedUrl.searchParams.get("extend");

            if (extendRaw !== null) {
              extendPayload = parseJsonParam(extendRaw, "extend");
            } else if (queriesRaw !== null) {
              queriesPayload = parseJsonParam(queriesRaw, "queries");
            } else {
              throw new RequestBodyError('Expected form field "queries" or "extend"', 400);
            }
          }

          if (extendPayload !== undefined) {
            const extendReq = validateExtendRequest(extendPayload);
            const result = buildExtendResponse(extendReq, cache);
            sendJson(res, 200, result, callback);
            return;
          }

          const batch = validateQueryBatch(queriesPayload);
          const result = await reconcileBatch(batch, client, cache, {
            matchThreshold: config.matchThreshold,
            concurrency: config.concurrency,
          });
          sendJson(res, 200, result, callback);
          return;
        }

        sendJson(res, 405, { error: `Method ${method} not allowed` });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof RequestBodyError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      if (err instanceof MailwomanUpstreamError) {
        sendJson(res, 502, {
          error: "Upstream Mailwoman geocoder error",
          upstream_status: err.status,
          detail: err.message,
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 502, {
        error: "Failed to contact upstream Mailwoman geocoder",
        detail: message,
      });
    }
  });

  return {
    server,
    cache,
    client,
    config,
    start(): Promise<{ host: string; port: number; url: string }> {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          const address = server.address();
          const boundPort =
            address !== null && typeof address === "object" ? address.port : config.port;
          const displayHost = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
          resolve({
            host: config.host,
            port: boundPort,
            url: `http://${displayHost}:${boundPort}`,
          });
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
