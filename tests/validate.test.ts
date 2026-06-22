import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateReadOnly, enforceRowLimit, QueryValidationError } from "../src/validate.js";

describe("validateReadOnly", () => {
  it("allows simple SELECT", () => {
    assert.doesNotThrow(() => validateReadOnly("SELECT 1"));
  });

  it("allows SELECT with FROM", () => {
    assert.doesNotThrow(() => validateReadOnly("SELECT * FROM users LIMIT 10"));
  });

  it("allows WITH (CTE)", () => {
    assert.doesNotThrow(() =>
      validateReadOnly("WITH t AS (SELECT 1) SELECT * FROM t")
    );
  });

  it("allows SHOW", () => {
    assert.doesNotThrow(() => validateReadOnly("SHOW TABLES"));
  });

  it("allows DESCRIBE", () => {
    assert.doesNotThrow(() => validateReadOnly("DESCRIBE TABLE users"));
  });

  it("allows EXISTS", () => {
    assert.doesNotThrow(() => validateReadOnly("EXISTS TABLE users"));
  });

  it("allows EXPLAIN", () => {
    assert.doesNotThrow(() => validateReadOnly("EXPLAIN SELECT 1"));
  });

  it("rejects INSERT", () => {
    assert.throws(
      () => validateReadOnly("INSERT INTO users VALUES (1, 'test')"),
      QueryValidationError
    );
  });

  it("rejects DROP TABLE", () => {
    assert.throws(
      () => validateReadOnly("DROP TABLE users"),
      QueryValidationError
    );
  });

  it("rejects ALTER TABLE", () => {
    assert.throws(
      () => validateReadOnly("ALTER TABLE users ADD COLUMN age Int32"),
      QueryValidationError
    );
  });

  it("rejects CREATE TABLE", () => {
    assert.throws(
      () => validateReadOnly("CREATE TABLE test (id Int32) ENGINE = Memory"),
      QueryValidationError
    );
  });

  it("rejects DELETE", () => {
    assert.throws(
      () => validateReadOnly("DELETE FROM users WHERE id = 1"),
      QueryValidationError
    );
  });

  it("rejects TRUNCATE", () => {
    assert.throws(
      () => validateReadOnly("TRUNCATE TABLE users"),
      QueryValidationError
    );
  });

  it("rejects multi-statement with semicolons", () => {
    assert.throws(
      () => validateReadOnly("SELECT 1; DROP TABLE users"),
      QueryValidationError
    );
  });

  it("allows trailing semicolon on single statement", () => {
    assert.doesNotThrow(() => validateReadOnly("SELECT 1;"));
  });

  it("rejects UPDATE", () => {
    assert.throws(
      () => validateReadOnly("UPDATE users SET name = 'x' WHERE id = 1"),
      QueryValidationError
    );
  });

  it("strips line comments and still validates", () => {
    assert.doesNotThrow(() =>
      validateReadOnly("-- this is a comment\nSELECT 1")
    );
  });

  it("strips block comments and still validates", () => {
    assert.doesNotThrow(() =>
      validateReadOnly("/* comment */ SELECT 1")
    );
  });

  it("rejects dangerous keywords hidden in line comments followed by real statement", () => {
    assert.throws(
      () => validateReadOnly("SELECT 1; -- harmless\nDROP TABLE users"),
      QueryValidationError
    );
  });

  it("detects DROP TABLE inside a SELECT/CTE context", () => {
    assert.throws(
      () =>
        validateReadOnly(
          "WITH t AS (SELECT 1) SELECT 1; DROP TABLE users"
        ),
      QueryValidationError
    );
  });

  it("rejects GRANT", () => {
    assert.throws(
      () => validateReadOnly("GRANT SELECT ON default.* TO readonly_user"),
      QueryValidationError
    );
  });

  it("rejects SYSTEM", () => {
    assert.throws(
      () => validateReadOnly("SYSTEM RELOAD DICTIONARIES"),
      QueryValidationError
    );
  });

  it("rejects KILL", () => {
    assert.throws(
      () => validateReadOnly("KILL QUERY WHERE query_id = 'abc'"),
      QueryValidationError
    );
  });

  it("is case-insensitive for keyword detection", () => {
    assert.throws(
      () => validateReadOnly("insert INTO users VALUES (1)"),
      QueryValidationError
    );
  });
});

describe("enforceRowLimit", () => {
  it("appends LIMIT 1000 when none present", () => {
    const result = enforceRowLimit("SELECT * FROM users");
    assert.equal(result, "SELECT * FROM users LIMIT 1000");
  });

  it("keeps existing LIMIT if under max", () => {
    const result = enforceRowLimit("SELECT * FROM users LIMIT 50");
    assert.equal(result, "SELECT * FROM users LIMIT 50");
  });

  it("rejects LIMIT above max", () => {
    assert.throws(
      () => enforceRowLimit("SELECT * FROM users LIMIT 5000"),
      QueryValidationError
    );
  });

  it("respects custom max rows", () => {
    const result = enforceRowLimit("SELECT * FROM users", 100);
    assert.equal(result, "SELECT * FROM users LIMIT 100");
  });

  it("rejects LIMIT above custom max", () => {
    assert.throws(
      () => enforceRowLimit("SELECT * FROM users LIMIT 200", 100),
      QueryValidationError
    );
  });

  it("allows LIMIT exactly at max", () => {
    const result = enforceRowLimit("SELECT * FROM users LIMIT 1000");
    assert.equal(result, "SELECT * FROM users LIMIT 1000");
  });

  it("handles queries with comments before appending limit", () => {
    const result = enforceRowLimit("SELECT * FROM users -- get all");
    assert.equal(result, "SELECT * FROM users -- get all LIMIT 1000");
  });
});
