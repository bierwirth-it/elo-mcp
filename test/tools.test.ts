import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/server.js";
import { CONSTANTS } from "./fixtures/archive.js";
import { harness, requestSequence, type Harness } from "./support/harness.js";
import { MockIx } from "./support/mock-ix.js";

const mock = new MockIx();
let h: Harness;

beforeAll(async () => {
  await mock.start();
});
afterAll(async () => {
  await mock.stop();
});
beforeEach(async () => {
  mock.reset();
  h = await harness(mock);
});
afterEach(async () => {
  await h.close();
  // Contract: every request and every mock response matched openapi.json.
  expect(mock.violations).toEqual([]);
  // Every search context was closed.
  expect(mock.openSearches).toBe(0);
});

const LINK = (id: number) => `https://elo.example.test/web/#/archive/(00000000-0000-0000-0000-${String(id).padStart(12, "0")})?id=${id}`;

type Obj = { id: string; guid: string; name: string; path: string; link: string; type: string; match?: string };
const results = (r: Record<string, unknown>) => r.results as Obj[];

describe("tool list", () => {
  it("lists exactly the seven read-only tools without contacting ELO", async () => {
    const { tools } = await h.mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.description?.length).toBeGreaterThan(20);
    }
    expect(mock.requests).toEqual([]);
    expect(h.mcp.getInstructions()).toContain("verbatim");
  });
});

