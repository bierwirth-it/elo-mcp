import { fileURLToPath } from "node:url";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { countCertificates, loadConfig } from "../../src/config.js";
import { IxClient } from "../../src/ix/client.js";
import { cleanExceptionText, ixErrorFromException, parseIxCode } from "../../src/ix/errors.js";
import { redact } from "../../src/ix/recorder.js";
import { maskSecrets } from "../../src/log.js";
import { USER } from "../fixtures/archive.js";
import { MockIx } from "../support/mock-ix.js";
import { validateRequest, validateResponse } from "../support/spec-validator.js";

const mock = new MockIx();
beforeAll(async () => {
  await mock.start();
});
afterAll(async () => {
  await mock.stop();
});
beforeEach(() => mock.reset());

const options = (extra: Partial<ConstructorParameters<typeof IxClient>[0]> = {}) => ({
  url: mock.baseUrl,
  user: USER.name,
  password: USER.password,
  language: "de",
  country: "DE",
  timeZone: "Europe/Berlin",
  ...extra,
});

describe("IX errors", () => {
  const ixException = { INVALID_SESSION: 2001, NOT_FOUND: 5023 };

  it("parses codes and strips ticket fragments", () => {
    const text = "[TICKET:abc123][ELOIX:5023]Objekt nicht gefunden[NO-DETAILS]";
    expect(parseIxCode(text)).toBe(5023);
    expect(cleanExceptionText(text)).toBe("Objekt nicht gefunden");
    const e = ixErrorFromException("checkoutSord", text, ixException);
    expect(e.code).toBe(5023);
    expect(e.codeName).toBe("NOT_FOUND");
    expect(e.message).toContain("[ELOIX:5023 NOT_FOUND]");
    expect(e.message).not.toContain("abc123");
  });

  it("handles texts without code", () => {
    const e = ixErrorFromException("login", "something broke", undefined);
    expect(e.code).toBeNull();
    expect(e.message).toBe("ELO login failed: something broke");
  });

  it("masks secrets in log lines", () => {
    expect(maskSecrets("Bearer abc.def x?ticket=123&a=1 [TICKET:zzz]")).toBe("Bearer *** x?ticket=***&a=1 [TICKET:***]");
  });
});

