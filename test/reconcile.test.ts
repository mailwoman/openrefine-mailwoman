import * as assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LRUCache } from "../src/cache.js";
import { resolveConfig } from "../src/config.js";
import {
  buildReconciliationCandidates,
  composeAddressQuery,
  scoreGeocodeResult,
} from "../src/reconcile.js";
import type { CachedAddressRecord, MailwomanGeocodeResponse } from "../src/types.js";

describe("composeAddressQuery", () => {
  it("appends non-duplicate contextual property values to the query string", () => {
    const result = composeAddressQuery({
      query: "1600 Pennsylvania Ave NW",
      properties: [
        { pid: "locality", v: "Washington" },
        { pid: "region", v: { name: "DC" } },
        { pid: "postcode", v: 20500 },
        { pid: "street", v: "Pennsylvania Ave NW" }, // already in query
      ],
    });
    assert.equal(result, "1600 Pennsylvania Ave NW, Washington, DC, 20500");
  });

  it("handles array property values and empty base queries", () => {
    const result = composeAddressQuery({
      query: "   ",
      properties: [{ pid: "locality", v: ["Paris", "75001"] }],
    });
    assert.equal(result, "Paris, 75001");
  });
});

describe("scoreGeocodeResult", () => {
  it("scores designated address_point ACCEPT as 98 and auto-match eligible", () => {
    const res: MailwomanGeocodeResponse = {
      input: "1600 Pennsylvania Ave NW, Washington, DC 20500",
      lat: 38.8976763,
      lon: -77.0365298,
      resolution_tier: "address_point",
      epistemic_status: "designated",
      standardized: { action: "ACCEPT" },
    };
    const scored = scoreGeocodeResult(res);
    assert.equal(scored.score, 98);
    assert.equal(scored.autoMatchEligible, true);
  });

  it("disables automatic match when standardized.action is CONFIRM", () => {
    const res: MailwomanGeocodeResponse = {
      input: "10 Main St, Springfield",
      lat: 39.7817,
      lon: -89.6501,
      resolution_tier: "address_point",
      standardized: { action: "CONFIRM" },
    };
    const scored = scoreGeocodeResult(res);
    assert.equal(scored.score, 84);
    assert.equal(scored.autoMatchEligible, false);
  });

  it("penalizes unfollowed components and country contradictions", () => {
    const res: MailwomanGeocodeResponse = {
      input: "123 Fake St, Paris, US",
      lat: 48.8566,
      lon: 2.3522,
      resolution_tier: "street",
      unfollowed_components: [{ tag: "postcode", value: "99999", reason: "postcode_unfollowed" }],
      admin_coherence: { country: "contradicted" },
    };
    const scored = scoreGeocodeResult(res);
    assert.equal(scored.score, 55);
    assert.equal(scored.autoMatchEligible, false);
  });

  it("returns 0 for unresolved responses without coordinates", () => {
    const scored = scoreGeocodeResult({
      input: "???",
      lat: null,
      lon: null,
      resolution_tier: "unresolved",
    });
    assert.equal(scored.score, 0);
    assert.equal(scored.autoMatchEligible, false);
  });
});

describe("buildReconciliationCandidates", () => {
  it("produces deterministic IDs, caches records, and includes runner-up candidates up to limit", () => {
    const cache = new LRUCache<string, CachedAddressRecord>(100);
    const geocode: MailwomanGeocodeResponse = {
      input: "10 Downing St, London",
      lat: 51.5033635,
      lon: -0.1276248,
      resolution_tier: "address_point",
      epistemic_status: "designated",
      house_number: "10",
      street: "Downing Street",
      locality: "London",
      postcode: "SW1A 2AA",
      countryCode: "GB",
      standardized: {
        action: "ACCEPT",
        single_line: "10 DOWNING STREET, LONDON, SW1A 2AA",
        formatted: "10 DOWNING STREET\nLONDON\nSW1A 2AA",
        components: {
          house_number: "10",
          street: "DOWNING STREET",
          locality: "LONDON",
          postcode: "SW1A 2AA",
        },
        suggestions: [
          {
            label: "10A DOWNING STREET, LONDON, SW1A 2AA",
            formatted: "10A DOWNING STREET\nLONDON\nSW1A 2AA",
            basis: "address_point",
            reason: "alternate_suffix",
            score: 0.72,
          },
        ],
      },
      candidates: [
        {
          name: "London",
          tag: "locality",
          value: "London",
          placetype: "locality",
          lat: 42.9849,
          lon: -81.2453,
          countryCode: "CA",
          placeID: "wof:101735809",
          score: 0.5,
        },
        {
          name: "Excluded Place",
          tag: "locality",
          value: "Excluded",
          placetype: "locality",
          lat: 10,
          lon: 10,
          countryCode: "XX",
          placeID: null,
          score: 0.1,
          outsideScope: true,
        },
      ],
    };

    const candidates = buildReconciliationCandidates(geocode, cache, {
      limit: 3,
      matchThreshold: 85,
    });

    assert.equal(candidates.length, 3);
    assert.equal(candidates[0]?.match, true);
    assert.equal(candidates[0]?.name, "10 DOWNING STREET, LONDON, SW1A 2AA");
    assert.equal(candidates[1]?.match, false);
    assert.equal(candidates[1]?.name, "10A DOWNING STREET, LONDON, SW1A 2AA");
    assert.equal(candidates[2]?.match, false);
    assert.equal(candidates[2]?.name, "London, CA");

    // Deterministic ID check on second call.
    const repeat = buildReconciliationCandidates(geocode, cache, {
      limit: 1,
      matchThreshold: 85,
    });
    assert.equal(repeat[0]?.id, candidates[0]?.id);
    assert.equal(cache.get(candidates[0]!.id)?.postcode, "SW1A 2AA");
  });
});

describe("resolveConfig", () => {
  it("applies defaults, env vars, and CLI flags with CLI taking precedence", () => {
    const resolved = resolveConfig(
      ["--port", "9900", "--mailwoman-url", "http://127.0.0.1:8888/"],
      {
        HOST: "0.0.0.0",
        PORT: "9899",
        MAILWOMAN_URL: "http://ignored:9895",
        MAILWOMAN_API_KEY: "secret-token",
        CACHE_MAX_SIZE: "500",
      },
    );

    assert.equal(resolved.config.host, "0.0.0.0");
    assert.equal(resolved.config.port, 9900);
    assert.equal(resolved.config.mailwomanUrl, "http://127.0.0.1:8888");
    assert.equal(resolved.config.mailwomanApiKey, "secret-token");
    assert.equal(resolved.config.cacheMaxSize, 500);
  });

  it("rejects invalid configuration values", () => {
    assert.throws(() => resolveConfig(["--port", "70000"], {}));
    assert.throws(() => resolveConfig(["--mailwoman-url", "ftp://example.com"], {}));
    assert.throws(() => resolveConfig(["--match-threshold", "150"], {}));
  });
});
