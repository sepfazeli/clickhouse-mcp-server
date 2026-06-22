import { createClient, type ClickHouseClient } from "@clickhouse/client";

export interface ClickHouseConfig {
  url: string;
  username: string;
  password: string;
  database: string;
}

const QUERY_TIMEOUT_MS = 30_000;

let client: ClickHouseClient | null = null;

export function getClient(config: ClickHouseConfig): ClickHouseClient {
  if (!client) {
    client = createClient({
      url: config.url,
      username: config.username,
      password: config.password,
      database: config.database,
      request_timeout: QUERY_TIMEOUT_MS,
      clickhouse_settings: {
        max_execution_time: Math.floor(QUERY_TIMEOUT_MS / 1000),
      },
    });
  }
  return client;
}

export function getConfig(): ClickHouseConfig {
  return {
    url: process.env.CLICKHOUSE_URL || "http://localhost:8123",
    username: process.env.CLICKHOUSE_USER || "default",
    password: process.env.CLICKHOUSE_PASSWORD || "",
    database: process.env.CLICKHOUSE_DATABASE || "default",
  };
}

export async function runQuery(
  client: ClickHouseClient,
  query: string
): Promise<Record<string, unknown>[]> {
  const result = await client.query({
    query,
    format: "JSONEachRow" as const,
  });
  return result.json<Record<string, unknown>>();
}

export async function closeClient(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
  }
}
