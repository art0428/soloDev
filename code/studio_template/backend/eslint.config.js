// 後端的程式檢查（lint）。刻意只開兩組，不開風格規則（排版交給編輯器，不在這裡吵）：
//   1. TypeScript 的建議規則（跟前台同一組）。
//   2. 後端最常見、測試又常抓不到的「忘了等」：
//      no-floating-promises  非同步呼叫沒有 await，錯誤會悄悄消失，寫入可能在回應送出之後才發生（或根本沒發生）
//      no-misused-promises   把非同步函式交給不會等它的地方（例如 forEach、setTimeout），錯誤一樣會消失
//      await-thenable        await 一個不是 Promise 的東西，多半是呼叫錯函式
//   這三條要讀型別，所以用 projectService 讀 tsconfig.json。
// 要加其他規則先問使用者（CLAUDE.md 第 5 節）。
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['node_modules/**', 'coverage/**', 'dist/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },
)
