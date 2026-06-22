export type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  timestamp: string;
  level: LogLevel;
  event: string;
  tool?: string;
  query?: string;
  durationMs?: number;
  rowCount?: number;
  cacheHit?: boolean;
  error?: string;
  [key: string]: unknown;
}

export class Logger {
  private minLevel: LogLevel;
  private static readonly LEVEL_ORDER: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  };

  constructor(minLevel?: LogLevel) {
    this.minLevel = minLevel ?? (process.env.LOG_LEVEL as LogLevel) ?? "info";
  }

  private shouldLog(level: LogLevel): boolean {
    return Logger.LEVEL_ORDER[level] >= Logger.LEVEL_ORDER[this.minLevel];
  }

  private emit(entry: LogEntry): void {
    if (!this.shouldLog(entry.level)) return;
    process.stderr.write(JSON.stringify(entry) + "\n");
  }

  toolCall(tool: string, extra?: Partial<LogEntry>): void {
    this.emit({
      timestamp: new Date().toISOString(),
      level: "info",
      event: "tool_call",
      tool,
      ...extra,
    });
  }

  queryExec(query: string, durationMs: number, rowCount: number, cacheHit: boolean): void {
    this.emit({
      timestamp: new Date().toISOString(),
      level: "info",
      event: "query_exec",
      query: query.length > 500 ? query.slice(0, 500) + "..." : query,
      durationMs,
      rowCount,
      cacheHit,
    });
  }

  queryError(query: string, error: string, durationMs?: number): void {
    this.emit({
      timestamp: new Date().toISOString(),
      level: "error",
      event: "query_error",
      query: query.length > 500 ? query.slice(0, 500) + "..." : query,
      error,
      durationMs,
    });
  }

  serverEvent(event: string, level: LogLevel = "info", extra?: Record<string, unknown>): void {
    this.emit({
      timestamp: new Date().toISOString(),
      level,
      event,
      ...extra,
    });
  }
}
