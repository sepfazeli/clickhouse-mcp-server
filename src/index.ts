import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getClient, getConfig, runQuery, closeClient } from "./clickhouse.js";
import {
  validateReadOnly,
  enforceRowLimit,
  QueryValidationError,
} from "./validate.js";

const server = new McpServer({
  name: "clickhouse-mcp-server",
  version: "1.0.0",
});

const config = getConfig();

server.registerTool("list_tables", {
  title: "List Tables",
  description:
    "List all tables in the connected ClickHouse database with their engine type and row count.",
  annotations: { readOnlyHint: true, destructiveHint: false },
}, async () => {
  try {
    const client = getClient(config);
    const rows = await runQuery(
      client,
      `SELECT
        name,
        engine,
        total_rows,
        formatReadableSize(total_bytes) AS size
      FROM system.tables
      WHERE database = '${config.database}'
      ORDER BY name`
    );

    if (rows.length === 0) {
      return {
        content: [
          {
            type: "text" as const,
            text: `No tables found in database "${config.database}".`,
          },
        ],
      };
    }

    const table = rows
      .map(
        (r) =>
          `${r.name} (engine: ${r.engine}, rows: ${r.total_rows ?? "N/A"}, size: ${r.size ?? "N/A"})`
      )
      .join("\n");

    return {
      content: [{ type: "text" as const, text: table }],
    };
  } catch (err) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Error listing tables: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      isError: true,
    };
  }
});

server.registerTool(
  "run_query",
  {
    title: "Run Query",
    description:
      "Execute a read-only SQL query against ClickHouse. Only SELECT, WITH (CTE), SHOW, DESCRIBE, EXISTS, and EXPLAIN statements are allowed. A maximum row limit of 1000 is enforced.",
    inputSchema: {
      query: z
        .string()
        .describe("The SQL query to execute. Must be a read-only statement."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ query }) => {
    try {
      validateReadOnly(query);
      const limitedQuery = enforceRowLimit(query);

      const client = getClient(config);
      const rows = await runQuery(client, limitedQuery);

      if (rows.length === 0) {
        return {
          content: [{ type: "text" as const, text: "Query returned no results." }],
        };
      }

      return {
        content: [
          { type: "text" as const, text: JSON.stringify(rows, null, 2) },
        ],
      };
    } catch (err) {
      const message =
        err instanceof QueryValidationError
          ? `Validation error: ${err.message}`
          : `Query error: ${err instanceof Error ? err.message : String(err)}`;

      return {
        content: [{ type: "text" as const, text: message }],
        isError: true,
      };
    }
  }
);

server.registerTool(
  "describe_table",
  {
    title: "Describe Table",
    description:
      "Get the schema of a specific ClickHouse table: column names, types, default expressions, and a sample of up to 3 rows.",
    inputSchema: {
      table: z.string().describe("The table name to describe."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ table }) => {
    const safeTable = table.replace(/[^a-zA-Z0-9_]/g, "");
    if (safeTable !== table) {
      return {
        content: [
          {
            type: "text" as const,
            text: "Validation error: Table name contains invalid characters. Only alphanumeric and underscores are allowed.",
          },
        ],
        isError: true,
      };
    }

    try {
      const client = getClient(config);

      const columns = await runQuery(
        client,
        `SELECT name, type, default_kind, default_expression, comment
         FROM system.columns
         WHERE database = '${config.database}' AND table = '${safeTable}'
         ORDER BY position`
      );

      if (columns.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Table "${safeTable}" not found in database "${config.database}".`,
            },
          ],
          isError: true,
        };
      }

      const schemaText = columns
        .map((c) => {
          let line = `${c.name}: ${c.type}`;
          if (c.default_expression) line += ` (default: ${c.default_expression})`;
          if (c.comment) line += ` — ${c.comment}`;
          return line;
        })
        .join("\n");

      let sampleText = "";
      try {
        const sample = await runQuery(
          client,
          `SELECT * FROM ${safeTable} LIMIT 3`
        );
        if (sample.length > 0) {
          sampleText = "\n\nSample rows:\n" + JSON.stringify(sample, null, 2);
        }
      } catch {
        sampleText = "\n\n(Could not fetch sample rows)";
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Table: ${safeTable}\n\nColumns:\n${schemaText}${sampleText}`,
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Error describing table: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.on("SIGINT", async () => {
    await closeClient();
    await server.close();
    process.exit(0);
  });
}

main();
