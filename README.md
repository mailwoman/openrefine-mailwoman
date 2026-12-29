# openrefine-mailwoman

Zero-dependency **W3C Reconciliation Service API v0.2** bridge connecting [OpenRefine](https://openrefine.org) to a self-hosted [Mailwoman](https://mailwoman.post) geocoder. Reconcile, standardize, and geocode address tables directly inside OpenRefine with no OpenRefine plugins required.

## Features

- **Zero runtime dependencies** — runs on Node.js 22+ / 24+ using `node:http` and built-in `fetch`.
- **Full W3C Reconciliation Service API v0.2** — service manifest (`GET /reconcile`), CORS + JSONP `?callback=...` support, batch reconciliation (`POST` and `GET`), Data Extension (`extend` + `GET /propose_properties`), and Suggest endpoints (`/suggest/property`, `/suggest/type`).
- **One-click Data Extension in OpenRefine** — click **Edit column → Add columns from reconciled values** to append `latitude`, `longitude`, `standardized`, `house_number`, `street`, `unit`, `locality`, `region`, `postcode`, `country`, `resolution_tier`, `epistemic_status`, `uncertainty_m`, and `coordinate_source`.
- **Bounded in-memory LRU cache** — Data Extension reads coordinates and canonical components from the reconciled result cache without re-geocoding.

## Quick start

1. Start your self-hosted Mailwoman server (defaults to `http://localhost:9895`):

   ```bash
   mailwoman serve
   ```

2. Run `openrefine-mailwoman`:

   ```bash
   npx openrefine-mailwoman
   ```

   Or install globally:

   ```bash
   npm install -g openrefine-mailwoman
   openrefine-mailwoman
   ```

   By default the bridge listens on `http://127.0.0.1:9896` and forwards reconciliation requests to `http://localhost:9895`.

## Using with OpenRefine

1. Open your address dataset in [OpenRefine](https://openrefine.org).
2. Click the dropdown menu on your address column and choose **Reconcile → Start reconciling…**
3. Click **Add Standard Service…** in the bottom-left corner of the dialog.
4. Enter the reconciliation endpoint URL:

   ```text
   http://127.0.0.1:9896/reconcile
   ```

5. Click **Add Service**, select **Mailwoman Address Geocoder**, choose the **Postal Address** type, and click **Start Reconciling**.
   - If your table splits components across multiple columns (for example, `Street`, `City`, `Postal Code`), map the extra columns under **Also use relevant details from other columns** — the bridge combines them into the address sent to Mailwoman.
6. After reconciliation finishes, click the reconciled column dropdown and choose **Edit column → Add columns from reconciled values…**
7. Select any combination of proposed properties (`Latitude`, `Longitude`, `Standardized Address`, `Postal Code`, `Locality`, `Region`, `Country`, `Street`, `House Number`, `Resolution Tier`, etc.) and click **OK**.

## Configuration

Every option can be passed via environment variable or CLI flag (CLI flags take precedence):

| Environment variable | CLI flag            | Default                      | Description                                                           |
| -------------------- | ------------------- | ---------------------------- | --------------------------------------------------------------------- |
| `HOST`               | `--host`            | `127.0.0.1`                  | Bind address                                                          |
| `PORT`               | `-p`, `--port`      | `9896`                       | Listen port                                                           |
| `MAILWOMAN_URL`      | `--mailwoman-url`   | `http://localhost:9895`      | Base URL of your Mailwoman HTTP server                                |
| `MAILWOMAN_API_KEY`  | `--api-key`         | _(unset)_                    | Optional Bearer token sent in `Authorization` header                  |
| `PUBLIC_URL`         | `--public-url`      | _(inferred from `Host`)_     | External origin advertised in the W3C manifest behind a reverse proxy |
| `CACHE_MAX_SIZE`     | `--cache-size`      | `10000`                      | Maximum reconciled records kept in the LRU cache for Data Extension   |
| `MATCH_THRESHOLD`    | `--match-threshold` | `85`                         | Minimum score (`0–100`) to set `match: true` automatically            |
| `REQUEST_TIMEOUT_MS` | `--timeout-ms`      | `15000`                      | Per-request timeout when calling Mailwoman `/geocode`                 |
| `CONCURRENCY`        | `--concurrency`     | `8`                          | Maximum parallel `/geocode` calls per reconciliation batch            |
| `SERVICE_NAME`       | `--service-name`    | `Mailwoman Address Geocoder` | Display name shown in OpenRefine                                      |

## HTTP endpoints

| Method & Path                   | Purpose                                                                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reconcile`                | W3C v0.2 service manifest (supports JSONP `?callback=...`)                                                                                |
| `POST /reconcile`               | Batch reconciliation (`queries=<JSON>`) or Data Extension (`extend=<JSON>`) via `application/x-www-form-urlencoded` or `application/json` |
| `GET /reconcile?queries=<JSON>` | Batch reconciliation via query string (supports JSONP)                                                                                    |
| `GET /reconcile?extend=<JSON>`  | Data Extension via query string (supports JSONP)                                                                                          |
| `GET /propose_properties`       | Proposed Data Extension columns for `address` entities                                                                                    |
| `GET /suggest/property`         | Property autocomplete for OpenRefine's column picker                                                                                      |
| `GET /suggest/type`             | Type autocomplete (`address`)                                                                                                             |
| `GET /view/:id`                 | HTML detail card with OpenStreetMap link for a cached reconciled address                                                                  |
| `GET /health`                   | Liveness and upstream Mailwoman `/health` status (`200` healthy, `503` degraded)                                                          |

## Docker

Run Mailwoman and the OpenRefine bridge together using Docker Compose:

```bash
docker compose up --build
```

Then point OpenRefine's **Add Standard Service…** dialog to `http://127.0.0.1:9896/reconcile`.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

MIT — Copyright (c) 2026 Teffen Ellis. See [LICENSE](./LICENSE).
