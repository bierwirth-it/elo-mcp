import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import { simpleParser, type AddressObject } from "mailparser";
import mammoth from "mammoth";
import { extractText as extractPdfText } from "unpdf";

const require = createRequire(import.meta.url);

export type TextFormat = "pdf" | "docx" | "xlsx" | "eml" | "msg" | "text" | "html";

export class UnsupportedFormatError extends Error {
  constructor(what: string) {
    super(
      `Text extraction is not supported for ${what}. Supported: PDF, Word (docx), Excel (xlsx), e-mail (eml, msg), ` +
        `plain text (txt, csv, md, json, xml, log) and HTML.`,
    );
    this.name = "UnsupportedFormatError";
  }
}

const EXT_FORMATS: Record<string, TextFormat> = {
  pdf: "pdf",
  docx: "docx",
  docm: "docx",
  xlsx: "xlsx",
  xlsm: "xlsx",
  eml: "eml",
  msg: "msg",
  txt: "text",
  text: "text",
  csv: "text",
  tsv: "text",
  md: "text",
  markdown: "text",
  json: "text",
  xml: "text",
  log: "text",
  ini: "text",
  yaml: "text",
  yml: "text",
  html: "html",
  htm: "html",
};

const CONTENT_TYPE_FORMATS: Record<string, TextFormat> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "message/rfc822": "eml",
  "application/vnd.ms-outlook": "msg",
  "text/html": "html",
  "application/xhtml+xml": "html",
  "application/json": "text",
  "application/xml": "text",
  "text/xml": "text",
  "text/csv": "text",
};

