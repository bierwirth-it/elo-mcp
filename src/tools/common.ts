import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PathResolver, type MapContext } from "../archive/objects.js";
import type { Config } from "../config.js";
import type { IxClient } from "../ix/client.js";
import { IxError } from "../ix/errors.js";
import { log } from "../log.js";

export interface ToolContext {
  client: IxClient;
  config: Config;
}

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const objectIdSchema = z
  .string()
  .trim()
  .min(1)
  .describe(
    'ELO object: numeric ID (e.g. "4711"), GUID (e.g. "(E10E1000-E100-E100-E100-E10E10E10E30)") or archive path ("ARCPATH:/Folder/Subfolder"). Use the id or guid from a previous tool result.',
  );

export const limitSchema = (max: number, def: number) =>
  z.number().int().min(1).max(max).default(def).describe(`Maximum number of results to return (1-${max}, default ${def}).`);

export const offsetSchema = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Number of results to skip. To get the next page pass nextOffset from the previous result.");

export async function mapContext(ctx: ToolContext): Promise<MapContext> {
  const constants = await ctx.client.constants();
  return { constants, linkTemplate: ctx.config.linkTemplate, paths: new PathResolver(ctx.client, constants) };
}

export function jsonResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export function errorResult(e: unknown): CallToolResult {
  const message = e instanceof Error ? e.message : String(e);
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Wraps a tool implementation: JSON result on success, readable error on failure. */
export function handler<A>(name: string, fn: (args: A) => Promise<Record<string, unknown>>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return jsonResult(await fn(args));
    } catch (e) {
      if (e instanceof IxError) log.warn(`${name}: ${e.message}`);
      else log.error(`${name} failed`, e);
      return errorResult(e);
    }
  };
}
