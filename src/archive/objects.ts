import type { IxClient } from "../ix/client.js";
import { requireConst, sordKind, type SordKind } from "../ix/constants.js";
import type { IxConstants, Sord, SordPaths } from "../ix/types.js";
import { log } from "../log.js";

/** Object identity as returned by every tool. */
export interface ArchiveObject {
  id: string;
  guid: string;
  name: string;
  type: SordKind;
  path: string;
  link: string;
  mask?: string;
  documentDate?: string;
  filedDate?: string;
  owner?: string;
  fileType?: string;
  match?: "exact" | "fuzzy";
}

/** ID of the repository root (documented in the IX guides: the root has ID 1). */
export const ROOT_ID = 1;

/** Path separator used in ELO path strings (pilcrow). */
const ELO_PATH_DELIM = "\u00b6";

/** Builds a link from LINK_TEMPLATE. Placeholders: {guid}, {id}. */
export function buildLink(template: string, guid: string, id: string): string {
  return template.replaceAll("{guid}", guid).replaceAll("{id}", id);
}

/**
 * Normalizes ELO date strings to ISO 8601 (local time, no zone, as delivered).
 * Accepts the compact ISO form (yyyyMMdd[HHmm[ss]]) and the dotted TStamp
 * form (yyyy.MM.dd.HH.mm.ss). Unknown formats are returned unchanged.
 */
export function normalizeEloDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (v === "") return undefined;
  const compact = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/.exec(v);
  const dotted = /^(\d{4})\.(\d{2})\.(\d{2})(?:[. ](\d{2})[.:](\d{2})(?:[.:](\d{2}))?)?$/.exec(v);
  const m = compact ?? dotted;
  if (!m) return v;
  const [, y, mo, d, h, mi, s] = m;
  const date = `${y}-${mo}-${d}`;
  if (h === undefined) return date;
  return `${date}T${h}:${mi}:${s ?? "00"}`;
}

/** Joins path segments as an absolute archive path with "/" separators. */
export function joinPath(segments: string[]): string {
  return `/${segments.filter((s) => s !== "").join("/")}`;
}

/**
 * Builds the archive path of a Sord from refPaths[0] (path of the original).
 * Returns null if the Sord carries no refPaths.
 */
export function pathFromRefPaths(sord: Sord): string | null {
  const ref = sord.refPaths?.[0];
  if (!ref) return null;
  let names: string[];
  if (ref.path && ref.path.length > 0) {
    names = ref.path
      .filter((p) => p.id !== ROOT_ID && (sord.id === undefined || p.id !== sord.id))
      .map((p) => p.name ?? "");
  } else if (ref.pathAsString) {
    const delim = ref.pathAsString.includes(ELO_PATH_DELIM) ? ELO_PATH_DELIM : "/";
    names = ref.pathAsString.split(delim).filter((s) => s !== "");
  } else {
    names = [];
  }
  return joinPath([...names, sord.name ?? ""]);
}

/**
 * Resolves archive paths. Uses refPaths when present, otherwise the parent
 * chain read with checkoutSordPath (cached per parent within one tool call).
 */
export class PathResolver {
  private readonly parentPaths = new Map<number, Promise<string | null>>();

  constructor(private readonly client: IxClient, private readonly constants: IxConstants) {}

  async resolve(sord: Sord): Promise<string> {
    if (sord.id === ROOT_ID) return "/";
    const fromRef = pathFromRefPaths(sord);
    if (fromRef !== null) return fromRef;
    const parentId = sord.parentId;
    if (parentId === undefined || parentId <= 0) return joinPath([sord.name ?? ""]);
    if (parentId === ROOT_ID) return joinPath([sord.name ?? ""]);
    let parentPath = this.parentPaths.get(parentId);
    if (!parentPath) {
      parentPath = this.readParentPath(parentId);
      this.parentPaths.set(parentId, parentPath);
    }
    const p = await parentPath;
    if (p === null) return joinPath([sord.name ?? ""]);
    return joinPath([...p.split("/"), sord.name ?? ""]);
  }

  private async readParentPath(parentId: number): Promise<string | null> {
    try {
      const sordZ = requireConst(this.constants.SORD?.mbMin, "SORD.mbMin");
      const res = await this.client.call<SordPaths>("checkoutSordPath", {
        objId: String(parentId),
        sordZ,
        csi: { inclRefPaths: false },
      });
      const chain = res?.sordPaths?.[0]?.sords ?? [];
      const names = chain.filter((s) => s.id !== ROOT_ID).map((s) => s.name ?? "");
      return joinPath(names);
    } catch (e) {
      log.warn(`cannot resolve path of parent ${parentId}`, e);
      return null;
    }
  }
}

export interface MapContext {
  constants: IxConstants;
  linkTemplate: string;
  paths: PathResolver;
}

export async function toArchiveObject(sord: Sord, ctx: MapContext): Promise<ArchiveObject> {
  const id = sord.id !== undefined ? String(sord.id) : "";
  const guid = sord.guid ?? "";
  const obj: ArchiveObject = {
    id,
    guid,
    name: sord.name ?? "",
    type: sordKind(sord.type, ctx.constants),
    path: await ctx.paths.resolve(sord),
    link: buildLink(ctx.linkTemplate, guid, id),
  };
  const mask = sord.maskName ?? sord.maskDisplayName;
  if (mask) obj.mask = mask;
  const xDate = normalizeEloDate(sord.XDateIso);
  if (xDate) obj.documentDate = xDate;
  const iDate = normalizeEloDate(sord.IDateIso);
  if (iDate) obj.filedDate = iDate;
  if (sord.ownerName) obj.owner = sord.ownerName;
  if (obj.type === "document" && sord.docVersion?.ext) obj.fileType = sord.docVersion.ext.toLowerCase();
  return obj;
}

export async function toArchiveObjects(sords: Sord[], ctx: MapContext): Promise<ArchiveObject[]> {
  return Promise.all(sords.map((s) => toArchiveObject(s, ctx)));
}
