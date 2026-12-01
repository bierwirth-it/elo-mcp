/**
 * Subset of the Indexserver REST data types used by this server.
 * Member names follow components.schemas in spec/ix-rest-v25/openapi.json.
 */

export interface ClientInfo {
  language?: string;
  country?: string;
  timeZone?: string;
  ticket?: string;
}

export interface Bset {
  bset?: string;
}

export interface EditInfoZ {
  bset?: string;
  sordZ?: Bset;
}

export interface UserInfo {
  id?: number;
  name?: string;
  guid?: string;
  desc?: string;
  displayName?: string;
  groupList?: number[];
  type?: number;
}

export interface LoginResult {
  clientInfo?: ClientInfo;
  ticketLifetime?: number;
  user?: UserInfo;
}

export interface IdName {
  id?: number;
  guid?: string;
  name?: string;
  displayName?: string;
}

export interface ArcPath {
  path?: IdName[];
  pathAsString?: string;
}

export interface ObjKey {
  id?: number;
  name?: string;
  data?: string[];
  displayData?: string[];
  objId?: number;
}

export interface BStreamReference {
  streamId?: string;
  url?: string;
}

export interface FileData {
  contentType?: string;
  stream?: BStreamReference;
}

export interface DocVersion {
  id?: number;
  guid?: string;
  version?: string;
  comment?: string;
  contentType?: string;
  ext?: string;
  size?: string;
  createDateIso?: string;
  updateDateIso?: string;
  ownerId?: number;
  ownerName?: string;
  workVersion?: boolean;
  deleted?: boolean;
  milestone?: boolean;
  md5?: string;
  url?: string;
  fileData?: FileData;
}

export interface Sord {
  id?: number;
  guid?: string;
  name?: string;
  type?: number;
  parentId?: number;
  mask?: number;
  maskName?: string;
  maskDisplayName?: string;
  ownerId?: number;
  ownerName?: string;
  IDateIso?: string;
  XDateIso?: string;
  TStamp?: string;
  desc?: string;
  objKeys?: ObjKey[];
  refPaths?: ArcPath[];
  parentIds?: string[];
  docVersion?: DocVersion;
  childCount?: number;
  deleted?: boolean;
}

export interface Document {
  objId?: string;
  docs?: DocVersion[];
  atts?: DocVersion[];
}

export interface DocMaskLine {
  id?: number;
  key?: string;
  name?: string;
  hidden?: boolean;
}

export interface DocMask {
  id?: number;
  guid?: string;
  name?: string;
  lines?: DocMaskLine[];
}

export interface EditInfo {
  sord?: Sord;
  document?: Document;
  mask?: DocMask;
}

export interface FindResult {
  searchId?: string;
  sords?: Sord[];
  moreResults?: boolean;
  breakTotalCount?: boolean;
  breakTimeout?: boolean;
  count?: number;
  estimatedCount?: number;
}

export interface SordPaths {
  sordPaths?: { sords?: Sord[] }[];
}

export interface FindChildren {
  parentId?: string;
  endLevel?: number;
  mainParent?: boolean;
}

export interface FindByIndex {
  name?: string;
  maskId?: string;
  objKeys?: ObjKey[];
  exactName?: boolean;
}

export interface FindByType {
  typeDocuments?: boolean;
  typeStructures?: boolean;
}

export interface FindByESearch {
  searchParams?: { query?: string; searchIn?: string };
  searchOptions?: Record<string, never>;
}

export interface FindOptions {
  sortOrder?: number;
  totalCount?: number;
  timeoutSeconds?: number;
}

export interface FindInfo {
  findChildren?: FindChildren;
  findByIndex?: FindByIndex;
  findByType?: FindByType;
  findByESearch?: FindByESearch;
  findOptions?: FindOptions;
}

/**
 * The parts of IXServicePortC (getConstants) used by this server. All other
 * groups are ignored. Values are never hard-coded; they are read at runtime.
 */
export interface IxConstants {
  SORD?: {
    mbLean?: Bset;
    mbMin?: Bset;
    mbAll?: Bset;
    mbRefPaths?: string;
    mbDocVersion?: string;
    LBT_DOCUMENT?: number;
    LBT_DOCUMENT_MAX?: number;
    LBT_ARCHIVE?: number;
  };
  EDIT_INFO?: {
    mbSord?: EditInfoZ;
    mbSordDoc?: EditInfoZ;
    mbDocument?: EditInfoZ;
  };
  LOCK?: { NO?: Bset };
  DOC_MASK?: { mbAll?: Bset };
  CHECKOUT_USERS?: { BY_IDS?: Bset };
  E_SEARCH_PARAMS?: { TITLE?: string; FULLTEXT?: string; INDEX_FIELDS?: string };
  SORT_ORDER?: Record<string, number>;
  IXEXCEPTION?: Record<string, number>;
  [group: string]: unknown;
}
