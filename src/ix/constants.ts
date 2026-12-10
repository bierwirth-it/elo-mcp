import type { Bset, IxConstants } from "./types.js";

/** Throws a readable error if a required constant is missing in getConstants. */
export function requireConst<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null) {
    throw new Error(`The Indexserver constants do not contain ${name}; this server needs IX REST v25 or compatible.`);
  }
  return value;
}

/**
 * Combines selector bitsets. Numeric bitsets (the normal case) are OR-ed as
 * BigInt; otherwise the documented comma-separated member list form is used.
 */
export function unionBsets(...parts: (string | undefined)[]): string {
  const values = parts.filter((p): p is string => typeof p === "string" && p !== "");
  if (values.length === 0) return "";
  if (values.every((v) => /^\d+$/.test(v))) {
    return values.reduce((acc, v) => acc | BigInt(v), 0n).toString();
  }
  return [...new Set(values.flatMap((v) => v.split(",").map((s) => s.trim())))].filter(Boolean).join(",");
}

/**
 * Builds ESearchParams.searchIn from the names of CONST.E_SEARCH_PARAMS members, joined by commas
 * (e.g. "TITLE,FULLTEXT"). The Indexserver (verified against ELO 23) rejects the numeric flag values
 * with HTTP 400, so the names are sent. Every name must exist in the server's constants.
 */
export function searchInNames(names: string[], c: IxConstants): string {
  const known = (c.E_SEARCH_PARAMS ?? {}) as Record<string, unknown>;
  for (const name of names) requireConst(known[name], `E_SEARCH_PARAMS.${name}`);
  return [...new Set(names)].join(",");
}

/** SordZ for list results: lean members plus reference paths for path building. */
export function listSordZ(c: IxConstants): Bset {
  const lean = requireConst(c.SORD?.mbLean?.bset, "SORD.mbLean");
  const refPaths = requireConst(c.SORD?.mbRefPaths, "SORD.mbRefPaths");
  return { bset: unionBsets(lean, refPaths) };
}

export function noLock(c: IxConstants): Bset {
  return requireConst(c.LOCK?.NO, "LOCK.NO");
}

export type SordKind = "folder" | "document" | "archive";

export function sordKind(type: number | undefined, c: IxConstants): SordKind {
  const docMin = requireConst(c.SORD?.LBT_DOCUMENT, "SORD.LBT_DOCUMENT");
  const docMax = c.SORD?.LBT_DOCUMENT_MAX ?? Number.MAX_SAFE_INTEGER;
  if (type !== undefined && c.SORD?.LBT_ARCHIVE !== undefined && type === c.SORD.LBT_ARCHIVE) return "archive";
  if (type !== undefined && type >= docMin && type <= docMax) return "document";
  return "folder";
}
