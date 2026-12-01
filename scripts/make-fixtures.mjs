// Generates the binary document fixtures used by the mock Indexserver.
// Run with: npm run fixtures:generate   (output: test/fixtures/files/)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import CFB from "cfb";
import { Document, Packer, Paragraph, TextRun } from "docx";
import ExcelJS from "exceljs";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "files");
mkdirSync(out, { recursive: true });

/** Minimal single-page PDF with a text object (Helvetica, WinAnsi). */
function makePdf(lines) {
  const escape = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const content = ["BT", "/F1 12 Tf", "72 720 Td", "14 TL", ...lines.map((l) => `(${escape(l)}) '`), "ET"].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function makeDocx() {
  const doc = new Document({
    creator: "Fixture",
    sections: [
      {
        children: [
          new Paragraph({ children: [new TextRun({ text: "Werkvertrag Projekt P-2024-017", bold: true })] }),
          new Paragraph("Der Auftragnehmer liefert eine Edelstahl-Konstruktion."),
          new Paragraph("Liefertermin: 30.06.2024, Gewährleistung 24 Monate."),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

async function makeXlsx() {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Fixture";
  const ws = wb.addWorksheet("Kalkulation");
  ws.addRow(["Position", "Menge", "Preis"]);
  ws.addRow(["Blech 2mm", 12, 45.5]);
  ws.addRow(["Schweißnaht", 30, 12]);
  const ws2 = wb.addWorksheet("Notizen");
  ws2.addRow(["Größe prüfen"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function makeEml() {
  return Buffer.from(
    [
      "From: Erika Muster <erika@example.com>",
      "To: Max Beispiel <max@example.com>",
      "Subject: =?UTF-8?Q?Abnahme_Gel=C3=A4nder?=",
      "Date: Tue, 14 May 2024 10:15:00 +0200",
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      "Hallo Max,",
      "",
      "die Abnahme des Geländers ist für Freitag geplant.",
      "",
      "Grüße, Erika",
      "",
    ].join("\r\n"),
    "utf8",
  );
}

/** Outlook .msg (CFB) with Unicode subject, sender, body and one recipient. */
function makeMsg() {
  const utf16 = (s) => Buffer.from(`${s}\u0000`, "utf16le");
  const cfb = CFB.utils.cfb_new();
  const add = (name, data) => CFB.utils.cfb_add(cfb, name, data);
  // Property stream header for a top-level message: 32 bytes reserved/counters.
  const props = Buffer.alloc(32);
  add("/__properties_version1.0", props);
  add("/__nameid_version1.0/__substg1.0_00020102", Buffer.alloc(0));
  add("/__nameid_version1.0/__substg1.0_00030102", Buffer.alloc(0));
  add("/__nameid_version1.0/__substg1.0_00040102", Buffer.alloc(0));
  add("/__substg1.0_0037001F", utf16("Angebot Treppe"));
  add("/__substg1.0_0C1A001F", utf16("Hans Huber"));
  add("/__substg1.0_0C1F001F", utf16("hans@example.com"));
  add("/__substg1.0_1000001F", utf16("Sehr geehrte Damen und Herren,\r\nanbei das Angebot für die Treppe.\r\nMit freundlichen Grüßen"));
  add("/__recip_version1.0_#00000000/__properties_version1.0", Buffer.alloc(8));
  add("/__recip_version1.0_#00000000/__substg1.0_3001001F", utf16("Einkauf"));
  add("/__recip_version1.0_#00000000/__substg1.0_39FE001F", utf16("einkauf@example.com"));
  return Buffer.from(CFB.write(cfb, { type: "buffer", fileType: "cfb" }));
}

const files = {
  "bericht.pdf": makePdf(["Pruefbericht Schweissnaht", "Ergebnis: ohne Befund", "Pruefer: M. Beispiel"]),
  "werkvertrag.docx": await makeDocx(),
  "kalkulation.xlsx": await makeXlsx(),
  "abnahme.eml": makeEml(),
  "angebot.msg": makeMsg(),
  "notiz-v1.txt": Buffer.from("Notiz Version 1: Aufmaß folgt.\n", "utf8"),
  "notiz-v2.txt": Buffer.from(`Notiz Version 2: Aufmaß erledigt.\n${"Zeile mit Inhalt.\n".repeat(40)}`, "utf8"),
  "seite.html": Buffer.from("<html><head><style>p{}</style></head><body><h1>Übersicht</h1><p>Erste &amp; zweite Zeile</p></body></html>", "utf8"),
  "zeichnung.dwg": Buffer.from([0x41, 0x43, 0x31, 0x30, 0x31, 0x35]),
};

for (const [name, data] of Object.entries(files)) {
  writeFileSync(join(out, name), data);
  console.log(`${name} ${data.length} bytes`);
}
