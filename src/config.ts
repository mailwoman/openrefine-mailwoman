import { parseArgs } from "node:util";

export interface BridgeConfig {
  host: string;
  port: number;
  mailwomanUrl: string;
  mailwomanApiKey?: string;
  publicUrl?: string;
  cacheMaxSize: number;
  matchThreshold: number;
  requestTimeoutMs: number;
  concurrency: number;
  serviceName: string;
}

export const DEFAULT_CONFIG: BridgeConfig = {
  host: "127.0.0.1",
  port: 9896,
  mailwomanUrl: "http://localhost:9895",
  cacheMaxSize: 10_000,
  matchThreshold: 85,
  requestTimeoutMs: 15_000,
  concurrency: 8,
  serviceName: "Mailwoman Address Geocoder",
};

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, received "${raw}"`);
  }
  return parsed;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`PORT must be an integer between 0 and 65535, received "${raw}"`);
  }
  return parsed;
}

function parseThreshold(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`MATCH_THRESHOLD must be a number between 0 and 100, received "${raw}"`);
  }
  return parsed;
}

function normalizeUrl(raw: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be a valid http(s) URL, received "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must use http or https protocol, received "${raw}"`);
  }
  return raw.replace(/\/+$/, "");
}

export interface ParsedCLIResult {
  config: BridgeConfig;
  showHelp: boolean;
  showVersion: boolean;
}

export function resolveConfig(
  argv: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): ParsedCLIResult {
  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: "string" },
      port: { type: "string", short: "p" },
      "mailwoman-url": { type: "string" },
      "api-key": { type: "string" },
      "public-url": { type: "string" },
      "cache-size": { type: "string" },
      "match-threshold": { type: "string" },
      "timeout-ms": { type: "string" },
      concurrency: { type: "string" },
      "service-name": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const host = values.host ?? env.HOST ?? DEFAULT_CONFIG.host;
  const port = parsePort(values.port ?? env.PORT, DEFAULT_CONFIG.port);
  const mailwomanUrl = normalizeUrl(
    values["mailwoman-url"] ?? env.MAILWOMAN_URL ?? DEFAULT_CONFIG.mailwomanUrl,
    "MAILWOMAN_URL",
  );
  const apiKey = values["api-key"] ?? env.MAILWOMAN_API_KEY;
  const rawPublicUrl = values["public-url"] ?? env.PUBLIC_URL;
  const publicUrl =
    rawPublicUrl !== undefined && rawPublicUrl.trim() !== ""
      ? normalizeUrl(rawPublicUrl, "PUBLIC_URL")
      : undefined;

  const config: BridgeConfig = {
    host,
    port,
    mailwomanUrl,
    cacheMaxSize: parsePositiveInt(
      values["cache-size"] ?? env.CACHE_MAX_SIZE,
      DEFAULT_CONFIG.cacheMaxSize,
      "CACHE_MAX_SIZE",
    ),
    matchThreshold: parseThreshold(
      values["match-threshold"] ?? env.MATCH_THRESHOLD,
      DEFAULT_CONFIG.matchThreshold,
    ),
    requestTimeoutMs: parsePositiveInt(
      values["timeout-ms"] ?? env.REQUEST_TIMEOUT_MS,
      DEFAULT_CONFIG.requestTimeoutMs,
      "REQUEST_TIMEOUT_MS",
    ),
    concurrency: parsePositiveInt(
      values.concurrency ?? env.CONCURRENCY,
      DEFAULT_CONFIG.concurrency,
      "CONCURRENCY",
    ),
    serviceName: values["service-name"] ?? env.SERVICE_NAME ?? DEFAULT_CONFIG.serviceName,
    ...(apiKey !== undefined && apiKey !== "" ? { mailwomanApiKey: apiKey } : {}),
    ...(publicUrl !== undefined ? { publicUrl } : {}),
  };

  return {
    config,
    showHelp: values.help,
    showVersion: values.version,
  };
}
