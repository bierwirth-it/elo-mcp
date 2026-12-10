import { toArchiveObjects } from "../archive/objects.js";
import { findPage, pageInfo } from "../archive/search.js";
import { listSordZ, searchInNames, sordKind } from "../ix/constants.js";
import type { FindByType, FindInfo, IxConstants, Sord } from "../ix/types.js";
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

/** Builds ESearchParams.searchIn as names of CONST.E_SEARCH_PARAMS members (see searchInNames). */
export function searchInFor(fields: SearchField[], c: IxConstants): string {
  const names: Record<SearchField, string> = { title: "TITLE", fulltext: "FULLTEXT", index: "INDEX_FIELDS" };
  return searchInNames(fields.map((f) => names[f]), c);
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
  // ESearch ignores findByType (ELO 23), so the kind is enforced on the client as well.
  const wanted = args.kind === "documents" ? "document" : args.kind === "folders" ? "folder" : undefined;
  const accept = wanted ? (s: Sord) => sordKind(s.type, map.constants) === wanted : undefined;
  const page = await findPage(ctx.client, findInfo, listSordZ(map.constants), { limit: args.limit, offset: args.offset }, accept);
  return {
    query: args.query,
    searchIn: fields,
    ...(args.scope ? { scope: args.scope } : {}),
    kind: args.kind,
    results: await toArchiveObjects(page.sords, map),
    ...pageInfo(page),
  };
}
