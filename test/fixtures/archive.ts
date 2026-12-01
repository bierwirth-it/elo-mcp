/**
 * Fixture repository served by the mock Indexserver. Values imitate the
 * structure of IX REST responses; all names and data are fictitious.
 */

/** Subset of IXServicePortC as returned by getConstants (values are fixture values). */
export const CONSTANTS = {
  SORD: {
    mbMin: { bset: "1" },
    mbLean: { bset: "4227" },
    mbAll: { bset: "9007199254740991" },
    mbRefPaths: "65536",
    mbDocVersion: "512",
    LBT_FOLDER: 1,
    LBT_DOCUMENT: 254,
    LBT_DOCUMENT_MAX: 2047,
    LBT_ARCHIVE: 9999,
  },
  EDIT_INFO: {
    mbSord: { bset: "1", sordZ: { bset: "9007199254740991" } },
    mbSordDoc: { bset: "3", sordZ: { bset: "9007199254740991" } },
    mbDocument: { bset: "2" },
  },
  LOCK: { NO: { bset: "0" }, YES: { bset: "1" } },
  DOC_MASK: { mbAll: { bset: "255" } },
  CHECKOUT_USERS: { BY_IDS: { bset: "1" } },
  E_SEARCH_PARAMS: { TITLE: "1", FULLTEXT: "2", INDEX_FIELDS: "4" },
  SORT_ORDER: { ALPHA: 1, IALPHA: 2, XDATE: 3, IXDATE: 4, IDATE: 5, IIDATE: 6, NONE: 0 },
  IXEXCEPTION: { INVALID_PARAM: 2000, INVALID_SESSION: 2001, NOT_FOUND: 5023, ACCESS_DENIED: 5017, AUTHENTICATION_FAILED: 2010 },
} as const;

export const USER = { name: "svc-read", password: "fixture-password", id: 42 };

export interface FixtureVersion {
  id: number;
  version: string;
  comment: string;
  file: string;
  ext: string;
  contentType: string;
  createDateIso: string;
  ownerName: string;
  workVersion?: boolean;
}

export interface FixtureEntry {
  id: number;
  parentId: number;
  name: string;
  folder: boolean;
  mask: number;
  objKeys?: Record<string, string>;
  xDate: string;
  iDate: string;
  fulltext?: string;
  versions?: FixtureVersion[];
}

export const MASKS: Record<number, { name: string; lines: { key: string; name: string; hidden?: boolean }[] }> = {
  0: { name: "Freie Eingabe", lines: [] },
  5: {
    name: "Projekt",
    lines: [
      { key: "PROJNR", name: "Projektnummer" },
      { key: "KUNDE", name: "Kunde" },
      { key: "INTERN", name: "Interne Kennung", hidden: true },
    ],
  },
  7: { name: "Dokument", lines: [{ key: "DOKART", name: "Dokumentart" }] },
};

const v = (id: number, version: string, comment: string, file: string, contentType: string, date: string, work = false): FixtureVersion => ({
  id,
  version,
  comment,
  file,
  ext: file.split(".").pop() ?? "",
  contentType,
  createDateIso: date,
  ownerName: "Erika Muster",
  ...(work ? { workVersion: true } : {}),
});

