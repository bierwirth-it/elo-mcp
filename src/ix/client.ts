import { rootCertificates } from "node:tls";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { log, maskSecrets } from "../log.js";
import { IxError, ixErrorFromException } from "./errors.js";
import { Recorder } from "./recorder.js";
import type { IxConstants, LoginResult } from "./types.js";

export interface IxClientOptions {
  /** Base URL of the REST endpoint, e.g. https://host/ix-Archive/rest */
  url: string;
  user: string;
  password: string;
  language: string;
  country: string;
  timeZone: string;
  /** Additional PEM CA certificate(s) trusted for the IX connection. */
  ca?: string;
  recordDir?: string;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
  /** Maximum size of a downloaded document in bytes. */
  maxDownloadBytes?: number;
  clientComputer?: string;
}

export interface Download {
  bytes: Buffer;
  contentType: string | null;
}

type FetchLike = typeof undiciFetch;

/**
 * Client for the ELO Indexserver REST API (read operations only).
 *
 * - Bearer authentication: login with ci.ticket = '' and use the returned ticket.
 * - Lazy: nothing is sent before the first tool call.
 * - Re-login once when the server reports INVALID_SESSION.
 * - getConstants is read once and cached.
 */
export class IxClient {
  private ticket: string | null = null;
  private loginPromise: Promise<LoginResult> | null = null;
  private login: LoginResult | null = null;
  private constantsPromise: Promise<IxConstants> | null = null;
  private constantsValue: IxConstants | null = null;
  private readonly dispatcher: Dispatcher | undefined;
  private readonly recorder: Recorder | null;
  private readonly restBase: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: IxClientOptions, fetchImpl?: FetchLike) {
    this.restBase = options.url.replace(/\/+$/, "");
    this.dispatcher = options.ca ? new Agent({ connect: { ca: [...rootCertificates, options.ca] } }) : undefined;
    this.recorder = options.recordDir ? new Recorder(options.recordDir) : null;
    this.fetchImpl = fetchImpl ?? undiciFetch;
  }

  get restUrl(): string {
    return this.restBase;
  }

  /** Calls an IXServicePortIF operation with authentication and one re-login on expired sessions. */
  async call<T>(operation: string, body: Record<string, unknown> = {}): Promise<T> {
    await this.ensureSession();
    try {
      return await this.post<T>(operation, body, true);
    } catch (e) {
      if (this.isInvalidSession(e)) {
        log.info(`IX session invalid during ${operation}; logging in again`);
        this.resetSession();
        await this.ensureSession();
        return await this.post<T>(operation, body, true);
      }
      throw e;
    }
  }

  async constants(): Promise<IxConstants> {
    await this.ensureSession();
    return this.constantsValue as IxConstants;
  }

  async loginResult(): Promise<LoginResult> {
    await this.ensureSession();
    return this.login as LoginResult;
  }

  /**
   * Downloads a document file. Relative URLs are resolved against the REST
   * endpoint. Absolute URLs are re-targeted to the configured IX origin so the
   * bearer ticket is never sent to another host.
   */
  async download(rawUrl: string): Promise<Download> {
    await this.ensureSession();
    try {
      return await this.fetchDownload(rawUrl);
    } catch (e) {
      if (e instanceof IxError && e.httpStatus === 401) {
        this.resetSession();
        await this.ensureSession();
        return await this.fetchDownload(rawUrl);
      }
      throw e;
    }
  }

  /** Ends the IX session (best effort). */
  async close(): Promise<void> {
    if (!this.ticket) return;
    try {
      await this.post("logout", {}, true);
    } catch (e) {
      log.warn("IX logout failed", e);
    } finally {
      this.resetSession();
    }
  }

  resolveDownloadUrl(rawUrl: string): string {
    const base = new URL(`${this.restBase}/`);
    const target = new URL(rawUrl, base);
    if (target.origin !== base.origin) {
      log.debug(`rewriting document URL origin ${target.origin} -> ${base.origin}`);
      return `${base.origin}${target.pathname}${target.search}`;
    }
    return target.toString();
  }

  private async fetchDownload(rawUrl: string): Promise<Download> {
    const url = this.resolveDownloadUrl(rawUrl);
    const res = await this.request(url, { method: "GET", headers: this.authHeaders() }, "download");
    const contentType = res.headers.get("content-type");
    if (res.status !== 200) {
      this.recordEntry("download", { url }, res.status, { contentType });
      throw new IxError(`ELO document download failed with HTTP ${res.status}`, null, null, "download", res.status);
    }
    const max = this.options.maxDownloadBytes ?? 100 * 1024 * 1024;
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > max) {
      throw new IxError(`Document is too large (${declared} bytes, limit ${max})`, null, null, "download");
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > max) {
      throw new IxError(`Document is too large (${bytes.length} bytes, limit ${max})`, null, null, "download");
    }
    this.recordEntry("download", { url }, res.status, { contentType, bytes: bytes.length, content: "(omitted)" });
    return { bytes, contentType };
  }

  private isInvalidSession(e: unknown): boolean {
    if (!(e instanceof IxError)) return false;
    if (e.httpStatus === 401) return true;
    const invalid = this.constantsValue?.IXEXCEPTION?.INVALID_SESSION;
    return invalid !== undefined && e.code === invalid;
  }

  private resetSession(): void {
    this.ticket = null;
    this.login = null;
    this.loginPromise = null;
  }

  private async ensureSession(): Promise<void> {
    if (this.ticket && this.constantsValue) return;
    if (!this.loginPromise) {
      this.loginPromise = this.doLogin().catch((e: unknown) => {
        this.loginPromise = null;
        throw e;
      });
    }
    await this.loginPromise;
    if (!this.constantsValue) {
      if (!this.constantsPromise) {
        this.constantsPromise = this.post<IxConstants>("getConstants", {}, true).catch((e: unknown) => {
          this.constantsPromise = null;
          throw e;
        });
      }
      this.constantsValue = await this.constantsPromise;
    }
  }

  private async doLogin(): Promise<LoginResult> {
    const result = await this.post<LoginResult>(
      "login",
      {
        ci: {
          language: this.options.language,
          country: this.options.country,
          timeZone: this.options.timeZone,
          ticket: "",
        },
        userName: this.options.user,
        userPwd: this.options.password,
        clientComputer: this.options.clientComputer ?? "elo-mcp",
      },
      false,
    );
    const ticket = result?.clientInfo?.ticket;
    if (!ticket) {
      throw new IxError("ELO login returned no ticket", null, null, "login");
    }
    this.ticket = ticket;
    this.login = result;
    log.info(`IX login ok as ${result.user?.name ?? this.options.user}`);
    return result;
  }

  private authHeaders(): Record<string, string> {
    return this.ticket ? { authorization: `Bearer ${this.ticket}` } : {};
  }

  private async request(url: string, init: Parameters<FetchLike>[1], operation: string) {
    const timeoutMs = this.options.timeoutMs ?? 60000;
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
      });
    } catch (e) {
      const err = e as Error & { cause?: { message?: string; code?: string } };
      const cause = err.cause?.code ?? err.cause?.message ?? err.message;
      throw new IxError(
        maskSecrets(`Cannot reach the ELO Indexserver for ${operation} (${cause}). Check IX_URL and network/TLS settings (IX_CA_FILE).`),
        null,
        null,
        operation,
      );
    }
  }

  private async post<T>(operation: string, body: Record<string, unknown>, auth: boolean): Promise<T> {
    const url = `${this.restBase}/IXServicePortIF/${operation}`;
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      accept: "application/json",
      ...(auth ? this.authHeaders() : {}),
    };
    const res = await this.request(url, { method: "POST", headers, body: JSON.stringify(body) }, operation);
    const text = await res.text();
    let parsed: { result?: unknown; exception?: string } | undefined;
    try {
      parsed = text ? (JSON.parse(text) as { result?: unknown; exception?: string }) : {};
    } catch {
      parsed = undefined;
    }
    this.recordEntry(operation, body, res.status, parsed ?? { unparsedBodyLength: text.length });
    if (res.status !== 200) {
      const detail = parsed?.exception ? `: ${parsed.exception}` : "";
      if (parsed?.exception) {
        const err = ixErrorFromException(operation, parsed.exception, this.constantsValue?.IXEXCEPTION);
        throw new IxError(err.message, err.code, err.codeName, operation, res.status);
      }
      throw new IxError(maskSecrets(`ELO ${operation} failed with HTTP ${res.status}${detail}`), null, null, operation, res.status);
    }
    if (!parsed) {
      throw new IxError(`ELO ${operation} returned a non-JSON response`, null, null, operation, res.status);
    }
    if (parsed.exception) {
      throw ixErrorFromException(operation, parsed.exception, this.constantsValue?.IXEXCEPTION);
    }
    return parsed.result as T;
  }

  private recordEntry(op: string, request: unknown, status: number, response: unknown): void {
    if (!this.recorder) return;
    try {
      this.recorder.record({ op, request, status, response });
    } catch (e) {
      log.warn("writing recording failed", e);
    }
  }
}
