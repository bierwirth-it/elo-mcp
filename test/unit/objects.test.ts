import { describe, expect, it } from "vitest";
import { buildLink, joinPath, normalizeEloDate, pathFromRefPaths, PathResolver, toArchiveObject } from "../../src/archive/objects.js";
import { listSordZ, requireConst, searchInNames, sordKind, unionBsets } from "../../src/ix/constants.js";
import type { IxClient } from "../../src/ix/client.js";
import type { IxConstants } from "../../src/ix/types.js";
import { searchInFor } from "../../src/tools/search.js";
import { nameFilterPattern, sortOrderFor } from "../../src/tools/browse.js";
import { CONSTANTS } from "../fixtures/archive.js";

const C = CONSTANTS as unknown as IxConstants;

describe("links", () => {
  it("fills {guid} and {id}", () => {
    expect(buildLink("elodms://{guid}", "(A-B)", "7")).toBe("elodms://(A-B)");
    expect(buildLink("https://web/#/{id}/{guid}?again={id}", "(G)", "7")).toBe("https://web/#/7/(G)?again=7");
  });
});

describe("paths", () => {
  it("builds the path from refPaths[0].path", () => {
    expect(
      pathFromRefPaths({
        id: 5,
        name: "Doc",
        refPaths: [
          { path: [{ id: 1, name: "Root" }, { id: 2, name: "A" }, { id: 3, name: "B" }] },
          { path: [{ id: 9, name: "Reference" }] },
        ],
      }),
    ).toBe("/A/B/Doc");
  });

  it("does not repeat the object itself", () => {
    expect(pathFromRefPaths({ id: 3, name: "B", refPaths: [{ path: [{ id: 2, name: "A" }, { id: 3, name: "B" }] }] })).toBe("/A/B");
  });

  it("falls back to pathAsString with pilcrow separators", () => {
    expect(pathFromRefPaths({ id: 5, name: "Doc", refPaths: [{ pathAsString: "¶A¶B" }] })).toBe("/A/B/Doc");
    expect(pathFromRefPaths({ id: 5, name: "Top", refPaths: [{ pathAsString: "¶" }] })).toBe("/Top");
  });

  it("returns null without refPaths", () => {
    expect(pathFromRefPaths({ id: 5, name: "Doc" })).toBeNull();
    expect(joinPath(["", "a", "b"])).toBe("/a/b");
  });

  it("resolves via checkoutSordPath once per parent", async () => {
    const calls: unknown[] = [];
    const client = {
      call: async (op: string, body: unknown) => {
        calls.push({ op, body });
        return { sordPaths: [{ sords: [{ id: 1, name: "Root" }, { id: 10, name: "P" }, { id: 11, name: "Q" }] }] };
      },
    } as unknown as IxClient;
    const r = new PathResolver(client, C);
    expect(await r.resolve({ id: 20, parentId: 11, name: "x" })).toBe("/P/Q/x");
    expect(await r.resolve({ id: 21, parentId: 11, name: "y" })).toBe("/P/Q/y");
    expect(await r.resolve({ id: 22, parentId: 1, name: "top" })).toBe("/top");
    expect(await r.resolve({ id: 1, name: "Root" })).toBe("/");
    expect(calls).toEqual([{ op: "checkoutSordPath", body: { objId: "11", sordZ: { bset: "1" }, csi: { inclRefPaths: false } } }]);
  });

  it("degrades to the name if the parent chain cannot be read", async () => {
    const client = { call: async () => Promise.reject(new Error("x")) } as unknown as IxClient;
    expect(await new PathResolver(client, C).resolve({ id: 20, parentId: 11, name: "x" })).toBe("/x");
  });
});

describe("dates", () => {
  it("normalizes ELO date formats", () => {
    expect(normalizeEloDate("20240115")).toBe("2024-01-15");
    expect(normalizeEloDate("202401150930")).toBe("2024-01-15T09:30:00");
    expect(normalizeEloDate("20240115093015")).toBe("2024-01-15T09:30:15");
    expect(normalizeEloDate("2024.05.14.10.15.00")).toBe("2024-05-14T10:15:00");
    expect(normalizeEloDate("")).toBeUndefined();
    expect(normalizeEloDate(undefined)).toBeUndefined();
    expect(normalizeEloDate("gestern")).toBe("gestern");
  });
});

describe("constants", () => {
  it("unions numeric bitsets and member lists", () => {
    expect(unionBsets("4227", "65536")).toBe("69763");
    expect(unionBsets("9007199254740993", "2")).toBe((9007199254740993n | 2n).toString());
    expect(unionBsets("id,name", "refPaths", "name")).toBe("id,name,refPaths");
    expect(listSordZ(C)).toEqual({ bset: "69763" });
  });

  it("builds searchIn from E_SEARCH_PARAMS member names (numeric flags are rejected by ELO)", () => {
    expect(searchInFor(["title", "fulltext", "index"], C)).toBe("TITLE,FULLTEXT,INDEX_FIELDS");
    expect(searchInFor(["fulltext", "fulltext"], C)).toBe("FULLTEXT");
    expect(searchInNames(["TITLE"], C)).toBe("TITLE");
    expect(() => searchInNames(["NOPE"], C)).toThrow(/E_SEARCH_PARAMS.NOPE/);
  });

  it("maps sorting to SORT_ORDER constants", () => {
    expect(sortOrderFor("name_asc", C)).toBe(1);
    expect(sortOrderFor("filed_desc", C)).toBe(6);
    expect(nameFilterPattern("kalk")).toBe("*kalk*");
    expect(nameFilterPattern("Rech*")).toBe("Rech*");
  });

  it("classifies sord types", () => {
    expect(sordKind(1, C)).toBe("folder");
    expect(sordKind(255, C)).toBe("document");
    expect(sordKind(9999, C)).toBe("archive");
  });

  it("fails clearly if a constant is missing", () => {
    expect(() => requireConst(undefined, "LOCK.NO")).toThrow(/do not contain LOCK.NO/);
    expect(() => listSordZ({})).toThrow(/SORD.mbLean/);
  });

  it("maps a Sord to an archive object", async () => {
    const client = {} as IxClient;
    const ctx = { constants: C, linkTemplate: "elodms://{guid}", paths: new PathResolver(client, C) };
    const o = await toArchiveObject(
      {
        id: 7,
        guid: "(G7)",
        name: "Rechnung",
        type: 260,
        maskName: "Eingangsrechnung",
        XDateIso: "20240101",
        IDateIso: "20240102120000",
        ownerName: "E. Muster",
        docVersion: { ext: "PDF" },
        refPaths: [{ path: [{ id: 2, name: "Buchhaltung" }] }],
      },
      ctx,
    );
    expect(o).toEqual({
      id: "7",
      guid: "(G7)",
      name: "Rechnung",
      type: "document",
      path: "/Buchhaltung/Rechnung",
      link: "elodms://(G7)",
      mask: "Eingangsrechnung",
      documentDate: "2024-01-01",
      filedDate: "2024-01-02T12:00:00",
      owner: "E. Muster",
      fileType: "pdf",
    });
  });
});
