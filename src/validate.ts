const FORBIDDEN_KEYWORDS = [
  "INSERT",
  "UPDATE",
  "DELETE",
  "DROP",
  "CREATE",
  "ALTER",
  "TRUNCATE",
  "RENAME",
  "GRANT",
  "REVOKE",
  "ATTACH",
  "DETACH",
  "OPTIMIZE",
  "KILL",
  "SYSTEM",
  "SET",
  "EXCHANGE",
  "MOVE",
];

const MAX_ROWS = 1000;

export class QueryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryValidationError";
  }
}

function stripComments(query: string): string {
  let result = query.replace(/--.*$/gm, " ");
  result = result.replace(/\/\*[\s\S]*?\*\//g, " ");
  return result;
}

export function validateReadOnly(query: string): void {
  const stripped = stripComments(query);

  if (stripped.includes(";")) {
    const statements = stripped
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (statements.length > 1) {
      throw new QueryValidationError(
        "Multi-statement queries are not allowed. Send one SELECT at a time."
      );
    }
  }

  const normalized = stripped.replace(/\s+/g, " ").trim().toUpperCase();

  if (!normalized.startsWith("SELECT") && !normalized.startsWith("WITH") && !normalized.startsWith("SHOW") && !normalized.startsWith("DESCRIBE") && !normalized.startsWith("EXISTS") && !normalized.startsWith("EXPLAIN")) {
    throw new QueryValidationError(
      "Only SELECT, WITH (CTE), SHOW, DESCRIBE, EXISTS, and EXPLAIN queries are allowed."
    );
  }

  for (const keyword of FORBIDDEN_KEYWORDS) {
    const pattern = new RegExp(`\\b${keyword}\\b`, "i");
    if (normalized.startsWith("WITH") || normalized.startsWith("SELECT")) {
      const dangerousPattern = new RegExp(
        `\\b${keyword}\\s+(INTO|TABLE|DATABASE|VIEW|INDEX|USER|ROLE|COLUMN|MATERIALIZED)\\b`,
        "i"
      );
      if (dangerousPattern.test(stripped)) {
        throw new QueryValidationError(
          `Forbidden operation detected: ${keyword}. Only read-only queries are allowed.`
        );
      }
    } else if (pattern.test(normalized)) {
      throw new QueryValidationError(
        `Forbidden keyword detected: ${keyword}. Only read-only queries are allowed.`
      );
    }
  }
}

export function enforceRowLimit(query: string, maxRows: number = MAX_ROWS): string {
  const stripped = stripComments(query);
  const normalized = stripped.replace(/\s+/g, " ").trim();

  const hasLimit = /\bLIMIT\s+\d+/i.test(normalized);
  if (hasLimit) {
    const match = normalized.match(/\bLIMIT\s+(\d+)/i);
    if (match) {
      const limit = parseInt(match[1], 10);
      if (limit > maxRows) {
        throw new QueryValidationError(
          `Row limit exceeds maximum of ${maxRows}. Reduce your LIMIT clause.`
        );
      }
    }
    return query;
  }

  return `${query.trimEnd()} LIMIT ${maxRows}`;
}
