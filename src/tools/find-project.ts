import { toArchiveObjects, type ArchiveObject } from "../archive/objects.js";
import { findPage, pageInfo } from "../archive/search.js";
import { listSordZ, requireConst, searchInNames, sordKind } from "../ix/constants.js";
import type { FindInfo } from "../ix/types.js";
import { mapContext, type ToolContext } from "./common.js";

export interface FindProjectArgs {
  query: string;
  limit: number;
}

/**
 * Finds project folders: exact match on the PROJECT_FIELD index value first,
 * then a fuzzy name search (wildcards), then an ESearch over titles.
 */
export async function findProject(ctx: ToolContext, args: FindProjectArgs): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const c = map.constants;
  const sordZ = listSordZ(c);
  const query = args.query.trim();
  const { projectField, projectMask } = ctx.config;
  const maskFilter = projectMask ? { maskId: projectMask } : {};
  const foldersOnly = { typeStructures: true };
  const page = { limit: args.limit, offset: 0 };
  const notes: string[] = [];

  if (projectField) {
    const exactInfo: FindInfo = {
      findByIndex: { ...maskFilter, objKeys: [{ name: projectField, data: [query] }] },
      findByType: foldersOnly,
    };
    const exact = await findPage(ctx.client, exactInfo, sordZ, page);
    if (exact.sords.length > 0) {
      const results = (await toArchiveObjects(exact.sords, map)).map((o): ArchiveObject => ({ ...o, match: "exact" }));
      return {
        query,
        projectField,
        match: "exact",
        results,
        ...pageInfo(exact),
      };
    }
    notes.push(`No folder has ${projectField} = "${query}"; showing fuzzy name matches.`);
  } else {
    notes.push("PROJECT_FIELD is not configured; only a fuzzy name search was performed.");
  }

  const nameInfo: FindInfo = {
    findByIndex: { ...maskFilter, name: `*${query}*` },
    findByType: foldersOnly,
  };
  let fuzzy = await findPage(ctx.client, nameInfo, sordZ, page);
  if (fuzzy.sords.length === 0) {
    const title = searchInNames(["TITLE"], c);
    const esInfo: FindInfo = {
      findByESearch: { searchParams: { query, searchIn: title }, searchOptions: {} },
      findByType: foldersOnly,
      ...(projectMask ? { findByIndex: maskFilter } : {}),
    };
    // ESearch ignores findByType (ELO 23): keep only folders on the client.
    fuzzy = await findPage(ctx.client, esInfo, sordZ, page, (s) => sordKind(s.type, c) === "folder");
  }
  const results = (await toArchiveObjects(fuzzy.sords, map)).map((o): ArchiveObject => ({ ...o, match: "fuzzy" }));
  if (results.length === 0) notes.push("No matching project folder found.");
  else notes.push("Fuzzy matches are candidates only; confirm with the user before relying on them.");
  return {
    query,
    ...(projectField ? { projectField } : {}),
    match: results.length > 0 ? "fuzzy" : "none",
    results,
    ...pageInfo(fuzzy),
    notes,
  };
}
