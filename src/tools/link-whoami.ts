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

/** The ELO account used by this server, taken from the login result. */
export async function whoami(ctx: ToolContext): Promise<Record<string, unknown>> {
  const login = await ctx.client.loginResult();
  const c = await ctx.client.constants();
  const user = login.user ?? {};
  const groupIds = (user.groupList ?? []).filter((g) => g !== user.id);
  let groups: { id: string; name?: string }[] = groupIds.map((g) => ({ id: String(g) }));
  if (groupIds.length > 0) {
    try {
      const infos = await ctx.client.call<UserInfo[]>("checkoutUsers", {
        ids: groupIds.map(String),
        checkoutUsersZ: requireConst(c.CHECKOUT_USERS?.BY_IDS, "CHECKOUT_USERS.BY_IDS"),
        lockZ: noLock(c),
      });
      const names = new Map((infos ?? []).map((u) => [u.id, u.name]));
      groups = groupIds.map((g) => {
        const name = names.get(g);
        return name ? { id: String(g), name } : { id: String(g) };
      });
    } catch (e) {
      log.warn("cannot read group names", e);
    }
  }
  return {
    user: {
      id: user.id !== undefined ? String(user.id) : undefined,
      name: user.name,
      ...(user.displayName ? { displayName: user.displayName } : {}),
      ...(user.guid ? { guid: user.guid } : {}),
    },
    groups,
    indexserver: ctx.client.restUrl,
    note: "All results reflect the read permissions of this ELO account.",
  };
}
