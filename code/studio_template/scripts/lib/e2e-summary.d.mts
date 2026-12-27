// guard-kit 的測試用的型別（實作在 e2e-summary.mjs）
type Git = (...args: string[]) => { stdout: string; status: number | null }
export const E2E_SUMMARY: string
export const E2E_PATHS: string[]
export function e2eTrees(git: Git, at?: string): Record<string, string | null>
export function e2eDirty(git: Git): string[]
export function countReport(report: unknown): { passed: number; failed: number; flaky: number; skipped: number; failures: string[]; errors: number }
export function parseE2e(text: string): Record<string, unknown> & { error?: string }
export function checkE2e(o: { src: { read: (p: string) => string | null; git: Git; rev: string | null } }): { red: string[]; info: string[] }
