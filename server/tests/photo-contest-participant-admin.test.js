/**
 * 管理后台 · 参赛信息编辑 / 删除（2026-12-18）
 *
 * 覆盖：
 *   A. 行为层（桩连接池走真实控制器）：
 *      编辑展示昵称 / 联系方式（校验 + 落库 + 归档期次只读）；
 *      删除参赛者（无作品才可删、归档只读、删除后按剩余最大参赛号回收 next_entry_no）；
 *   B. 静态接线：路由 / 后台 API 封装 / 参赛信息卡片右侧「编辑·删除」按钮 / 编辑弹窗 / 样式。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

let passed = 0
async function check(name, fn) {
  await fn()
  passed++
  console.log('PASS:', name)
}

let handler = async () => [[], []]
const calls = []
const flat = (sql) => String(sql).replace(/\s+/g, ' ').trim()
function record(sql, params) { calls.push({ sql: flat(sql), params: params || [] }) }

const fakePool = {
  async query(sql, params) { record(sql, params); return handler(flat(sql), params || []) },
  async getConnection() {
    return {
      async beginTransaction() { record('BEGIN') },
      async commit() { record('COMMIT') },
      async rollback() { record('ROLLBACK') },
      release() { record('RELEASE') },
      async query(sql, params) { record(sql, params); return handler(flat(sql), params || []) }
    }
  }
}
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
function makeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function route(rules, fallback) {
  return async (sql, params) => {
    for (const rule of rules) {
      if (sql.indexOf(rule[0]) >= 0) return typeof rule[1] === 'function' ? rule[1](sql, params) : rule[1]
    }
    if (fallback) return fallback(sql, params)
    throw new Error('未预期的 SQL: ' + sql.slice(0, 160))
  }
}
function contestRow(over) {
  return Object.assign({
    id: 5, title: '银准创意园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 2, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 0, is_draft: 0, archived: 0, settled_at: null
  }, over || {})
}
function participantRow(over) {
  return Object.assign({
    id: 4, contest_id: 5, user_id: 72, display_name: '欧阳志鑫', entry_no: 1,
    real_name: '蔡梓畅', student_no: '', phone: '17266723246', wechat: '', email: 'qinnik@gmail.com',
    created_at: '2026-12-18 12:51:20', contact_updated_at: '2026-12-18 12:51:35'
  }, over || {})
}

const auditLogs = []
stub('../config/pool', fakePool)
stub('../utils/adminAudit', { writeAdminAudit: async (...args) => { auditLogs.push(args) } })
stub('../services/contestSettleService', {
  reopenContest: async () => ({}), settleContest: async () => ({}),
  resolveAwardTiers: () => [], parseQuota: () => ({ mode: 'fixed', first: 1, second: 1, third: 1 })
})
const controller = require('../controllers/contestController')

// ======================= A. 行为层 =======================

async function testUpdateParticipant() {
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow()], []]],
    ['UPDATE photo_contest_participant SET display_name = ?', [{ affectedRows: 1 }, []]]
  ])
  const res = makeRes()
  await controller.adminUpdateParticipant({
    userId: 1, params: { id: '4' },
    body: { displayName: ' 新昵称 ', realName: ' 蔡梓畅 ', phone: '13800000000', email: 'new@example.com' }
  }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_participant SET display_name = ?') >= 0)
  assert.ok(upd, '应更新参赛者信息')
  assert.deepStrictEqual(upd.params, ['新昵称', '蔡梓畅', '13800000000', 'new@example.com', 4, 5])
  assert.ok(calls.some((c) => c.sql.indexOf('SELECT * FROM photo_contest_participant WHERE id = ?') >= 0 && c.params[0] === 4))
}

async function testUpdateValidation() {
  // 展示昵称必填
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow()], []]]
  ])
  let res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '4' }, body: { displayName: '   ' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('请填写展示昵称') >= 0, res.body.message)

  // 联系方式格式不合法
  res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '4' }, body: { displayName: '欧阳', phone: 'abc' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('格式不正确') >= 0, res.body.message)

  // 邮箱格式不合法
  res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '4' }, body: { displayName: '欧阳', email: 'bad-mail' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('邮箱') >= 0, res.body.message)

  // 参赛者不存在
  handler = route([['SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [[], []]]])
  res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '999' }, body: { displayName: 'x' } }, res)
  assert.strictEqual(res.body.code, 404)

  // 归档期次只读
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ archived: 1 })], []]]
  ])
  res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '4' }, body: { displayName: '新昵称' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('归档') >= 0)

  // 允许清空联系方式（留空 = 清除）
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow()], []]],
    ['UPDATE photo_contest_participant SET display_name = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminUpdateParticipant({ params: { id: '4' }, body: { displayName: '欧阳', realName: '', phone: '', email: '' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_participant SET display_name = ?') >= 0)
  assert.deepStrictEqual(upd.params, ['欧阳', '', '', '', 4, 5])
}

async function testDeleteParticipant() {
  // 有作品记录 → 拒绝删除并回滚
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? FOR UPDATE', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow()], []]],
    ['SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?', [[{ total: 1 }], []]]
  ])
  let res = makeRes()
  await controller.adminDeleteParticipant({ params: { id: '4' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('已有') >= 0 || res.body.message.indexOf('作品') >= 0, res.body.message)
  assert.ok(calls.some((c) => c.sql === 'ROLLBACK'))
  assert.ok(!calls.some((c) => c.sql.indexOf('DELETE FROM photo_contest_participant') >= 0), '有作品时不得删除')

  // 归档期次只读
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? FOR UPDATE', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ archived: 1 })], []]]
  ])
  res = makeRes()
  await controller.adminDeleteParticipant({ params: { id: '4' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('归档') >= 0)

  // 不存在
  handler = route([['SELECT * FROM photo_contest_participant WHERE id = ? FOR UPDATE', [[], []]]])
  res = makeRes()
  await controller.adminDeleteParticipant({ params: { id: '999' } }, res)
  assert.strictEqual(res.body.code, 404)

  // 无作品 → 删除成功，并按剩余最大参赛号回收 next_entry_no
  calls.length = 0
  auditLogs.length = 0
  handler = route([
    ['SELECT * FROM photo_contest_participant WHERE id = ? FOR UPDATE', [[participantRow()], []]],
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow()], []]],
    ['SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?', [[{ total: 0 }], []]],
    ['DELETE FROM photo_contest_participant WHERE id = ?', [{ affectedRows: 1 }, []]],
    ['SELECT COALESCE(MAX(entry_no), 0) AS max_no FROM photo_contest_participant WHERE contest_id = ?', [[{ max_no: 2 }], []]],
    ['UPDATE photo_contest SET next_entry_no = ? WHERE id = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminDeleteParticipant({ params: { id: '4' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.deleted, true)
  assert.strictEqual(res.body.data.nextEntryNo, 3, '删除后 next_entry_no 应为剩余最大参赛号 + 1')
  const del = calls.find((c) => c.sql === 'DELETE FROM photo_contest_participant WHERE id = ?')
  assert.ok(del && del.params[0] === 4)
  const reset = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET next_entry_no = ? WHERE id = ?') >= 0)
  assert.deepStrictEqual(reset.params, [3, 5])
  assert.ok(calls.some((c) => c.sql === 'COMMIT'))
  assert.ok(auditLogs.some((log) => log[1] === 'contest.participant.delete'))
}

// ======================= B. 静态接线 =======================

async function testStaticWiring() {
  const routes = readServer('routes/adminRoutes.js')
  ;[
    "router.put('/contest/participants/:id', requireAdmin('content.manage'), contestController.adminUpdateParticipant)",
    "router.delete('/contest/participants/:id', requireAdmin('content.manage'), contestController.adminDeleteParticipant)"
  ].forEach((line) => assert.ok(routes.indexOf(line) >= 0, '缺路由: ' + line))
  const ctrl = readServer('controllers/contestController.js')
  ;['exports.adminUpdateParticipant =', 'exports.adminDeleteParticipant =', 'contest.participant.update', 'contest.participant.delete']
    .forEach((s) => assert.ok(ctrl.indexOf(s) >= 0, '控制器缺 ' + s))

  const adminApi = read('pkg-admin/utils/admin.js')
  ;["updateContestParticipant: (id, data) => put('/contest/participants/' + id, data || {})", "deleteContestParticipant: (id) => del('/contest/participants/' + id)"]
    .forEach((s) => assert.ok(adminApi.indexOf(s) >= 0, '后台 API 缺 ' + s))

  const adminJs = read('pkg-admin/admin/index.js')
  ;['openContestParticipantEdit(e)', 'closeContestParticipantEdit()', 'onContestParticipantInput(e)',
    'submitContestParticipantEdit()', 'deleteContestParticipant(e)', 'contestParticipantEdit: { show: false',
    'admin.updateContestParticipant(f.id', 'admin.deleteContestParticipant(id)']
    .forEach((s) => assert.ok(adminJs.indexOf(s) >= 0, '后台页面缺 ' + s))

  const adminWxml = read('pkg-admin/admin/index.wxml')
  ;['class="row-actions participant-actions"', 'bindtap="openContestParticipantEdit"', 'bindtap="deleteContestParticipant"',
    '>编辑</text>', '>删除</text>', 'contestParticipantEdit.show', 'bindinput="onContestParticipantInput"', 'bindtap="submitContestParticipantEdit"']
    .forEach((s) => assert.ok(adminWxml.indexOf(s) >= 0, '后台 WXML 缺 ' + s))
  // 按钮在参赛信息列表循环卡片内、位于信息区之后
  const loopIdx = adminWxml.indexOf('wx:for="{{contestParticipants}}"')
  const editBtnIdx = adminWxml.indexOf('bindtap="openContestParticipantEdit"')
  const delBtnIdx = adminWxml.indexOf('bindtap="deleteContestParticipant"')
  assert.ok(loopIdx >= 0 && editBtnIdx > loopIdx && delBtnIdx > editBtnIdx, '编辑 / 删除按钮应在参赛者卡片信息右侧')

  const adminWxss = read('pkg-admin/admin/index.wxss')
  ;['.participant-actions', '.pe-field', '.pe-label'].forEach((s) => assert.ok(adminWxss.indexOf(s) >= 0, '后台样式缺 ' + s))
}

;(async () => {
  await check('A1. 编辑参赛信息：展示昵称 + 联系方式校验并落库（仅更新对应期次参赛者）', testUpdateParticipant)
  await check('A2. 编辑校验：昵称必填 / 手机邮箱格式 / 不存在 404 / 归档只读 / 留空可清除联系方式', testUpdateValidation)
  await check('A3. 删除参赛信息：无作品可删并回收 next_entry_no；有作品 / 归档 / 不存在均拒绝', testDeleteParticipant)
  await check('B1. 静态接线：路由 + API + 卡片右侧编辑删除按钮 + 编辑弹窗 + 样式', testStaticWiring)
  console.log('photo-contest-participant-admin: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
