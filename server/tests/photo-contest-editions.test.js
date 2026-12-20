/**
 * 校园摄影大赛 · 多期次（edition）护栏（2026-12-17）
 *
 * 覆盖：
 *   A. 行为层（桩连接池，走真实控制器 / 中间件）：
 *      attachContest / attachEntryContest 期次解析；公开期次列表（不含草稿）；
 *      复制新建草稿；发布草稿（同一时间仅一期进行中）；归档规则；归档只读；
 *      每日票额按 contest_id 隔离；更新指定期次；
 *   B. 静态接线：迁移 SQL / init.sql / runMigrations 的三处列与主键、
 *      路由、定时扫描全部进行中期次、小程序与后台的期次入口。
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
  async query(sql, params) {
    record(sql, params)
    return handler(flat(sql), params || [])
  },
  async getConnection() {
    return {
      async beginTransaction() { record('BEGIN') },
      async commit() { record('COMMIT') },
      async rollback() { record('ROLLBACK') },
      release() { record('RELEASE') },
      async query(sql, params) {
        record(sql, params)
        return handler(flat(sql), params || [])
      }
    }
  }
}
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function route(rules, fallback) {
  return async (sql, params) => {
    for (const rule of rules) {
      if (sql.indexOf(rule[0]) >= 0) {
        const out = typeof rule[1] === 'function' ? rule[1](sql, params) : rule[1]
        return out
      }
    }
    if (fallback) return fallback(sql, params)
    throw new Error('未预期的 SQL: ' + sql.slice(0, 160))
  }
}
function contestRow(over) {
  return Object.assign({
    id: 1, title: '校园摄影大赛', subtitle: '副标题', intro: '说明', cover_url: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 1, is_draft: 0, archived: 0,
    settled_at: null, created_at: '2026-12-16 10:00:00'
  }, over || {})
}

const reopenCalls = []
stub('../config/pool', fakePool)
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
stub('../services/contestSettleService', {
  reopenContest: async (id) => { reopenCalls.push(id); return { reopened: true } },
  settleContest: async () => ({ settled: true }),
  resolveAwardTiers: () => [],
  parseQuota: () => ({ mode: 'fixed', first: 1, second: 1, third: 1 })
})
const controller = require('../controllers/contestController')

// ======================= A. 行为层 =======================

async function testAttachContest() {
  // 显式 contestId 优先
  let req = { query: { contestId: '3' }, body: {} }
  await controller.attachContest(req, makeRes(), () => {})
  assert.strictEqual(req.contestId, 3)

  // 未显式指定：取默认期次（进行中优先 / 最新）
  handler = route([['FROM photo_contest WHERE is_draft = 0 ORDER BY', [[{ id: 5 }], []]]])
  req = { query: {}, body: {} }
  await controller.attachContest(req, makeRes(), () => {})
  assert.strictEqual(req.contestId, 5)
}

async function testAttachEntryContest() {
  let req = { query: {}, body: {}, path: '/entry/11' }
  handler = route([['SELECT contest_id FROM photo_contest_entry WHERE id = ?', [[{ contest_id: 4 }], []]]])
  await controller.attachEntryContest(req, makeRes(), () => {})
  assert.strictEqual(req.contestId, 4)

  // 作品不存在 → 回落到默认期次
  handler = route([
    ['SELECT contest_id FROM photo_contest_entry WHERE id = ?', [[], []]],
    ['FROM photo_contest WHERE is_draft = 0 ORDER BY', [[{ id: 2 }], []]]
  ])
  req = { query: {}, body: {}, path: '/entry/999' }
  await controller.attachEntryContest(req, makeRes(), () => {})
  assert.strictEqual(req.contestId, 2)
}

async function testEditions() {
  handler = route([['FROM photo_contest WHERE is_draft = 0 ORDER BY id ASC', [
    [
      { id: 1, title: '第一届', subtitle: '', status: 0, settled_at: '2026-12-10 20:00:00', archived: 1, is_draft: 0, created_at: '2026-12-01 10:00:00' },
      { id: 2, title: '第二届', subtitle: '夏', status: 1, settled_at: null, archived: 0, is_draft: 0, created_at: '2026-12-17 10:00:00' }
    ], []
  ]]])
  const res = makeRes()
  await controller.editions({}, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.currentId, 2, '当前期应为进行中的第 2 期')
  assert.strictEqual(data.list.length, 2)
  assert.strictEqual(data.list[0].id, 2)
  assert.strictEqual(data.list[0].editionNo, 2)
  assert.strictEqual(data.list[0].active, true)
  assert.strictEqual(data.list[0].statusText, '进行中')
  assert.strictEqual(data.list[1].editionNo, 1)
  assert.strictEqual(data.list[1].archived, true)
  assert.strictEqual(data.list[1].active, false)
  const sql = calls.find((c) => c.sql.indexOf('FROM photo_contest WHERE is_draft = 0 ORDER BY id ASC') >= 0)
  assert.ok(sql && sql.sql.indexOf('is_draft = 0') >= 0, '公开期次列表不含草稿')
  // 每期卡片所需字段：阶段开关 / 封面 / 票数上限（来自 mapContest）
  assert.strictEqual(typeof data.list[0].entryOpen, 'boolean')
  assert.strictEqual(typeof data.list[0].voteOpen, 'boolean')
  assert.ok('coverUrl' in data.list[0] && 'dailyVoteLimit' in data.list[0] && 'maxEntriesPerUser' in data.list[0])
  assert.strictEqual(data.list[0].joined, false, '未登录时每期 joined 均为 false')
}

async function testEditionsJoined() {
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest WHERE is_draft = 0 ORDER BY id ASC', [
      [
        Object.assign(contestRow({ id: 1, title: '第一届', status: 0, archived: 1, cover_url: '/uploads/a.jpg' }), { settled_at: '2026-12-10 20:00:00', created_at: '2026-12-01 10:00:00' }),
        Object.assign(contestRow({ id: 2, title: '第二届', status: 1, cover_url: '' }), { created_at: '2026-12-17 10:00:00' })
      ], []
    ]],
    ['SELECT contest_id FROM photo_contest_participant WHERE user_id = ?', [[{ contest_id: 2 }], []]]
  ])
  const res = makeRes()
  await controller.editions({ userId: 5 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const list = res.body.data.list
  const second = list.find((item) => item.id === 2)
  const first = list.find((item) => item.id === 1)
  assert.strictEqual(second.joined, true, '参加过第 2 期 → joined=true')
  assert.strictEqual(second.coverUrl, '')
  assert.strictEqual(first.joined, false)
  assert.strictEqual(first.coverUrl, '/uploads/a.jpg')
  assert.strictEqual(first.archived, true)
  assert.strictEqual(first.editionNo, 1)
  assert.strictEqual(second.editionNo, 2)
  const q = calls.find((c) => c.sql.indexOf('SELECT contest_id FROM photo_contest_participant') >= 0)
  assert.ok(q && q.params[0] === 5, '按当前登录用户查询参与过的期次')
}

async function testAdminListContests() {
  calls.length = 0
  handler = route([['FROM photo_contest c ORDER BY c.id ASC', [
    [
      Object.assign(contestRow({ id: 1, archived: 1, status: 0 }), { stat_participants: 12, stat_approved: 10, stat_removed: 1, stat_votes: 88 }),
      Object.assign(contestRow({ id: 2, status: 1 }), { stat_participants: 3, stat_approved: 2, stat_removed: 0, stat_votes: 5 }),
      Object.assign(contestRow({ id: 3, is_draft: 1, status: 0, title: '草稿期' }), { stat_participants: 0, stat_approved: 0, stat_removed: 0, stat_votes: 0 })
    ], []
  ]]])
  const res = makeRes()
  await controller.adminListContests({}, res)
  assert.strictEqual(res.body.code, 200)
  const data = res.body.data
  assert.strictEqual(data.currentId, 2)
  assert.strictEqual(data.list.length, 3)
  assert.strictEqual(data.list[0].id, 3, '按 id 倒序（新期在前）')
  assert.strictEqual(data.list[0].editionNo, 3)
  assert.strictEqual(data.list[0].isDraft, true)
  assert.strictEqual(data.list[0].statusText, '草稿（未发布）')
  const active = data.list.find((item) => item.id === 2)
  assert.strictEqual(active.participants, 3)
  assert.strictEqual(active.approvedEntries, 2)
  assert.strictEqual(active.votes, 5)
  assert.strictEqual(active.canDelete, false, '进行中的期次不可删除')
  const ended = data.list.find((item) => item.id === 1)
  assert.strictEqual(ended.entryTotal, 0)
  assert.strictEqual(ended.canDelete, false, '已有参赛数据的往期不可删除')
  const draft = data.list[0]
  assert.strictEqual(draft.entryTotal, 0)
  assert.strictEqual(draft.canDelete, true, '空白草稿可删除（且至少还有另一期）')
}

async function testAdminCreateContest() {
  calls.length = 0
  const source = contestRow({
    id: 2, title: '第二届摄影大赛', subtitle: '夏', intro: '规则说明', cover_url: '/uploads/cover.jpg',
    daily_vote_limit: 8, max_entries_per_user: 1, award_quota: '{"first":1}', award_scheme: '[{"level":1,"name":"金奖","prize":"相机"}]'
  })
  const created = contestRow({ id: 9, title: '新一期', subtitle: '夏', intro: '规则说明', is_draft: 1, status: 0 })
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', (sql, params) => {
      const id = Number(params[0])
      if (id === 2) return [[source], []]
      if (id === 9) return [[created], []]
      return [[], []]
    }],
    ['INSERT INTO photo_contest', [{ insertId: 9 }, []]]
  ])
  const res = makeRes()
  await controller.adminCreateContest({ body: { copyFromId: 2, title: ' 新一期 ' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const insert = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest') >= 0)
  assert.ok(insert, '应插入新期次')
  assert.ok(insert.sql.indexOf('is_draft') >= 0 && insert.sql.indexOf('archived') >= 0)
  // title / subtitle / intro / cover / daily_vote_limit / max_entries / quota / scheme
  assert.strictEqual(insert.params[0], '新一期')
  assert.strictEqual(insert.params[1], '夏')
  assert.strictEqual(insert.params[2], '规则说明')
  assert.strictEqual(insert.params[3], '/uploads/cover.jpg')
  assert.strictEqual(insert.params[4], 8)
  assert.strictEqual(insert.params[5], 1)
  assert.strictEqual(insert.params[6], '{"first":1}')
  assert.strictEqual(insert.params[7], '[{"level":1,"name":"金奖","prize":"相机"}]')
  assert.strictEqual(res.body.data.contest.isDraft, true)
  assert.strictEqual(res.body.data.copyFromId, 2)
}

async function testAdminCreateContestMissingSource() {
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[], []]]])
  const res = makeRes()
  await controller.adminCreateContest({ body: { copyFromId: 99 } }, res)
  assert.strictEqual(res.body.code, 404)
  assert.ok(res.body.message.indexOf('源期次不存在') >= 0)
}

async function testAdminPublishContest() {
  // 有进行中期次时拒绝发布（同一时间只允许一期进行中）
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 9, is_draft: 1, status: 0 })], []]],
    ['SELECT id, title FROM photo_contest WHERE id <> ?', [[{ id: 2, title: '第二届' }], []]]
  ])
  let res = makeRes()
  await controller.adminPublishContest({ params: { id: '9' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('进行中的期次') >= 0, res.body.message)

  // 草稿发布：is_draft=0, status=1, archived=0, settled_at=NULL, next_entry_no=1
  calls.length = 0
  const draft = contestRow({ id: 9, is_draft: 1, status: 0, title: '新一期' })
  const published = contestRow({ id: 9, is_draft: 0, status: 1, title: '新一期' })
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', (sql, params) => [[Number(params[0]) === 9 ? (calls.some((c) => c.sql.indexOf('UPDATE photo_contest SET is_draft = 0') >= 0) ? published : draft) : null], []]],
    ['SELECT id, title FROM photo_contest WHERE id <> ?', [[], []]],
    ['UPDATE photo_contest SET is_draft = 0', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminPublishContest({ params: { id: '9' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET is_draft = 0, status = 1, archived = 0, settled_at = NULL, next_entry_no = 1') >= 0)
  assert.ok(upd, '草稿发布需重置 is_draft/status/archived/settled_at/next_entry_no')
  assert.deepStrictEqual(upd.params, [9])

  // 已归档不可发布
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 5, archived: 1, status: 0 })], []]]])
  res = makeRes()
  await controller.adminPublishContest({ params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('已归档') >= 0)
}

async function testAdminArchiveContest() {
  // 草稿无需归档
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 9, is_draft: 1, status: 0 })], []]]])
  let res = makeRes()
  await controller.adminArchiveContest({ params: { id: '9' } }, res)
  assert.strictEqual(res.body.code, 400)

  // 进行中不可归档
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 2, status: 1 })], []]]])
  res = makeRes()
  await controller.adminArchiveContest({ params: { id: '2' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('结束') >= 0)

  // 已结束期次归档
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', (sql, params) => [[calls.some((c) => c.sql.indexOf('UPDATE photo_contest SET archived = 1') >= 0) ? contestRow({ id: 1, status: 0, archived: 1 }) : contestRow({ id: 1, status: 0, archived: 0 })], []]],
    ['UPDATE photo_contest SET archived = 1 WHERE id = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminArchiveContest({ params: { id: '1' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.ok(calls.some((c) => c.sql === 'UPDATE photo_contest SET archived = 1 WHERE id = ?' && c.params[0] === 1))
}

async function testAdminUpdateArchivedAndTarget() {
  // 归档只读
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 1, archived: 1, status: 0 })], []]]])
  let res = makeRes()
  await controller.adminUpdateContest({ body: { title: '改名', contestId: 1 }, params: {} }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('归档') >= 0)

  // 指定 contestId 更新对应期次（不落到默认期）
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', (sql, params) => [[contestRow({ id: Number(params[0]), title: '新标题' })], []]],
    ['UPDATE photo_contest SET ? WHERE id = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminUpdateContest({ body: { title: '新标题', contestId: 3 }, params: {} }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd.params[1], 3, '更新应落到 contestId 指定的期次')
}

async function testVoteDailyIsolation() {
  calls.length = 0
  const contest = contestRow({ id: 2, daily_vote_limit: 10 })
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contest], []]],
    ['SELECT id, user_id, status, vote_count FROM photo_contest_entry WHERE id = ? AND contest_id = ?', [[{ id: 11, user_id: 9, status: 1, vote_count: 3 }], []]],
    ['INSERT IGNORE INTO photo_contest_vote_daily', [{ affectedRows: 1 }, []]],
    ['UPDATE photo_contest_vote_daily SET used = used + ?', [{ affectedRows: 1 }, []]],
    ['INSERT INTO photo_contest_vote (', [{ affectedRows: 1 }, []]],
    ['UPDATE photo_contest_entry SET vote_count', [{ affectedRows: 1 }, []]],
    ['SELECT used FROM photo_contest_vote_daily', [[{ used: 2 }], []]]
  ])
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 2, contestId: 2 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const ins = calls.find((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_vote_daily') >= 0)
  assert.ok(ins.sql.indexOf('contest_id') >= 0, 'vote_daily 写入需带 contest_id')
  assert.strictEqual(ins.params[0], 2, '写入票额的期次应为请求指定的第 2 期')
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_vote_daily SET used = used + ?') >= 0)
  assert.strictEqual(upd.params[1], 2)
  assert.ok(calls.some((c) => c.sql.indexOf('FROM photo_contest WHERE id = ?') >= 0 && c.params[0] === 2))
}

async function testAdminUnarchiveContest() {
  // 未归档不可取消归档
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 2, status: 0, archived: 0 })], []]]])
  let res = makeRes()
  await controller.adminUnarchiveContest({ params: { id: '2' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('未归档') >= 0, res.body.message)

  // 已归档 → 取消归档：archived=0，保持已结束状态（不自动开启），写审计
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', (sql, params) => [[calls.some((c) => c.sql.indexOf('UPDATE photo_contest SET archived = 0') >= 0) ? contestRow({ id: 1, status: 0, archived: 0 }) : contestRow({ id: 1, status: 0, archived: 1 })], []]],
    ['UPDATE photo_contest SET archived = 0 WHERE id = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminUnarchiveContest({ params: { id: '1' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.contest.archived, false)
  assert.strictEqual(res.body.data.contest.status, 0, '取消归档不应自动重新开启活动')
  const upd = calls.find((c) => c.sql === 'UPDATE photo_contest SET archived = 0 WHERE id = ?')
  assert.ok(upd && upd.params[0] === 1)
  assert.ok(calls.some((c) => c.sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0 && c.params[0] === 1))
}

async function testAdminDeleteContest() {
  // 进行中的期次不可删除
  handler = route([['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 2, status: 1 })], []]]])
  let res = makeRes()
  await controller.adminDeleteContest({ params: { id: '2' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('进行中的期次不可删除') >= 0, res.body.message)

  // 最后一期不可删除
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 3, is_draft: 1, status: 0 })], []]],
    ['AS participants, (SELECT COUNT(*) FROM photo_contest_entry', [[{ participants: 0, entries: 0, votes: 0, awards: 0, others: 0 }], []]]
  ])
  res = makeRes()
  await controller.adminDeleteContest({ params: { id: '3' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('至少保留一期') >= 0, res.body.message)

  // 唯一已发布的期次不可删除（否则只剩草稿，服务端会误生成默认期次）
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 1, status: 0 })], []]],
    ['AS participants, (SELECT COUNT(*) FROM photo_contest_entry', [[{ participants: 0, entries: 0, votes: 0, awards: 0, others: 2, other_published: 0 }], []]]
  ])
  res = makeRes()
  await controller.adminDeleteContest({ params: { id: '1' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('唯一已发布') >= 0, res.body.message)

  // 有数据（参赛 / 作品 / 票数 / 获奖）的期次不可删除，引导改用归档
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 1, status: 0, archived: 1 })], []]],
    ['AS participants, (SELECT COUNT(*) FROM photo_contest_entry', [[{ participants: 5, entries: 0, votes: 0, awards: 0, others: 2, other_published: 1 }], []]]
  ])
  res = makeRes()
  await controller.adminDeleteContest({ params: { id: '1' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('不可删除') >= 0 && res.body.message.indexOf('归档') >= 0, res.body.message)

  // 空白草稿删除：清理 vote_daily / 点赞 / 收藏 + 删除期次行 + 写审计
  calls.length = 0
  handler = route([
    ['SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [[contestRow({ id: 3, is_draft: 1, status: 0, title: '草稿期' })], []]],
    ['AS participants, (SELECT COUNT(*) FROM photo_contest_entry', [[{ participants: 0, entries: 0, votes: 0, awards: 0, others: 2 }], []]],
    ['DELETE FROM photo_contest_vote_daily WHERE contest_id = ?', [{ affectedRows: 0 }, []]],
    ['DELETE FROM photo_contest_entry_like WHERE entry_id IN', [{ affectedRows: 0 }, []]],
    ['DELETE FROM photo_contest_entry_favorite WHERE entry_id IN', [{ affectedRows: 0 }, []]],
    ['DELETE FROM photo_contest WHERE id = ?', [{ affectedRows: 1 }, []]]
  ])
  res = makeRes()
  await controller.adminDeleteContest({ params: { id: '3' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.deleted, true)
  const del = calls.find((c) => c.sql === 'DELETE FROM photo_contest WHERE id = ?')
  assert.ok(del && del.params[0] === 3, '应删除该期次行')
  assert.ok(calls.some((c) => c.sql.indexOf('DELETE FROM photo_contest_vote_daily WHERE contest_id = ?') >= 0 && c.params[0] === 3))
}

// ======================= B. 静态接线 =======================

const MIGRATION = readServer('sql/2026-12-16_photo_contest.sql')
const INIT_SQL = readServer('sql/init.sql')
const MIGRATIONS_JS = readServer('utils/migrations.js')

async function testSchema() {
  ;[MIGRATION, INIT_SQL].forEach((sql, idx) => {
    const label = idx === 0 ? '迁移 SQL' : 'init.sql'
    assert.ok(sql.indexOf('`is_draft` tinyint(1)') >= 0, label + ' 缺 is_draft')
    assert.ok(sql.indexOf('`archived` tinyint(1)') >= 0, label + ' 缺 archived')
    const start = sql.indexOf('CREATE TABLE IF NOT EXISTS `photo_contest_vote_daily`')
    const block = sql.slice(start, sql.indexOf(';', start))
    assert.ok(block.indexOf('`contest_id` int(10) unsigned NOT NULL DEFAULT \'1\'') >= 0, label + ' vote_daily 缺 contest_id')
    assert.ok(block.indexOf('PRIMARY KEY (`contest_id`,`user_id`,`vote_date`)') >= 0, label + ' vote_daily 主键应为三列')
  })
  assert.ok(MIGRATIONS_JS.indexOf("ensureColumn('photo_contest', 'is_draft'") >= 0)
  assert.ok(MIGRATIONS_JS.indexOf("ensureColumn('photo_contest', 'archived'") >= 0)
  assert.ok(MIGRATIONS_JS.indexOf("ensureColumn('photo_contest_vote_daily', 'contest_id'") >= 0)
  assert.ok(MIGRATIONS_JS.indexOf('ALTER TABLE photo_contest_vote_daily DROP PRIMARY KEY, ADD PRIMARY KEY (contest_id, user_id, vote_date)') >= 0)
}

async function testRoutesStatic() {
  const routes = readServer('routes/contestRoutes.js')
  ;[
    "router.get('/editions', optionalAuth, contestController.editions)",
    "router.get('/overview', optionalAuth, contestController.attachContest, contestController.overview)",
    "router.get('/entries', optionalAuth, contestController.attachContest, contestController.listEntries)",
    "router.get('/entry/:id', optionalAuth, contestController.attachEntryContest, contestController.entryDetail)",
    "router.post('/join', auth, contestController.attachContest, contestController.join)",
    "router.post('/entry/:id/vote', auth, voteLimiter, contestController.attachEntryContest, contestController.vote)"
  ].forEach((line) => assert.ok(routes.indexOf(line) >= 0, '缺路由: ' + line))

  const admin = readServer('routes/adminRoutes.js')
  ;[
    "router.get('/contest/list', requireAdmin('content.manage'), contestController.adminListContests)",
    "router.post('/contest/create', requireAdmin('content.manage'), contestController.adminCreateContest)",
    "router.post('/contest/:id/publish', requireAdmin('content.manage'), contestController.adminPublishContest)",
    "router.post('/contest/:id/archive', requireAdmin('content.manage'), contestController.adminArchiveContest)",
    "router.post('/contest/:id/unarchive', requireAdmin('content.manage'), contestController.adminUnarchiveContest)",
    "router.delete('/contest/:id', requireAdmin('content.manage'), contestController.adminDeleteContest)",
    "router.put('/contest/:id', requireAdmin('content.manage'), contestController.attachContest, contestController.adminUpdateContest)"
  ].forEach((line) => assert.ok(admin.indexOf(line) >= 0, '缺后台路由: ' + line))
}

async function testSettleScanAllActive() {
  const src = readServer('services/contestSettleService.js')
  const start = src.indexOf('async function scanOnce')
  const block = src.slice(start, src.indexOf('function start()', start))
  assert.ok(block.indexOf('WHERE status = 1 AND archived = 0 AND is_draft = 0 AND settled_at IS NULL AND vote_close_at IS NOT NULL') >= 0, '定时扫描需覆盖所有进行中期次')
  assert.ok(block.indexOf('for (const row of rows)') >= 0, '逐期判断是否到点')
  assert.ok(block.indexOf('settleContest(row.id') >= 0)
  assert.ok(block.indexOf('WHERE id = ?') < 0, '扫描 SQL 不应再写死单期 id')
}

async function testFrontendStatic() {
  const api = read('utils/api.js')
  ;['function getContestEditions()', 'function getContestOverview(contestId)', 'function getContestAwards(contestId)', 'function getMyContestVotes(contestId)']
    .forEach((s) => assert.ok(api.indexOf(s) >= 0, 'api.js 缺 ' + s))

  const indexJs = read('pkg-feature/pages/photo-contest/index.js')
  ;['loadEditions()', 'onChooseEdition(e)', 'viewingPast', 'params.contestId = Number(this.data.contestId)']
    .forEach((s) => assert.ok(indexJs.indexOf(s) >= 0, '展示页缺 ' + s))
  const indexWxml = read('pkg-feature/pages/photo-contest/index.wxml')
  // 顶部期次胶囊已按用户要求移除；保留往期提示条（可从回顾页跳往期回来后一键回到当前期）
  assert.ok(indexWxml.indexOf('pc-editions') < 0 && indexWxml.indexOf('pc-edition-tab') < 0, '展示页不应再出现顶部期次切换胶囊')
  ;['bindtap="onChooseEdition"', 'pc-past-tip'].forEach((s) => assert.ok(indexWxml.indexOf(s) >= 0, '展示页 WXML 缺 ' + s))
  const indexWxss = read('pkg-feature/pages/photo-contest/index.wxss')
  assert.ok(indexWxss.indexOf('.pc-edition-tab') < 0, '展示页样式不应再保留期次胶囊样式')
  ;['.pc-past-tip', '.pc-history-btn'].forEach((s) => assert.ok(indexWxss.indexOf(s) >= 0, '展示页样式缺 ' + s))

  const submit = read('pkg-feature/pages/photo-contest/submit.js')
  ;['contestId: 0', 'Number(options && options.contestId)', 'api.getMyContest(this.data.contestId)', 'contestId: this.data.contestId || undefined']
    .forEach((s) => assert.ok(submit.indexOf(s) >= 0, '投稿页缺 ' + s))

  const adminJs = read('pkg-admin/admin/index.js')
  ;['contestEditions: []', 'contestActiveId: 0', 'loadContestEditions()', 'chooseContestEdition(e)', 'createContestEdition()', 'publishContestEdition(e)', 'archiveContestEdition(e)', 'deleteContestEdition(e)', 'unarchiveContestEdition(e)']
    .forEach((s) => assert.ok(adminJs.indexOf(s) >= 0, '后台缺 ' + s))
  // 删除需二次确认（两次 confirm 弹窗后才调用接口）
  const delStart = adminJs.indexOf('async deleteContestEdition(e)')
  const delBlock = adminJs.slice(delStart, adminJs.indexOf('async archiveContestEdition(e)', delStart))
  assert.ok(delBlock.indexOf("this.confirm('删除期次'") >= 0, '删除第一次确认缺失')
  assert.ok(delBlock.indexOf("this.confirm('再次确认删除'") >= 0, '删除二次确认缺失')
  assert.ok(delBlock.indexOf('admin.deleteContest(id)') > delBlock.indexOf("this.confirm('再次确认删除'"), '二次确认通过后才调用删除接口')
  const adminWxml = read('pkg-admin/admin/index.wxml')
  ;['contest-edition-card', 'bindtap="chooseContestEdition"', 'catchtap="publishContestEdition"', 'catchtap="archiveContestEdition"', 'bindtap="createContestEdition"', 'catchtap="deleteContestEdition"', 'catchtap="unarchiveContestEdition"', 'item.canDelete', 'contest-edition-op--danger']
    .forEach((s) => assert.ok(adminWxml.indexOf(s) >= 0, '后台 WXML 缺 ' + s))
  const adminApi = read('pkg-admin/utils/admin.js')
  ;['contestList:', 'createContest:', 'publishContest:', 'archiveContest:', 'unarchiveContest:', 'deleteContest:', 'contestOverview: (contestId)', 'contestAwardExport: (contestId)']
    .forEach((s) => assert.ok(adminApi.indexOf(s) >= 0, '后台 API 封装缺 ' + s))
  const posterJs = read('pkg-admin/admin/award-poster/index.js')
  assert.ok(posterJs.indexOf('admin.contestAwardPoster(this.data.contestId)') >= 0, '获奖海报页需按期次取数据')

  // 标题同步：所有位置都不自动加「第N期」前缀，直接展示管理员填写的标题
  const actJs = read('pkg-feature/pages/activity/index.js')
  assert.ok(actJs.indexOf('contestTitle: card.contestTitle') >= 0, '活动卡片标题应按管理员填写的标题原样展示')
  assert.ok(actJs.indexOf("'第' + no + '期'") < 0, '活动卡片不得再自动拼接「第N期」前缀')
  assert.ok(indexJs.indexOf('shortName') < 0, '作品页不再为胶囊生成 shortName')
  assert.ok(indexJs.indexOf("'第' + (Number(item.editionNo) || 1) + '期'") < 0, '作品页不得自动生成「第N期」')
  assert.ok(adminJs.indexOf('contestEditionBusy: false,\n    // 复制新建一期弹窗') >= 0 || adminJs.indexOf('contestCreate: { show: false') >= 0, '后台缺新建期次弹窗状态')
  assert.ok(adminJs.indexOf('submitContestCreate()') >= 0 && adminJs.indexOf('onContestCreateTitleInput(e)') >= 0, '后台缺新建期次标题输入与提交方法')
  assert.ok(adminJs.indexOf('admin.createContest({ copyFromId: cfg.sourceId || undefined, title: newTitle })') >= 0, '复制新建应提交管理员填写的标题')
  assert.ok(adminJs.indexOf("'第' + (Number(item.editionNo) || 1) + '期'") < 0, '后台不得再自动生成「第N期」标签')
  assert.ok(adminWxml.indexOf('bindinput="onContestCreateTitleInput"') >= 0 && adminWxml.indexOf('bindtap="submitContestCreate"') >= 0, '后台 WXML 缺新建期次标题弹窗')
  assert.ok(adminWxml.indexOf('{{contestCreate.sourceTitle}}') >= 0 && adminWxml.indexOf('{{item.title || \'校园摄影大赛\'}}') >= 0, '后台期次行与弹窗应按标题展示')
}

// ======================= 执行 =======================
;(async () => {
  await check('A1. attachContest：显式 contestId 优先，缺省解析默认期次（进行中优先）', testAttachContest)
  await check('A2. attachEntryContest：按期次归属定位作品（旧链接 / 海报码可达往期作品）', testAttachEntryContest)
  await check('A3. 公开期次列表：不含草稿、倒序、当前期 = 进行中、往期带 archived 标记', testEditions)
  await check('A3.1 公开期次列表：已登录附带每期 joined（我的参与按学期显示卡片）', testEditionsJoined)
  await check('A4. 后台期次列表：含草稿 / 归档与各期统计，currentId 优先进行中', testAdminListContests)
  await check('A5. 复制新建一期：复制规则配置为草稿（不含作品 / 票数 / 获奖）', testAdminCreateContest)
  await check('A5.1 复制新建一期：源期次不存在返回 404', testAdminCreateContestMissingSource)
  await check('A6. 发布 / 重新开启：同一时间仅一期进行中；草稿发布重置期次计数；归档不可发布', testAdminPublishContest)
  await check('A7. 归档往期：草稿 / 进行中拒绝，已结束可归档', testAdminArchiveContest)
  await check('A8. 后台更新：归档只读；带 contestId 时更新指定期次', testAdminUpdateArchivedAndTarget)
  await check('A9. 每日票额按 contest_id 隔离：投票读写均带请求指定的期次', testVoteDailyIsolation)
  await check('A10. 取消归档：仅已归档期次可取消；恢复可编辑但不自动重新开启', testAdminUnarchiveContest)
  await check('A10.1 删除期次：进行中 / 最后一期 / 有数据拒绝；空白草稿可删并清理关联行', testAdminDeleteContest)
  await check('B1. 表结构：is_draft / archived / vote_daily.contest_id 与新主键三处齐备', testSchema)
  await check('B2. 路由：期次列表 / 期次管理路由与中间件挂载', testRoutesStatic)
  await check('B3. 定时结算：扫描全部进行中期次（非写死单期）', testSettleScanAllActive)
  await check('B4. 前端接线：展示页期次切换 + 投稿页带期次 + 后台期次管理', testFrontendStatic)
  console.log('photo-contest-editions: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
