import { createHash } from "node:crypto";

import type { LRUCache } from "./cache.js";
import type { MailwomanClient } from "./mailwoman.js";
import { DEFAULT_TYPES } from "./properties.js";
import type {
  CachedAddressRecord,
  MailwomanGeocodeResponse,
  ReconciliationBatchResponse,
  ReconciliationCandidate,
  ReconciliationPropertyValue,
  ReconciliationQuery,
  ReconciliationQueryBatch,
} from "./types.js";

const TIER_BASE_SCORES: Record<string, number> = {
  address_point: 96,
  venue: 90,
  interpolated: 88,
  intersection: 85,
  plus_code: 80,
  digipin: 80,
  spatial_id: 80,
  h3: 80,
  geohash: 80,
  coordinate: 80,
  street: 75,
  postcode: 70,
  admin: 60,
  unresolved: 0,
};

function stringifyPropertyValue(v: ReconciliationPropertyValue["v"]): string[] {
  if (Array.isArray(v)) {
    return v.flatMap((item) => stringifyPropertyValue(item));
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    return trimmed === "" ? [] : [trimmed];
  }
  if (typeof v === "number" || typeof v === "boolean") {
    return [String(v)];
  }
  if (v !== null && typeof v === "object") {
    const candidate = v.name ?? v.id ?? "";
    const trimmed = candidate.trim();
    return trimmed === "" ? [] : [trimmed];
  }
  return [];
}

/**
 * Combines the primary cell query with any contextual OpenRefine reconciliation properties
 * (such as postcode, locality, region, country) that are not already present in the query text.
 */
export function composeAddressQuery(query: ReconciliationQuery): string {
  const base = typeof query.query === "string" ? query.query.trim() : "";
  if (!query.properties || query.properties.length === 0) {
    return base;
  }

  const normalizedBase = base.toLowerCase();
  const extras: string[] = [];

  for (const prop of query.properties) {
    const values = stringifyPropertyValue(prop.v);
    for (const value of values) {
      const normalizedValue = value.toLowerCase();
      if (normalizedBase.includes(normalizedValue)) {
        continue;
      }
      if (extras.some((existing) => existing.toLowerCase() === normalizedValue)) {
        continue;
      }
      extras.push(value);
    }
  }

  if (base === "") {
    return extras.join(", ");
  }
  if (extras.length === 0) {
    return base;
  }
  return `${base}, ${extras.join(", ")}`;
}

export function deterministicAddressId(parts: {
  name: string;
  lat: number | null;
  lon: number | null;
  tier: string;
}): string {
  const latStr = parts.lat !== null ? parts.lat.toFixed(6) : "none";
  const lonStr = parts.lon !== null ? parts.lon.toFixed(6) : "none";
  const payload = `${parts.tier}|${latStr}|${lonStr}|${parts.name.trim().toLowerCase()}`;
  const digest = createHash("sha256").update(payload).digest("hex").slice(0, 16);
  return `mw_${digest}`;
}

function buildDisplayName(res: MailwomanGeocodeResponse): string {
  const singleLine = res.standardized?.single_line?.trim();
  if (singleLine) {
    return singleLine;
  }
  const formatted = res.standardized?.formatted?.trim();
  if (formatted) {
    return formatted.replace(/\s*\n\s*/g, ", ");
  }

  const streetLine = [res.house_number, res.street, res.unit].filter(Boolean).join(" ").trim();
  const localityLine = [res.locality, res.region, res.postcode, res.countryCode].filter(Boolean).join(", ").trim();
  const assembled = [res.venue, streetLine, localityLine].filter(Boolean).join(", ").trim();
  if (assembled !== "") {
    return assembled;
  }
  return res.input.trim();
}

export function scoreGeocodeResult(res: MailwomanGeocodeResponse): { score: number; autoMatchEligible: boolean } {
  const tier = res.resolution_tier || "unresolved";
  if (tier === "unresolved" && res.lat === null && res.lon === null) {
    return { score: 0, autoMatchEligible: false };
  }

  let score = TIER_BASE_SCORES[tier] ?? 65;

  if (tier === "address_point") {
    const action = res.standardized?.action;
    if (action === "ACCEPT" || action === "FIX") {
      score = res.epistemic_status === "designated" ? 98 : 96;
    } else if (action === "CONFIRM") {
      score = 84;
    } else if (action === "ABSTAIN") {
      score = 78;
    }
  } else if (tier === "venue" && res.entity && Number.isFinite(res.entity.confidence)) {
    score = Math.round(70 + Math.max(0, Math.min(1, res.entity.confidence)) * 28);
  }

  const unfollowedCount = res.unfollowed_components?.length ?? 0;
  if (unfollowedCount > 0) {
    score -= Math.min(20, unfollowedCount * 5);
  }

  if (res.admin_coherence?.country === "contradicted") {
    score -= 15;
  }

  const clamped = Math.round(Math.max(0, Math.min(100, score)) * 100) / 100;
  const action = res.standardized?.action;
  const autoMatchEligible =
    action !== "CONFIRM" &&
    action !== "ABSTAIN" &&
    res.admin_coherence?.country !== "contradicted";

  return { score: clamped, autoMatchEligible };
}

