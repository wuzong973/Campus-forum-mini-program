/**
 * 校园摄影大赛 · 奖项设置可编辑（2026-12-17）
 *
 * 后台「奖项设置」可编辑各档奖项名称 / 奖品文案（名次区间固定），
 * 保存到 photo_contest.award_scheme，同步到：
 *   - 前台活动页奖品展示（contest.awardScheme，图二「点击文字查看奖品」）
 *   - 获奖公示 / 管理后台获奖名单（awardText / awardPrize）
 *   - 结束结算评奖与获奖通知（planAwards / settleContest 同口径）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}

// ======================= 桩 =======================
let handler = null
const calls = []
function flat(sql) { return String(sql).replace(/\s+/g, ' ').trim() }
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', {
  async query(sql, params) {
    calls.push({ sql: flat(sql), params: params || [] })
    return handler(flat(sql), params || [])
  }
})
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
const settleService = require('../services/contestSettleService')
const controller = require('../controllers/contestController')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function contestRow(over) {
  return Object.assign({
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 2, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 1, settled_at: null
  }, over || {})
}
const CUSTOM = JSON.stringify([
  { level: 1, name: '最佳摄影奖', prize: '1000元相机器材券' },
  { level: 2, name: '第二名', prize: '600元相机器材券' },
  { level: 4, name: '优秀奖（第4—50名）', prize: '50元咖啡券' }
])

// A1. resolveAwardTiers：默认 / 自定义覆盖 / 非法输入回退，始终返回 5 档且保留 maxRank
function testResolveTiers() {
  const def = settleService.resolveAwardTiers(null)
  assert.strictEqual(def.length, 5)
  assert.deepStrictEqual(def.map((t) => t.maxRank), [1, 2, 3, 50, 100])
  assert.strictEqual(def[0].name, '第一名')
  assert.strictEqual(def[0].prize, '800元银准创意园消费代金券')

  const custom = settleService.resolveAwardTiers(CUSTOM)
  assert.strictEqual(custom[0].name, '最佳摄影奖')
  assert.strictEqual(custom[0].prize, '1000元相机器材券')
  assert.strictEqual(custom[1].prize, '600元相机器材券')
  assert.strictEqual(custom[2].name, '第三名', '未覆盖档位回退默认')
  assert.strictEqual(custom[2].prize, '300元银准创意园消费代金券')
  assert.strictEqual(custom[3].name, '优秀奖（第4—50名）')
  assert.strictEqual(custom[3].prize, '50元咖啡券')
  assert.strictEqual(custom[4].prize, '10元银准创意园消费代金券')
  assert.deepStrictEqual(custom.map((t) => t.maxRank), [1, 2, 3, 50, 100])

  // 非法 JSON / 非数组 / 空项 → 回退默认
  assert.strictEqual(settleService.resolveAwardTiers('not-json')[0].name, '第一名')
  assert.strictEqual(settleService.resolveAwardTiers({ level: 1, name: 'x' })[0].name, '第一名')
  assert.strictEqual(settleService.resolveAwardTiers([{ level: 1, name: '  ', prize: '' }])[0].name, '第一名')
  assert.strictEqual(settleService.resolveAwardTiers([{ level: 99, name: 'x', prize: 'y' }])[0].name, '第一名')
}

// A2. planAwards 第三参自定义方案：结算评奖的 awardText / prize 用后台编辑后的文案
function testPlanAwardsCustom() {
  const entries = [
    { id: 1, vote_count: 30 },
    { id: 2, vote_count: 20 },
    { id: 3, vote_count: 10 },
    { id: 4, vote_count: 5 },
    { id: 5, vote_count: 0 }
  ]
  const plans = settleService.planAwards(entries, null, CUSTOM)
  assert.strictEqual(plans.length, 4, '0 票作品不获奖')
  assert.strictEqual(plans[0].level, 1)
  assert.strictEqual(plans[0].awardText, '最佳摄影奖')
  assert.strictEqual(plans[0].prize, '1000元相机器材券')
  assert.strictEqual(plans[1].prize, '600元相机器材券')
  assert.strictEqual(plans[2].awardText, '第三名')
  assert.strictEqual(plans[3].awardText, '优秀奖（第4—50名）')
  assert.strictEqual(plans[3].prize, '50元咖啡券')
  // 不传第三参仍走默认方案（兼容旧调用）
  const defPlans = settleService.planAwards(entries, null)
  assert.strictEqual(defPlans[0].awardText, '第一名')
  assert.strictEqual(defPlans[0].prize, '800元银准创意园消费代金券')
}

// A3. 公开概览：contest.awardScheme 返回后台编辑后的奖项（前台活动页同步显示），NULL 回退默认
async function testOverviewCustomScheme() {
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow({ award_scheme: CUSTOM })], []]
    if (sql.indexOf('FROM photo_contest_participant WHERE contest_id = ?) AS participants') >= 0) return [[{ participants: 2, entries: 3, votes: 8 }], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  const res = makeRes()
  await controller.overview({ userId: 0 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const scheme = res.body.data.contest.awardScheme
  assert.strictEqual(scheme.length, 5)
  assert.strictEqual(scheme[0].name, '最佳摄影奖')
  assert.strictEqual(scheme[0].prize, '1000元相机器材券')
  assert.strictEqual(scheme[3].prize, '50元咖啡券')
  assert.strictEqual(scheme[4].name, '第51—100名')

  // NULL → 默认方案
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow({ award_scheme: null })], []]
    if (sql.indexOf('FROM photo_contest_participant WHERE contest_id = ?) AS participants') >= 0) return [[{ participants: 0, entries: 0, votes: 0 }], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  const res2 = makeRes()
  await controller.overview({ userId: 0 }, res2)
  assert.strictEqual(res2.body.data.contest.awardScheme[0].prize, '800元银准创意园消费代金券')
}

// A4. 获奖公示文案同步：adminOverview 的 awards 使用自定义奖项名称 / 奖品
async function testAdminOverviewAwardsCustom() {
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow({ award_scheme: CUSTOM })], []]
    if (sql.indexOf('FROM photo_contest_award') >= 0) {
      return [[{ entry_id: 21, award_level: 1, rank_no: 1, vote_count: 30, entry_no: 1, title: '晚霞', display_name: '小李', nick_name: '小李' }], []]
    }
    if (sql.indexOf('AS participants') >= 0) return [[{ participants: 1, approvedEntries: 1, removedEntries: 0, votes: 30, todayVotes: 2 }], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  const res = makeRes()
  await controller.adminOverview({ userId: 1 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.awards[0].awardText, '最佳摄影奖')
  assert.strictEqual(res.body.data.awards[0].awardPrize, '1000元相机器材券')
  assert.strictEqual(res.body.data.contest.awardScheme[0].name, '最佳摄影奖')
}

// A5. 后台保存奖项设置：落库 award_scheme JSON 并返回更新后的 awardScheme
async function testAdminUpdateAwardScheme() {
  let current = contestRow()
  handler = (sql, params) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[Object.assign({}, current)], []]
    if (sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0) {
      Object.assign(current, params[0])
      return [{ affectedRows: 1 }, []]
    }
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  calls.length = 0
  const res = makeRes()
  await controller.adminUpdateContest({
    userId: 1,
    body: {
      awardScheme: [
        { level: 1, name: ' 特等奖 ', prize: ' 2000元大礼包 ' },
        { level: 2, name: '一等奖', prize: '1000元大礼包' },
        { level: 3, name: '二等奖', prize: '500元大礼包' },
        { level: 4, name: '三等奖', prize: '100元大礼包' },
        { level: 5, name: '参与奖', prize: '20元大礼包' }
      ]
    }
  }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.ok(upd, '应执行 UPDATE photo_contest')
  const saved = JSON.parse(upd.params[0].award_scheme)
  assert.strictEqual(saved.length, 5)
  assert.deepStrictEqual(saved[0], { level: 1, name: '特等奖', prize: '2000元大礼包' }, '名称 / 奖品需 trim 后落库')
  assert.strictEqual(res.body.data.contest.awardScheme[0].name, '特等奖')
  assert.strictEqual(res.body.data.contest.awardScheme[0].prize, '2000元大礼包')
  assert.strictEqual(res.body.data.contest.awardScheme[4].name, '参与奖')

  // 传 null 恢复默认方案（落库 NULL）
  calls.length = 0
  const resReset = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { awardScheme: null } }, resReset)
  assert.strictEqual(resReset.body.code, 200, JSON.stringify(resReset.body))
  const upd2 = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd2.params[0].award_scheme, null)
  assert.strictEqual(resReset.body.data.contest.awardScheme[0].name, '第一名')
}

// A6. 后台保存校验：非数组 / 档位数不对 / 顺序错 / 空名称 / 名称超20 / 空奖品 / 奖品超60 全部 400
async function testAdminUpdateAwardValidation() {
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    throw new Error('参数校验失败不应写库: ' + sql.slice(0, 100))
  }
  const okRows = [
    { level: 1, name: '第一名', prize: '800元' },
    { level: 2, name: '第二名', prize: '500元' },
    { level: 3, name: '第三名', prize: '300元' },
    { level: 4, name: '第4—50名', prize: '20元' },
    { level: 5, name: '第51—100名', prize: '10元' }
  ]
  const clone = () => okRows.map((r) => Object.assign({}, r))
  const cases = [
    ['非数组', { awardScheme: 'abc' }],
    ['档位不足', { awardScheme: clone().slice(0, 4) }],
    ['顺序错', { awardScheme: clone().map((r, i) => Object.assign({}, r, { level: i === 0 ? 2 : (i === 1 ? 1 : r.level) })) }],
    ['空名称', { awardScheme: clone().map((r, i) => i === 2 ? Object.assign({}, r, { name: '  ' }) : r) }],
    ['名称超长', { awardScheme: clone().map((r, i) => i === 0 ? Object.assign({}, r, { name: '一'.repeat(21) }) : r) }],
    ['空奖品', { awardScheme: clone().map((r, i) => i === 4 ? Object.assign({}, r, { prize: '' }) : r) }],
    ['奖品超长', { awardScheme: clone().map((r, i) => i === 0 ? Object.assign({}, r, { prize: '奖'.repeat(61) }) : r) }]
  ]
  for (const [label, body] of cases) {
    const res = makeRes()
    await controller.adminUpdateContest({ userId: 1, body }, res)
    assert.strictEqual(res.body.code, 400, label + ' 应返回 400，实际 ' + JSON.stringify(res.body))
  }
}

// ======================= 静态护栏 =======================
check('B1. 管理后台：奖项设置可编辑（名称 + 奖品输入框，保存 / 收起 / 同步服务端返回值）', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  ;['bindtap="openAwardEdit"', 'bindtap="closeAwardEdit"', 'bindtap="saveAwardEdit"',
    'awardEditOpen', 'wx:for="{{awardEdit}}"', 'bindinput="onAwardEditInput"',
    'data-index="{{index}}"', 'data-key="name"', 'data-key="prize"', 'maxlength="20"', 'maxlength="60"',
    'contestAwardScheme', '奖项设置'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'admin wxml 缺 ' + s)
  })
  // 静态展示块仍在（收起态展示当前已保存的奖项）
  assert.ok(wxml.indexOf('wx:for="{{contestAwardScheme}}"') >= 0, '收起态需展示当前奖项方案')

  const js = read('pkg-admin/admin/index.js')
  ;['awardEditOpen: false', 'awardEditSaving: false', 'awardEdit: []',
    'openAwardEdit()', 'closeAwardEdit()', 'onAwardEditInput(e)', 'async saveAwardEdit()',
    "patch['awardEdit[' + index + '].' + key]", "const payload = { awardScheme: rows }", "await admin.updateContest(payload)",
    'contestAwardScheme: scheme', 'overview.contest.awardScheme'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'admin js 缺 ' + s)
  })
  assert.ok(js.indexOf('payload.contestId = Number(this.data.contestActiveId)') >= 0, '保存奖项需带当前期次 contestId')
  assert.ok(js.indexOf('请填写第') >= 0, '前端需校验奖项名称 / 奖品必填与长度')
  assert.ok(js.indexOf('奖项设置已保存') >= 0)

  const css = read('pkg-admin/admin/index.wxss')
  ;['.award-edit-row {', '.award-edit-fields {', '.award-edit-name {', '.award-edit-row .contest-award-tag {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'admin wxss 缺 ' + s))
})

check('B2. 服务端 / 数据库：award_scheme 字段、自定义文案贯通前台展示 / 公示 / 结算', () => {
  const initSql = readServer('sql/init.sql')
  assert.ok(initSql.indexOf('`award_scheme` json DEFAULT NULL') >= 0, 'init.sql 缺 award_scheme 列')
  const migrations = readServer('utils/migrations.js')
  assert.ok(migrations.indexOf("ensureColumn('photo_contest', 'award_scheme', 'JSON DEFAULT NULL')") >= 0, 'migrations 缺 award_scheme 列迁移')

  const settle = readServer('services/contestSettleService.js')
  ;['function resolveAwardTiers(raw)', 'function planAwards(entries, _rawQuota, rawScheme)',
    'const tiers = resolveAwardTiers(rawScheme)', 'planAwards(entries, contest.award_quota, contest.award_scheme)',
    'resolveAwardTiers,'].forEach((s) => {
    assert.ok(settle.indexOf(s) >= 0, 'contestSettleService 缺 ' + s)
  })

  const ctrl = readServer('controllers/contestController.js')
  ;['awardScheme: contestSettleService.resolveAwardTiers(row.award_scheme)',
    'function awardTextOf(level, rawScheme)', 'function awardPrizeOf(level, rawScheme)',
    'contestSettleService.resolveAwardTiers(contest.award_scheme)',
    'body.awardScheme !== undefined', "patch.award_scheme = JSON.stringify(normalized)",
    "patch.award_scheme = null", '奖项设置需包含完整的', '档奖项名称需填写且不超过20个字', '档奖品内容需填写且不超过60个字'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, 'contestController 缺 ' + s)
  })
  // 所有获奖文案输出点都要带上本场自定义方案（不能有漏传的 awardTextOf(row.award_level)）
  const bare = ctrl.match(/awardTextOf\(row\.award_level\)/g) || []
  assert.strictEqual(bare.length, 0, '仍有未传 award_scheme 的 awardTextOf 调用：' + bare.length + ' 处')
  const barePrize = ctrl.match(/awardPrizeOf\(row\.award_level\)/g) || []
  assert.strictEqual(barePrize.length, 0, '仍有未传 award_scheme 的 awardPrizeOf 调用：' + barePrize.length + ' 处')

  // 前台活动页：奖品展开区继续读取 contest.awardScheme（后台保存后同步显示）
  const frontWxml = read('pkg-feature/pages/photo-contest/index.wxml')
  assert.ok(frontWxml.indexOf('wx:for="{{contest.awardScheme}}"') >= 0 && frontWxml.indexOf('pc-hero-prize-gift') >= 0)
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. resolveAwardTiers：默认 / 自定义覆盖 / 非法输入回退', testResolveTiers)
  await checkAsync('A2. planAwards：结算评奖使用后台编辑后的奖项名称与奖品', testPlanAwardsCustom)
  await checkAsync('A3. 公开概览：awardScheme 返回后台编辑后的奖项，NULL 回退默认', testOverviewCustomScheme)
  await checkAsync('A4. 后台获奖名单：awardText / awardPrize 同步自定义文案', testAdminOverviewAwardsCustom)
  await checkAsync('A5. 后台保存奖项设置：落库并返回最新 awardScheme；null 恢复默认', testAdminUpdateAwardScheme)
  await checkAsync('A6. 后台保存校验：格式 / 档位 / 顺序 / 名称与奖品长度 全部 400', testAdminUpdateAwardValidation)
  console.log('\nphoto-contest-award-scheme: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