describe("IxClient", () => {
  it("is lazy: no request before the first call", () => {
    new IxClient(options());
    expect(mock.requests).toEqual([]);
  });

  it("logs in with an empty ticket, sends the bearer ticket and caches constants", async () => {
    const c = new IxClient(options());
    await c.call("checkoutSord", { objId: "1", editInfoZ: { bset: "1" }, lockZ: { bset: "0" } });
    await c.call("checkoutSord", { objId: "10", editInfoZ: { bset: "1" }, lockZ: { bset: "0" } });
    expect(mock.requests.map((r) => [r.op, r.authorized])).toEqual([
      ["login", false],
      ["getConstants", true],
      ["checkoutSord", true],
      ["checkoutSord", true],
    ]);
    expect(mock.violations).toEqual([]);
  });

  it("logs in only once for concurrent calls", async () => {
    const c = new IxClient(options());
    await Promise.all([c.constants(), c.constants(), c.loginResult()]);
    expect(mock.requests.filter((r) => r.op === "login")).toHaveLength(1);
  });

  it("re-logs in once on INVALID_SESSION and retries the call", async () => {
    const c = new IxClient(options());
    await c.constants();
    mock.expireSessions();
    await c.call("findClose", { searchId: "x" });
    expect(mock.requests.map((r) => r.op)).toEqual(["login", "getConstants", "findClose", "login", "findClose"]);

  });

  it("treats HTTP 403 without IX code as an expired session (ELO 23) and retries once", async () => {
    mock.options.expiredAs = "http403";
    const c = new IxClient(options());
    await c.constants();
    mock.expireSessions();
    await c.call("findClose", { searchId: "x" });
    expect(mock.requests.map((r) => r.op)).toEqual(["login", "getConstants", "findClose", "login", "findClose"]);
  });

  it("passes a lasting HTTP 403 on after one re-login (missing permission)", async () => {
    const c = new IxClient(options());
    await c.constants();
    mock.options.forbidden = ["findClose"];
    await expect(c.call("findClose", { searchId: "x" })).rejects.toThrow(/findClose failed with HTTP 403/);
    expect(mock.requests.filter((r) => r.op === "login")).toHaveLength(2);
  });

  it("renews an idle session before the next call and logs the old one out", async () => {
    let now = 1_000_000;
    const c = new IxClient(options({ sessionIdleMs: 8 * 60_000, now: () => now }));
    await c.call("findClose", { searchId: "a" });
    now += 7 * 60_000;
    await c.call("findClose", { searchId: "b" });
    expect(mock.requests.filter((r) => r.op === "login")).toHaveLength(1);
    now += 9 * 60_000;
    await c.call("findClose", { searchId: "c" });
    expect(mock.requests.map((r) => [r.op, r.authorized])).toEqual([
      ["login", false],
      ["getConstants", true],
      ["findClose", true],
      ["findClose", true],
      ["logout", true],
      ["login", false],
      ["findClose", true],
    ]);
  });

  it("measures idle time from the last successful call, not from the login", async () => {
    let now = 0;
    const c = new IxClient(options({ sessionIdleMs: 8 * 60_000, now: () => now }));
    for (let i = 0; i < 5; i += 1) {
      await c.call("findClose", { searchId: String(i) });
      now += 5 * 60_000;
    }
    expect(mock.requests.filter((r) => r.op === "login")).toHaveLength(1);
  });

  it("renews an idle session only once for concurrent calls", async () => {
    let now = 0;
    const c = new IxClient(options({ sessionIdleMs: 60_000, now: () => now }));
    await c.constants();
    now += 120_000;
    await Promise.all([c.call("findClose", { searchId: "a" }), c.call("findClose", { searchId: "b" })]);
    expect(mock.requests.filter((r) => r.op === "login")).toHaveLength(2);
    expect(mock.requests.filter((r) => r.op === "logout")).toHaveLength(1);
  });

  it("gives up if the session is still invalid after one re-login", async () => {
    const c = new IxClient(options());
    await c.constants();
    mock.failOnce("findClose", 2001, "expired");
    mock.failOnce("findClose", 2001, "expired again");
    await expect(c.call("findClose", { searchId: "x" })).rejects.toThrow(/ELOIX:2001 INVALID_SESSION/);
    expect(mock.requests.map((r) => r.op)).toEqual(["login", "getConstants", "findClose", "login", "findClose"]);
  });

  it("rewrites foreign document URL origins to IX_URL and resolves relative stream URLs", () => {
    const c = new IxClient(options({ url: "https://elo.example.test/ix-A/rest" }));
    expect(c.resolveDownloadUrl("http://internal:9090/ix-A/ix?cmd=readdoc1&id=1")).toBe("https://elo.example.test/ix-A/ix?cmd=readdoc1&id=1");
    expect(c.resolveDownloadUrl("getstream?serverid=0&streamid=5")).toBe("https://elo.example.test/ix-A/rest/getstream?serverid=0&streamid=5");
  });

  it("reports unreachable servers readably", async () => {
    const c = new IxClient(options({ url: "http://127.0.0.1:1/ix/rest", timeoutMs: 2000 }));
    await expect(c.constants()).rejects.toThrow(/Cannot reach the ELO Indexserver for login/);
  });

  it("reports HTTP errors", async () => {
    const c = new IxClient(options({ url: `${mock.baseUrl}/nope` }));
    await expect(c.constants()).rejects.toThrow(/HTTP 404/);
    mock.violations.length = 0;
  });

  it("logs out", async () => {
    const c = new IxClient(options());
    await c.close(); // not logged in: no request
    expect(mock.requests).toEqual([]);
    await c.constants();
    await c.close();
    expect(mock.requests.at(-1)?.op).toBe("logout");
  });
});

