#!/usr/bin/env bash
# 整台機器同一時間只跑一套測試（pnpm test、pnpm e2e、pnpm visual、pnpm fuzz）。
# 為什麼：同一台機器同時跑兩套，會互搶 CPU、資料庫連線，出現逾時這類假的失敗。
# 以前的規則是「同一個資料夾同一時間只能有一方跑整套」，scripts/lib/stack.sh 的鎖檔放在專案自己的 .claude/tmp/stack-locks/，
# 擋不到別的資料夾（隔離副本、夜間守衛的副本、另一個專案）。這支的鎖檔放在整台機器共用的固定位置（/tmp 底下，見下面的
# STUDIO_SUITE_LOCK_DIR），所以擋得到。
#
# 用法（先 source）：
#   suite_lock_acquire <用途>   拿到回 0；別人（任何資料夾）正在跑一套就印說明並回 1
#   suite_lock_release          放掉自己拿的；可以重複呼叫，直接放進 trap
# 驗收環境（verify-env）不拿這個鎖：它會開著好幾個小時讓人點，開著時照樣可以跑測試（stack.sh 只提醒）。
#
# 環境變數：
#   STUDIO_SUITE_LOCK_DIR   鎖檔資料夾，預設 /tmp/studio-suite-locks-<使用者編號>（同一個使用者的所有專案、所有行程共用）。
#                           不跟著 TMPDIR 走：排程、不同的沙盒、不同的終端機 TMPDIR 常常不一樣（macOS 的 /var/folders/…、
#                           沙盒自己的暫存資料夾），以前放 ${TMPDIR:-/tmp}/studio-suite-locks，TMPDIR 不同的兩個行程看不到彼此的鎖。
#                           /tmp 寫不進去（某些沙盒）時退回 ${TMPDIR:-/tmp}/studio-suite-locks 並印提醒：那時只擋得到 TMPDIR 相同的。
#   STUDIO_SUITE_LOCK_FIXED_DIR  （守衛測試用）換掉上面的固定位置，測「寫不進去就退回」
#   SUITE_LOCK_WAIT=<秒>    別人在跑時最多等幾秒再拿（每 5 秒看一次），預設 0＝不等、直接擋（夜間守衛可以帶）
#   STUDIO_SUITE_LOCK_HOLDER  拿到鎖的行程號，自動匯出給子行程：同一套裡面再叫（例：pnpm test 的守衛測試又跑了 test-all.sh）不會擋到自己
# 擋不到的：沒用這幾支指令、自己直接下 vitest 或 playwright 的；用舊範本的專案（沒有這支）。這兩種只能靠規則。

_suite_lock_dir() {
  if [[ -n "${STUDIO_SUITE_LOCK_DIR:-}" ]]; then echo "$STUDIO_SUITE_LOCK_DIR"; return; fi
  local fixed="${STUDIO_SUITE_LOCK_FIXED_DIR:-/tmp/studio-suite-locks-$(id -u)}"
  # 要是自己的、寫得進去的資料夾（/tmp 大家都能寫：別的使用者先建了同名資料夾，就當作寫不進去）
  if mkdir -p "$fixed" 2>/dev/null && [[ -d "$fixed" && -w "$fixed" && -O "$fixed" ]]; then echo "$fixed"; return; fi
  echo "※ 整台機器的測試鎖放不進 $fixed（寫不進去），改放 ${TMPDIR:-/tmp}/studio-suite-locks：只擋得到 TMPDIR 相同的行程。要所有行程共用，帶 STUDIO_SUITE_LOCK_DIR=<每個行程都寫得進去的資料夾>" >&2
  echo "${TMPDIR:-/tmp}/studio-suite-locks"
}
SUITE_LOCK_DIR="$(_suite_lock_dir)"
SUITE_LOCK_FILE=""

# 行程的啟動時間（跟 stack.sh 同一套：行程號會被重複使用，兩個都對得上才算同一個行程還活著；時區與語系釘死）
_suite_proc_started() { TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//'; }
_suite_field() { sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1; }
_suite_alive() { # <鎖檔>
  local pid started
  pid="$(_suite_field "$1" PID)"
  started="$(_suite_field "$1" STARTED)"
  [[ "$pid" =~ ^[0-9]+$ && -n "$started" && "$(_suite_proc_started "$pid")" == "$started" ]]
}

suite_lock_acquire() { # <用途>
  local purpose="$1" mine="$SUITE_LOCK_DIR/suite.lock" waited=0 stale=0 root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  # 外層已經拿著（同一套裡面再叫）：不再拿
  if [[ "${STUDIO_SUITE_LOCK_HOLDER:-}" =~ ^[0-9]+$ ]] && ps -p "$STUDIO_SUITE_LOCK_HOLDER" >/dev/null 2>&1; then return 0; fi
  mkdir -p "$SUITE_LOCK_DIR"
  while true; do
    # set -C：檔案已經存在就寫入失敗，兩邊同時搶只有一邊成功
    if (
      set -C
      printf 'PID=%s\nSTARTED=%s\nPURPOSE=%s\nROOT=%s\n' "$$" "$(_suite_proc_started $$)" "$purpose" "$root" >"$mine"
    ) 2>/dev/null; then
      SUITE_LOCK_FILE="$mine"
      export STUDIO_SUITE_LOCK_HOLDER="$$"
      return 0
    fi
    if ! _suite_alive "$mine"; then
      # 記的行程已經不在（上次被 kill -9）：過期，清掉再搶
      stale=$((stale + 1))
      if ((stale > 3)); then
        echo "✖ 建不了鎖檔 $mine（過期的鎖刪不掉？）" >&2
        return 1
      fi
      rm -f "$mine"
      continue
    fi
    if ((waited < ${SUITE_LOCK_WAIT:-0})); then
      sleep 5
      waited=$((waited + 5))
      continue
    fi
    {
      echo "✖ 這台機器已經有一套測試在跑，這次不跑（整台機器同一時間只跑一套）："
      echo "    用途 $(_suite_field "$mine" PURPOSE)，行程 $(_suite_field "$mine" PID)，$(_suite_field "$mine" STARTED) 開始"
      echo "    資料夾 $(_suite_field "$mine" ROOT)"
      echo "  同一台機器同時跑兩套會互搶 CPU 與資料庫連線，出現單獨重跑就會過的假紅燈。"
      echo "  怎麼辦：等那一套跑完再跑（要自動等，在指令前面帶 SUITE_LOCK_WAIT=<秒>）。"
      echo "  確定那一套已經不在了（行程 $(_suite_field "$mine" PID) 查不到）：刪掉 $mine 再跑。"
    } >&2
    return 1
  done
}

suite_lock_release() {
  # 只刪自己建的那一個
  if [[ -n "$SUITE_LOCK_FILE" ]]; then
    rm -f "$SUITE_LOCK_FILE"
    SUITE_LOCK_FILE=""
    unset STUDIO_SUITE_LOCK_HOLDER
  fi
}
