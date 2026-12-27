// tests/visual/run.ts 用的型別（實作在 visual-review.mjs）
export function manifestPath(slice: string): string
export const MANIFEST_NOTE: string
export function parseManifest(text: string): { runs: unknown[]; error?: undefined; [k: string]: unknown } | { error: string; runs?: undefined }
export function pagesHaveSlice(pagesTs: string | null, slice: string): boolean
export function pagesSlices(pagesTs: string | null): string[]
export function isBoilerplate(note: string, name?: string, file?: string): boolean
export const VISUAL_TREE_PATHS: string[]
export function visualTrees(git: (...args: string[]) => { stdout: string }, at?: string): { front: string | null; visual: string | null }
