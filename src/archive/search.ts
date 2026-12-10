import type { IxClient } from "../ix/client.js";
import type { Bset, FindInfo, FindResult, Sord } from "../ix/types.js";
import { log } from "../log.js";

export interface PageRequest {
  limit: number;
  offset: number;
}

export interface Page {
  sords: Sord[];
  offset: number;
  moreResults: boolean;
  nextOffset?: number;
  /** More hits than findOptions.totalCount allowed; results are incomplete. */
  breakTotalCount: boolean;
  /** The search hit the server time limit; results are incomplete. */
  breakTimeout: boolean;
}

/** Paging and truncation information for tool results. */
export function pageInfo(page: Page): Record<string, unknown> {
  const info: Record<string, unknown> = {
    offset: page.offset,
    returned: page.sords.length,
    moreResults: page.moreResults,
  };
  if (page.nextOffset !== undefined) info.nextOffset = page.nextOffset;
  if (page.breakTotalCount || page.breakTimeout) {
    info.incomplete = true;
    info.breakTotalCount = page.breakTotalCount;
    info.breakTimeout = page.breakTimeout;
  }
  return info;
}

/**
 * Reads one page of a Sord search: findFirstSords, optionally findNextSords
 * with the absolute start index, and always findClose in finally.
 *
 * With `accept`, hits are additionally filtered on the client (the Indexserver ignores
 * findByType together with findByESearch, verified on ELO 23). Further batches are read
 * until the page is full or `maxScan` server hits were inspected. Offsets always count
 * server hits, so nextOffset stays valid for the following call.
 */
export async function findPage(
  client: IxClient,
  findInfo: FindInfo,
  sordZ: Bset,
  page: PageRequest,
  accept?: (sord: Sord) => boolean,
  maxScan = 500,
): Promise<Page> {
  const batch = accept ? Math.max(page.limit, 50) : page.limit;
  // For offset > 0 the first call reads up to the offset: with findByESearch, findNextSords only
  // continues directly after hits already fetched (ELO 23 returns nothing for idx beyond them).
  const first = await client.call<FindResult>("findFirstSords", {
    findInfo,
    max: page.offset === 0 ? batch : page.offset,
    sordZ,
  });
  const searchId = first?.searchId;
  try {
    let result: FindResult = first ?? {};
    if (page.offset > 0) {
      if (first?.moreResults && searchId) {
        result = await client.call<FindResult>("findNextSords", { searchId, idx: page.offset, max: batch, sordZ });
      } else {
        result = { ...first, sords: [], moreResults: false };
      }
    }
    const sords: Sord[] = [];
    let position = page.offset;
    let serverMore = Boolean(result?.moreResults);
    let scanned = 0;
    let breakTotalCount = Boolean(result?.breakTotalCount || first?.breakTotalCount);
    let breakTimeout = Boolean(result?.breakTimeout || first?.breakTimeout);
    for (;;) {
      const batchSords = result?.sords ?? [];
      let consumedAll = true;
      for (const sord of batchSords) {
        if (sords.length >= page.limit) {
          consumedAll = false;
          break;
        }
        position += 1;
        scanned += 1;
        if (!accept || accept(sord)) sords.push(sord);
      }
      if (!consumedAll || sords.length >= page.limit || !serverMore || !accept || !searchId || scanned >= maxScan) {
        if (!consumedAll) serverMore = true;
        break;
      }
      result = await client.call<FindResult>("findNextSords", { searchId, idx: position, max: batch, sordZ });
      serverMore = Boolean(result?.moreResults);
      breakTotalCount ||= Boolean(result?.breakTotalCount);
      breakTimeout ||= Boolean(result?.breakTimeout);
    }
    const out: Page = { sords, offset: page.offset, moreResults: serverMore, breakTotalCount, breakTimeout };
    if (serverMore) out.nextOffset = position;
    return out;
  } finally {
    if (searchId) {
      try {
        await client.call("findClose", { searchId });
      } catch (e) {
        log.warn("findClose failed", e);
      }
    }
  }
}
