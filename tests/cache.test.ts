import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { QueryCache } from "../src/cache.js";

describe("QueryCache", () => {
  it("returns null for cache miss", () => {
    const cache = new QueryCache();
    assert.equal(cache.get("SELECT 1"), null);
  });

  it("returns data for cache hit", () => {
    const cache = new QueryCache();
    const data = [{ id: 1 }];
    cache.set("SELECT 1", data);
    assert.deepEqual(cache.get("SELECT 1"), data);
  });

  it("expires entries after TTL", async () => {
    const cache = new QueryCache(50);
    cache.set("SELECT 1", [{ id: 1 }]);
    assert.notEqual(cache.get("SELECT 1"), null);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(cache.get("SELECT 1"), null);
  });

  it("evicts oldest entry when full", () => {
    const cache = new QueryCache(60000);
    for (let i = 0; i < 101; i++) {
      cache.set(`SELECT ${i}`, [{ i }]);
    }
    assert.equal(cache.get("SELECT 0"), null);
    assert.notEqual(cache.get("SELECT 100"), null);
  });

  it("clears all entries", () => {
    const cache = new QueryCache();
    cache.set("q1", [{ a: 1 }]);
    cache.set("q2", [{ b: 2 }]);
    assert.equal(cache.size, 2);
    cache.clear();
    assert.equal(cache.size, 0);
  });

  it("reports correct stats", () => {
    const cache = new QueryCache(5000);
    cache.set("q1", [{ a: 1 }]);
    const stats = cache.stats();
    assert.equal(stats.entries, 1);
    assert.equal(stats.maxEntries, 100);
    assert.equal(stats.ttlMs, 5000);
  });
});
