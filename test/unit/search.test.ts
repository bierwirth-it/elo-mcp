import { describe, expect, it } from "vitest";
import { findPage, pageInfo } from "../../src/archive/search.js";
import type { IxClient } from "../../src/ix/client.js";

type Call = { op: string; body: Record<string, unknown> };

function fakeClient(handlers: Record<string, (body: Record<string, unknown>) => unknown>) {
  const calls: Call[] = [];
  const client = {
    call: async (op: string, body: Record<string, unknown>) => {
      calls.push({ op, body });
      const h = handlers[op];
      if (!h) return {};
      return h(body);
    },
  } as unknown as IxClient;
  return { client, calls };
}

const sords = (n: number, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i }));

describe("findPage", () => {
  it("first page: findFirstSords with max = limit, then findClose", async () => {
    const { client, calls } = fakeClient({
      findFirstSords: () => ({ searchId: "s1", sords: sords(3), moreResults: true }),
    });
    const page = await findPage(client, { findChildren: { parentId: "1" } }, { bset: "1" }, { limit: 3, offset: 0 });
    expect(page.sords).toHaveLength(3);
    expect(page.nextOffset).toBe(3);
    expect(calls.map((c) => c.op)).toEqual(["findFirstSords", "findClose"]);
    expect(calls[0]?.body.max).toBe(3);
    expect(calls[1]?.body).toEqual({ searchId: "s1" });
  });

  it("later page: findNextSords with absolute idx", async () => {
    const { client, calls } = fakeClient({
      findFirstSords: () => ({ searchId: "s1", sords: sords(1), moreResults: true }),
      findNextSords: (b) => ({ sords: sords(2, Number(b.idx)), moreResults: false, breakTimeout: true }),
    });
    const page = await findPage(client, {}, { bset: "1" }, { limit: 2, offset: 4 });
    expect(page.sords.map((s) => s.id)).toEqual([4, 5]);
    expect(page.nextOffset).toBeUndefined();
    expect(calls.map((c) => c.op)).toEqual(["findFirstSords", "findNextSords", "findClose"]);
    expect(calls[1]?.body).toMatchObject({ searchId: "s1", idx: 4, max: 2, sordZ: { bset: "1" } });
    expect(pageInfo(page)).toEqual({ offset: 4, returned: 2, moreResults: false, incomplete: true, breakTotalCount: false, breakTimeout: true });
  });

  it("offset beyond the end returns an empty page without findNextSords", async () => {
    const { client, calls } = fakeClient({ findFirstSords: () => ({ searchId: "s1", sords: sords(1), moreResults: false }) });
    const page = await findPage(client, {}, {}, { limit: 10, offset: 5 });
    expect(page.sords).toEqual([]);
    expect(calls.map((c) => c.op)).toEqual(["findFirstSords", "findClose"]);
  });

  it("always calls findClose, also when findNextSords fails", async () => {
    const { client, calls } = fakeClient({
      findFirstSords: () => ({ searchId: "s9", sords: sords(1), moreResults: true }),
      findNextSords: () => {
        throw new Error("boom");
      },
    });
    await expect(findPage(client, {}, {}, { limit: 10, offset: 1 })).rejects.toThrow("boom");
    expect(calls.map((c) => c.op)).toEqual(["findFirstSords", "findNextSords", "findClose"]);
  });

  it("keeps the original error if findClose fails too", async () => {
    const { client } = fakeClient({
      findFirstSords: () => ({ searchId: "s9", sords: [], moreResults: true }),
      findNextSords: () => {
        throw new Error("first");
      },
      findClose: () => {
        throw new Error("second");
      },
    });
    await expect(findPage(client, {}, {}, { limit: 10, offset: 1 })).rejects.toThrow("first");
  });

  it("skips findClose when no search was opened", async () => {
    const { client, calls } = fakeClient({ findFirstSords: () => ({ sords: [] }) });
    await findPage(client, {}, {}, { limit: 10, offset: 0 });
    expect(calls.map((c) => c.op)).toEqual(["findFirstSords"]);
  });
});