describe("record mode", () => {
  it("writes one redacted file per IX call and omits document content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "elo-mcp-rec-"));
    const c = new IxClient(options({ recordDir: dir }));
    const info = await c.call<{ document: { docs: { url: string }[] } }>("checkoutDoc", {
      objId: "1010",
      editInfoZ: { bset: "3" },
      lockZ: { bset: "0" },
    });
    const url = info.document.docs[0]?.url as string;
    const dl = await c.download(url);
    expect(dl.bytes.length).toBeGreaterThan(0);

    const files = readdirSync(dir).sort();
    expect(files.map((f) => f.replace(/^.*-\d{5}-/, ""))).toEqual(["login.json", "getConstants.json", "checkoutDoc.json", "download.json"]);
    const all = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
    expect(all).not.toContain(USER.password);
    expect(all).not.toMatch(/mock-ticket-\d/);
    expect(all).not.toContain("Aufmaß erledigt");

    const login = JSON.parse(readFileSync(join(dir, files[0] as string), "utf8"));
    expect(login.op).toBe("login");
    expect(login.status).toBe(200);
    expect(login.request.userPwd).toBe("***");
    expect(login.response.result.clientInfo.ticket).toBe("***");
    // Recordings stay valid fixtures: request/response still match the spec.
    for (const f of files.slice(0, 3)) {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      expect(validateRequest(r.op, r.request)).toEqual([]);
      expect(validateResponse(r.op, r.response)).toEqual([]);
    }
    const download = JSON.parse(readFileSync(join(dir, files[3] as string), "utf8"));
    expect(download.response).toMatchObject({ contentType: "text/plain", content: "(omitted)" });
    expect(download.request.url).toContain("ticket=***");
  });

  it("redacts nested secrets", () => {
    expect(redact({ a: { userPwd: "x", Authorization: "Bearer y", list: [{ ticket: "t", ok: 1 }] }, cookie: "c" })).toEqual({
      a: { userPwd: "***", Authorization: "***", list: [{ ticket: "***", ok: 1 }] },
      cookie: "***",
    });
    expect(redact({ ticket: "" })).toEqual({ ticket: "***" });
  });
});

describe("TLS trust", () => {
  const tlsDir = fileURLToPath(new URL("../fixtures/tls", import.meta.url));
  const tlsMock = new MockIx();
  beforeAll(async () => {
    await tlsMock.start({ cert: readFileSync(join(tlsDir, "server.crt"), "utf8"), key: readFileSync(join(tlsDir, "server.key"), "utf8") });
  });
  afterAll(async () => {
    await tlsMock.stop();
  });

  it("rejects a server signed by an unknown CA", async () => {
    const client = new IxClient(options({ url: tlsMock.baseUrl }));
    await expect(client.loginResult()).rejects.toThrow(/Cannot reach the ELO Indexserver/);
  });

  it("trusts the CA from a mounted system bundle (SSL_CERT_FILE)", async () => {
    const config = loadConfig({ ...{ IX_URL: "https://elo.example.test/ix/rest", IX_USER: USER.name, IX_PASSWORD: USER.password }, IX_URL: tlsMock.baseUrl, SSL_CERT_FILE: join(tlsDir, "ca.crt") });
    expect(config.systemCaFile).toBe(join(tlsDir, "ca.crt"));
    const client = new IxClient(options({ url: tlsMock.baseUrl, ca: config.systemCa as string }));
    await expect(client.loginResult()).resolves.toBeTruthy();
    expect(tlsMock.violations).toEqual([]);
  });

  it("reads a mounted certificate directory", () => {
    const config = loadConfig({ ...{ IX_URL: "https://elo.example.test/ix/rest", IX_USER: USER.name, IX_PASSWORD: USER.password }, SSL_CERT_FILE: tlsDir });
    expect(countCertificates(config.systemCa as string)).toBe(2);
  });
});
