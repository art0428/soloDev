// tests/visual/run.ts 用的型別（實作在 visual-coverage.mjs）
export function mediaBreakpoints(html: string): { max: number[]; min: number[] }
export function mobileLimit(html: string): number | null
export function checkCoverage(input: {
  screens: string[]
  html: string
  pages: { name: string; screen?: string; viewport?: string }[]
  skip?: { screen: string; mobileOnly?: boolean; reason: string }[]
  defaultViewport?: string
}): { problems: string[]; limit: number | null; summary: string }
