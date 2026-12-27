#!/usr/bin/env python3
"""
把 studio_template 打包成 studio-init skill（.skill 是 zip）。
  python3 build_skill.py            打包到 ../../skill/studio-init_<版本>.skill
  python3 build_skill.py --list     只列出會打包哪些檔，不寫檔

套件結構：
  studio-init/SKILL.md                  ← 本資料夾的 SKILL.md
  studio-init/assets/template.tar.gz    ← ../studio_template 的快照，包成一個檔（解開是 template/...）

範本為什麼包成一個檔：上傳 skill 時整包最多 200 個檔（超過會被拒：「Zip contains too many files
(maximum 200)」），範本已經超過。用 tar.gz 不用 zip，是因為桌面版不收套件裡還有 .zip 的 skill。

只用 Python 標準函式庫。驗證規則照 skill-creator 的 quick_validate.py（frontmatter 欄位、名稱、說明長度、
整包只能有一個 SKILL.md），因為那支要 PyYAML，這台機器不一定有。另外多擋四件事：
  1. 不該進套件的東西：.env（.example 以外）、node_modules、建置與測試產物、作業系統雜檔
  2. 範本裡的 env 範例檔，密鑰欄位必須是空的或 <佔位>
  3. SKILL.md 第 5 步列的關鍵檔案，快照裡每個都要有
  4. 套件的檔案數不可超過上傳上限；寫完再打開一次，確認壓縮檔裡的檔案數與內容跟來源一樣
"""
import fnmatch
import gzip
import io
import re
import stat
import sys
import tarfile
import zipfile
from datetime import datetime
from pathlib import Path

VERSION = 'v2'  # 跟手冊、SKILL.md 的「studio-template v2」一起改
SKILL_NAME = 'studio-init'
ARCHIVE_NAME = 'template.tar.gz'
ARCHIVE_ARC = f'{SKILL_NAME}/assets/{ARCHIVE_NAME}'
ARCHIVE_ROOT = 'template'  # 壓縮檔解開後的最上層資料夾，SKILL.md 第 2 步照這個名字複製
MAX_ZIP_FILES = 200  # 上傳 skill 時整包的檔案數上限

HERE = Path(__file__).resolve().parent
SRC = (HERE / '..' / 'studio_template').resolve()
SKILL_MD = HERE / 'SKILL.md'
OUT = (HERE / '..' / '..' / 'skill' / f'{SKILL_NAME}_{VERSION}.skill').resolve()

# 任何一層出現就整個資料夾不要
EXCLUDE_DIR_NAMES = {'node_modules', '.git', 'coverage', 'dist', '__pycache__', '.storage-test',
                     'test-results', 'playwright-report', 'secrets'}
# 相對於範本根目錄的資料夾
EXCLUDE_DIR_PATHS = {'.claude/tmp', 'gcp/db/backup'}
EXCLUDE_FILE_GLOBS = {'.DS_Store', '*.tsbuildinfo', '*.pyc', '.iso-base', '*.log'}
# 範本不該帶原型：那是學生自己的
EXCLUDE_FILE_PATHS = {'docs/prototype/index_v1.html'}
EXECUTABLE_GLOBS = {'*.sh', '*.mjs', 'scripts/git-hooks/*'}
SECRET_KEY = re.compile(r'^([A-Z0-9_]*(SECRET|JWT|PASSWORD|TOKEN|API_KEY)[A-Z0-9_]*|DATABASE_URL)=(.*)$', re.M)
ALLOWED_FRONTMATTER = {'name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility'}


def fail(msg: str) -> None:
    print(f'✖ {msg}', file=sys.stderr)
    sys.exit(1)


def is_env_file(name: str) -> bool:
    if name.endswith('.example'):
        return False
    return name == '.env' or name.startswith('.env.')


