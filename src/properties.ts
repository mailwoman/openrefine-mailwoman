import type { LRUCache } from "./cache.js";
import type {
  CachedAddressRecord,
  ExtendCellValue,
  ExtendRequest,
  ExtendResponse,
  ProposePropertiesResponse,
  ReconciliationType,
  SuggestItem,
  SuggestResponse,
} from "./types.js";

export interface ExtendPropertyDefinition {
  id: string;
  name: string;
  description: string;
  kind: "float" | "str";
  extract: (record: CachedAddressRecord) => string | number | null;
}

export const DEFAULT_TYPES: readonly ReconciliationType[] = [
  { id: "address", name: "Postal Address" },
];

export const EXTEND_PROPERTIES: readonly ExtendPropertyDefinition[] = [
  {
    id: "latitude",
    name: "Latitude",
    description: "WGS 84 latitude in decimal degrees",
    kind: "float",
    extract: (r) => r.latitude,
  },
  {
    id: "longitude",
    name: "Longitude",
    description: "WGS 84 longitude in decimal degrees",
    kind: "float",
    extract: (r) => r.longitude,
  },
  {
    id: "standardized",
    name: "Standardized Address",
    description: "Single-line canonicalized postal address",
    kind: "str",
    extract: (r) => r.standardized,
  },
  {
    id: "house_number",
    name: "House Number",
    description: "Parsed or canonicalized street house number",
    kind: "str",
    extract: (r) => r.house_number,
  },
  {
    id: "street",
    name: "Street",
    description: "Parsed or canonicalized street thoroughfare name",
    kind: "str",
    extract: (r) => r.street,
  },
  {
    id: "unit",
    name: "Unit",
    description: "Secondary address unit or suite",
    kind: "str",
    extract: (r) => r.unit,
  },
  {
    id: "locality",
    name: "Locality",
    description: "City, town, or locality name",
    kind: "str",
    extract: (r) => r.locality,
  },
  {
    id: "region",
    name: "Region",
    description: "State, province, or administrative region",
    kind: "str",
    extract: (r) => r.region,
  },
  {
    id: "postcode",
    name: "Postal Code",
    description: "Postal or ZIP code",
    kind: "str",
    extract: (r) => r.postcode,
  },
  {
    id: "country",
    name: "Country",
    description: "ISO 3166-1 alpha-2 country code",
    kind: "str",
    extract: (r) => r.country,
  },
  {
    id: "resolution_tier",
    name: "Resolution Tier",
    description: "Mailwoman geocoder resolution precision tier (e.g. address_point, interpolated, street, postcode, admin)",
    kind: "str",
    extract: (r) => r.resolution_tier,
  },
  {
    id: "epistemic_status",
    name: "Epistemic Status",
    description: "Provenance classification of the geocoded coordinate (e.g. designated, observed, derived)",
    kind: "str",
    extract: (r) => r.epistemic_status,
  },
  {
    id: "uncertainty_m",
    name: "Uncertainty (m)",
    description: "Estimated coordinate uncertainty radius in meters",
    kind: "float",
    extract: (r) => r.uncertainty_m,
  },
  {
    id: "coordinate_source",
    name: "Coordinate Source",
    description: "Backing register or dataset provenance identifier",
    kind: "str",
    extract: (r) => r.coordinate_source,
  },
];

const PROPERTY_MAP = new Map<string, ExtendPropertyDefinition>();
for (const prop of EXTEND_PROPERTIES) {
  PROPERTY_MAP.set(prop.id, prop);
}

// Common short aliases accepted directly in extend requests.
const PROPERTY_ALIASES: Record<string, string> = {
  lat: "latitude",
  lon: "longitude",
  lng: "longitude",
  city: "locality",
  state: "region",
  zip: "postcode",
  postal_code: "postcode",
  country_code: "country",
  countryCode: "country",
  formatted: "standardized",
};

export function lookupProperty(propertyId: string): ExtendPropertyDefinition | undefined {
  const direct = PROPERTY_MAP.get(propertyId);
  if (direct !== undefined) {
    return direct;
  }
  const canonicalId = PROPERTY_ALIASES[propertyId];
  return canonicalId !== undefined ? PROPERTY_MAP.get(canonicalId) : undefined;
}

export function proposeProperties(type?: string, limit?: number): ProposePropertiesResponse {
  const resolvedType = type && type.trim() !== "" ? type.trim() : "address";
  const maxItems =
    limit !== undefined && Number.isInteger(limit) && limit > 0
      ? Math.min(limit, EXTEND_PROPERTIES.length)
      : EXTEND_PROPERTIES.length;

  return {
    type: resolvedType,
    limit: maxItems,
    properties: EXTEND_PROPERTIES.slice(0, maxItems).map(({ id, name }) => ({ id, name })),
  };
}

export function suggestProperties(prefix: string, cursor = 0, limit = 20): SuggestResponse {
  const needle = prefix.trim().toLowerCase();
  const matched: SuggestItem[] = EXTEND_PROPERTIES.filter((prop) => {
    if (needle === "") {
      return true;
    }
    return (
      prop.id.toLowerCase().includes(needle) ||
      prop.name.toLowerCase().includes(needle) ||
      prop.description.toLowerCase().includes(needle)
    );
  }).map(({ id, name, description }) => ({ id, name, description }));

  const start = Math.max(0, cursor);
  return {
    result: matched.slice(start, start + Math.max(1, limit)),
  };
}

export function suggestTypes(prefix: string): SuggestResponse {
  const needle = prefix.trim().toLowerCase();
  const matched = DEFAULT_TYPES.filter((t) => {
    if (needle === "") {
      return true;
    }
    return t.id.toLowerCase().includes(needle) || t.name.toLowerCase().includes(needle);
  }).map(({ id, name }) => ({
    id,
    name,
    description: "Geocodable postal address",
  }));

  return { result: matched };
}

export function buildExtendResponse(
  request: ExtendRequest,
  cache: LRUCache<string, CachedAddressRecord>,
): ExtendResponse {
  const meta: Array<{ id: string; name: string }> = [];
  const resolvedProps: Array<{ requestedId: string; definition: ExtendPropertyDefinition | undefined }> = [];

  for (const propSpec of request.properties) {
    const def = lookupProperty(propSpec.id);
    meta.push({
      id: propSpec.id,
      name: def?.name ?? propSpec.id,
    });
    resolvedProps.push({ requestedId: propSpec.id, definition: def });
  }

  const rows: Record<string, Record<string, ExtendCellValue[]>> = {};

  for (const id of request.ids) {
    const record = cache.get(id);
    const rowValues: Record<string, ExtendCellValue[]> = {};

    for (const { requestedId, definition } of resolvedProps) {
      if (record === undefined || definition === undefined) {
        rowValues[requestedId] = [];
        continue;
      }

      const raw = definition.extract(record);
      if (raw === null || raw === "") {
        rowValues[requestedId] = [];
      } else if (definition.kind === "float" && typeof raw === "number" && Number.isFinite(raw)) {
        rowValues[requestedId] = [{ float: raw }];
      } else {
        rowValues[requestedId] = [{ str: String(raw) }];
      }
    }

    rows[id] = rowValues;
  }

  return { meta, rows };
}
