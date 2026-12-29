// SPDX-FileCopyrightText: Sister Software
// SPDX-License-Identifier: MIT

import * as assert from "node:assert/strict"
import { describe, it } from "node:test"

import { LRUCache } from "../src/cache.js"

void describe("LRUCache", () => {
	void it("stores, retrieves, and evicts the least recently used entry", () => {
		const cache = new LRUCache<string, number>(2)
		cache.set("a", 1)
		cache.set("b", 2)
		assert.equal(cache.size, 2)

		// Promote "a" so "b" becomes least recently used.
		assert.equal(cache.get("a"), 1)

		cache.set("c", 3)
		assert.equal(cache.size, 2)
		assert.equal(cache.has("b"), false)
		assert.equal(cache.get("a"), 1)
		assert.equal(cache.get("c"), 3)
	})

	void it("updates existing keys without exceeding maxSize", () => {
		const cache = new LRUCache<string, string>(2)
		cache.set("k1", "v1")
		cache.set("k2", "v2")
		cache.set("k1", "v1-updated")
		cache.set("k3", "v3")

		assert.equal(cache.size, 2)
		assert.equal(cache.get("k1"), "v1-updated")
		assert.equal(cache.get("k2"), undefined)
		assert.equal(cache.get("k3"), "v3")
	})

	void it("rejects non-positive or non-integer capacities", () => {
		assert.throws(() => new LRUCache(0), RangeError)
		assert.throws(() => new LRUCache(-5), RangeError)
		assert.throws(() => new LRUCache(1.5), RangeError)
	})
})
