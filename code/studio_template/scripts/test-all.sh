#!/usr/bin/env bash
# 根目錄的 pnpm test：每一端都跑完，最後印一張彙總表；任一端紅就以非零結束。
# 以前是用 && 串，後端一紅前台就不跑，要修兩輪才知道前台也壞了。
#   pnpm test                           每一端都跑
#   bash scripts/test-all.sh            同上
#   bash scripts/test-all.sh --list     只印這次會跑哪幾端（一行一項「名稱|指令」），不跑
# 只跑某一端或某個檔，用各端自己的指令，例：pnpm --filter backend run test src/routes/me.test.ts
# 後端走 backend/scripts/run-tests.sh 的拋棄式測試庫，從頭到尾不碰開發庫。
#
# 跑哪幾端：照 pnpm-workspace.yaml 找出每一個 package.json 有 test script 的套件，自動列入；
# 以後新增套件（或替 packages/demo-world 這類原本沒測試的套件補上 test script）不用回來改這支，不會再漏跑。
# 不列入的只有 tests/ 底下的（E2E、畫面比對）：它們要起整組拋棄式環境，各有自己的指令（pnpm e2e、pnpm visual）。
# 順序：packages/* 先（守衛工具壞了先知道），再來是後端，然後其他（前台、後台）。
#
# 每一端的完整輸出同時存一份到 .claude/tmp/test-logs/<名稱>.log（畫面照樣印；每次覆蓋同名的檔），
# 紅了不用往上捲，彙總表會印出那一端的 log 路徑。資料夾可用 TEST_ALL_LOG_DIR 改。
#
# TEST_ALL_STEPS（守衛自己的測試用）：改掉要跑的清單，一行一項，格式「名稱|指令」。有設這個變數時不拿整台機器的鎖，
#   除非同時帶 TEST_ALL_LOCK=1（「拿不拿鎖」與「清單從哪裡來」分開控制，拿鎖那一段才測得到）。
# 整台機器同一時間只跑一套（scripts/lib/suite-lock.sh）：別的資料夾正在跑一套，這次就擋下來並說明誰在跑。
set -uo pipefail
cd "$(dirname "$0")/.."

# 照 pnpm-workspace.yaml 列出要跑的清單。只認「- 路徑」與「- 路徑/*」兩種寫法（範本用到的就這兩種）。
default_steps() {
  node -e '
    const fs = require("fs"), path = require("path")
    const dirs = []
    for (const line of fs.readFileSync("pnpm-workspace.yaml", "utf8").split("\n")) {
      const m = /^\s*-\s*["\x27]?([^"\x27#\s]+)["\x27]?\s*(#.*)?$/.exec(line)
      if (!m) continue
      const pattern = m[1].replace(/^\.\//, "").replace(/\/$/, "")
      if (pattern.endsWith("/*")) {
        const base = pattern.slice(0, -2)
        if (!fs.existsSync(base)) continue
        for (const name of fs.readdirSync(base).sort()) dirs.push(path.posix.join(base, name))
      } else dirs.push(pattern)
    }
    const LABELS = { backend: "後端", front: "前台", admin: "後台" }
    const steps = []
    for (const dir of [...new Set(dirs)]) {
      if (dir === "tests" || dir.startsWith("tests/")) continue
      let pkg
      try { pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) } catch { continue }
      if (!pkg.name || !pkg.scripts || !pkg.scripts.test) continue
      const label = LABELS[pkg.name] || pkg.name.replace(/^@[^/]+\//, "")
      steps.push({ first: dir.startsWith("packages/") ? 0 : pkg.name === "backend" ? 1 : 2, line: `${label}|pnpm --filter ${pkg.name} run test` })
    }
    steps.sort((a, b) => a.first - b.first)
    console.log(steps.map((s) => s.line).join("\n"))
  '
}

STEPS="${TEST_ALL_STEPS:-$(default_steps)}"
if [[ "${1:-}" == "--list" ]]; then echo "$STEPS"; exit 0; fi

# 整台機器同一時間只跑一套（scripts/lib/suite-lock.sh）：別的資料夾正在跑 pnpm test、E2E、畫面比對或模糊測試就擋下來。
# 守衛自己的測試（有設 TEST_ALL_STEPS，連空值也算）不拿這個鎖：它們跑的是假指令，也不能被機器上別的一套擋到。
# TEST_ALL_LOCK=1：清單照樣用 TEST_ALL_STEPS 的假指令，但照真的 pnpm test 拿鎖（守衛測試用來驗「拿鎖」這一段真的會跑）。
if [[ -z "${TEST_ALL_STEPS+set}" || "${TEST_ALL_LOCK:-}" == 1 ]]; then
  source scripts/lib/suite-lock.sh
  suite_lock_acquire test || exit 1
  trap suite_lock_release EXIT
fi

LOG_DIR="${TEST_ALL_LOG_DIR:-.claude/tmp/test-logs}"
mkdir -p "$LOG_DIR"

names=(); results=(); secs=(); logs=()
failed=0
while IFS='|' read -r name cmd; do
  [[ -n "$name" && -n "$cmd" ]] || continue
  # 名稱當檔名用：斜線與空白換成底線
  log="$LOG_DIR/$(printf '%s' "$name" | tr '/ ' '__').log"
  echo
  echo "════ $name：$cmd"
  start=$SECONDS
  # stdin 接 /dev/null：裡面的指令不會把迴圈要讀的清單吃掉。結束碼看指令自己的（PIPESTATUS），不是 tee 的
  bash -c "$cmd" </dev/null 2>&1 | tee "$log"
  if [[ ${PIPESTATUS[0]} -eq 0 ]]; then results+=("✓ 過"); else results+=("✕ 紅"); failed=$((failed + 1)); fi
  names+=("$name"); secs+=($((SECONDS - start))); logs+=("$log")
done <<<"$STEPS"

echo
echo "════ 彙總"
# 先擋空清單（macOS 內建的 bash 3.2 在 set -u 下展開空陣列會出錯）
if [[ ${#names[@]} -eq 0 ]]; then echo "  ✕ 沒有任何一端被執行"; exit 1; fi
for i in "${!names[@]}"; do
  printf '  %s  %s（%s 秒）\n' "${results[$i]}" "${names[$i]}" "${secs[$i]}"
done
if [[ $failed -ne 0 ]]; then
  echo "✖ ${#names[@]} 端裡有 $failed 端紅。完整輸出："
  for i in "${!names[@]}"; do
    if [[ "${results[$i]}" == "✕ 紅" ]]; then printf '  %s：%s\n' "${names[$i]}" "${logs[$i]}"; fi
  done
  exit 1
fi
echo "✓ ${#names[@]} 端都過（各端完整輸出在 $LOG_DIR/）"
