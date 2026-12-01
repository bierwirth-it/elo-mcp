import { normalizeEloDate, toArchiveObject } from "../archive/objects.js";
import { noLock, requireConst } from "../ix/constants.js";
import type { DocVersion, EditInfo } from "../ix/types.js";
import { detectFormat, extractText, sliceText } from "../text/extract.js";
import { mapContext, type ToolContext } from "./common.js";

export interface ReadTextArgs {
  id: string;
  versionId?: string | undefined;
  offset: number;
  maxChars?: number | undefined;
}

export interface VersionInfo {
  versionId: string;
  version?: string;
  comment?: string;
  createdAt?: string;
  updatedAt?: string;
  size?: number;
  contentType?: string;
  fileType?: string;
  owner?: string;
  current: boolean;
  milestone?: boolean;
  deleted?: boolean;
}

export function versionInfo(v: DocVersion): VersionInfo {
  const info: VersionInfo = { versionId: v.id !== undefined ? String(v.id) : "", current: Boolean(v.workVersion) };
  if (v.version) info.version = v.version;
  if (v.comment) info.comment = v.comment;
  const created = normalizeEloDate(v.createDateIso);
  if (created) info.createdAt = created;
  const updated = normalizeEloDate(v.updateDateIso);
  if (updated) info.updatedAt = updated;
  if (v.size !== undefined && v.size !== "" && !Number.isNaN(Number(v.size))) info.size = Number(v.size);
  if (v.contentType) info.contentType = v.contentType;
  if (v.ext) info.fileType = v.ext.toLowerCase();
  if (v.ownerName) info.owner = v.ownerName;
  if (v.milestone) info.milestone = true;
  if (v.deleted) info.deleted = true;
  return info;
}

/** Downloads a document version and returns its text, capped by MAX_TEXT_CHARS. */
export async function readText(ctx: ToolContext, args: ReadTextArgs): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const c = map.constants;
  const body: Record<string, unknown> = {
    objId: args.id,
    editInfoZ: requireConst(c.EDIT_INFO?.mbSordDoc, "EDIT_INFO.mbSordDoc"),
    lockZ: noLock(c),
  };
  if (args.versionId) body.docId = args.versionId;
  const editInfo = await ctx.client.call<EditInfo>("checkoutDoc", body);
  const sord = editInfo?.sord;
  if (!sord) throw new Error(`ELO object ${args.id} not found`);
  const object = await toArchiveObject(sord, map);
  if (object.type !== "document") {
    throw new Error(`${object.path} is a folder, not a document. Use archive_browse to list its content.`);
  }
  const docs = editInfo.document?.docs ?? [];
  const version = args.versionId
    ? docs.find((d) => String(d.id) === args.versionId)
    : (docs.find((d) => d.workVersion) ?? docs[0] ?? sord.docVersion);
  if (!version) {
    throw new Error(args.versionId ? `Version ${args.versionId} of ${object.path} not found` : `${object.path} has no document file`);
  }
  if (!version.url) throw new Error(`The Indexserver returned no download URL for ${object.path}`);

  const format = detectFormat(version.ext, version.contentType);
  const file = await ctx.client.download(version.url);
  const text = await extractText(file.bytes, format);
  const limit = Math.min(args.maxChars ?? ctx.config.maxTextChars, ctx.config.maxTextChars);
  const slice = sliceText(text, args.offset, limit);
  return {
    object,
    version: versionInfo(version),
    format,
    ...slice,
    ...(slice.truncated ? { note: `Text truncated after ${limit} characters; call again with offset ${slice.nextOffset} for more.` } : {}),
  };
}
