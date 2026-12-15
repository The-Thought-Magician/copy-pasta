export function guarded(statements: readonly string[]): string {
  const body = ["$ErrorActionPreference = 'Stop'", ...statements].join('; ')
  return `try { ${body} } catch { exit 1 }; exit 0\n`
}
