import { toArchiveObject } from "../archive/objects.js";
import { noLock, requireConst } from "../ix/constants.js";
import type { EditInfo, UserInfo } from "../ix/types.js";
import { log } from "../log.js";
import { mapContext, type ToolContext } from "./common.js";

/** Link and path for an object. */
export async function link(ctx: ToolContext, args: { id: string }): Promise<Record<string, unknown>> {
  const map = await mapContext(ctx);
  const c = map.constants;
  const info = await ctx.client.call<EditInfo>("checkoutSord", {
    objId: args.id,
    editInfoZ: requireConst(c.EDIT_INFO?.mbSord, "EDIT_INFO.mbSord"),
    lockZ: noLock(c),
  });
  if (!info?.sord) throw new Error(`ELO object ${args.id} not found`);
  const o = await toArchiveObject(info.sord, map);
  return { id: o.id, guid: o.guid, name: o.name, type: o.type, path: o.path, link: o.link };
}

/**
 * The ELO account used by this server. The account and its groups are read
 * live from ELO on every call, so the answer also proves that the session
 * works (an expired session is renewed on the way).
 */
export async function whoami(ctx: ToolContext): Promise<Record<string, unknown>> {
  const c = await ctx.client.constants();
  const login = await ctx.client.loginResult();
  const ownId = login.user?.id;
  if (ownId === undefined) throw new Error("ELO login returned no user");
  const groupIds = (login.user?.groupList ?? []).filter((g) => g !== ownId);
  const infos = await ctx.client.call<UserInfo[]>("checkoutUsers", {
    ids: [ownId, ...groupIds].map(String),
    checkoutUsersZ: requireConst(c.CHECKOUT_USERS?.BY_IDS, "CHECKOUT_USERS.BY_IDS"),
    lockZ: noLock(c),
  });
  const byId = new Map((infos ?? []).map((u) => [String(u.id), u]));
  const live = byId.get(String(ownId));
  if (!live) log.warn(`ELO returned no user record for id ${ownId}; using the login result`);
  const user = { ...login.user, ...live };
  const groups = groupIds.map((g) => {
    const name = byId.get(String(g))?.name;
    return name ? { id: String(g), name } : { id: String(g) };
  });
  return {
    user: {
      id: String(ownId),
      name: user.name,
      ...(user.displayName ? { displayName: user.displayName } : {}),
      ...(user.guid ? { guid: user.guid } : {}),
    },
    groups,
    indexserver: ctx.client.restUrl,
    note: "All results reflect the read permissions of this ELO account.",
  };
}
