import type {
  MailwomanGeocodeRequest,
  MailwomanGeocodeResponse,
  MailwomanHealthResponse,
} from "./types.js";

export interface MailwomanClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

export class MailwomanUpstreamError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "MailwomanUpstreamError";
    this.status = status;
  }
}

export class MailwomanClient {
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #timeoutMs: number;

  constructor(options: MailwomanClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#apiKey = options.apiKey;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
  }

  get baseUrl(): string {
    return this.#baseUrl;
  }

  #headers(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "openrefine-mailwoman/0.1.0",
    };
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.#apiKey !== undefined && this.#apiKey !== "") {
      headers.Authorization = `Bearer ${this.#apiKey}`;
    }
    return headers;
  }

  async geocode(address: string): Promise<MailwomanGeocodeResponse> {
    const body: MailwomanGeocodeRequest = {
      address,
      include_standardized: true,
    };

    const response = await fetch(`${this.#baseUrl}/geocode`, {
      method: "POST",
      headers: this.#headers(true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new MailwomanUpstreamError(
        `Mailwoman /geocode responded with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
        response.status,
      );
    }

    return (await response.json()) as MailwomanGeocodeResponse;
  }

  async health(): Promise<MailwomanHealthResponse> {
    const response = await fetch(`${this.#baseUrl}/health`, {
      method: "GET",
      headers: this.#headers(false),
      signal: AbortSignal.timeout(Math.min(this.#timeoutMs, 5_000)),
    });

    if (!response.ok) {
      throw new MailwomanUpstreamError(`Mailwoman /health responded with HTTP ${response.status}`, response.status);
    }

    return (await response.json()) as MailwomanHealthResponse;
  }
}
