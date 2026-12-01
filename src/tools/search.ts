import { toArchiveObjects } from "../archive/objects.js";
import { findPage, pageInfo } from "../archive/search.js";
import { combineSearchIn, listSordZ, requireConst } from "../ix/constants.js";
import type { FindByType, FindInfo, IxConstants } from "../ix/types.js";
import { mapContext, type ToolContext } from "./common.js";

export type SearchField = "title" | "fulltext" | "index";
export type Kind = "documents" | "folders" | "all";

export interface SearchArgs {
  query: string;
  in: SearchField[];
  scope?: string | undefined;
  kind: Kind;
  limit: number;
  offset: number;
}

export function kindFilter(kind: Kind): FindByType | undefined {
  if (kind === "documents") return { typeDocuments: true };
  if (kind === "folders") return { typeStructures: true };
  return undefined;
}

/** Builds ESearchParams.searchIn from CONST.E_SEARCH_PARAMS (never from literal numbers). */
export function searchInFor(fields: SearchField[], c: IxConstants): string {
  const p = c.E_SEARCH_PARAMS;
  const map: Record<SearchField, [string | undefined, string]> = {
    title: [p?.TITLE, "E_SEARCH_PARAMS.TITLE"],
    fulltext: [p?.FULLTEXT, "E_SEARCH_PARAMS.FULLTEXT"],
    index: [p?.INDEX_FIELDS, "E_SEARCH_PARAMS.INDEX_FIELDS"],
  };
  const unique = [...new Set(fields)];
  return combineSearchIn(unique.map((f) => requireConst(map[f][0], map[f][1])));
}

/** ESearch over title, full text and index fields, optionally below a folder. */
export async function search(ctx: ToolContext, args: SearchArgs): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const fields: SearchField[] = args.in.length > 0 ? args.in : ["title", "fulltext", "index"];
  const findInfo: FindInfo = {
    findByESearch: {
      searchParams: { query: args.query, searchIn: searchInFor(fields, map.constants) },
      searchOptions: {},
    },
  };
  if (args.scope) findInfo.findChildren = { parentId: args.scope, endLevel: -1 };
  const type = kindFilter(args.kind);
  if (type) findInfo.findByType = type;
  const page = await findPage(ctx.client, findInfo, listSordZ(map.constants), { limit: args.limit, offset: args.offset });
  return {
    query: args.query,
    searchIn: fields,
    ...(args.scope ? { scope: args.scope } : {}),
    kind: args.kind,
    results: await toArchiveObjects(page.sords, map),
    ...pageInfo(page),
  };
}
