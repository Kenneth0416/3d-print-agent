import type {
  RevBody,
  WorkerClient,
  WorkerError,
  WorkerEvalResult,
  WorkerParam,
  WorkerPrintCheckOk,
  WorkerPrinters,
} from "./types.js";

/** HTTP client for forma-worker. Never throws for worker-side failures: returns {ok:false}. */
export class HttpWorkerClient implements WorkerClient {
  private guideCache = new Map<string, string>();
  private printersCache?: { at: number; value: WorkerPrinters };

  constructor(
    private baseUrl: string,
    private defaultTimeoutMs = 15000,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async request(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response | WorkerError> {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), (init.timeoutMs ?? this.defaultTimeoutMs) + 5000);
    const onAbort = () => ctrl.abort();
    init.signal?.addEventListener("abort", onAbort);
    try {
      return await fetch(this.baseUrl + path, { ...init, signal: ctrl.signal });
    } catch (e) {
      const aborted = init.signal?.aborted;
      return {
        ok: false,
        kind: aborted ? "timeout" : "unavailable",
        error: aborted ? "cancelled" : `forma-worker unreachable at ${this.baseUrl}: ${(e as Error).message}`,
      };
    } finally {
      clearTimeout(timeout);
      init.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async postJson<T>(path: string, body: RevBody | object, signal?: AbortSignal): Promise<T | WorkerError> {
    const timeoutMs = (body as RevBody).timeout_ms;
    const res = await this.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
      timeoutMs,
    });
    if (!(res instanceof Response)) return res;
    return parseJson<T>(res);
  }

  async health(): Promise<boolean> {
    const res = await this.request("/health", { timeoutMs: 2000 });
    return res instanceof Response && res.ok;
  }

  async languageGuide(topic = ""): Promise<string> {
    const cached = this.guideCache.get(topic);
    if (cached) return cached;
    const res = await this.request(`/v1/spec${topic ? `?topic=${encodeURIComponent(topic)}` : ""}`);
    if (!(res instanceof Response) || !res.ok) return "";
    const text = await res.text();
    this.guideCache.set(topic, text);
    return text;
  }

  async printers(): Promise<WorkerPrinters> {
    if (this.printersCache && Date.now() - this.printersCache.at < 10 * 60_000) return this.printersCache.value;
    const res = await this.request("/v1/printers");
    if (!(res instanceof Response) || !res.ok) return this.printersCache?.value ?? { printers: [], materials: [] };
    const value = (await res.json()) as WorkerPrinters;
    this.printersCache = { at: Date.now(), value };
    return value;
  }

  async params(script: string): Promise<WorkerParam[] | WorkerError> {
    const r = await this.postJson<{ params: WorkerParam[] }>("/v1/params", { script });
    return "params" in r ? r.params : (r as WorkerError);
  }

  eval(body: Parameters<WorkerClient["eval"]>[0], signal?: AbortSignal): Promise<WorkerEvalResult> {
    return this.postJson("/v1/eval", body, signal) as Promise<WorkerEvalResult>;
  }

  query(body: Parameters<WorkerClient["query"]>[0], signal?: AbortSignal) {
    return this.postJson("/v1/query", body, signal) as ReturnType<WorkerClient["query"]>;
  }

  render(body: Parameters<WorkerClient["render"]>[0], signal?: AbortSignal) {
    return this.postJson("/v1/render", body, signal) as ReturnType<WorkerClient["render"]>;
  }

  printCheck(body: Parameters<WorkerClient["printCheck"]>[0], signal?: AbortSignal) {
    return this.postJson<WorkerPrintCheckOk>("/v1/print/check", body, signal);
  }

  async export(body: Parameters<WorkerClient["export"]>[0], signal?: AbortSignal) {
    const res = await this.request("/v1/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
      timeoutMs: body.timeout_ms ?? 30000,
    });
    if (!(res instanceof Response)) return res;
    const ct = res.headers.get("content-type") ?? "application/octet-stream";
    if (!res.ok || ct.includes("application/json")) return parseJson<never>(res) as Promise<WorkerError>;
    const disp = res.headers.get("content-disposition") ?? "";
    const filename = /filename="?([^";]+)"?/.exec(disp)?.[1];
    return { ok: true as const, contentType: ct, filename, data: Buffer.from(await res.arrayBuffer()) };
  }
}

async function parseJson<T>(res: Response): Promise<T | WorkerError> {
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, kind: "internal", error: `forma-worker returned HTTP ${res.status} with a non-JSON body` };
  }
  if (!res.ok) {
    const d = (data ?? {}) as Partial<WorkerError> & { error?: unknown };
    const kind =
      d.kind ??
      (res.status === 422 ? "eval" : res.status === 504 ? "timeout" : res.status === 507 ? "resource" : res.status === 400 ? "bad_request" : "internal");
    // tolerate {error:{message,kind}} as well as {error:"..."}
    const err = d.error as unknown;
    const message = typeof err === "string" ? err : (err as { message?: string })?.message ?? `HTTP ${res.status}`;
    const errKind = typeof err === "object" && err && "kind" in err ? (err as { kind: WorkerError["kind"] }).kind : kind;
    return { ok: false, kind: errKind, error: message, line: d.line, col: d.col };
  }
  const obj = data as { ok?: boolean; error?: unknown };
  if (obj && obj.ok === false && typeof obj.error === "object" && obj.error) {
    const e = obj.error as { message?: string; kind?: WorkerError["kind"]; line?: number; col?: number };
    return { ok: false, kind: e.kind ?? "eval", error: e.message ?? "error", line: e.line, col: e.col };
  }
  return data as T;
}
