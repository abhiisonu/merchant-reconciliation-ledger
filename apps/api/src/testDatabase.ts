/** Database tests must be launched against a dedicated, disposable cluster. */
export function isolatedTestDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (process.env.RUPEETRACE_ISOLATED_TEST !== "1" || !url) {
    throw new Error("Run pnpm test from the repository root to provision an isolated test database.");
  }
  return url;
}