function formatCoordinateDescription(tier: string, lat: number | null, lon: number | null): string {
  if (lat !== null && lon !== null) {
    return `${tier} (${lat.toFixed(5)}, ${lon.toFixed(5)})`;
  }
  return tier;
}

function readStandardizedOrTop(
  res: MailwomanGeocodeResponse,
  topLevel: string | null | undefined,
  componentKeys: string[],
): string | null {
  const stdComponents = res.standardized?.components;
  if (stdComponents) {
    for (const key of componentKeys) {
      const val = stdComponents[key];
      if (typeof val === "string" && val.trim() !== "") {
        return val.trim();
      }
    }
  }
  if (typeof topLevel === "string" && topLevel.trim() !== "") {
    return topLevel.trim();
  }
  const parsedComponents = res.components;
  if (parsedComponents) {
    for (const key of componentKeys) {
      const val = parsedComponents[key];
      if (typeof val === "string" && val.trim() !== "") {
        return val.trim();
      }
    }
  }
  return null;
}

export function buildReconciliationCandidates(
  res: MailwomanGeocodeResponse,
  cache: LRUCache<string, CachedAddressRecord>,
  options: { limit: number; matchThreshold: number },
): ReconciliationCandidate[] {
  const limit = Math.max(1, Math.min(options.limit, 25));

  if (res.resolution_tier === "unresolved" && res.lat === null && res.lon === null) {
    return [];
  }

  const primaryName = buildDisplayName(res);
  const { score, autoMatchEligible } = scoreGeocodeResult(res);
  const primaryId = deterministicAddressId({
    name: primaryName,
    lat: res.lat,
    lon: res.lon,
    tier: res.resolution_tier,
  });

  const primaryRecord: CachedAddressRecord = {
    id: primaryId,
    name: primaryName,
    input: res.input,
    latitude: res.lat,
    longitude: res.lon,
    postcode: readStandardizedOrTop(res, res.postcode, ["postcode"]),
    locality: readStandardizedOrTop(res, res.locality, ["locality", "city"]),
    region: readStandardizedOrTop(res, res.region, ["region", "state"]),
    country: res.countryCode ?? readStandardizedOrTop(res, null, ["country"]),
    street: readStandardizedOrTop(res, res.street, ["street", "road"]),
    house_number: readStandardizedOrTop(res, res.house_number, ["house_number"]),
    unit: readStandardizedOrTop(res, res.unit, ["unit"]),
    standardized: res.standardized?.single_line ?? primaryName,
    standardized_multiline: res.standardized?.formatted ?? null,
    resolution_tier: res.resolution_tier,
    epistemic_status: res.epistemic_status ?? null,
    uncertainty_m: res.uncertainty_m ?? null,
    coordinate_source: res.coordinate_source?.source ?? null,
  };
  cache.set(primaryId, primaryRecord);

  const candidates: ReconciliationCandidate[] = [
    {
      id: primaryId,
      name: primaryName,
      score,
      match: autoMatchEligible && score >= options.matchThreshold,
      type: [...DEFAULT_TYPES],
      description: formatCoordinateDescription(res.resolution_tier, res.lat, res.lon),
    },
  ];

  const seenIds = new Set<string>([primaryId]);
  const seenNames = new Set<string>([primaryName.toLowerCase()]);

  // Add standardized alternative suggestions when present.
  if (candidates.length < limit && res.standardized?.suggestions) {
    for (let i = 0; i < res.standardized.suggestions.length && candidates.length < limit; i++) {
      const suggestion = res.standardized.suggestions[i];
      if (!suggestion) {
        continue;
      }
      const label = suggestion.label.trim();
      if (label === "" || seenNames.has(label.toLowerCase())) {
        continue;
      }

      const tier = suggestion.basis ?? res.resolution_tier;
      const suggestionId = deterministicAddressId({
        name: label,
        lat: res.lat,
        lon: res.lon,
        tier: `suggestion:${tier}`,
      });
      if (seenIds.has(suggestionId)) {
        continue;
      }

      const suggestionScore =
        typeof suggestion.score === "number" && Number.isFinite(suggestion.score)
          ? Math.round(Math.max(1, Math.min(score - 1, suggestion.score <= 1 ? suggestion.score * 100 : suggestion.score)) * 100) / 100
          : Math.max(10, Math.round((score - 8 - i * 4) * 100) / 100);

      cache.set(suggestionId, {
        id: suggestionId,
        name: label,
        input: res.input,
        latitude: res.lat,
        longitude: res.lon,
        postcode: suggestion.components?.postcode ?? primaryRecord.postcode,
        locality: suggestion.components?.locality ?? primaryRecord.locality,
        region: suggestion.components?.region ?? primaryRecord.region,
        country: suggestion.components?.country ?? primaryRecord.country,
        street: suggestion.components?.street ?? primaryRecord.street,
        house_number: suggestion.components?.house_number ?? primaryRecord.house_number,
        unit: suggestion.components?.unit ?? primaryRecord.unit,
        standardized: label,
        standardized_multiline: suggestion.formatted ?? null,
        resolution_tier: tier,
        epistemic_status: res.epistemic_status ?? null,
        uncertainty_m: res.uncertainty_m ?? null,
        coordinate_source: suggestion.source ?? primaryRecord.coordinate_source,
      });

      seenIds.add(suggestionId);
      seenNames.add(label.toLowerCase());
      candidates.push({
        id: suggestionId,
        name: label,
        score: suggestionScore,
        match: false,
        type: [...DEFAULT_TYPES],
        description: suggestion.reason ? `${tier} (${suggestion.reason})` : tier,
      });
    }
  }

  // Add distinct runner-up resolver candidates up to the requested limit.
  if (candidates.length < limit && res.candidates) {
    let altIndex = 0;
    for (const candidate of res.candidates) {
      if (candidates.length >= limit) {
        break;
      }
      if (candidate.outsideScope) {
        continue;
      }
      const label = [candidate.name, candidate.countryCode].filter(Boolean).join(", ");
      if (label === "" || seenNames.has(label.toLowerCase())) {
        continue;
      }
      // Skip candidate with essentially identical coordinates to the primary match.
      if (
        res.lat !== null &&
        res.lon !== null &&
        Math.abs(candidate.lat - res.lat) < 1e-5 &&
        Math.abs(candidate.lon - res.lon) < 1e-5
      ) {
        continue;
      }

      const candidateId = deterministicAddressId({
        name: label,
        lat: candidate.lat,
        lon: candidate.lon,
        tier: candidate.placetype,
      });
      if (seenIds.has(candidateId)) {
        continue;
      }

      const altScore = Math.max(10, Math.round((Math.min(score, 75) - 10 - altIndex * 5) * 100) / 100);
      altIndex += 1;

      cache.set(candidateId, {
        id: candidateId,
        name: label,
        input: res.input,
        latitude: candidate.lat,
        longitude: candidate.lon,
        postcode: candidate.placetype === "postcode" ? candidate.name : null,
        locality: candidate.placetype === "locality" ? candidate.name : null,
        region: candidate.placetype === "region" ? candidate.name : null,
        country: candidate.countryCode,
        street: null,
        house_number: null,
        unit: null,
        standardized: label,
        standardized_multiline: null,
        resolution_tier: candidate.placetype,
        epistemic_status: null,
        uncertainty_m: null,
        coordinate_source: null,
      });

      seenIds.add(candidateId);
      seenNames.add(label.toLowerCase());
      candidates.push({
        id: candidateId,
        name: label,
        score: altScore,
        match: false,
        type: [...DEFAULT_TYPES],
        description: formatCoordinateDescription(candidate.placetype, candidate.lat, candidate.lon),
      });
    }
  }

  return candidates;
}

export async function reconcileBatch(
  batch: ReconciliationQueryBatch,
  client: MailwomanClient,
  cache: LRUCache<string, CachedAddressRecord>,
  options: { matchThreshold: number; concurrency: number },
): Promise<ReconciliationBatchResponse> {
  const entries = Object.entries(batch);
  const output: ReconciliationBatchResponse = {};

  if (entries.length === 0) {
    return output;
  }

  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, options.concurrency), entries.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= entries.length) {
        return;
      }

      const entry = entries[current];
      if (!entry) {
        return;
      }

      const [key, query] = entry;
      const address = composeAddressQuery(query);
      if (address === "") {
        output[key] = { result: [] };
        continue;
      }

      const limit =
        typeof query.limit === "number" && Number.isInteger(query.limit) && query.limit > 0
          ? query.limit
          : 3;

      const geocodeResult = await client.geocode(address);
      const candidates = buildReconciliationCandidates(geocodeResult, cache, {
        limit,
        matchThreshold: options.matchThreshold,
      });
      output[key] = { result: candidates };
    }
  });

  await Promise.all(workers);
  return output;
}
