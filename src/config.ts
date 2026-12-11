import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type Transport = "stdio" | "http";

export interface Config {
  ixUrl: string;
  ixUser: string;
  ixPassword: string;
  ixLanguage: string;
  ixCountry: string;
  ixTimeZone: string;
  ixCaFile?: string;
  ixCa?: string;
  /** Trust store mounted from the host (e.g. /etc/ssl/certs/ca-certificates.crt), added to Node's bundled CAs. */
  systemCaFile?: string;
  systemCa?: string;
  linkTemplate: string;
  projectField?: string;
  projectMask?: string;
  transport: Transport;
  port: number;
  accessTokens: string[];
  maxTextChars: number;
  /** Minutes without IX traffic after which the client logs in again before the next call. */
  ixSessionIdleMinutes: number;
  recordDir?: string;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

export const DEFAULT_LINK_TEMPLATE = "elodms://{guid}";
/** Shortcuts for LINK_TEMPLATE. {ixBase} is IX_URL without the trailing /rest (same host as the REST API). */
export const LINK_PRESETS: Record<string, string> = {
  elodms: DEFAULT_LINK_TEMPLATE,
  webclient: "{ixBase}/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}",
};

/** Accepts URL-encoded placeholders (%7Bguid%7D) as copied from a browser address bar. */
export function decodePlaceholders(template: string): string {
  return template.replace(/%7B(guid|id|ixBase)%7D/gi, (_m, name: string) => {
    const canonical = ["guid", "id", "ixBase"].find((p) => p.toLowerCase() === name.toLowerCase()) ?? name;
    return `{${canonical}}`;
  });
}

/**
 * LINK_HOST replaces scheme, host and port of an absolute http(s) link template:
 * "ix" takes them from IX_URL (SSH tunnel, access by IP), an origin like http://10.0.0.5:9090 sets them.
 * Path, query and fragment of the template stay unchanged.
 */
export function applyLinkHost(template: string, linkHost: string, ixUrl: string): string {
  if (!/^https?:\/\//i.test(template)) return template;
  const origin = new URL(linkHost.toLowerCase() === "ix" ? ixUrl : linkHost).origin;
  return template.replace(/^https?:\/\/[^/?#]+/i, origin);
}

/** IX_URL without trailing slashes and without the /rest suffix, e.g. http://host:9090/ix-Archiv. */
export function ixBaseOf(ixUrl: string): string {
  return ixUrl.replace(/\/+$/, "").replace(/\/rest$/i, "");
}
export const DEFAULT_SYSTEM_CA_FILE = "/etc/ssl/certs/ca-certificates.crt";
/** Mount point for the host's certificate directory (docker-compose.yml: /etc/ssl/certs:/etc/ssl/host-certs:ro). */
export const HOST_CA_DIR = "/etc/ssl/host-certs";
const PEM_MARKER = "-----BEGIN CERTIFICATE-----";

/** Number of PEM certificates in a bundle. */
export function countCertificates(pem: string): number {
  return pem.split(PEM_MARKER).length - 1;
}

/**
 * Reads a CA bundle from a file or a directory. For a directory, ca-certificates.crt is used when
 * present, otherwise all *.crt and *.pem files are concatenated.
 */
function readCaBundle(path: string): string {
  if (!statSync(path).isDirectory()) return readFileSync(path, "utf8");
  const bundle = join(path, "ca-certificates.crt");
  if (existsSync(bundle)) return readFileSync(bundle, "utf8");
  // Skip entries that cannot be read, e.g. symlinks that point outside the mounted directory.
  return readdirSync(path)
    .filter((f) => /\.(crt|pem)$/i.test(f))
    .sort()
    .map((f) => {
      try {
        return readFileSync(join(path, f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");
}

/** Reads a bundle and returns it only if it contains at least one PEM certificate. */
function tryCaBundle(path: string): string | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const pem = readCaBundle(path);
    return pem.includes(PEM_MARKER) ? pem : undefined;
  } catch {
    return undefined;
  }
}

/**
 * System trust store: SSL_CERT_FILE if set (must exist and contain certificates). Otherwise the first
 * usable of the mounted host directory (HOST_CA_DIR) and the image's own bundle. Disabled with
 * IX_SYSTEM_CA=false.
 */
function loadSystemCa(env: NodeJS.ProcessEnv, problems: string[]): { file?: string; pem?: string } {
  const flag = trimmed(env, "IX_SYSTEM_CA")?.toLowerCase();
  if (flag !== undefined && !["true", "false"].includes(flag)) {
    problems.push(`IX_SYSTEM_CA must be true or false (got "${flag}")`);
  }
  if (flag === "false") return {};
  const explicit = trimmed(env, "SSL_CERT_FILE");
  if (explicit) {
    if (!existsSync(explicit)) {
      problems.push(`SSL_CERT_FILE does not exist: ${explicit}`);
      return {};
    }
    const pem = tryCaBundle(explicit);
    if (!pem) {
      problems.push(`SSL_CERT_FILE does not contain a readable PEM certificate: ${explicit}`);
      return {};
    }
    return { file: explicit, pem };
  }
  for (const candidate of [HOST_CA_DIR, DEFAULT_SYSTEM_CA_FILE]) {
    const pem = tryCaBundle(candidate);
    if (pem) return { file: candidate, pem };
  }
  return {};
}

function trimmed(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) return undefined;
  const t = value.trim();
  return t === "" ? undefined : t;
}

function parsePositiveInt(raw: string | undefined, key: string, fallback: number, problems: string[], max?: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    problems.push(`${key} must be a positive integer (got "${raw}")`);
    return fallback;
  }
  const n = Number(raw);
  if (n <= 0 || (max !== undefined && n > max)) {
    problems.push(`${key} must be between 1 and ${max ?? Number.MAX_SAFE_INTEGER} (got ${n})`);
    return fallback;
  }
  return n;
}

/**
 * Reads and validates the configuration from environment variables.
 * All problems are collected and reported together.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];

  const ixUrlRaw = trimmed(env, "IX_URL");
  let ixUrl = "";
  if (!ixUrlRaw) {
    problems.push("IX_URL is required (base URL of the Indexserver REST API, e.g. https://elo.example.local/ix-Archive/rest)");
  } else {
    try {
      const u = new URL(ixUrlRaw);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        problems.push(`IX_URL must use http or https (got "${u.protocol}")`);
      }
      ixUrl = ixUrlRaw.replace(/\/+$/, "");
    } catch {
      problems.push(`IX_URL is not a valid URL: "${ixUrlRaw}"`);
    }
  }

  const ixUser = trimmed(env, "IX_USER") ?? "";
  if (!ixUser) problems.push("IX_USER is required (technical read-only ELO user)");
  // Passwords are not trimmed: leading/trailing spaces may be intentional.
  const ixPassword = env.IX_PASSWORD ?? "";
  if (ixPassword === "") problems.push("IX_PASSWORD is required");

  const ixCaFile = trimmed(env, "IX_CA_FILE");
  let ixCa: string | undefined;
  if (ixCaFile) {
    if (!existsSync(ixCaFile)) {
      problems.push(`IX_CA_FILE does not exist: ${ixCaFile}`);
    } else {
      try {
        ixCa = readCaBundle(ixCaFile);
        if (!ixCa.includes(PEM_MARKER)) {
          problems.push(`IX_CA_FILE does not contain a PEM certificate: ${ixCaFile}`);
        }
      } catch (e) {
        problems.push(`IX_CA_FILE cannot be read: ${(e as Error).message}`);
      }
    }
  }

  const systemCa = loadSystemCa(env, problems);

  const linkRaw = trimmed(env, "LINK_TEMPLATE") ?? DEFAULT_LINK_TEMPLATE;
  let linkTemplate = decodePlaceholders(LINK_PRESETS[linkRaw.toLowerCase()] ?? linkRaw).replaceAll("{ixBase}", ixBaseOf(ixUrl));
  if (!linkTemplate.includes("{guid}") && !linkTemplate.includes("{id}")) {
    problems.push(`LINK_TEMPLATE must contain {guid} or {id} (got "${linkRaw}")`);
  }
  const linkHost = trimmed(env, "LINK_HOST");
  if (linkHost) {
    if (linkHost.toLowerCase() !== "ix" && !/^https?:\/\/[^/]+\/?$/i.test(linkHost)) {
      problems.push(`LINK_HOST must be "ix" or an origin like http://10.0.0.5:9090 (got "${linkHost}")`);
    } else if (ixUrl || linkHost.toLowerCase() !== "ix") {
      linkTemplate = applyLinkHost(linkTemplate, linkHost, ixUrl);
    }
  }

  const transportRaw = (trimmed(env, "TRANSPORT") ?? "stdio").toLowerCase();
  let transport: Transport = "stdio";
  if (transportRaw === "stdio" || transportRaw === "http") {
    transport = transportRaw;
  } else {
    problems.push(`TRANSPORT must be "stdio" or "http" (got "${transportRaw}")`);
  }

  const port = parsePositiveInt(trimmed(env, "PORT"), "PORT", 8080, problems, 65535);

  const accessTokens = (env.ACCESS_TOKENS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
  if (transport === "http" && accessTokens.length === 0) {
    problems.push("ACCESS_TOKENS is required for TRANSPORT=http (comma-separated list of bearer tokens)");
  }

  const maxTextChars = parsePositiveInt(trimmed(env, "MAX_TEXT_CHARS"), "MAX_TEXT_CHARS", 100000, problems);
  const ixSessionIdleMinutes = parsePositiveInt(trimmed(env, "IX_SESSION_IDLE_MIN"), "IX_SESSION_IDLE_MIN", 8, problems, 1440);

  if (problems.length > 0) throw new ConfigError(problems);

  const config: Config = {
    ixUrl,
    ixUser,
    ixPassword,
    ixLanguage: trimmed(env, "IX_LANGUAGE") ?? "de",
    ixCountry: trimmed(env, "IX_COUNTRY") ?? "DE",
    ixTimeZone: trimmed(env, "IX_TIMEZONE") ?? "Europe/Berlin",
    linkTemplate,
    transport,
    port,
    accessTokens,
    maxTextChars,
    ixSessionIdleMinutes,
  };
  if (ixCaFile) config.ixCaFile = ixCaFile;
  if (ixCa) config.ixCa = ixCa;
  if (systemCa.file && systemCa.pem) {
    config.systemCaFile = systemCa.file;
    config.systemCa = systemCa.pem;
  }
  const projectField = trimmed(env, "PROJECT_FIELD");
  if (projectField) config.projectField = projectField;
  const projectMask = trimmed(env, "PROJECT_MASK");
  if (projectMask) config.projectMask = projectMask;
  const recordDir = trimmed(env, "IX_RECORD_DIR");
  if (recordDir) config.recordDir = recordDir;
  return config;
}