def excluded(rel: Path) -> bool:
    if any(p in EXCLUDE_DIR_NAMES for p in rel.parts[:-1]):
        return True
    posix = rel.as_posix()
    if any(posix == d or posix.startswith(d + '/') for d in EXCLUDE_DIR_PATHS):
        return True
    if posix in EXCLUDE_FILE_PATHS or is_env_file(rel.name):
        return True
    return any(fnmatch.fnmatch(rel.name, g) for g in EXCLUDE_FILE_GLOBS)


def validate_skill_md(text: str) -> None:
    m = re.match(r'^---\n(.*?)\n---\n', text, re.S)
    if not m:
        fail('SKILL.md 開頭沒有 --- frontmatter ---')
    fields: dict[str, str] = {}
    for line in m.group(1).splitlines():
        km = re.match(r'^([A-Za-z][\w-]*):\s*(.*)$', line)
        if km:
            fields[km.group(1)] = km.group(2).strip()
    extra = set(fields) - ALLOWED_FRONTMATTER
    if extra:
        fail(f'frontmatter 有不允許的欄位：{", ".join(sorted(extra))}')
    name, desc = fields.get('name', ''), fields.get('description', '')
    if name != SKILL_NAME:
        fail(f'frontmatter name 要是 {SKILL_NAME}，現在是「{name}」')
    if not re.fullmatch(r'[a-z0-9]+(-[a-z0-9]+)*', name) or len(name) > 64:
        fail('name 要是 kebab-case、64 字以內')
    if not desc:
        fail('frontmatter 沒有 description')
    if '<' in desc or '>' in desc:
        fail('description 不能有角括號（上傳會被拒）')
    if len(desc) > 1024:
        fail(f'description 太長：{len(desc)} 字，上限 1024')
    if f'studio-template {VERSION}' not in text:
        fail(f'SKILL.md 沒寫「studio-template {VERSION}」，版本號沒跟著改？')


def key_files(text: str) -> list[str]:
    m = re.search(r'<!-- key-files:start -->(.*?)<!-- key-files:end -->', text, re.S)
    if not m:
        fail('SKILL.md 找不到 key-files 區塊')
    files = re.findall(r'^- `([^`]+)`', m.group(1), re.M)
    if len(files) < 10:
        fail(f'key-files 只抓到 {len(files)} 個，區塊格式壞了？')
    return files


def collect() -> list[tuple[Path, str, int]]:
    """回傳 (來源檔, 範本內的相對路徑, 權限)。"""
    out = []
    for p in sorted(SRC.rglob('*')):
        rel = p.relative_to(SRC)
        if p.is_dir() or excluded(rel):
            continue
        if p.is_symlink():
            fail(f'範本裡有符號連結：{rel}（打包會失真，先換成實體檔）')
        arc_rel = rel.as_posix()
        if rel.name == 'SKILL.md':
            arc_rel += '.tpl'
        executable = any(fnmatch.fnmatch(arc_rel, g) or fnmatch.fnmatch(rel.name, g) for g in EXECUTABLE_GLOBS)
        mode = 0o755 if executable else 0o644
        out.append((p, arc_rel, mode))
    return out


def build_archive(files: list[tuple[Path, str, int]]) -> bytes:
    """把範本快照包成 tar.gz。不寫入打包時間與使用者名稱，來源沒變就產出一模一樣的檔。"""
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', fileobj=buf, mode='wb', mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.PAX_FORMAT) as tar:
            for src, rel, mode in files:
                data = src.read_bytes()
                info = tarfile.TarInfo(f'{ARCHIVE_ROOT}/{rel}')
                info.size = len(data)
                info.mode = mode
                info.mtime = int(src.stat().st_mtime)
                tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def verify_package(files: list[tuple[Path, str, int]]) -> None:
    """把寫好的套件再打開一次：檔案數沒超過上限，壓縮檔裡每個檔的內容與權限都跟來源一樣。"""
    with zipfile.ZipFile(OUT) as z:
        names = z.namelist()
        if len(names) > MAX_ZIP_FILES:
            fail(f'套件有 {len(names)} 個檔，超過上傳上限 {MAX_ZIP_FILES}')
        if sorted(names) != sorted([f'{SKILL_NAME}/SKILL.md', ARCHIVE_ARC]):
            fail(f'套件裡的檔不是預期的兩個：{", ".join(names)}')
        archive = z.read(ARCHIVE_ARC)
    expected = {f'{ARCHIVE_ROOT}/{rel}': (src, mode) for src, rel, mode in files}
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
        members = tar.getmembers()
        if len(members) != len(expected):
            fail(f'壓縮檔裡有 {len(members)} 個檔，來源是 {len(expected)} 個')
        for m in members:
            if m.name not in expected:
                fail(f'壓縮檔裡多了來源沒有的檔：{m.name}')
            src, mode = expected[m.name]
            f = tar.extractfile(m)
            if f is None or f.read() != src.read_bytes():
                fail(f'壓縮檔裡的內容跟來源不一樣：{m.name}')
            if m.mode != mode:
                fail(f'壓縮檔裡的權限不對：{m.name}')


