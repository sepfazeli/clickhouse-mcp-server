import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getClient, getConfig, runQuery, closeClient } from "./clickhouse.js";
import {
  validateReadOnly,
  enforceRowLimit,
  QueryValidationError,
} from "./validate.js";
import { loadAuthConfig, resolveScope, checkTableAccess, getEffectiveRowLimit, AuthorizationError } from "./auth.js";
import { QueryCache } from "./cache.js";
import { Logger } from "./logger.js";

const config = getConfig();
const authConfig = loadAuthConfig();
const scope = resolveScope(authConfig);
const cache = new QueryCache(
  parseInt(process.env.CACHE_TTL_MS || "60000", 10)
);
const logger = new Logger();

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "clickhouse-mcp-server",
    version: "1.0.0",
  });

  registerTools(server);
  return server;
}

function registerTools(server: McpServer): void {
  server.registerTool("list_tables", {
    title: "List Tables",
    description:
      "List all tables in the connected ClickHouse database with their engine type and row count.",
    annotations: { readOnlyHint: true, destructiveHint: false },
  }, async () => {
    const start = Date.now();
    logger.toolCall("list_tables");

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

      const filtered = scope?.allowedTables
        ? rows.filter((r) => scope.allowedTables!.includes(r.name as string))
        : scope?.deniedTables
          ? rows.filter((r) => !scope.deniedTables!.includes(r.name as string))
          : rows;

      logger.queryExec("list_tables", Date.now() - start, filtered.length, false);

      if (filtered.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `No tables found in database "${config.database}".`,
            },
          ],
        };
      }

      const table = filtered
        .map(
          (r) =>
            `${r.name} (engine: ${r.engine}, rows: ${r.total_rows ?? "N/A"}, size: ${r.size ?? "N/A"})`
        )
        .join("\n");

      return {
        content: [{ type: "text" as const, text: table }],
      };
    } catch (err) {
      logger.queryError("list_tables", err instanceof Error ? err.message : String(err), Date.now() - start);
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
        "Execute a read-only SQL query against ClickHouse. Only SELECT, WITH (CTE), SHOW, DESCRIBE, EXISTS, and EXPLAIN statements are allowed. Results are cached for 60s. A maximum row limit of 1000 is enforced (or lower if scoped).",
      inputSchema: {
        query: z
          .string()
          .describe("The SQL query to execute. Must be a read-only statement."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ query }) => {
      const start = Date.now();
      logger.toolCall("run_query", { query: query.slice(0, 200) });

      try {
        validateReadOnly(query);

        const effectiveLimit = getEffectiveRowLimit(scope, 1000);
        const limitedQuery = enforceRowLimit(query, effectiveLimit);

        const cached = cache.get(limitedQuery);
        if (cached) {
          logger.queryExec(limitedQuery, Date.now() - start, cached.length, true);
          return {
            content: [
              { type: "text" as const, text: JSON.stringify(cached, null, 2) },
            ],
          };
        }

        const client = getClient(config);
        const rows = await runQuery(client, limitedQuery);
        cache.set(limitedQuery, rows);

        logger.queryExec(limitedQuery, Date.now() - start, rows.length, false);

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
            : err instanceof AuthorizationError
              ? `Authorization error: ${err.message}`
              : `Query error: ${err instanceof Error ? err.message : String(err)}`;

        logger.queryError(query, message, Date.now() - start);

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
      const start = Date.now();
      logger.toolCall("describe_table", { table });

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
        checkTableAccess(scope, safeTable);
      } catch (err) {
        return {
          content: [
            {
              type: "text" as const,
              text: err instanceof Error ? err.message : String(err),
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

        logger.queryExec(`describe_table:${safeTable}`, Date.now() - start, columns.length, false);

        return {
          content: [
            {
              type: "text" as const,
              text: `Table: ${safeTable}\n\nColumns:\n${schemaText}${sampleText}`,
            },
          ],
        };
      } catch (err) {
        logger.queryError(`describe_table:${safeTable}`, err instanceof Error ? err.message : String(err), Date.now() - start);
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

  server.registerTool(
    "aggregate",
    {
      title: "Aggregate",
      description:
        "Build and run a time-windowed aggregation query without writing raw SQL. Specify a table, metric column, aggregation function, and optional time column with interval for grouping.",
      inputSchema: {
        table: z.string().describe("Table name to aggregate from."),
        metric: z.string().describe("Column to aggregate (e.g. 'revenue', 'count')."),
        func: z
          .enum(["sum", "avg", "min", "max", "count", "uniq", "median", "quantile"])
          .describe("Aggregation function."),
        timeColumn: z
          .string()
          .optional()
          .describe("Date/DateTime column to group by time window. Omit for a single aggregate."),
        interval: z
          .enum(["minute", "hour", "day", "week", "month"])
          .optional()
          .describe("Time bucketing interval. Required if timeColumn is set."),
        filter: z
          .string()
          .optional()
          .describe("Optional WHERE clause condition (without the WHERE keyword)."),
        groupBy: z
          .string()
          .optional()
          .describe("Optional additional column to group by."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ table, metric, func, timeColumn, interval, filter, groupBy }) => {
      const start = Date.now();
      logger.toolCall("aggregate", { table, metric, func });

      const safeTable = table.replace(/[^a-zA-Z0-9_]/g, "");
      if (safeTable !== table) {
        return {
          content: [{ type: "text" as const, text: "Validation error: Invalid table name." }],
          isError: true,
        };
      }

      const safeMetric = metric.replace(/[^a-zA-Z0-9_]/g, "");
      if (safeMetric !== metric) {
        return {
          content: [{ type: "text" as const, text: "Validation error: Invalid metric column name." }],
          isError: true,
        };
      }

      try {
        checkTableAccess(scope, safeTable);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        };
      }

      const aggExpr = func === "median"
        ? `median(${safeMetric})`
        : func === "quantile"
          ? `quantile(0.95)(${safeMetric})`
          : `${func}(${safeMetric})`;

      let selectParts: string[] = [];
      let groupParts: string[] = [];

      if (timeColumn && interval) {
        const safeTimeCol = timeColumn.replace(/[^a-zA-Z0-9_]/g, "");
        const intervalFn = interval === "minute" ? "toStartOfMinute"
          : interval === "hour" ? "toStartOfHour"
          : interval === "day" ? "toDate"
          : interval === "week" ? "toStartOfWeek"
          : "toStartOfMonth";

        selectParts.push(`${intervalFn}(${safeTimeCol}) AS period`);
        groupParts.push("period");
      }

      if (groupBy) {
        const safeGroupBy = groupBy.replace(/[^a-zA-Z0-9_]/g, "");
        selectParts.push(safeGroupBy);
        groupParts.push(safeGroupBy);
      }

      selectParts.push(`${aggExpr} AS value`);

      let query = `SELECT ${selectParts.join(", ")} FROM ${safeTable}`;

      if (filter) {
        validateReadOnly(`SELECT 1 FROM t WHERE ${filter}`);
        query += ` WHERE ${filter}`;
      }

      if (groupParts.length > 0) {
        query += ` GROUP BY ${groupParts.join(", ")}`;
        if (timeColumn) query += ` ORDER BY period`;
      }

      const effectiveLimit = getEffectiveRowLimit(scope, 1000);
      query += ` LIMIT ${effectiveLimit}`;

      try {
        const cached = cache.get(query);
        if (cached) {
          logger.queryExec(query, Date.now() - start, cached.length, true);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(cached, null, 2) }],
          };
        }

        const client = getClient(config);
        const rows = await runQuery(client, query);
        cache.set(query, rows);

        logger.queryExec(query, Date.now() - start, rows.length, false);

        if (rows.length === 0) {
          return {
            content: [{ type: "text" as const, text: "Aggregation returned no results." }],
          };
        }

        return {
          content: [{ type: "text" as const, text: JSON.stringify(rows, null, 2) }],
        };
      } catch (err) {
        logger.queryError(query, err instanceof Error ? err.message : String(err), Date.now() - start);
        return {
          content: [
            {
              type: "text" as const,
              text: `Aggregation error: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool("cache_stats", {
    title: "Cache Stats",
    description: "Show query cache statistics: entry count, max entries, and TTL.",
    annotations: { readOnlyHint: true, destructiveHint: false },
  }, async () => {
    logger.toolCall("cache_stats");
    const stats = cache.stats();
    return {
      content: [
        {
          type: "text" as const,
          text: `Cache entries: ${stats.entries}/${stats.maxEntries}\nTTL: ${stats.ttlMs}ms`,
        },
      ],
    };
  });

  server.registerTool("clear_cache", {
    title: "Clear Cache",
    description: "Clear all cached query results.",
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async () => {
    const before = cache.size;
    cache.clear();
    logger.serverEvent("cache_cleared", "info", { entriesCleared: before });
    return {
      content: [
        {
          type: "text" as const,
          text: `Cache cleared. ${before} entries removed.`,
        },
      ],
    };
  });
}

async function startStdio(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.serverEvent("server_started", "info", { transport: "stdio" });

  process.on("SIGINT", async () => {
    await closeClient();
    await server.close();
    process.exit(0);
  });
}

async function startHttp(port: number): Promise<void> {
  const server = createMcpServer();

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });

  await server.connect(transport);

  const httpServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);

    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    if (url.pathname === "/mcp") {
      await transport.handleRequest(req, res);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  httpServer.listen(port, () => {
    logger.serverEvent("server_started", "info", { transport: "http", port, endpoint: "/mcp" });
    process.stderr.write(
      `HTTP MCP server listening on http://localhost:${port}/mcp\n`
    );
  });

  process.on("SIGINT", async () => {
    await closeClient();
    await server.close();
    httpServer.close();
    process.exit(0);
  });
}

const transportArg = process.argv[2];

if (transportArg === "--http") {
  const port = parseInt(process.argv[3] || process.env.MCP_HTTP_PORT || "3001", 10);
  startHttp(port);
} else {
  startStdio();
}
