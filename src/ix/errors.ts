import { maskSecrets } from "../log.js";

/** Error raised for Indexserver exceptions and transport problems. */
export class IxError extends Error {
  constructor(
    message: string,
    /** Numeric ELOIX code, if the server returned one. */
    public readonly code: number | null,
    /** Symbolic name from CONST.IXEXCEPTION, if known. */
    public readonly codeName: string | null,
    /** The IX operation that failed. */
    public readonly operation: string,
    /** HTTP status, if the request failed on HTTP level. */
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "IxError";
  }
}

const ELOIX_CODE = /\[ELOIX:(\d+)\]/;

export function parseIxCode(exception: string): number | null {
  const m = ELOIX_CODE.exec(exception);
  return m ? Number(m[1]) : null;
}

/** Extracts the human readable part of an IX exception text. */
export function cleanExceptionText(exception: string): string {
  return maskSecrets(exception)
    .replace(/\[TICKET:[^\]]*\]/g, "")
    .replace(/\[ELOIX:\d+\]/g, "")
    .replace(/\[NO-DETAILS\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const HINTS: Record<string, string> = {
  INVALID_SESSION: "The ELO session is invalid or expired.",
  INVALID_PARAM: "The Indexserver rejected a parameter.",
  NOT_FOUND: "The requested ELO object, mask or field was not found or is not visible for the configured user.",
  ACCESS_DENIED: "The configured ELO user has no permission for this object.",
  SYNTAX_ERROR: "The search query has a syntax error.",
  TEMP_PROBLEM: "Temporary Indexserver problem; try again later.",
  INVALID_LICENSE: "The Indexserver reports a license problem.",
  AUTHENTICATION_FAILED: "ELO login failed; check IX_USER and IX_PASSWORD.",
  PASSWORD_DENIED: "ELO login failed; check IX_USER and IX_PASSWORD.",
  TIMEOUT: "The Indexserver request timed out.",
};

/**
 * Builds an IxError from an exception text. The symbolic name is resolved via
 * CONST.IXEXCEPTION (never via hard-coded numbers).
 */
export function ixErrorFromException(
  operation: string,
  exception: string,
  ixException: Record<string, number> | undefined,
): IxError {
  const code = parseIxCode(exception);
  let codeName: string | null = null;
  if (code !== null && ixException) {
    codeName = Object.entries(ixException).find(([, v]) => v === code)?.[0] ?? null;
  }
  const detail = cleanExceptionText(exception);
  const hint = codeName ? HINTS[codeName] : undefined;
  const codeText = code !== null ? ` [ELOIX:${code}${codeName ? ` ${codeName}` : ""}]` : "";
  const message = `ELO ${operation} failed${codeText}: ${hint ? `${hint} ` : ""}${detail}`.trim();
  return new IxError(message, code, codeName, operation);
}
