# ClickHouse MCP Server

An MCP (Model Context Protocol) server that gives AI agents safe, read-only access to a ClickHouse database. Connect it to Claude Desktop, the MCP Inspector, or any MCP-compatible client and let the model explore your tables, run queries, and inspect schemas — without risking writes or mutations.

## Tools

| Tool             | Description |
|------------------|-------------|
| `list_tables`    | Lists all tables in the database with engine type, row count, and size. |
| `run_query`      | Executes a read-only SQL query with validation and a 1000-row limit. |
| `describe_table` | Returns column names, types, defaults, and a 3-row sample for a table. |

## Setup

### Prerequisites

- Node.js 18+
- A ClickHouse instance (local Docker or [ClickHouse Cloud](https://clickhouse.cloud) free tier)

### Install

```bash
git clone https://github.com/sepfazeli/clickhouse-mcp-server.git
cd clickhouse-mcp-server
npm install
npm run build
```

### Configure

Copy `.env.example` to `.env` and fill in your connection details:

```bash
cp .env.example .env
```

```env
CLICKHOUSE_URL=http://localhost:8123
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=
CLICKHOUSE_DATABASE=default
```

For a local instance via Docker:

```bash
docker run -d -p 8123:8123 -p 9000:9000 clickhouse/clickhouse-server
```

### Run

```bash
# Production (compiled)
npm run build && npm start

# Development
npm run dev
```

### Claude Desktop Configuration

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "clickhouse": {
      "command": "node",
      "args": ["/absolute/path/to/clickhouse-mcp-server/dist/index.js"],
      "env": {
        "CLICKHOUSE_URL": "http://localhost:8123",
        "CLICKHOUSE_USER": "default",
        "CLICKHOUSE_PASSWORD": "",
        "CLICKHOUSE_DATABASE": "default"
      }
    }
  }
}
```

### Test with MCP Inspector

```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

## Design Decisions

**Read-only enforcement.** Queries are validated before execution by stripping comments, rejecting multi-statement queries (semicolons), and checking that the statement starts with `SELECT`, `WITH`, `SHOW`, `DESCRIBE`, `EXISTS`, or `EXPLAIN`. Dangerous DDL/DML keywords like `INSERT`, `DROP`, `ALTER` are caught when paired with their target keywords (e.g., `DROP TABLE`). This is defense-in-depth — ideally the ClickHouse user itself should also have read-only grants.

**Why CTEs are allowed.** `WITH` (Common Table Expressions) are essential for non-trivial analytical queries. Blocking them would cripple the tool for real ClickHouse workloads. The same validation that applies to `SELECT` applies to CTEs.

**Row limit: 1000 max, auto-appended.** If a query omits `LIMIT`, the server appends `LIMIT 1000`. If a query specifies a limit above 1000, it's rejected. This prevents agents from accidentally pulling massive result sets into context. The limit is deliberately conservative — large results aren't useful for an LLM anyway.

**Query timeout: 30 seconds.** Applied at both the client level (`request_timeout`) and the ClickHouse engine level (`max_execution_time`). Long-running queries are killed server-side rather than leaving connections hanging.

**Table name sanitization.** `describe_table` strips non-alphanumeric/underscore characters from the table name parameter. This prevents SQL injection through the table name field. A mismatch between the sanitized and original name is rejected.

## Known Limitations

- **No auth scoping per user/key.** The server uses a single ClickHouse connection. All callers get the same access level. Per-user permission scopes would be a natural next step.
- **No result caching.** Repeated identical queries re-execute against ClickHouse. A short-TTL cache would help for agents that re-check the same data.
- **Stdio transport only.** The server communicates over stdin/stdout. Adding HTTP/SSE transport would make it usable as a remote MCP server.
- **Validation is pattern-based, not a real SQL parser.** The read-only check uses keyword matching after stripping comments. A sufficiently creative query could theoretically bypass it, which is why the ClickHouse user should also be restricted at the database level.
- **No streaming for large results.** Results are buffered in memory before being returned. For very large result sets (close to the 1000-row limit with wide rows), this could use significant memory.

## License

MIT