/** Determines the format from file extension, then content type. */
export function detectFormat(ext: string | undefined, contentType: string | undefined | null): TextFormat {
  const e = (ext ?? "").toLowerCase().replace(/^\./, "");
  if (e && EXT_FORMATS[e]) return EXT_FORMATS[e];
  const ct = (contentType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  if (ct && CONTENT_TYPE_FORMATS[ct]) return CONTENT_TYPE_FORMATS[ct];
  if (ct.startsWith("text/")) return "text";
  throw new UnsupportedFormatError(e ? `files of type .${e}` : ct ? `content type ${ct}` : "files without type information");
}

/** Decodes text bytes, honouring UTF-8 and UTF-16 byte order marks. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // Fall back to Windows-1252 if the bytes are clearly not UTF-8.
  if (utf8.includes("\ufffd")) {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", euro: "€" };

/** Converts HTML to plain text (scripts/styles removed, block elements as line breaks). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|ul|ol|blockquote)>/gi, "\n")
    .replace(/<(td|th)[^>]*>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function pdfToText(bytes: Uint8Array): Promise<string> {
  const { text } = await extractPdfText(new Uint8Array(bytes), { mergePages: true });
  return text.trim();
}

async function docxToText(bytes: Uint8Array): Promise<string> {
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return value.trim();
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((r) => r.text).join("");
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("error" in value) return String(value.error);
    return "";
  }
  return String(value);
}

async function xlsxToText(bytes: Uint8Array): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  const parts: string[] = [];
  wb.eachSheet((sheet) => {
    const rows: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const cells = values.map((v) => cellText(v as ExcelJS.CellValue));
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      rows.push(cells.join("\t"));
    });
    parts.push(`## ${sheet.name}\n${rows.join("\n")}`);
  });
  return parts.join("\n\n").trim();
}

function addressText(a: AddressObject | AddressObject[] | undefined): string {
  if (!a) return "";
  return (Array.isArray(a) ? a : [a]).map((x) => x.text).join(", ");
}

async function emlToText(bytes: Uint8Array): Promise<string> {
  const mail = await simpleParser(Buffer.from(bytes));
  const header: string[] = [];
  if (mail.from) header.push(`From: ${addressText(mail.from)}`);
  if (mail.to) header.push(`To: ${addressText(mail.to)}`);
  if (mail.cc) header.push(`Cc: ${addressText(mail.cc)}`);
  if (mail.date) header.push(`Date: ${mail.date.toISOString()}`);
  if (mail.subject) header.push(`Subject: ${mail.subject}`);
  const body = mail.text?.trim() || (typeof mail.html === "string" ? htmlToText(mail.html) : "");
  const atts = mail.attachments.map((a) => a.filename).filter(Boolean);
  if (atts.length > 0) header.push(`Attachments: ${atts.join(", ")}`);
  return `${header.join("\n")}\n\n${body}`.trim();
}

interface MsgRecipient {
  name?: string;
  email?: string;
  smtpAddress?: string;
  recipType?: string;
}

interface MsgFields {
  subject?: string;
  senderName?: string;
  senderEmail?: string;
  senderSmtpAddress?: string;
  recipients?: MsgRecipient[];
  body?: string;
  bodyHtml?: string;
  messageDeliveryTime?: string;
  clientSubmitTime?: string;
  attachments?: { fileName?: string; name?: string }[];
  error?: string;
}

type MsgReaderCtor = new (data: ArrayBuffer | DataView) => { getFileData(): MsgFields };

function loadMsgReader(): MsgReaderCtor {
  const mod = require("@kenjiuno/msgreader") as { default?: MsgReaderCtor } & MsgReaderCtor;
  return mod.default ?? mod;
}

function msgToText(bytes: Uint8Array): string {
  const MsgReader = loadMsgReader();
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const data = new MsgReader(copy.buffer).getFileData();
  if (data.error) throw new Error(`Cannot read Outlook message: ${data.error}`);
  const header: string[] = [];
  const sender = data.senderSmtpAddress ?? data.senderEmail;
  if (data.senderName || sender) header.push(`From: ${[data.senderName, sender ? `<${sender}>` : ""].filter(Boolean).join(" ")}`);
  const recips = (type: string) =>
    (data.recipients ?? [])
      .filter((r) => (r.recipType ?? "to") === type)
      .map((r) => [r.name, r.smtpAddress ?? r.email ? `<${r.smtpAddress ?? r.email}>` : ""].filter(Boolean).join(" "))
      .join(", ");
  const to = recips("to");
  const cc = recips("cc");
  if (to) header.push(`To: ${to}`);
  if (cc) header.push(`Cc: ${cc}`);
  const date = data.messageDeliveryTime ?? data.clientSubmitTime;
  if (date) header.push(`Date: ${date}`);
  if (data.subject) header.push(`Subject: ${data.subject}`);
  const atts = (data.attachments ?? []).map((a) => a.fileName ?? a.name).filter(Boolean);
  if (atts.length > 0) header.push(`Attachments: ${atts.join(", ")}`);
  const body = data.body?.trim() || (data.bodyHtml ? htmlToText(data.bodyHtml) : "");
  return `${header.join("\n")}\n\n${body}`.trim();
}

/** Extracts plain text from document bytes of the given format. */
export async function extractText(bytes: Uint8Array, format: TextFormat): Promise<string> {
  return (await extractRaw(bytes, format)).replace(/\r\n?/g, "\n");
}

async function extractRaw(bytes: Uint8Array, format: TextFormat): Promise<string> {
  switch (format) {
    case "pdf":
      return pdfToText(bytes);
    case "docx":
      return docxToText(bytes);
    case "xlsx":
      return xlsxToText(bytes);
    case "eml":
      return emlToText(bytes);
    case "msg":
      return msgToText(bytes);
    case "html":
      return htmlToText(decodeText(bytes));
    case "text":
      return decodeText(bytes);
  }
}

export interface TextSlice {
  text: string;
  totalChars: number;
  offset: number;
  truncated: boolean;
  nextOffset?: number;
}

/** Cuts text to at most maxChars starting at offset and reports truncation. */
export function sliceText(text: string, offset: number, maxChars: number): TextSlice {
  const totalChars = text.length;
  const start = Math.min(Math.max(0, offset), totalChars);
  const end = Math.min(totalChars, start + maxChars);
  const slice: TextSlice = { text: text.slice(start, end), totalChars, offset: start, truncated: end < totalChars };
  if (slice.truncated) slice.nextOffset = end;
  return slice;
}