def check_env_examples(files: list[tuple[Path, str, int]]) -> None:
    for src, arc, _ in files:
        if not src.name.endswith('.example') or '.env' not in src.name:
            continue
        for m in SECRET_KEY.finditer(src.read_text(encoding='utf-8')):
            value = m.group(3).strip()
            if value and '<' not in value:
                fail(f'{arc}：{m.group(1)} 有值。範例檔的密鑰欄位要空著或寫 <佔位>')


def main() -> None:
    if not SRC.is_dir():
        fail(f'找不到範本：{SRC}')
    text = SKILL_MD.read_text(encoding='utf-8')
    validate_skill_md(text)
    files = collect()
    rels = {rel for _, rel, _ in files}
    check_env_examples(files)

    if f'assets/{ARCHIVE_NAME}' not in text or f'/{ARCHIVE_ROOT}/.' not in text:
        fail(f'SKILL.md 第 2 步沒有寫到 assets/{ARCHIVE_NAME} 或解開後的 {ARCHIVE_ROOT}/ 資料夾，跟打包方式對不上')
    missing = [f for f in key_files(text) if f not in rels and f + '.tpl' not in rels]
    if missing:
        fail(f'快照缺 SKILL.md 第 5 步列的關鍵檔：{", ".join(missing)}')
    stray = [r for r in rels if r == 'SKILL.md' or r.endswith('/SKILL.md')]
    if stray:
        fail(f'快照裡還有沒改名的 SKILL.md：{", ".join(stray)}')

    if '--list' in sys.argv:
        for _, rel, mode in files:
            print(f'{oct(mode)[2:]} {ARCHIVE_ROOT}/{rel}')
        print(f'共 {len(files)} 個範本檔')
        return

    archive = build_archive(files)
    newest = max(int(src.stat().st_mtime) for src, _, _ in files)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED) as z:
        info = zipfile.ZipInfo.from_file(SKILL_MD, f'{SKILL_NAME}/SKILL.md')
        info.external_attr = (stat.S_IFREG | 0o644) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, SKILL_MD.read_bytes())
        # 壓縮檔已經壓過，直接存；時間用範本裡最新那個檔的，來源沒變套件就不變
        info = zipfile.ZipInfo(ARCHIVE_ARC, date_time=datetime.fromtimestamp(newest).timetuple()[:6])
        info.external_attr = (stat.S_IFREG | 0o644) << 16
        info.compress_type = zipfile.ZIP_STORED
        z.writestr(info, archive)
    verify_package(files)

    tpl = sorted(r for r in rels if r.endswith('SKILL.md.tpl'))
    size_kb = OUT.stat().st_size / 1024
    print(f'✓ {OUT}')
    print(f'  範本檔 {len(files)} 個包成 {ARCHIVE_NAME}，套件共 2 個檔（上限 {MAX_ZIP_FILES}），{size_kb:.0f} KB')
    print(f'  改存 .tpl 的子 skill：{", ".join(tpl)}')
    print(f'  關鍵檔案 {len(key_files(text))} 個都在快照裡')


if __name__ == '__main__':
    main()
