import * as assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";

import { createReconciliationServer, type ReconciliationServerHandle } from "../src/server.js";
import type {
  ExtendResponse,
  MailwomanGeocodeResponse,
  ProposePropertiesResponse,
  ReconciliationBatchResponse,
  ReconciliationManifest,
  SuggestResponse,
} from "../src/types.js";

interface MockState {
  geocodeCalls: Array<{ address: string; include_standardized?: boolean; auth?: string }>;
  healthStatus: number;
  forceGeocodeError: boolean;
}

function createMockMailwoman(): { server: Server; state: MockState } {
  const state: MockState = {
    geocodeCalls: [],
    healthStatus: 200,
    forceGeocodeError: false,
  };

  const fixtures: Record<string, MailwomanGeocodeResponse> = {
    "1600 pennsylvania ave nw, washington, dc 20500": {
      input: "1600 Pennsylvania Ave NW, Washington, DC 20500",
      lat: 38.8976763,
      lon: -77.0365298,
      resolution_tier: "address_point",
      epistemic_status: "designated",
      uncertainty_m: 8.5,
      house_number: "1600",
      street: "Pennsylvania Ave NW",
      locality: "Washington",
      region: "DC",
      postcode: "20500",
      countryCode: "US",
      unit: null,
      coordinate_source: { source: "overture:NAD", release: "2026-10" },
      standardized: {
        action: "ACCEPT",
        basis: "address_point",
        single_line: "1600 PENNSYLVANIA AVE NW, WASHINGTON, DC 20500",
        formatted: "1600 PENNSYLVANIA AVE NW\nWASHINGTON DC 20500",
        components: {
          house_number: "1600",
          street: "PENNSYLVANIA AVE NW",
          locality: "WASHINGTON",
          region: "DC",
          postcode: "20500",
        },
      },
      candidates: [],
    },
    "221b baker st, london, nw1 6xe": {
      input: "221B Baker St, London, NW1 6XE",
      lat: 51.523767,
      lon: -0.1585557,
      resolution_tier: "interpolated",
      epistemic_status: "derived",
      uncertainty_m: 25,
      house_number: "221B",
      street: "Baker Street",
      locality: "London",
      region: "Greater London",
      postcode: "NW1 6XE",
      countryCode: "GB",
      unit: "Flat 2",
      coordinate_source: { source: "os:openuprn", release: "2026-11" },
      standardized: {
        action: "FIX",
        basis: "address_point",
        single_line: "221B BAKER STREET, LONDON, NW1 6XE",
        formatted: "221B BAKER STREET\nLONDON\nNW1 6XE",
      },
      candidates: [],
    },
  };

  const server = createServer(async (req, res) => {
    const url = req.url ?? "/";

    if (req.method === "GET" && url === "/health") {
      res.statusCode = state.healthStatus;
      res.setHeader("Content-Type", "application/json");
      if (state.healthStatus === 200) {
        res.end(JSON.stringify({ status: "ok", uptime_s: 42 }));
      } else {
        res.end(JSON.stringify({ status: "error" }));
      }
      return;
    }

    if (req.method === "POST" && url === "/geocode") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        address: string;
        include_standardized?: boolean;
      };

      const callRecord: MockState["geocodeCalls"][number] = {
        address: parsed.address,
        ...(parsed.include_standardized !== undefined
          ? { include_standardized: parsed.include_standardized }
          : {}),
        ...(typeof req.headers.authorization === "string"
          ? { auth: req.headers.authorization }
          : {}),
      };
      state.geocodeCalls.push(callRecord);

      if (state.forceGeocodeError) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "engine failure" }));
        return;
      }

      const key = parsed.address.trim().toLowerCase().replace(/,\s*(20500)$/, " $1");
      const match = fixtures[key];
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");

      if (match) {
        res.end(JSON.stringify(match));
      } else {
        const unresolved: MailwomanGeocodeResponse = {
          input: parsed.address,
          lat: null,
          lon: null,
          resolution_tier: "unresolved",
          epistemic_status: "unresolved",
          candidates: [],
        };
        res.end(JSON.stringify(unresolved));
      }
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  return { server, state };
}

