import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { CONSTANTS, ENTRIES, GROUPS, MASKS, USER, guidOf, type FixtureEntry, type FixtureVersion } from "../fixtures/archive.js";
import { operationExists, validateRequest, validateResponse } from "./spec-validator.js";

const FILES_DIR = fileURLToPath(new URL("../fixtures/files/", import.meta.url));
const ROOT = { id: 1, parentId: 0, name: "Archiv", folder: true, mask: 0, xDate: "", iDate: "" } satisfies FixtureEntry;
export const CONTEXT_PATH = "/ix-Test";
/** Host the mock writes into DocVersion.url, to verify origin rewriting in the client. */
export const INTERNAL_ORIGIN = "http://elo-internal.invalid:9090";

export interface LoggedRequest {
  op: string;
  body: unknown;
  authorized: boolean;
}

interface Search {
  results: FixtureEntry[];
  breakTotalCount: boolean;
  /** findByESearch: findNextSords only continues right after hits already fetched (ELO 23). */
  contiguous: boolean;
  fetched: number;
}

type Json = Record<string, unknown>;

function ex(code: number, text: string): Json {
  return { exception: `[TICKET:mock-ticket][ELOIX:${code}]${text}[NO-DETAILS]` };
}

function wildcard(pattern: string): RegExp {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${esc}$`, "i");
}

export interface MockOptions {
  /** Maximum hits per search before breakTotalCount is reported. */
  totalCountLimit?: number;
  /** Remove refPaths from list results (forces checkoutSordPath fallback). */
  omitRefPaths?: boolean;
  /** Invalidate all tickets right before the next document download. */
  expireBeforeDownload?: boolean;
  /**
   * How an unknown or expired ticket is answered: "ixException" (INVALID_SESSION,
   * downloads 401, default) or "http403" (plain HTML 403 page as sent by ELO 23).
   */
  expiredAs?: "ixException" | "http403";
  /** Operations answered with HTTP 403 even for a valid ticket (missing permission). */
  forbidden?: string[];
}

/**
 * In-process mock of the ELO Indexserver REST API. Every request is checked
 * against openapi.json; every response is checked against the response
 * schema. Violations are collected in `violations`.
 */
export class MockIx {
  readonly requests: LoggedRequest[] = [];
  readonly violations: string[] = [];
  readonly downloads: string[] = [];
  private server: Server | null = null;
  private tickets = new Set<string>();
  private ticketSeq = 0;
  private searchSeq = 0;
  private searches = new Map<string, Search>();
  readonly closedSearches: string[] = [];
  private failures = new Map<string, Json[]>();
  options: MockOptions = {};
  baseUrl = "";

  /** Starts the mock; with `tls` it serves HTTPS with the given certificate and key. */
  async start(tls?: { cert: string; key: string }): Promise<string> {
    const handler = (req: IncomingMessage, res: ServerResponse) => {
      void this.handle(req, res).catch((e: unknown) => {
        this.violations.push(`mock crashed: ${(e as Error).stack ?? String(e)}`);
        res.writeHead(500).end();
      });
    };
    this.server = tls ? createTlsServer(tls, handler) : createServer(handler);
    await new Promise<void>((r) => this.server?.listen(0, "127.0.0.1", r));
    const port = (this.server.address() as AddressInfo).port;
    this.baseUrl = `${tls ? "https" : "http"}://127.0.0.1:${port}${CONTEXT_PATH}/rest`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }

  reset(): void {
    this.requests.length = 0;
    this.violations.length = 0;
    this.downloads.length = 0;
    this.closedSearches.length = 0;
    this.searches.clear();
    this.failures.clear();
    this.tickets.clear();
    this.ticketSeq = 0;
    this.searchSeq = 0;
    this.options = {};
  }

  /** The next call of `op` returns the given IX exception (calls queue up). */
  failOnce(op: string, code: number, text: string): void {
    this.failures.set(op, [...(this.failures.get(op) ?? []), ex(code, text)]);
  }

  /** Invalidates all tickets; the next authenticated call gets INVALID_SESSION. */
  expireSessions(): void {
    this.tickets.clear();
  }

  get openSearches(): number {
    return this.searches.size;
  }

  // ---- HTTP ---------------------------------------------------------------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const auth = req.headers.authorization ?? "";
    const ticket = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const authorized = this.tickets.has(ticket);

    if (req.method === "GET" && url.pathname === `${CONTEXT_PATH}/ix` && url.searchParams.get("cmd") === "readdoc1") {
      this.downloads.push(url.searchParams.get("id") ?? "");
      if (this.options.expireBeforeDownload) {
        this.options.expireBeforeDownload = false;
        this.tickets.clear();
      }
      if (!this.tickets.has(ticket)) {
        if (this.options.expiredAs === "http403") this.forbiddenPage(res);
        else res.writeHead(401).end();
        return;
      }
      const version = this.versionById(Number(url.searchParams.get("id")));
      if (!version) {
        res.writeHead(404).end();
        return;
      }
      const data = readFileSync(`${FILES_DIR}${version.file}`);
      res.writeHead(200, { "content-type": version.contentType, "content-length": data.length });
      res.end(data);
      return;
    }

    const prefix = `${CONTEXT_PATH}/rest/IXServicePortIF/`;
    if (!url.pathname.startsWith(prefix)) {
      this.violations.push(`unexpected request ${req.method} ${url.pathname}`);
      res.writeHead(404).end();
      return;
    }
    const op = url.pathname.slice(prefix.length);
    const exists = operationExists(op, req.method ?? "");
    if (exists) {
      this.violations.push(exists);
      res.writeHead(404).end();
      return;
    }
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
      this.violations.push(`${op}: content-type must be application/json`);
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      this.violations.push(`${op}: body is not JSON`);
      res.writeHead(400).end();
      return;
    }
    this.requests.push({ op, body, authorized });
    this.violations.push(...validateRequest(op, body));

    const needsTicket = op !== "login" && op !== "getConstants";
    if (this.options.forbidden?.includes(op) || (needsTicket && !authorized && this.options.expiredAs === "http403")) {
      this.forbiddenPage(res);
      return;
    }

    let response: Json;
    const failure = this.failures.get(op)?.shift();
    if (failure) {
      response = failure;
    } else if (op !== "login" && op !== "getConstants" && !authorized) {
      response = ex(CONSTANTS.IXEXCEPTION.INVALID_SESSION, "Session expired");
    } else {
      response = this.dispatch(op, body as Json);
    }
    this.violations.push(...validateResponse(op, response));
    const text = JSON.stringify(response);
    res.writeHead(200, { "content-type": "application/json;charset=UTF-8" });
    res.end(text);
  }

  private forbiddenPage(res: ServerResponse): void {
    res.writeHead(403, { "content-type": "text/html;charset=utf-8" });
    res.end("<!doctype html><html><head><title>HTTP Status 403 – Forbidden</title></head><body><h1>HTTP Status 403 – Forbidden</h1></body></html>");
  }

  // ---- operations ---------------------------------------------------------

  private dispatch(op: string, body: Json): Json {
    switch (op) {
      case "login":
        return this.login(body);
      case "logout":
        return {};
      case "getConstants":
        return { result: CONSTANTS };
      case "findFirstSords":
        return this.findFirst(body);
      case "findNextSords":
        return this.findNext(body);
      case "findClose": {
        const id = String(body.searchId);
        this.closedSearches.push(id);
        this.searches.delete(id);
        return {};
      }
      case "checkoutSord":
        return this.checkoutSord(body);
      case "checkoutDoc":
        return this.checkoutDoc(body);
      case "checkoutDocMask":
        return this.checkoutDocMask(body);
      case "checkoutUsers":
        return this.checkoutUsers(body);
      case "checkoutSordPath":
        return this.checkoutSordPath(body);
      default:
        this.violations.push(`operation ${op} is not expected from a read-only client`);
        return ex(CONSTANTS.IXEXCEPTION.INVALID_PARAM, `unsupported in mock: ${op}`);
    }
  }

  private login(body: Json): Json {
    if (body.userName !== USER.name || body.userPwd !== USER.password) {
      return ex(CONSTANTS.IXEXCEPTION.AUTHENTICATION_FAILED, "Login failed");
    }
    const ci = (body.ci ?? {}) as Json;
    if (ci.ticket !== "") this.violations.push("login: ci.ticket must be '' for bearer authentication");
    this.ticketSeq += 1;
    const ticket = `mock-ticket-${this.ticketSeq}`;
    this.tickets.add(ticket);
    return {
      result: {
        clientInfo: { ticket, language: ci.language, country: ci.country, timeZone: ci.timeZone },
        ticketLifetime: 600,
        user: { id: USER.id, name: USER.name, guid: guidOf(USER.id), displayName: "Service Lesezugriff", groupList: [USER.id, 7, 8] },
      },
    };
  }

  private all(): FixtureEntry[] {
    return ENTRIES;
  }

  private byId(objId: unknown): FixtureEntry | undefined {
    const s = String(objId ?? "");
    if (s === "1") return ROOT;
    if (s.startsWith("ARCPATH:")) {
      const parts = s.slice("ARCPATH:".length).split(/[/¶]/).filter(Boolean);
      let current: FixtureEntry = ROOT;
      for (const p of parts) {
        const next = this.all().find((e) => e.parentId === current.id && e.name === p);
        if (!next) return undefined;
        current = next;
      }
      return current;
    }
    if (/^\(.*\)$/.test(s)) return this.all().find((e) => guidOf(e.id) === s) ?? (guidOf(1) === s ? ROOT : undefined);
    return this.all().find((e) => String(e.id) === s);
  }

  private ancestors(e: FixtureEntry): FixtureEntry[] {
    const chain: FixtureEntry[] = [];
    let p = e.parentId;
    while (p > 1) {
      const parent = this.all().find((x) => x.id === p);
      if (!parent) break;
      chain.unshift(parent);
      p = parent.parentId;
    }
    return chain;
  }

  private versionById(id: number): FixtureVersion | undefined {
    for (const e of this.all()) {
      const v = e.versions?.find((x) => x.id === id);
      if (v) return v;
    }
    return undefined;
  }

  private docVersion(v: FixtureVersion, objId: number): Json {
    const size = readFileSync(`${FILES_DIR}${v.file}`).length;
    return {
      id: v.id,
      guid: guidOf(v.id),
      version: v.version,
      comment: v.comment,
      ext: v.ext,
      contentType: v.contentType,
      size: String(size),
      createDateIso: v.createDateIso,
      ownerName: v.ownerName,
      ownerId: 3,
      workVersion: Boolean(v.workVersion),
      deleted: false,
      milestone: false,
      url: `${INTERNAL_ORIGIN}${CONTEXT_PATH}/ix?cmd=readdoc1&id=${v.id}&objid=${objId}&ticket=mock-ticket`,
    };
  }

  private sord(e: FixtureEntry, opts: { refPaths: boolean }): Json {
    const work = e.versions?.find((v) => v.workVersion);
    const sord: Json = {
      id: e.id,
      guid: guidOf(e.id),
      name: e.name,
      type: e.id === 1 ? CONSTANTS.SORD.LBT_ARCHIVE : e.folder ? CONSTANTS.SORD.LBT_FOLDER : CONSTANTS.SORD.LBT_DOCUMENT + 1,
      parentId: e.parentId,
      mask: e.mask,
      maskName: MASKS[e.mask]?.name ?? "",
      ownerName: "Erika Muster",
      ownerId: 3,
      IDateIso: e.iDate,
      XDateIso: e.xDate,
      TStamp: "2024.05.14.10.15.00",
      objKeys: Object.entries(e.objKeys ?? {}).map(([name, value], i) => ({ id: i, name, data: [value], objId: e.id })),
    };
    if (e.folder) sord.childCount = this.all().filter((x) => x.parentId === e.id).length;
    if (work) sord.docVersion = { id: work.id, ext: work.ext, contentType: work.contentType };
    if (opts.refPaths && e.id !== 1) {
      const chain = this.ancestors(e);
      sord.refPaths = [
        {
          path: chain.map((a) => ({ id: a.id, guid: guidOf(a.id), name: a.name })),
          pathAsString: chain.map((a) => a.name).join("¶"),
        },
      ];
    }
    return sord;
  }

  private matches(e: FixtureEntry, findInfo: Json): boolean {
    const fc = findInfo.findChildren as Json | undefined;
    if (fc) {
      const parent = this.byId(fc.parentId);
      if (!parent) return false;
      const endLevel = typeof fc.endLevel === "number" ? fc.endLevel : 1;
      const chain = [...this.ancestors(e).map((a) => a.id)];
      const idx = parent.id === 1 ? -1 : chain.indexOf(parent.id);
      if (parent.id !== 1 && idx < 0) return false;
      const level = chain.length - idx; // 1 = direct child
      if (endLevel !== -1 && level > endLevel) return false;
    }
    const fi = findInfo.findByIndex as Json | undefined;
    if (fi) {
      if (typeof fi.name === "string" && !wildcard(fi.name).test(e.name)) return false;
      if (typeof fi.maskId === "string") {
        const mask = MASKS[e.mask];
        if (fi.maskId !== String(e.mask) && fi.maskId !== mask?.name) return false;
      }
      for (const k of (fi.objKeys ?? []) as { name: string; data: string[] }[]) {
        const value = e.objKeys?.[k.name];
        if (value === undefined || !k.data.some((d) => wildcard(d).test(value))) return false;
      }
    }
    const ft = findInfo.findByType as Json | undefined;
    // Like ELO 23: findByType has no effect together with findByESearch.
    if (ft && !findInfo.findByESearch) {
      if (ft.typeDocuments && !ft.typeStructures && e.folder) return false;
      if (ft.typeStructures && !ft.typeDocuments && !e.folder) return false;
    }
    const es = findInfo.findByESearch as { searchParams?: { query?: string; searchIn?: string } } | undefined;
    if (es) {
      // Like the real Indexserver (ELO 23): searchIn holds member names, numeric flags are rejected.
      const names = new Set((es.searchParams?.searchIn ?? "").split(",").map((s) => s.trim()));
      const hay: string[] = [];
      if (names.has("TITLE")) hay.push(e.name);
      if (names.has("FULLTEXT")) hay.push(e.fulltext ?? "");
      if (names.has("INDEX_FIELDS")) hay.push(...Object.values(e.objKeys ?? {}));
      const text = hay.join(" ").toLowerCase();
      const terms = (es.searchParams?.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      if (!terms.every((t) => text.includes(t))) return false;
    }
    return true;
  }

  private sortResults(list: FixtureEntry[], sortOrder: unknown): FixtureEntry[] {
    const s = CONSTANTS.SORT_ORDER;
    const by = (f: (e: FixtureEntry) => string, dir: number) => [...list].sort((a, b) => dir * f(a).localeCompare(f(b), "de"));
    switch (sortOrder) {
      case s.ALPHA:
        return by((e) => e.name, 1);
      case s.IALPHA:
        return by((e) => e.name, -1);
      case s.XDATE:
        return by((e) => e.xDate, 1);
      case s.IXDATE:
        return by((e) => e.xDate, -1);
      case s.IDATE:
        return by((e) => e.iDate, 1);
      case s.IIDATE:
        return by((e) => e.iDate, -1);
      default:
        return list;
    }
  }

  private page(search: Search, searchId: string, idx: number, max: number): Json {
    const sords = search.results.slice(idx, idx + max).map((e) => this.sord(e, { refPaths: !this.options.omitRefPaths }));
    return {
      result: {
        searchId,
        sords,
        moreResults: idx + max < search.results.length,
        breakTotalCount: search.breakTotalCount,
        breakTimeout: false,
      },
    };
  }

  private findFirst(body: Json): Json {
    const findInfo = (body.findInfo ?? {}) as Json;
    const searchIn = (findInfo.findByESearch as { searchParams?: { searchIn?: string } } | undefined)?.searchParams?.searchIn;
    if (searchIn !== undefined && !/^[A-Z_]+(,[A-Z_]+)*$/.test(searchIn)) {
      // Observed on ELO 23: numeric flag values (e.g. "7") are answered with HTTP 400.
      this.violations.push(`findFirstSords: searchIn must list E_SEARCH_PARAMS names, got "${searchIn}"`);
    }
    let results = this.all().filter((e) => this.matches(e, findInfo));
    results = this.sortResults(results, (findInfo.findOptions as Json | undefined)?.sortOrder);
    let breakTotalCount = false;
    if (this.options.totalCountLimit !== undefined && results.length > this.options.totalCountLimit) {
      results = results.slice(0, this.options.totalCountLimit);
      breakTotalCount = true;
    }
    this.searchSeq += 1;
    const searchId = `search-${this.searchSeq}`;
    const max = Number(body.max ?? 100);
    const search: Search = { results, breakTotalCount, contiguous: Boolean(findInfo.findByESearch), fetched: Math.min(max, results.length) };
    this.searches.set(searchId, search);
    return this.page(search, searchId, 0, max);
  }

  private findNext(body: Json): Json {
    const id = String(body.searchId);
    const search = this.searches.get(id);
    if (!search) return ex(CONSTANTS.IXEXCEPTION.INVALID_PARAM, `unknown search ${id}`);
    const idx = Number(body.idx ?? 0);
    const max = Number(body.max ?? 100);
    if (search.contiguous && idx > search.fetched) {
      // Like ELO 23: an ESearch cannot jump past the hits fetched so far.
      return { result: { sords: [], moreResults: false, searchId: id } };
    }
    search.fetched = Math.max(search.fetched, Math.min(idx + max, search.results.length));
    return this.page(search, id, idx, max);
  }

  private notFound(objId: unknown): Json {
    return ex(CONSTANTS.IXEXCEPTION.NOT_FOUND, `Object not found: ${String(objId)}`);
  }

  private checkLock(body: Json, op: string): void {
    const lockZ = body.lockZ as Json | undefined;
    if (!lockZ || lockZ.bset !== CONSTANTS.LOCK.NO.bset) this.violations.push(`${op}: lockZ must be LOCK.NO`);
  }

  private checkoutSord(body: Json): Json {
    this.checkLock(body, "checkoutSord");
    const e = this.byId(body.objId);
    if (!e) return this.notFound(body.objId);
    return { result: { sord: this.sord(e, { refPaths: true }) } };
  }

  private checkoutDoc(body: Json): Json {
    this.checkLock(body, "checkoutDoc");
    const e = this.byId(body.objId);
    if (!e) return this.notFound(body.objId);
    const versions = e.versions ?? [];
    let docs: FixtureVersion[];
    if (body.docId === "-1") docs = versions;
    else if (body.docId !== undefined) docs = versions.filter((v) => String(v.id) === body.docId);
    else docs = versions.filter((v) => v.workVersion);
    if (body.docId !== undefined && body.docId !== "-1" && docs.length === 0) return this.notFound(body.docId);
    return {
      result: {
        sord: this.sord(e, { refPaths: true }),
        document: { objId: String(e.id), docs: docs.map((v) => this.docVersion(v, e.id)), atts: [] },
      },
    };
  }

  private checkoutDocMask(body: Json): Json {
    this.checkLock(body, "checkoutDocMask");
    const id = Number(body.maskId);
    const mask = MASKS[id];
    if (!mask) return this.notFound(body.maskId);
    return {
      result: {
        id,
        name: mask.name,
        guid: guidOf(900 + id),
        lines: mask.lines.map((l, i) => ({ id: i, key: l.key, name: l.name, hidden: Boolean(l.hidden), maskId: id })),
      },
    };
  }

  private checkoutUsers(body: Json): Json {
    this.checkLock(body, "checkoutUsers");
    const ids = (body.ids ?? []) as string[];
    return {
      result: ids.map(Number).flatMap((id) => {
        if (id === USER.id) return [{ id, name: USER.name, type: 0, guid: guidOf(USER.id), desc: "Service Lesezugriff" }];
        return GROUPS[id] !== undefined ? [{ id, name: GROUPS[id], type: 1, guid: guidOf(800 + id) }] : [];
      }),
    };
  }

  private checkoutSordPath(body: Json): Json {
    const e = this.byId(body.objId);
    if (!e) return this.notFound(body.objId);
    const chain = [ROOT, ...this.ancestors(e), e].map((x) => ({ id: x.id, guid: guidOf(x.id), name: x.name }));
    return { result: { sordPaths: [{ sords: chain }] } };
  }
}
