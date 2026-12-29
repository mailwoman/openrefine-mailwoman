// SPDX-FileCopyrightText: Sister Software
// SPDX-License-Identifier: MIT

export { LRUCache } from "./cache.js"
export { DEFAULT_CONFIG, resolveConfig, type BridgeConfig, type ParsedCLIResult } from "./config.js"
export { MailwomanClient, MailwomanUpstreamError, type MailwomanClientOptions } from "./mailwoman.js"

export {
	buildExtendResponse,
	DEFAULT_TYPES,
	EXTEND_PROPERTIES,
	lookupProperty,
	proposeProperties,
	suggestProperties,
	suggestTypes,
	type ExtendPropertyDefinition,
} from "./properties.js"

export {
	buildReconciliationCandidates,
	composeAddressQuery,
	deterministicAddressId,
	reconcileBatch,
	scoreGeocodeResult,
} from "./reconcile.js"

export {
	buildManifest,
	createReconciliationServer,
	PACKAGE_VERSION,
	type ReconciliationServerHandle,
} from "./server.js"

export type * from "./types.js"