describe("openrefine-mailwoman HTTP integration", () => {
  const mock = createMockMailwoman();
  let mockUrl = "";
  let bridge: ReconciliationServerHandle;
  let bridgeUrl = "";

  before(async () => {
    await new Promise<void>((resolve) => {
      mock.server.listen(0, "127.0.0.1", () => resolve());
    });
    const mockAddr = mock.server.address();
    assert.ok(mockAddr && typeof mockAddr === "object");
    mockUrl = `http://127.0.0.1:${mockAddr.port}`;

    bridge = createReconciliationServer({
      host: "127.0.0.1",
      port: 0,
      mailwomanUrl: mockUrl,
      mailwomanApiKey: "test-secret-key",
    });
    const started = await bridge.start();
    bridgeUrl = started.url;
  });

  after(async () => {
    await bridge.close();
    await new Promise<void>((resolve, reject) => {
      mock.server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("serves the W3C Reconciliation v0.2 service manifest with CORS headers", async () => {
    const res = await fetch(`${bridgeUrl}/reconcile`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);

    const manifest = (await res.json()) as ReconciliationManifest;
    assert.deepEqual(manifest.versions, ["0.2"]);
    assert.equal(manifest.name, "Mailwoman Address Geocoder");
    assert.equal(manifest.identifierSpace, "https://mailwoman.post/entity/");
    assert.equal(manifest.schemaSpace, "https://mailwoman.post/schema/");
    assert.deepEqual(manifest.defaultTypes, [{ id: "address", name: "Postal Address" }]);
    assert.equal(manifest.view.url, `${bridgeUrl}/view/{{id}}`);
    assert.equal(manifest.extend.propose_properties.service_url, bridgeUrl);
    assert.equal(manifest.extend.propose_properties.service_path, "/propose_properties");
    assert.equal(manifest.suggest.property.service_path, "/suggest/property");
    assert.equal(manifest.suggest.type.service_path, "/suggest/type");
  });

  it("supports JSONP callback on GET /reconcile and rejects unsafe callback names", async () => {
    const okRes = await fetch(`${bridgeUrl}/reconcile?callback=jQuery12345_6789`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("access-control-allow-origin"), "*");
    assert.match(okRes.headers.get("content-type") ?? "", /application\/javascript/);

    const body = await okRes.text();
    assert.ok(body.startsWith("/**/jQuery12345_6789("));
    assert.ok(body.endsWith(");"));
    const inner = JSON.parse(body.slice("/**/jQuery12345_6789(".length, -2)) as ReconciliationManifest;
    assert.deepEqual(inner.versions, ["0.2"]);

    const badRes = await fetch(`${bridgeUrl}/reconcile?callback=evil(1)`);
    assert.equal(badRes.status, 400);
  });

  it("answers OPTIONS CORS preflight with 204", async () => {
    const res = await fetch(`${bridgeUrl}/reconcile`, { method: "OPTIONS" });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("access-control-allow-methods") ?? "", /POST/);
  });

  it("reconciles batch form-urlencoded queries and extends reconciled IDs from cache without re-geocoding", async () => {
    mock.state.geocodeCalls.length = 0;

    const queries = {
      q0: {
        query: "1600 Pennsylvania Ave NW, Washington, DC",
        limit: 3,
        properties: [{ pid: "postcode", v: "20500" }],
      },
      q1: {
        query: "221B Baker St, London, NW1 6XE",
      },
      q2: {
        query: "Unresolvable Nowhere Address 999999",
      },
    };

    const form = new URLSearchParams({ queries: JSON.stringify(queries) });
    const recRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });

    assert.equal(recRes.status, 200);
    assert.equal(recRes.headers.get("access-control-allow-origin"), "*");
    const batch = (await recRes.json()) as ReconciliationBatchResponse;

    // Verify upstream Mailwoman request format and API key forwarding.
    assert.equal(mock.state.geocodeCalls.length, 3);
    for (const call of mock.state.geocodeCalls) {
      assert.equal(call.include_standardized, true);
      assert.equal(call.auth, "Bearer test-secret-key");
    }

    const q0Top = batch.q0?.result[0];
    assert.ok(q0Top);
    assert.equal(q0Top.name, "1600 PENNSYLVANIA AVE NW, WASHINGTON, DC 20500");
    assert.equal(q0Top.score, 98);
    assert.equal(q0Top.match, true);

    const q1Top = batch.q1?.result[0];
    assert.ok(q1Top);
    assert.equal(q1Top.name, "221B BAKER STREET, LONDON, NW1 6XE");
    assert.equal(q1Top.score, 88);
    assert.equal(q1Top.match, true);
    assert.deepEqual(q1Top.type, [{ id: "address", name: "Postal Address" }]);
    assert.deepEqual(batch.q2?.result, []);

    // Now reconcile the exact White House address via GET /reconcile?queries=...
    const getQueries = {
      wh: { query: "1600 Pennsylvania Ave NW, Washington, DC 20500" },
    };
    const getRecRes = await fetch(
      `${bridgeUrl}/reconcile?queries=${encodeURIComponent(JSON.stringify(getQueries))}`,
    );
    assert.equal(getRecRes.status, 200);
    const getBatch = (await getRecRes.json()) as ReconciliationBatchResponse;
    const whTop = getBatch.wh?.result[0];
    assert.ok(whTop);
    assert.equal(whTop.score, 98);
    assert.equal(whTop.match, true);

    const geocodeCallsBeforeExtend = mock.state.geocodeCalls.length;

    // Data Extension: pull coordinates, standardized address, components, and resolution_tier.
    const extendReq = {
      ids: [whTop.id, q1Top.id, "mw_missing_id"],
      properties: [
        { id: "latitude" },
        { id: "longitude" },
        { id: "lat" },
        { id: "lon" },
        { id: "postcode" },
        { id: "locality" },
        { id: "region" },
        { id: "country" },
        { id: "street" },
        { id: "house_number" },
        { id: "unit" },
        { id: "standardized" },
        { id: "resolution_tier" },
        { id: "epistemic_status" },
        { id: "uncertainty_m" },
        { id: "coordinate_source" },
      ],
    };

    const extendForm = new URLSearchParams({ extend: JSON.stringify(extendReq) });
    const extRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: extendForm.toString(),
    });
    assert.equal(extRes.status, 200);

    // Must not re-geocode during Data Extension!
    assert.equal(mock.state.geocodeCalls.length, geocodeCallsBeforeExtend);

    const extended = (await extRes.json()) as ExtendResponse;
    assert.equal(extended.meta.length, extendReq.properties.length);

    const whRow = extended.rows[whTop.id];
    assert.ok(whRow);
    assert.deepEqual(whRow.latitude, [{ float: 38.8976763 }]);
    assert.deepEqual(whRow.longitude, [{ float: -77.0365298 }]);
    assert.deepEqual(whRow.lat, [{ float: 38.8976763 }]);
    assert.deepEqual(whRow.lon, [{ float: -77.0365298 }]);
    assert.deepEqual(whRow.postcode, [{ str: "20500" }]);
    assert.deepEqual(whRow.locality, [{ str: "WASHINGTON" }]);
    assert.deepEqual(whRow.region, [{ str: "DC" }]);
    assert.deepEqual(whRow.country, [{ str: "US" }]);
    assert.deepEqual(whRow.street, [{ str: "PENNSYLVANIA AVE NW" }]);
    assert.deepEqual(whRow.house_number, [{ str: "1600" }]);
    assert.deepEqual(whRow.unit, []);
    assert.deepEqual(whRow.standardized, [{ str: "1600 PENNSYLVANIA AVE NW, WASHINGTON, DC 20500" }]);
    assert.deepEqual(whRow.resolution_tier, [{ str: "address_point" }]);
    assert.deepEqual(whRow.epistemic_status, [{ str: "designated" }]);
    assert.deepEqual(whRow.uncertainty_m, [{ float: 8.5 }]);
    assert.deepEqual(whRow.coordinate_source, [{ str: "overture:NAD" }]);

    const bakerRow = extended.rows[q1Top.id];
    assert.ok(bakerRow);
    assert.deepEqual(bakerRow.unit, [{ str: "Flat 2" }]);
    assert.deepEqual(bakerRow.resolution_tier, [{ str: "interpolated" }]);

    const missingRow = extended.rows.mw_missing_id;
    assert.ok(missingRow);
    assert.deepEqual(missingRow.latitude, []);
    assert.deepEqual(missingRow.standardized, []);

    // Verify /view/:id renders HTML card with OSM link for cached ID.
    const viewRes = await fetch(`${bridgeUrl}/view/${encodeURIComponent(whTop.id)}`);
    assert.equal(viewRes.status, 200);
    const html = await viewRes.text();
    assert.match(html, /1600 PENNSYLVANIA AVE NW/);
    assert.match(html, /openstreetmap\.org/);

    const missingViewRes = await fetch(`${bridgeUrl}/view/mw_missing_id`);
    assert.equal(missingViewRes.status, 404);
  });

  it("serves /propose_properties, /suggest/property, and /suggest/type", async () => {
    const propRes = await fetch(`${bridgeUrl}/propose_properties?type=address&limit=5`);
    assert.equal(propRes.status, 200);
    const proposed = (await propRes.json()) as ProposePropertiesResponse;
    assert.equal(proposed.type, "address");
    assert.equal(proposed.limit, 5);
    assert.equal(proposed.properties.length, 5);
    assert.deepEqual(proposed.properties[0], { id: "latitude", name: "Latitude" });

    const suggestPropRes = await fetch(`${bridgeUrl}/suggest/property?prefix=post`);
    assert.equal(suggestPropRes.status, 200);
    const suggestedProps = (await suggestPropRes.json()) as SuggestResponse;
    assert.ok(suggestedProps.result.some((item) => item.id === "postcode"));

    const suggestTypeRes = await fetch(`${bridgeUrl}/suggest/type?prefix=addr`);
    assert.equal(suggestTypeRes.status, 200);
    const suggestedTypes = (await suggestTypeRes.json()) as SuggestResponse;
    assert.deepEqual(suggestedTypes.result[0]?.id, "address");
  });

  it("reports healthy and degraded states on GET /health", async () => {
    mock.state.healthStatus = 200;
    const okRes = await fetch(`${bridgeUrl}/health`);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      status: string;
      upstream: { status: string; uptime_s: number };
      cache: { size: number; max_size: number };
    };
    assert.equal(okBody.status, "ok");
    assert.equal(okBody.upstream.status, "ok");
    assert.equal(okBody.upstream.uptime_s, 42);
    assert.ok(okBody.cache.size >= 1);

    mock.state.healthStatus = 503;
    const degradedRes = await fetch(`${bridgeUrl}/health`);
    assert.equal(degradedRes.status, 503);
    const degradedBody = (await degradedRes.json()) as { status: string };
    assert.equal(degradedBody.status, "degraded");
    mock.state.healthStatus = 200;
  });

  it("handles malformed payloads and upstream Mailwoman errors cleanly", async () => {
    // Malformed JSON in form field.
    const badJsonRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "queries=%7Bnot-json",
    });
    assert.equal(badJsonRes.status, 400);

    // Missing form parameter.
    const missingFieldRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "foo=bar",
    });
    assert.equal(missingFieldRes.status, 400);

    // Invalid extend structure.
    const badExtendRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ extend: JSON.stringify({ ids: "not-array", properties: [] }) }).toString(),
    });
    assert.equal(badExtendRes.status, 400);

    // Upstream Mailwoman HTTP 500 -> bridge returns 502.
    mock.state.forceGeocodeError = true;
    const upstreamErrRes = await fetch(`${bridgeUrl}/reconcile`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        queries: JSON.stringify({ q0: { query: "1600 Pennsylvania Ave NW" } }),
      }).toString(),
    });
    assert.equal(upstreamErrRes.status, 502);
    mock.state.forceGeocodeError = false;

    // Unknown route -> 404.
    const notFoundRes = await fetch(`${bridgeUrl}/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
  });
});
