import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { IxClient } from "./ix/client.js";
import { browse, SORTS } from "./tools/browse.js";
import { handler, limitSchema, objectIdSchema, offsetSchema, READ_ONLY_ANNOTATIONS, type ToolContext } from "./tools/common.js";
import { details } from "./tools/details.js";
import { findProject } from "./tools/find-project.js";
import { link, whoami } from "./tools/link-whoami.js";
import { readText } from "./tools/read-text.js";
import { search } from "./tools/search.js";
import { SERVER_NAME, VERSION } from "./version.js";

export const TOOL_NAMES = [
  "archive_find_project",
  "archive_search",
  "archive_browse",
  "archive_read_text",
  "archive_details",
  "archive_link",
  "archive_whoami",
] as const;

export const INSTRUCTIONS = `Read-only access to the ELO document management archive.

Rules:
- Copy links ("link") and archive paths ("path") verbatim from tool results. Never build, guess, shorten or modify links or paths yourself.
- Every object carries id, guid, name, path and link. Use id or guid to address objects in follow-up calls.
- Results reflect the permissions of the ELO account shown by archive_whoami; missing objects may be invisible, not absent.
- Matches marked match:"fuzzy" are candidates only; say so when you present them.
- When a result says moreResults or truncated, more data exists; continue with nextOffset if needed and tell the user when results are incomplete (incomplete:true).
- This server cannot change, move, lock or delete anything in ELO.

Typical flow: archive_find_project (project number or name) -> archive_browse (folder content) -> archive_read_text / archive_details (document) -> archive_link (link for the answer).`;

const kindSchema = z
  .enum(["documents", "folders", "all"])
  .default("all")
  .describe('Restrict results to "documents", "folders" or "all" (default).');

/** Creates an MCP server instance with all tools registered. */
export function createMcpServer(client: IxClient, config: Config): McpServer {
  const ctx: ToolContext = { client, config };
  const server = new McpServer({ name: SERVER_NAME, version: VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "archive_find_project",
    {
      title: "Find project folder",
      description:
        "Find the ELO project folder for a project number or project name. First an exact match on the configured project index field, " +
        'otherwise a fuzzy name search; fuzzy hits are flagged with match:"fuzzy".',
      inputSchema: {
        query: z.string().trim().min(1).describe('Project number (e.g. "P-2024-017") or part of the project name.'),
        limit: limitSchema(50, 10),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_find_project", (a) => findProject(ctx, a)),
  );

  server.registerTool(
    "archive_search",
    {
      title: "Search the archive",
      description:
        "Search ELO by title, full text and index fields (ELO ESearch), across the whole archive or below a folder. " +
        "Supports a documents/folders filter and paging via offset/nextOffset.",
      inputSchema: {
        query: z.string().trim().min(1).describe("Search terms. ELO search syntax is passed through unchanged."),
        in: z
          .array(z.enum(["title", "fulltext", "index"]))
          .default(["title", "fulltext", "index"])
          .describe('Where to search: "title", "fulltext", "index" (index fields). Default: all three.'),
        scope: objectIdSchema.optional().describe("Optional folder (id, guid or ARCPATH:) to restrict the search to its subtree."),
        kind: kindSchema,
        limit: limitSchema(100, 20),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_search", (a) => search(ctx, a)),
  );

  server.registerTool(
    "archive_browse",
    {
      title: "Browse a folder",
      description:
        "List the content of an ELO folder with depth, name filter, sorting and paging. Without folder the archive root is listed.",
      inputSchema: {
        folder: objectIdSchema.default("1").describe('Folder id, guid or ARCPATH:. Default "1" (archive root).'),
        depth: z
          .number()
          .int()
          .min(-1)
          .max(20)
          .refine((d) => d !== 0, "depth must be -1 or between 1 and 20")
          .default(1)
          .describe("1 = direct children (default), n = n levels, -1 = all descendants."),
        nameFilter: z
          .string()
          .optional()
          .describe('Only entries whose name matches. Without wildcards it matches anywhere in the name; "*" is a wildcard.'),
        sort: z.enum(SORTS).default("name_asc").describe("Sort by name, document date (date) or filing date (filed), ascending or descending."),
        kind: kindSchema,
        limit: limitSchema(100, 50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_browse", (a) => browse(ctx, a)),
  );

  server.registerTool(
    "archive_read_text",
    {
      title: "Read document text",
      description:
        "Extract the text of an ELO document: PDF, Word (docx), Excel (xlsx), e-mail (eml, msg), plain text and HTML. " +
        "Optionally a specific version (versionId from archive_details). Long texts are truncated; continue with nextOffset.",
      inputSchema: {
        id: objectIdSchema,
        versionId: z.coerce
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional document version (versionId from archive_details). Default: current version."),
        offset: z.number().int().min(0).default(0).describe("Character offset to start from (use nextOffset to continue)."),
        maxChars: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Maximum characters to return (capped by the server limit MAX_TEXT_CHARS)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_read_text", (a) => readText(ctx, a)),
  );

  server.registerTool(
    "archive_details",
    {
      title: "Object details",
      description:
        "Index fields (with labels), mask, owner, dates and the full version history (comment, timestamp, size, versionId) of an ELO object.",
      inputSchema: { id: objectIdSchema },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_details", (a) => details(ctx, a)),
  );

  server.registerTool(
    "archive_link",
    {
      title: "Link to an object",
      description: "The authoritative link and archive path of an ELO object. Copy the link verbatim into answers.",
      inputSchema: { id: objectIdSchema },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_link", (a) => link(ctx, a)),
  );

  server.registerTool(
    "archive_whoami",
    {
      title: "Current ELO account",
      description: "Which ELO account this connection uses, and therefore whose permissions apply to all results.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler("archive_whoami", () => whoami(ctx)),
  );

  return server;
}