export const ENTRIES: FixtureEntry[] = [
  { id: 10, parentId: 1, name: "Projekte", folder: true, mask: 0, xDate: "20240101", iDate: "20240101080000" },
  { id: 20, parentId: 1, name: "Verwaltung", folder: true, mask: 0, xDate: "20240101", iDate: "20240101080000" },
  {
    id: 100,
    parentId: 10,
    name: "P-2024-017 Treppe Huber",
    folder: true,
    mask: 5,
    objKeys: { PROJNR: "P-2024-017", KUNDE: "Huber", INTERN: "x1" },
    xDate: "20240115",
    iDate: "20240115093000",
  },
  {
    id: 101,
    parentId: 10,
    name: "P-2024-018 Geländer Maier",
    folder: true,
    mask: 5,
    objKeys: { PROJNR: "P-2024-018", KUNDE: "Maier" },
    xDate: "20240201",
    iDate: "20240201100000",
  },
  {
    id: 1000,
    parentId: 100,
    name: "Werkvertrag",
    folder: false,
    mask: 7,
    objKeys: { DOKART: "Vertrag" },
    xDate: "20240120",
    iDate: "20240120110000",
    fulltext: "Werkvertrag Edelstahl Konstruktion Gewährleistung",
    versions: [
      v(5001, "1.0", "Entwurf", "werkvertrag.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "20240120110000"),
      v(5002, "2.0", "Unterschrieben", "werkvertrag.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "20240125150000", true),
    ],
  },
  {
    id: 1001,
    parentId: 100,
    name: "Prüfbericht Schweißnaht",
    folder: false,
    mask: 7,
    objKeys: { DOKART: "Bericht" },
    xDate: "20240301",
    iDate: "20240301090000",
    fulltext: "Pruefbericht Schweissnaht ohne Befund",
    versions: [v(5003, "1", "", "bericht.pdf", "application/pdf", "20240301090000", true)],
  },
  {
    id: 1002,
    parentId: 100,
    name: "Kalkulation",
    folder: false,
    mask: 0,
    xDate: "20240118",
    iDate: "20240118140000",
    fulltext: "Kalkulation Blech Schweißnaht",
    versions: [
      v(5004, "1", "", "kalkulation.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "20240118140000", true),
    ],
  },
  { id: 110, parentId: 100, name: "Korrespondenz", folder: true, mask: 0, xDate: "20240115", iDate: "20240115093000" },
  {
    id: 1100,
    parentId: 110,
    name: "Abnahme Geländer",
    folder: false,
    mask: 0,
    xDate: "20240514",
    iDate: "20240514101500",
    fulltext: "Abnahme Geländer Freitag",
    versions: [v(5005, "1", "", "abnahme.eml", "message/rfc822", "20240514101500", true)],
  },
  {
    id: 1101,
    parentId: 110,
    name: "Angebot Treppe",
    folder: false,
    mask: 0,
    xDate: "20240110",
    iDate: "20240110120000",
    fulltext: "Angebot Treppe",
    versions: [v(5006, "1", "", "angebot.msg", "application/vnd.ms-outlook", "20240110120000", true)],
  },
  {
    id: 1010,
    parentId: 101,
    name: "Notiz Aufmaß",
    folder: false,
    mask: 0,
    xDate: "20240205",
    iDate: "20240205080000",
    fulltext: "Notiz Aufmaß",
    versions: [
      v(5007, "1", "Erste Fassung", "notiz-v1.txt", "text/plain", "20240205080000"),
      v(5008, "2", "Aufmaß ergänzt", "notiz-v2.txt", "text/plain", "20240210080000", true),
    ],
  },
  {
    id: 1011,
    parentId: 101,
    name: "Übersicht",
    folder: false,
    mask: 0,
    xDate: "20240206",
    iDate: "20240206080000",
    versions: [v(5009, "1", "", "seite.html", "text/html", "20240206080000", true)],
  },
  {
    id: 1012,
    parentId: 101,
    name: "Zeichnung",
    folder: false,
    mask: 0,
    xDate: "20240207",
    iDate: "20240207080000",
    versions: [v(5010, "1", "", "zeichnung.dwg", "application/acad", "20240207080000", true)],
  },
  {
    id: 2000,
    parentId: 20,
    name: "Projektliste 2024",
    folder: false,
    mask: 0,
    xDate: "20240102",
    iDate: "20240102080000",
    fulltext: "Projektliste P-2024-017 P-2024-018",
    versions: [v(5011, "1", "", "notiz-v1.txt", "text/plain", "20240102080000", true)],
  },
];

/** Groups the fixture user is member of. */
export const GROUPS: Record<number, string> = { 7: "Projektleitung", 8: "Lesezugriff" };

export const guidOf = (id: number) => `(00000000-0000-0000-0000-${String(id).padStart(12, "0")})`;
