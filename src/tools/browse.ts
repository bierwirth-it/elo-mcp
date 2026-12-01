import { toArchiveObject, toArchiveObjects } from "../archive/objects.js";
import { findPage, pageInfo } from "../archive/search.js";
import { listSordZ, noLock, requireConst } from "../ix/constants.js";
import type { EditInfo, FindInfo, IxConstants } from "../ix/types.js";
import { mapContext, type ToolContext } from "./common.js";
import { kindFilter, type Kind } from "./search.js";

export const SORTS = ["name_asc", "name_desc", "date_asc", "date_desc", "filed_asc", "filed_desc"] as const;
export type Sort = (typeof SORTS)[number];

const SORT_CONST: Record<Sort, string> = {
  name_asc: "ALPHA",
  name_desc: "IALPHA",
  date_asc: "XDATE",
  date_desc: "IXDATE",
  filed_asc: "IDATE",
  filed_desc: "IIDATE",
};

export function sortOrderFor(sort: Sort, c: IxConstants): number {
  const name = SORT_CONST[sort];
  return requireConst(c.SORT_ORDER?.[name], `SORT_ORDER.${name}`);
}

export interface BrowseArgs {
  folder: string;
  depth: number;
  nameFilter?: string | undefined;
  sort: Sort;
  kind: Kind;
  limit: number;
  offset: number;
}

/** Normalizes a name filter: without wildcards it matches anywhere in the name. */
export function nameFilterPattern(filter: string): string {
  const f = filter.trim();
  return /[*?%]/.test(f) ? f : `*${f}*`;
}

/** Lists the content of a folder (findChildren) with depth, name filter, sort and paging. */
export async function browse(ctx: ToolContext, args: BrowseArgs): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const c = map.constants;
  const folderInfo = await ctx.client.call<EditInfo>("checkoutSord", {
    objId: args.folder,
    editInfoZ: requireConst(c.EDIT_INFO?.mbSord, "EDIT_INFO.mbSord"),
    lockZ: noLock(c),
  });
  if (!folderInfo?.sord) throw new Error(`ELO object ${args.folder} not found`);
  const folder = await toArchiveObject(folderInfo.sord, map);
  if (folder.type === "document") {
    throw new Error(`${folder.path} is a document, not a folder. Use archive_details or archive_read_text.`);
  }
  const findInfo: FindInfo = {
    findChildren: { parentId: folder.id, endLevel: args.depth },
    findOptions: { sortOrder: sortOrderFor(args.sort, c) },
  };
  if (args.nameFilter && args.nameFilter.trim() !== "") findInfo.findByIndex = { name: nameFilterPattern(args.nameFilter) };
  const type = kindFilter(args.kind);
  if (type) findInfo.findByType = type;
  const page = await findPage(ctx.client, findInfo, listSordZ(c), { limit: args.limit, offset: args.offset });
  return {
    folder,
    depth: args.depth,
    sort: args.sort,
    kind: args.kind,
    ...(args.nameFilter ? { nameFilter: args.nameFilter } : {}),
    results: await toArchiveObjects(page.sords, map),
    ...pageInfo(page),
  };
}
