export interface AccessScope {
  allowedTables?: string[];
  deniedTables?: string[];
  allowedColumns?: Map<string, string[]>;
  maxRowLimit?: number;
}

export interface AuthConfig {
  scopes: Map<string, AccessScope>;
}

export class AuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorizationError";
  }
}

export function loadAuthConfig(): AuthConfig {
  const raw = process.env.MCP_AUTH_SCOPES;
  if (!raw) {
    return { scopes: new Map() };
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, {
      allowedTables?: string[];
      deniedTables?: string[];
      allowedColumns?: Record<string, string[]>;
      maxRowLimit?: number;
    }>;

    const scopes = new Map<string, AccessScope>();
    for (const [key, scope] of Object.entries(parsed)) {
      scopes.set(key, {
        allowedTables: scope.allowedTables,
        deniedTables: scope.deniedTables,
        allowedColumns: scope.allowedColumns
          ? new Map(Object.entries(scope.allowedColumns))
          : undefined,
        maxRowLimit: scope.maxRowLimit,
      });
    }
    return { scopes };
  } catch {
    return { scopes: new Map() };
  }
}

export function resolveScope(config: AuthConfig): AccessScope | null {
  const apiKey = process.env.MCP_API_KEY;
  if (!apiKey || config.scopes.size === 0) {
    return null;
  }
  return config.scopes.get(apiKey) ?? null;
}

export function checkTableAccess(scope: AccessScope | null, table: string): void {
  if (!scope) return;

  if (scope.allowedTables && !scope.allowedTables.includes(table)) {
    throw new AuthorizationError(
      `Access denied: table "${table}" is not in the allowed list.`
    );
  }

  if (scope.deniedTables && scope.deniedTables.includes(table)) {
    throw new AuthorizationError(
      `Access denied: table "${table}" is explicitly denied.`
    );
  }
}

export function getEffectiveRowLimit(scope: AccessScope | null, defaultLimit: number): number {
  if (!scope || !scope.maxRowLimit) return defaultLimit;
  return Math.min(scope.maxRowLimit, defaultLimit);
}

export function filterColumnsForTable(
  scope: AccessScope | null,
  table: string,
  columns: string[]
): string[] {
  if (!scope || !scope.allowedColumns) return columns;

  const allowed = scope.allowedColumns.get(table);
  if (!allowed) return columns;

  return columns.filter((col) => allowed.includes(col));
}
