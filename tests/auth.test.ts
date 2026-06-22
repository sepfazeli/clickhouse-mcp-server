import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  loadAuthConfig,
  checkTableAccess,
  getEffectiveRowLimit,
  filterColumnsForTable,
  AuthorizationError,
} from "../src/auth.js";
import type { AccessScope } from "../src/auth.js";

describe("loadAuthConfig", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.MCP_AUTH_SCOPES;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.MCP_AUTH_SCOPES;
    } else {
      process.env.MCP_AUTH_SCOPES = originalEnv;
    }
  });

  it("returns empty scopes when no env var", () => {
    delete process.env.MCP_AUTH_SCOPES;
    const config = loadAuthConfig();
    assert.equal(config.scopes.size, 0);
  });

  it("parses valid scope config", () => {
    process.env.MCP_AUTH_SCOPES = JSON.stringify({
      "key-1": {
        allowedTables: ["events", "users"],
        maxRowLimit: 500,
      },
    });
    const config = loadAuthConfig();
    assert.equal(config.scopes.size, 1);
    const scope = config.scopes.get("key-1")!;
    assert.deepEqual(scope.allowedTables, ["events", "users"]);
    assert.equal(scope.maxRowLimit, 500);
  });

  it("handles invalid JSON gracefully", () => {
    process.env.MCP_AUTH_SCOPES = "not-json";
    const config = loadAuthConfig();
    assert.equal(config.scopes.size, 0);
  });
});

describe("checkTableAccess", () => {
  it("passes with null scope", () => {
    assert.doesNotThrow(() => checkTableAccess(null, "anything"));
  });

  it("passes when table is in allowedTables", () => {
    const scope: AccessScope = { allowedTables: ["events", "users"] };
    assert.doesNotThrow(() => checkTableAccess(scope, "events"));
  });

  it("rejects when table not in allowedTables", () => {
    const scope: AccessScope = { allowedTables: ["events"] };
    assert.throws(() => checkTableAccess(scope, "secrets"), AuthorizationError);
  });

  it("rejects when table is in deniedTables", () => {
    const scope: AccessScope = { deniedTables: ["secrets"] };
    assert.throws(() => checkTableAccess(scope, "secrets"), AuthorizationError);
  });

  it("passes when table not in deniedTables", () => {
    const scope: AccessScope = { deniedTables: ["secrets"] };
    assert.doesNotThrow(() => checkTableAccess(scope, "events"));
  });
});

describe("getEffectiveRowLimit", () => {
  it("returns default with null scope", () => {
    assert.equal(getEffectiveRowLimit(null, 1000), 1000);
  });

  it("returns scope limit when lower", () => {
    const scope: AccessScope = { maxRowLimit: 100 };
    assert.equal(getEffectiveRowLimit(scope, 1000), 100);
  });

  it("returns default when scope limit is higher", () => {
    const scope: AccessScope = { maxRowLimit: 5000 };
    assert.equal(getEffectiveRowLimit(scope, 1000), 1000);
  });
});

describe("filterColumnsForTable", () => {
  it("returns all columns with null scope", () => {
    const cols = ["id", "name", "email"];
    assert.deepEqual(filterColumnsForTable(null, "users", cols), cols);
  });

  it("filters to allowed columns", () => {
    const scope: AccessScope = {
      allowedColumns: new Map([["users", ["id", "name"]]]),
    };
    assert.deepEqual(
      filterColumnsForTable(scope, "users", ["id", "name", "email"]),
      ["id", "name"]
    );
  });

  it("returns all columns for unlisted table", () => {
    const scope: AccessScope = {
      allowedColumns: new Map([["other", ["id"]]]),
    };
    assert.deepEqual(
      filterColumnsForTable(scope, "users", ["id", "name"]),
      ["id", "name"]
    );
  });
});
