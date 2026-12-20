# -*- coding: utf-8 -*-
"""多期次（edition）服务端精准部署：备份 -> 上传 -> 语法/导出自检 -> 失败回滚 -> 重启 -> 健康检查 -> md5 复核"""
import hashlib
import os
import sys
import time
import paramiko

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SERVER = os.environ.get("DEPLOY_HOST", "")
USER = os.environ.get("DEPLOY_USER", "")
PASS = os.environ.get("DEPLOY_PASSWORD", "")
REMOTE_BASE = os.environ.get("DEPLOY_REMOTE_BASE", "")
LOCAL_BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "server")

if not SERVER or not USER or not PASS or not REMOTE_BASE:
    raise SystemExit(
        "Set DEPLOY_HOST, DEPLOY_USER, DEPLOY_PASSWORD, and DEPLOY_REMOTE_BASE before deployment."
    )

FILES = [
    "controllers/contestController.js",
    "controllers/wxacodeController.js",
    "services/contestSettleService.js",
    "routes/contestRoutes.js",
    "routes/adminRoutes.js",
    "utils/migrations.js",
]

VERIFY_JS = r"""const checks = []
function must(name, fn) {
  try { fn(); checks.push('OK   ' + name) }
  catch (e) { checks.push('FAIL ' + name + ' :: ' + e.message); process.exitCode = 1 }
}
const c = require('./controllers/contestController')
;['attachContest', 'attachEntryContest', 'editions', 'adminListContests', 'adminCreateContest', 'adminPublishContest', 'adminArchiveContest', 'adminDeleteContest', 'adminUnarchiveContest', 'adminUpdateParticipant', 'adminDeleteParticipant', 'overview', 'entryDetail'].forEach((fn) => {
  must('contestController.' + fn, () => { if (typeof c[fn] !== 'function') throw new Error('not a function') })
})
const s = require('./services/contestSettleService')
must('contestSettleService.scanOnce', () => { if (typeof s.scanOnce !== 'function') throw new Error('not a function') })
must('contestSettleService.reopenContest', () => { if (typeof s.reopenContest !== 'function') throw new Error('not a function') })
const w = require('./controllers/wxacodeController')
must('wxacodeController.contestAwardWxacode', () => { if (typeof w.contestAwardWxacode !== 'function') throw new Error('not a function') })
const cr = require('./routes/contestRoutes')
must('routes.contestRoutes', () => { if (typeof cr !== 'function') throw new Error('not a router') })
const ar = require('./routes/adminRoutes')
must('routes.adminRoutes', () => { if (typeof ar !== 'function') throw new Error('not a router') })
const fs = require('fs')
const rr = fs.readFileSync('./routes/contestRoutes.js', 'utf8')
const arSrc = fs.readFileSync('./routes/adminRoutes.js', 'utf8')
must('adminRoutes 含 DELETE /contest/:id 与 unarchive', () => {
  if (arSrc.indexOf("router.delete('/contest/:id'") < 0) throw new Error('missing delete route')
  if (arSrc.indexOf("router.post('/contest/:id/unarchive'") < 0) throw new Error('missing unarchive route')
  if (arSrc.indexOf("router.put('/contest/participants/:id'") < 0) throw new Error('missing participant update route')
  if (arSrc.indexOf("router.delete('/contest/participants/:id'") < 0) throw new Error('missing participant delete route')
})
must('contestRoutes 含 /editions 与 attachContest', () => {
  if (rr.indexOf("router.get('/editions'") < 0 || rr.indexOf('contestController.attachContest') < 0) throw new Error('missing')
})
const sr = fs.readFileSync('./services/contestSettleService.js', 'utf8')
must('scanOnce 不写死单期 id', () => {
  const block = sr.slice(sr.indexOf('async function scanOnce'), sr.indexOf('function start()'))
  if (block.indexOf('WHERE id = ?') >= 0 || block.indexOf('for (const row of rows)') < 0) throw new Error('still single edition')
})
console.log(checks.join('\n'))
console.log(process.exitCode ? 'VERIFY_FAIL' : 'VERIFY_OK')
process.exit(process.exitCode || 0)
"""


def md5(data):
    return hashlib.md5(data).hexdigest()


ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, username=USER, password=PASS, timeout=20)


def run(cmd, timeout=60, label=""):
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", "replace")
    err = stderr.read().decode("utf-8", "replace")
    code = stdout.channel.recv_exit_status()
    if label:
        print(f"[{label}] exit={code}")
    return code, out, err


stamp = time.strftime("%Y%m%d%H%M%S")
backup_dir = f"{REMOTE_BASE}/.deploy-backup-{stamp}"

print("=" * 74)
print("步骤 1/6  备份线上现有文件")
print("=" * 74)
run(f"mkdir -p {backup_dir}")
for rel in FILES:
    remote = f"{REMOTE_BASE}/{rel}"
    run(f"if [ -f '{remote}' ]; then mkdir -p '{backup_dir}/{os.path.dirname(rel)}'; cp -p '{remote}' '{backup_dir}/{rel}'; fi")
code, out, _ = run(f"find {backup_dir} -type f | wc -l")
print(f"已备份 {out.strip()} 个文件 -> {backup_dir}")

print()
print("=" * 74)
print("步骤 2/6  上传文件")
print("=" * 74)
sftp = ssh.open_sftp()
local_md5 = {}
for rel in FILES:
    local = os.path.join(LOCAL_BASE, rel.replace("/", os.sep))
    remote = f"{REMOTE_BASE}/{rel}"
    data = open(local, "rb").read()
    local_md5[rel] = md5(data)
    run(f"mkdir -p '{os.path.dirname(remote)}'")
    sftp.put(local, remote)
    print(f"  {rel:38} {len(data):>7} B")