describe("archive_find_project", () => {
  it("finds the exact project folder via the project index field", async () => {
    const r = await h.call("archive_find_project", { query: "P-2024-017" });
    expect(r.match).toBe("exact");
    expect(results(r)).toEqual([
      expect.objectContaining({
        id: "100",
        guid: "(00000000-0000-0000-0000-000000000100)",
        name: "P-2024-017 Treppe Huber",
        type: "folder",
        path: "/Projekte/P-2024-017 Treppe Huber",
        link: LINK(100),
        match: "exact",
        mask: "Projekt",
      }),
    ]);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it("falls back to a fuzzy name search and flags the hits", async () => {
    const r = await h.call("archive_find_project", { query: "Maier" });
    expect(r.match).toBe("fuzzy");
    expect(results(r).map((o) => [o.id, o.match])).toEqual([["101", "fuzzy"]]);
    expect(requestSequence(mock.requests).map((x) => x.op)).toEqual([
      "login",
      "getConstants",
      "findFirstSords",
      "findClose",
      "findFirstSords",
      "findClose",
    ]);
  });

  it("tries exact, name and ESearch title before reporting no match", async () => {
    const r = await h.call("archive_find_project", { query: "Nichtvorhanden" });
    expect(r.match).toBe("none");
    expect(results(r)).toEqual([]);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it("works without PROJECT_FIELD using only the fuzzy search", async () => {
    await h.close();
    h = await harness(mock, { PROJECT_FIELD: "", PROJECT_MASK: "" });
    const r = await h.call("archive_find_project", { query: "P-2024-018" });
    expect(r.match).toBe("fuzzy");
    expect(results(r)[0]?.id).toBe("101");
    expect(String(r.notes)).toContain("PROJECT_FIELD is not configured");
  });
});

describe("archive_search", () => {
  it("searches full text, title and index fields across the archive", async () => {
    const r = await h.call("archive_search", { query: "Edelstahl" });
    expect(results(r).map((o) => o.id)).toEqual(["1000"]);
    expect(results(r)[0]).toMatchObject({ path: "/Projekte/P-2024-017 Treppe Huber/Werkvertrag", type: "document", link: LINK(1000) });
    expect(r.moreResults).toBe(false);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it("restricts to a folder subtree and to folders or documents", async () => {
    const scoped = await h.call("archive_search", { query: "Treppe", scope: "100", in: ["title"] });
    expect(results(scoped).map((o) => o.id)).toEqual(["1101"]);
    const folders = await h.call("archive_search", { query: "P-2024", in: ["index"], kind: "folders" });
    expect(results(folders).map((o) => o.id).sort()).toEqual(["100", "101"]);
    const docs = await h.call("archive_search", { query: "P-2024", kind: "documents" });
    expect(results(docs).map((o) => o.id)).toEqual(["2000"]);
    expect(requestSequence(mock.requests).slice(2, 4)).toMatchSnapshot();
  });

  it("pages an ESearch beyond the first page (findNextSords must not skip ahead)", async () => {
    const p1 = await h.call("archive_search", { query: "a", in: ["title"], limit: 1 });
    expect(p1.moreResults).toBe(true);
    const p2 = await h.call("archive_search", { query: "a", in: ["title"], limit: 1, offset: 2 });
    expect(p2.returned).toBe(1);
    expect(results(p2)[0]?.id).not.toBe(results(p1)[0]?.id);
  });

  it("pages with offset and nextOffset", async () => {
    const p1 = await h.call("archive_search", { query: "a", in: ["title"], kind: "documents", limit: 2 });
    expect(p1.returned).toBe(2);
    expect(p1.moreResults).toBe(true);
    // Offsets count server hits; folders skipped by the client-side kind filter advance it too.
    expect(p1.nextOffset as number).toBeGreaterThanOrEqual(2);
    const p2 = await h.call("archive_search", { query: "a", in: ["title"], kind: "documents", limit: 2, offset: p1.nextOffset });
    expect(p2.offset).toBe(p1.nextOffset);
    expect(p2.returned as number).toBeGreaterThan(0);
    expect(results(p1).concat(results(p2)).every((o) => o.type === "document")).toBe(true);
    const ids1 = results(p1).map((o) => o.id);
    const ids2 = results(p2).map((o) => o.id);
    expect(ids2.some((id) => ids1.includes(id))).toBe(false);
    const ops = requestSequence(mock.requests).slice(4);
    expect(ops).toMatchSnapshot();
  });

  it("reports incomplete results (breakTotalCount)", async () => {
    mock.options.totalCountLimit = 1;
    const r = await h.call("archive_search", { query: "P-2024" });
    expect(r.incomplete).toBe(true);
    expect(r.breakTotalCount).toBe(true);
  });

  it("closes the search also when a follow-up page fails", async () => {
    await h.call("archive_whoami");
    mock.failOnce("findNextSords", CONSTANTS.IXEXCEPTION.INVALID_PARAM, "kaputt");
    const err = await h.callError("archive_search", { query: "a", in: ["title"], offset: 1 });
    expect(err).toContain("ELOIX:2000");
    expect(err).not.toContain("mock-ticket");
    expect(mock.closedSearches).toHaveLength(1);
  });
});

describe("archive_browse", () => {
  it("lists the archive root by default", async () => {
    const r = await h.call("archive_browse");
    expect(r.folder).toMatchObject({ id: "1", path: "/", type: "archive" });
    expect(results(r).map((o) => [o.name, o.path])).toEqual([
      ["Projekte", "/Projekte"],
      ["Verwaltung", "/Verwaltung"],
    ]);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it("supports depth, name filter, sort and kind", async () => {
    const direct = await h.call("archive_browse", { folder: "100" });
    expect(results(direct).map((o) => o.name)).toEqual(["Kalkulation", "Korrespondenz", "Prüfbericht Schweißnaht", "Werkvertrag"]);
    const deep = await h.call("archive_browse", { folder: "100", depth: -1, kind: "documents", sort: "date_desc" });
    expect(results(deep).map((o) => o.id)).toEqual(["1100", "1001", "1000", "1002", "1101"]);
    const filtered = await h.call("archive_browse", { folder: "ARCPATH:/Projekte", depth: 2, nameFilter: "kalk" });
    expect(results(filtered).map((o) => o.path)).toEqual(["/Projekte/P-2024-017 Treppe Huber/Kalkulation"]);
    expect(requestSequence(mock.requests).filter((x) => x.op === "findFirstSords")).toMatchSnapshot();
  });

  it("pages through a folder", async () => {
    const p1 = await h.call("archive_browse", { folder: "100", limit: 3 });
    expect(p1.returned).toBe(3);
    expect(p1.nextOffset).toBe(3);
    const p2 = await h.call("archive_browse", { folder: "100", limit: 3, offset: 3 });
    expect(results(p2).map((o) => o.name)).toEqual(["Werkvertrag"]);
    expect(p2.moreResults).toBe(false);
  });

  it("rejects documents", async () => {
    const err = await h.callError("archive_browse", { folder: "1000" });
    expect(err).toContain("is a document");
  });

  it("builds paths from the parent chain when refPaths are missing", async () => {
    mock.options.omitRefPaths = true;
    const r = await h.call("archive_browse", { folder: "110" });
    expect(results(r).map((o) => o.path)).toEqual([
      "/Projekte/P-2024-017 Treppe Huber/Korrespondenz/Abnahme Geländer",
      "/Projekte/P-2024-017 Treppe Huber/Korrespondenz/Angebot Treppe",
    ]);
    // one checkoutSordPath for the shared parent
    expect(mock.requests.filter((x) => x.op === "checkoutSordPath")).toHaveLength(1);
  });
});

describe("archive_read_text", () => {
  const read = (args: Record<string, unknown>) => h.call("archive_read_text", args);

  it("extracts docx (current version) and downloads via the IX origin", async () => {
    const r = await read({ id: "1000" });
    expect(r.format).toBe("docx");
    expect(r.text).toContain("Gewährleistung 24 Monate");
    expect(r.version).toMatchObject({ versionId: "5002", version: "2.0", current: true });
    expect(r.object).toMatchObject({ id: "1000", path: "/Projekte/P-2024-017 Treppe Huber/Werkvertrag", link: LINK(1000) });
    expect(mock.downloads).toEqual(["5002"]);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it.each([
    ["1001", "pdf", "Ergebnis: ohne Befund"],
    ["1002", "xlsx", "Schweißnaht\t30\t12"],
    ["1100", "eml", "Subject: Abnahme Geländer"],
    ["1101", "msg", "anbei das Angebot für die Treppe"],
    ["1010", "text", "Aufmaß erledigt"],
    ["1011", "html", "Erste & zweite Zeile"],
  ])("extracts %s as %s", async (id, format, snippet) => {
    const r = await read({ id });
    expect(r.format).toBe(format);
    expect(r.text).toContain(snippet);
    expect(r.truncated).toBe(false);
  });

  it("reads a specific older version", async () => {
    const r = await read({ id: "1010", versionId: "5007" });
    expect(r.text).toContain("Version 1");
    expect(r.version).toMatchObject({ versionId: "5007", current: false, comment: "Erste Fassung" });
    expect(requestSequence(mock.requests).find((x) => x.op === "checkoutDoc")).toMatchSnapshot();
  });

  it("truncates and continues with nextOffset", async () => {
    const r1 = await read({ id: "1010", maxChars: 50 });
    expect(r1.truncated).toBe(true);
    expect((r1.text as string).length).toBe(50);
    expect(r1.nextOffset).toBe(50);
    const r2 = await read({ id: "1010", maxChars: 50, offset: 50 });
    expect(r2.offset).toBe(50);
    expect((r1.text as string) + (r2.text as string)).toBe(
      ((await read({ id: "1010" })).text as string).slice(0, 100),
    );
  });

  it("caps maxChars at MAX_TEXT_CHARS", async () => {
    await h.close();
    h = await harness(mock, { MAX_TEXT_CHARS: "20" });
    const r = await read({ id: "1010", maxChars: 5000 });
    expect((r.text as string).length).toBe(20);
    expect(r.truncated).toBe(true);
  });

  it("reports unsupported formats and folders clearly", async () => {
    expect(await h.callError("archive_read_text", { id: "1012" })).toContain("not supported for files of type .dwg");
    expect(await h.callError("archive_read_text", { id: "100" })).toContain("is a folder");
  });
});

describe("archive_details", () => {
  it("returns index fields with labels, mask, dates and full version history", async () => {
    const r = await h.call("archive_details", { id: "1000" });
    expect(r.object).toMatchObject({ id: "1000", link: LINK(1000) });
    expect(r.mask).toEqual({ id: "7", name: "Dokument" });
    expect(r.owner).toBe("Erika Muster");
    expect(r.dates).toEqual({ documentDate: "2024-01-20", filedDate: "2024-01-20T11:00:00", lastModified: "2024-05-14T10:15:00" });
    expect(r.indexFields).toEqual([{ key: "DOKART", label: "Dokumentart", values: ["Vertrag"] }]);
    expect(r.versionCount).toBe(2);
    expect(r.versions).toEqual([
      expect.objectContaining({ versionId: "5002", version: "2.0", comment: "Unterschrieben", current: true, createdAt: "2024-01-25T15:00:00" }),
      expect.objectContaining({ versionId: "5001", version: "1.0", comment: "Entwurf", current: false }),
    ]);
    expect(typeof (r.versions as { size: unknown }[])[0]?.size).toBe("number");
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });

  it("hides hidden mask lines and reports child count for folders", async () => {
    const r = await h.call("archive_details", { id: "(00000000-0000-0000-0000-000000000100)" });
    expect(r.indexFields).toEqual([
      { key: "PROJNR", label: "Projektnummer", values: ["P-2024-017"] },
      { key: "KUNDE", label: "Kunde", values: ["Huber"] },
    ]);
    expect(r.childCount).toBe(4);
    expect(r.versions).toBeUndefined();
  });

  it("maps NOT_FOUND to a readable message", async () => {
    const err = await h.callError("archive_details", { id: "999999" });
    expect(err).toContain("NOT_FOUND");
    expect(err).toContain("not found or is not visible");
    expect(err).not.toContain("TICKET");
  });
});

describe("archive_link", () => {
  it("returns link and path for id, guid and ARCPATH", async () => {
    const expected = { id: "1001", guid: "(00000000-0000-0000-0000-000000001001)", name: "Prüfbericht Schweißnaht", type: "document", path: "/Projekte/P-2024-017 Treppe Huber/Prüfbericht Schweißnaht", link: LINK(1001) };
    expect(await h.call("archive_link", { id: "1001" })).toEqual(expected);
    expect(await h.call("archive_link", { id: "(00000000-0000-0000-0000-000000001001)" })).toEqual(expected);
    expect(await h.call("archive_link", { id: "ARCPATH:/Projekte/P-2024-017 Treppe Huber/Prüfbericht Schweißnaht" })).toEqual(expected);
    expect(requestSequence(mock.requests).slice(0, 3)).toMatchSnapshot();
  });

  it("uses the default elodms link template", async () => {
    await h.close();
    h = await harness(mock, { LINK_TEMPLATE: "" });
    const r = await h.call("archive_link", { id: "1001" });
    expect(r.link).toBe("elodms://(00000000-0000-0000-0000-000000001001)");
  });
});

describe("archive_whoami", () => {
  it("returns the ELO account and its groups", async () => {
    const r = await h.call("archive_whoami");
    expect(r.user).toEqual({ id: "42", name: "svc-read", displayName: "Service Lesezugriff", guid: "(00000000-0000-0000-0000-000000000042)" });
    expect(r.groups).toEqual([
      { id: "7", name: "Projektleitung" },
      { id: "8", name: "Lesezugriff" },
    ]);
    expect(requestSequence(mock.requests)).toMatchSnapshot();
  });
});

describe("session handling", () => {
  it("logs in again once after INVALID_SESSION (ELOIX:2001)", async () => {
    await h.call("archive_link", { id: "1001" });
    mock.expireSessions();
    const r = await h.call("archive_link", { id: "1002" });
    expect(r.id).toBe("1002");
    expect(requestSequence(mock.requests).map((x) => x.op)).toEqual([
      "login",
      "getConstants",
      "checkoutSord",
      "checkoutSord",
      "login",
      "checkoutSord",
    ]);
  });

  it("re-logs in when a document download returns 401", async () => {
    mock.options.expireBeforeDownload = true;
    const r = await h.call("archive_read_text", { id: "1010" });
    expect(r.text).toContain("Aufmaß");
    expect(mock.requests.filter((x) => x.op === "login")).toHaveLength(2);
    expect(mock.downloads).toEqual(["5008", "5008"]);
  });

  it("re-logs in when ELO answers an expired ticket with HTTP 403 (search and download)", async () => {
    mock.options.expiredAs = "http403";
    await h.call("archive_link", { id: "1001" });
    mock.expireSessions();
    const r = await h.call("archive_search", { query: "Aufmaß" });
    expect(Array.isArray(r.results)).toBe(true);
    mock.options.expireBeforeDownload = true;
    const t = await h.call("archive_read_text", { id: "1010" });
    expect(t.text).toContain("Aufmaß");
    expect(mock.requests.filter((x) => x.op === "login")).toHaveLength(3);
  });

  it("archive_whoami asks ELO live and does not answer from a stale session", async () => {
    mock.options.expiredAs = "http403";
    await h.call("archive_whoami");
    mock.expireSessions();
    const r = await h.call("archive_whoami");
    expect(r.user).toMatchObject({ id: "42", name: "svc-read" });
    expect(mock.requests.filter((x) => x.op === "login")).toHaveLength(2);
    const lookups = mock.requests.filter((x) => x.op === "checkoutUsers");
    expect(lookups).toHaveLength(3);
    expect(lookups.every((x) => (x.body as { ids: string[] }).ids.includes("42"))).toBe(true);
  });

  it("logs out on close", async () => {
    await h.call("archive_whoami");
    await h.ix.close();
    expect(mock.requests.at(-1)?.op).toBe("logout");
  });

  it("reports wrong credentials readably", async () => {
    await h.close();
    h = await harness(mock, { IX_PASSWORD: "falsch" });
    const err = await h.callError("archive_whoami");
    expect(err).toContain("ELO login failed");
    expect(err).toContain("ELOIX:2010");
  });
});
