/**
 * 共用讀寫元件對頁面公開的東西（docs/shared-io-design.md 第 4.0 節的總覽）。
 * 頁面與 *.io.ts 只從這個檔引用，不直接引用 lib/io 底下的其他檔（守衛會擋）。
 *
 * 刻意不公開：enterScope／leaveScope／settleAnonymous（只有 lib/auth.tsx 用）、callApi、refetchAllActive、
 * addNotice、settleDraft、snapshotDraft、holdDraft、inspect、任何 TanStack Query 的東西。
 * 頁面拿得到這些，就能繞過「全站只有一條路」。
 */
export { type Failure, type FetchResult } from './call'
export { IoProvider } from './client'
export { BusyButton, ConfirmDialog, Dialog } from './controls'
export { type Draft, useDraft } from './draft'
export { remember, useCorrectedMemory, usePageMemory } from './memory'
export { Notices } from './notices'
export { defineRead, type Read, type ReadDef, useRead } from './read'
export { ReadView } from './read-view'
export { defineTenantSwitch, type TenantSwitch } from './scope'
export { ScopeGate } from './scope-gate'
export { configureIo, defineWrite, type IoConfig, type Refusal, type RunOptions, useBusy, type UseWriteOptions, useWrite, withoutWrites, type Write, type WriteDef } from './write'
