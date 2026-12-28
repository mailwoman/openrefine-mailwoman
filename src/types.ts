export interface ReconciliationType {
  id: string;
  name: string;
}

export interface ReconciliationManifest {
  versions: string[];
  name: string;
  identifierSpace: string;
  schemaSpace: string;
  defaultTypes: ReconciliationType[];
  view: {
    url: string;
  };
  suggest: {
    property: {
      service_url: string;
      service_path: string;
    };
    type: {
      service_url: string;
      service_path: string;
    };
  };
  extend: {
    propose_properties: {
      service_url: string;
      service_path: string;
    };
    property_settings: Array<{
      name: string;
      label: string;
      type: string;
      default?: string | number | boolean;
      help_text?: string;
    }>;
  };
}

export interface ReconciliationPropertyValue {
  pid: string;
  v: string | number | boolean | { id?: string; name?: string } | Array<string | number | boolean | { id?: string; name?: string }>;
}

export interface ReconciliationQuery {
  query: string;
  type?: string | string[];
  limit?: number;
  properties?: ReconciliationPropertyValue[];
  type_strict?: "should" | "all" | "any";
}

export type ReconciliationQueryBatch = Record<string, ReconciliationQuery>;

export interface ReconciliationCandidate {
  id: string;
  name: string;
  score: number;
  match: boolean;
  type: ReconciliationType[];
  description?: string;
}

export interface ReconciliationResultEntry {
  result: ReconciliationCandidate[];
}

export type ReconciliationBatchResponse = Record<string, ReconciliationResultEntry>;

export interface ExtendPropertySpec {
  id: string;
  settings?: Record<string, unknown>;
}

export interface ExtendRequest {
  ids: string[];
  properties: ExtendPropertySpec[];
}

export type ExtendCellValue =
  | { str: string }
  | { float: number }
  | { int: number }
  | { bool: boolean }
  | { date: string }
  | { id: string; name: string };

export interface ExtendResponse {
  meta: Array<{
    id: string;
    name: string;
  }>;
  rows: Record<string, Record<string, ExtendCellValue[]>>;
}

export interface ProposePropertiesResponse {
  type: string;
  limit: number;
  properties: Array<{
    id: string;
    name: string;
  }>;
}

export interface SuggestItem {
  id: string;
  name: string;
  description?: string;
}

export interface SuggestResponse {
  result: SuggestItem[];
}

export interface MailwomanGeocodeRequest {
  address: string;
  include_standardized?: boolean;
  postal_standard?: string;
}

export interface MailwomanStandardizedSuggestion {
  label: string;
  formatted: string;
  components?: Record<string, string | undefined>;
  score?: number;
  marginToTop?: number;
  basis?: string;
  reason?: string;
  source?: string | null;
}

export interface MailwomanStandardizedProjection {
  action?: "ACCEPT" | "CONFIRM" | "FIX" | "ABSTAIN";
  basis?: "address_point" | "street" | "admin" | "input_only";
  components?: Record<string, string | undefined>;
  formatted?: string;
  single_line?: string;
  lines?: string[];
  standard?: string;
  suggestions?: MailwomanStandardizedSuggestion[];
}

export interface MailwomanGeocodeCandidate {
  name: string;
  tag: string;
  value: string;
  placetype: string;
  lat: number;
  lon: number;
  countryCode: string | null;
  placeID: string | null;
  score: number | null;
  outsideScope?: boolean;
}

export interface MailwomanGeocodeResponse {
  input: string;
  components?: Record<string, string | undefined>;
  unfollowed_components?: Array<{ tag: string; value: string; reason: string }> | null;
  lat: number | null;
  lon: number | null;
  resolution_tier: string;
  epistemic_status?: string;
  uncertainty_m?: number | null;
  locality?: string | null;
  region?: string | null;
  postcode?: string | null;
  house_number?: string | null;
  street?: string | null;
  venue?: string | null;
  dependent_locality?: string | null;
  unit?: string | null;
  countryCode?: string | null;
  coordinate_source?: {
    source: string;
    release: string | null;
    source_snapshot_date?: string | null;
  } | null;
  admin_coherence?: {
    region?: string;
    country?: string;
  } | null;
  entity?: {
    name: string;
    categoryID: string | null;
    confidence: number;
    country: string;
  } | null;
  candidates?: MailwomanGeocodeCandidate[];
  standardized?: MailwomanStandardizedProjection;
}

export interface MailwomanHealthResponse {
  status: string;
  uptime_s?: number;
  [key: string]: unknown;
}

export interface CachedAddressRecord {
  id: string;
  name: string;
  input: string;
  latitude: number | null;
  longitude: number | null;
  postcode: string | null;
  locality: string | null;
  region: string | null;
  country: string | null;
  street: string | null;
  house_number: string | null;
  unit: string | null;
  standardized: string | null;
  standardized_multiline: string | null;
  resolution_tier: string | null;
  epistemic_status: string | null;
  uncertainty_m: number | null;
  coordinate_source: string | null;
}
