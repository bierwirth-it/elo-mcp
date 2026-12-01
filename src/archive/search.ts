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
 */
export async function findPage(client: IxClient, findInfo: FindInfo, sordZ: Bset, page: PageRequest): Promise<Page> {
  const first = await client.call<FindResult>("findFirstSords", {
    findInfo,
    max: page.offset === 0 ? page.limit : 1,
    sordZ,
  });
  const searchId = first?.searchId;
  try {
    let result: FindResult = first ?? {};
    if (page.offset > 0) {
      if (first?.moreResults && searchId) {
        result = await client.call<FindResult>("findNextSords", {
          searchId,
          idx: page.offset,
          max: page.limit,
          sordZ,
        });
      } else {
        result = { ...first, sords: [], moreResults: false };
      }
    }
    const sords = (result?.sords ?? []).slice(0, page.limit);
    const moreResults = Boolean(result?.moreResults);
    const out: Page = {
      sords,
      offset: page.offset,
      moreResults,
      breakTotalCount: Boolean(result?.breakTotalCount || first?.breakTotalCount),
      breakTimeout: Boolean(result?.breakTimeout || first?.breakTimeout),
    };
    if (moreResults) out.nextOffset = page.offset + sords.length;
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
