import { normalizeEloDate, toArchiveObject } from "../archive/objects.js";
import { noLock, requireConst } from "../ix/constants.js";
import type { DocMask, EditInfo } from "../ix/types.js";
import { log } from "../log.js";
import { mapContext, type ToolContext } from "./common.js";
import { versionInfo, type VersionInfo } from "./read-text.js";

export interface IndexField {
  key: string;
  label: string;
  values: string[];
}

function byNewest(a: VersionInfo, b: VersionInfo): number {
  const da = a.createdAt ?? "";
  const db = b.createdAt ?? "";
  if (da !== db) return da < db ? 1 : -1;
  return Number(b.versionId) - Number(a.versionId);
}

/** Index fields, mask, owner, dates and the complete version history of an object. */
export async function details(ctx: ToolContext, args: { id: string }): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const c = map.constants;
  const lockZ = noLock(c);
  const info = await ctx.client.call<EditInfo>("checkoutSord", {
    objId: args.id,
    editInfoZ: requireConst(c.EDIT_INFO?.mbSord, "EDIT_INFO.mbSord"),
    lockZ,
  });
  const sord = info?.sord;
  if (!sord) throw new Error(`ELO object ${args.id} not found`);
  const object = await toArchiveObject(sord, map);

  let mask: DocMask | undefined = info.mask;
  if (!mask?.lines && sord.mask !== undefined) {
    try {
      mask = await ctx.client.call<DocMask>("checkoutDocMask", {
        maskId: String(sord.mask),
        docMaskZ: requireConst(c.DOC_MASK?.mbAll, "DOC_MASK.mbAll"),
        lockZ,
      });
    } catch (e) {
      log.warn(`cannot read mask ${sord.mask}`, e);
    }
  }
  const labels = new Map<string, string>();
  const hidden = new Set<string>();
  for (const line of mask?.lines ?? []) {
    if (line.key) {
      labels.set(line.key, line.name ?? line.key);
      if (line.hidden) hidden.add(line.key);
    }
  }
  const indexFields: IndexField[] = (sord.objKeys ?? [])
    .filter((k) => k.name && !hidden.has(k.name))
    .map((k) => ({
      key: k.name ?? "",
      label: labels.get(k.name ?? "") ?? k.name ?? "",
      values: (k.displayData && k.displayData.length > 0 ? k.displayData : (k.data ?? [])).filter((v) => v !== ""),
    }))
    .filter((f) => f.values.length > 0);

  const result: Record<string, unknown> = {
    object,
    mask: { id: sord.mask !== undefined ? String(sord.mask) : undefined, name: sord.maskName ?? mask?.name },
    owner: sord.ownerName,
    dates: {
      documentDate: normalizeEloDate(sord.XDateIso),
      filedDate: normalizeEloDate(sord.IDateIso),
      lastModified: normalizeEloDate(sord.TStamp),
    },
    ...(sord.desc ? { description: sord.desc } : {}),
    indexFields,
  };

  if (object.type === "document") {
    const docInfo = await ctx.client.call<EditInfo>("checkoutDoc", {
      objId: object.id,
      docId: "-1",
      editInfoZ: requireConst(c.EDIT_INFO?.mbDocument, "EDIT_INFO.mbDocument"),
      lockZ,
    });
    const versions = (docInfo?.document?.docs ?? []).map(versionInfo).sort(byNewest);
    const attachments = (docInfo?.document?.atts ?? []).map(versionInfo).sort(byNewest);
    result.versions = versions;
    result.versionCount = versions.length;
    if (attachments.length > 0) result.attachments = attachments;
  } else if (sord.childCount !== undefined) {
    result.childCount = sord.childCount;
  }
  return result;
}