tmp_verify = f"{REMOTE_BASE}/.tmp-verify-contest-multi.js"
with sftp.open(tmp_verify, "w") as fh:
    fh.write(VERIFY_JS)
sftp.close()

print()
print("=" * 74)
print("步骤 3/6  远端语法检查")
print("=" * 74)
syntax_fail = []
for rel in FILES:
    code, out, err = run(f"cd {REMOTE_BASE} && node --check {rel}")
    if code != 0:
        syntax_fail.append(rel)
        print(f"  FAIL {rel}  {err.strip()[:200]}")
    else:
        print(f"  OK   {rel}")

print()
print("=" * 74)
print("步骤 4/6  依赖与导出自检")
print("=" * 74)
code, out, err = run(f"cd {REMOTE_BASE} && node .tmp-verify-contest-multi.js", timeout=90)
print(out.strip())
if err.strip():
    print("STDERR:", err.strip()[:800])

ok = code == 0 and "VERIFY_OK" in out and not syntax_fail
if not ok:
    print()
    print("!! 自检失败，开始回滚，不重启服务 !!")
    for rel in FILES:
        run(f"if [ -f '{backup_dir}/{rel}' ]; then cp -p '{backup_dir}/{rel}' '{REMOTE_BASE}/{rel}'; else rm -f '{REMOTE_BASE}/{rel}'; fi")
    run(f"rm -f {tmp_verify}")
    print("已回滚，服务未重启。")
    ssh.close()
    sys.exit(1)

run(f"rm -f {tmp_verify}")

print()
print("=" * 74)
print("步骤 5/6  重启 pm2 并等待健康检查")
print("=" * 74)
code, out, err = run("pm2 restart GQG-campus 2>&1 | tail -6", timeout=120)
print(out.strip())

healthy = False
for i in range(30):
    time.sleep(1)
    code, out, _ = run("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/v1/health", timeout=20)
    code_txt = out.strip()
    if code_txt == "200":
        print(f"  health 200（第 {i + 1} 秒）")
        healthy = True
        break
    if i % 5 == 4:
        print(f"  health={code_txt} 继续等待…")

if not healthy:
    print()
    print("!! 健康检查未通过，回滚并重启 !!")
    for rel in FILES:
        run(f"if [ -f '{backup_dir}/{rel}' ]; then cp -p '{backup_dir}/{rel}' '{REMOTE_BASE}/{rel}'; else rm -f '{REMOTE_BASE}/{rel}'; fi")
    run("pm2 restart GQG-campus", timeout=120)
    time.sleep(5)
    code, out, _ = run("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/v1/health")
    print("回滚后 health=" + out.strip())
    ssh.close()
    sys.exit(1)

print()
print("=" * 74)
print("步骤 6/6  核对线上=本地 + 接口 / 数据库结构探测")
print("=" * 74)
all_same = True
for rel in FILES:
    code, out, _ = run(f"md5sum '{REMOTE_BASE}/{rel}' | cut -d' ' -f1")
    same = out.strip() == local_md5[rel]
    all_same = all_same and same
    print(f"  {'一致  ' if same else '不一致'} {rel}")

probes = [
    ("/api/v1/health", "健康检查"),
    ("/api/v1/contest/editions", "公开期次列表"),
    ("/api/v1/contest/overview", "公开概览（默认期次）"),
]
for path, label in probes:
    code, out, _ = run(f"curl -s -o /dev/null -w '%{{http_code}}' 'http://127.0.0.1:3000{path}'")
    print(f"  {out.strip():>4}  {label}  {path}")

code, out, _ = run("curl -s 'http://127.0.0.1:3000/api/v1/contest/editions'")
print("  editions body:", out.strip()[:400])

# 数据库结构探测（列 / 主键）
db_check = r"""const pool = require(process.cwd() + '/config/pool');
(async () => {
  const [cols] = await pool.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photo_contest' AND COLUMN_NAME IN ('is_draft','archived')");
  const [pk] = await pool.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photo_contest_vote_daily' AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION");
  const [rows] = await pool.query("SELECT id, title, status, is_draft, archived FROM photo_contest ORDER BY id ASC");
  console.log('photo_contest new cols:', cols.map(c => c.COLUMN_NAME).join(','));
  console.log('vote_daily PK:', pk.map(c => c.COLUMN_NAME).join(','));
  console.log('editions:', JSON.stringify(rows));
  process.exit(0);
})().catch(e => { console.error('DBCHECK_FAIL', e.message); process.exit(1) });
"""
with ssh.open_sftp() as s2:
    pass
sftp = ssh.open_sftp()
tmp_db = f"{REMOTE_BASE}/.tmp-check-multi-db.js"
with sftp.open(tmp_db, "w") as fh:
    fh.write(db_check)
sftp.close()
code, out, err = run(f"cd {REMOTE_BASE} && node .tmp-check-multi-db.js", timeout=60)
print(out.strip())
if err.strip():
    print("DB STDERR:", err.strip()[:500])
run(f"rm -f {tmp_db}")

code, out, _ = run(f"cd {REMOTE_BASE} && tail -n 30 logs/err.log 2>/dev/null | tail -n 12")
print("\nerr.log tail:")
print(out.strip()[:1200])
code, out, _ = run("pm2 list | head -12")
print(out)

ssh.close()
print()
print("部署完成" if (all_same and healthy) else "部署完成，但存在异常，请检查")
