import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeText, detectFormat, extractText, htmlToText, sliceText, UnsupportedFormatError } from "../../src/text/extract.js";

const file = (name: string) => readFileSync(new URL(`../fixtures/files/${name}`, import.meta.url));

describe("format detection", () => {
  it("uses the extension first, then the content type", () => {
    expect(detectFormat("PDF", null)).toBe("pdf");
    expect(detectFormat(".docx", "application/octet-stream")).toBe("docx");
    expect(detectFormat("", "message/rfc822")).toBe("eml");
    expect(detectFormat(undefined, "text/plain; charset=utf-8")).toBe("text");
    expect(detectFormat("csv", null)).toBe("text");
    expect(detectFormat("htm", null)).toBe("html");
  });

  it("rejects unsupported types with a clear message", () => {
    expect(() => detectFormat("dwg", "application/acad")).toThrow(UnsupportedFormatError);
    expect(() => detectFormat("doc", null)).toThrow(/not supported for files of type \.doc/);
    expect(() => detectFormat(undefined, undefined)).toThrow(/without type information/);
  });
});

describe("text extraction", () => {
  it("pdf", async () => {
    expect(await extractText(file("bericht.pdf"), "pdf")).toBe("Pruefbericht Schweissnaht\nErgebnis: ohne Befund\nPruefer: M. Beispiel");
  });

  it("docx", async () => {
    const t = await extractText(file("werkvertrag.docx"), "docx");
    expect(t).toContain("Werkvertrag Projekt P-2024-017");
    expect(t).toContain("Gewährleistung 24 Monate");
  });

  it("xlsx with all sheets, tab separated", async () => {
    expect(await extractText(file("kalkulation.xlsx"), "xlsx")).toBe(
      "## Kalkulation\nPosition\tMenge\tPreis\nBlech 2mm\t12\t45.5\nSchweißnaht\t30\t12\n\n## Notizen\nGröße prüfen",
    );
  });

  it("eml with headers and decoded subject", async () => {
    const t = await extractText(file("abnahme.eml"), "eml");
    expect(t).toContain('From: "Erika Muster" <erika@example.com>');
    expect(t).toContain("Subject: Abnahme Geländer");
    expect(t).toContain("die Abnahme des Geländers ist für Freitag geplant.");
  });

  it("msg with sender, recipient, subject and body", async () => {
    const t = await extractText(file("angebot.msg"), "msg");
    expect(t).toBe(
      "From: Hans Huber <hans@example.com>\nTo: Einkauf <einkauf@example.com>\nSubject: Angebot Treppe\n\n" +
        "Sehr geehrte Damen und Herren,\nanbei das Angebot für die Treppe.\nMit freundlichen Grüßen",
    );
  });

  it("plain text and html", async () => {
    expect(await extractText(file("notiz-v1.txt"), "text")).toBe("Notiz Version 1: Aufmaß folgt.\n");
    expect(await extractText(file("seite.html"), "html")).toBe("Übersicht\nErste & zweite Zeile");
  });

  it("decodes BOMs and Windows-1252", () => {
    expect(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x41]))).toBe("A");
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Größe", "utf16le")]))).toBe("Größe");
    expect(decodeText(Buffer.from([0x47, 0x72, 0xf6, 0xdf, 0x65]))).toBe("Größe");
  });

  it("strips scripts and decodes entities in html", () => {
    expect(htmlToText("<script>x()</script><p>a&nbsp;&lt;b&gt; &#252; &#xe4;</p><br>c")).toBe("a <b> ü ä\n\nc");
  });
});

describe("truncation", () => {
  it("slices with offset and reports nextOffset", () => {
    expect(sliceText("abcdefghij", 0, 4)).toEqual({ text: "abcd", totalChars: 10, offset: 0, truncated: true, nextOffset: 4 });
    expect(sliceText("abcdefghij", 8, 4)).toEqual({ text: "ij", totalChars: 10, offset: 8, truncated: false });
    expect(sliceText("abc", 10, 4)).toEqual({ text: "", totalChars: 3, offset: 3, truncated: false });
    expect(sliceText("abc", 0, 3)).toEqual({ text: "abc", totalChars: 3, offset: 0, truncated: false });
  });
});
