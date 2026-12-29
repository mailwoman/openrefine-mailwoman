#!/usr/bin/env node
// SPDX-FileCopyrightText: Sister Software
// SPDX-License-Identifier: MIT

import { resolveConfig } from "./config.js"
import { createReconciliationServer, PACKAGE_VERSION } from "./server.js"

const HELP_TEXT = `openrefine-mailwoman v${PACKAGE_VERSION}

W3C Reconciliation Service API v0.2 bridge connecting OpenRefine to a self-hosted Mailwoman server.

Usage:
  openrefine-mailwoman [options]

Options:
  --host <host>              Bind host (env: HOST, default: 127.0.0.1)
  -p, --port <port>          Bind port (env: PORT, default: 9896)
  --mailwoman-url <url>      Mailwoman base URL (env: MAILWOMAN_URL, default: http://localhost:9895)
  --api-key <token>          Optional Bearer token for Mailwoman (env: MAILWOMAN_API_KEY)
  --public-url <url>         External URL advertised in manifest (env: PUBLIC_URL)
  --cache-size <n>           LRU cache capacity for Data Extension (env: CACHE_MAX_SIZE, default: 10000)
  --match-threshold <0-100>  Minimum score for automatic match=true (env: MATCH_THRESHOLD, default: 85)
  --timeout-ms <ms>          Upstream request timeout in ms (env: REQUEST_TIMEOUT_MS, default: 15000)
  --concurrency <n>          Max parallel /geocode calls per batch (env: CONCURRENCY, default: 8)
  --service-name <name>      Service name shown in OpenRefine (env: SERVICE_NAME)
  -v, --version              Print version and exit
  -h, --help                 Print help and exit

OpenRefine setup:
  Add Standard Service -> http://127.0.0.1:9896/reconcile
`

async function main(): Promise<void> {
	let parsed

	try {
		parsed = resolveConfig(process.argv.slice(2), process.env)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		process.stderr.write(`Configuration error: ${message}\n`)
		process.exitCode = 1

		return
	}

	if (parsed.showHelp) {
		process.stdout.write(HELP_TEXT)

		return
	}

	if (parsed.showVersion) {
		process.stdout.write(`${PACKAGE_VERSION}\n`)

		return
	}

	const handle = createReconciliationServer(parsed.config)
	const { url } = await handle.start()

	process.stdout.write(
		`openrefine-mailwoman v${PACKAGE_VERSION} listening on ${url}/reconcile -> ${parsed.config.mailwomanUrl}\n`
	)

	let shuttingDown = false

	const shutdown = async (signal: string): Promise<void> => {
		if (shuttingDown) {
			return
		}

		shuttingDown = true
		process.stdout.write(`Received ${signal}, shutting down...\n`)
		await handle.close()
		process.exit(0)
	}

	process.on("SIGINT", () => void shutdown("SIGINT"))
	process.on("SIGTERM", () => void shutdown("SIGTERM"))
}

main().catch((error) => {
	const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
	process.stderr.write(`${message}\n`)
	process.exitCode = 1
})
