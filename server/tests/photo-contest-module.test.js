/**
 * 校园摄影大赛模块护栏（2026-12-16）
 *
 * 覆盖三块：
 *   A. 行为层（桩连接池，走真实控制器）：参加分配参赛号 / 每人最多 1 件上限 / 禁止给自己投票 /
 *      每日 10 票额度 / 下架-恢复审核状态机 / 赛事开关校验；
 *   B. 静态接线：表结构（迁移脚本 + init.sql + runMigrations）、路由挂载、admin 权限、
 *      页面注册、活动页入口、管理后台「概览」后的「校园摄影」标签；
 *   C. 一致性：前台展示页/管理后台用到的字段与控制器出参同名；新增 wxml 的静态类名都有样式定义。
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
  try {
    fn()
    passed++
    console.log('PASS:', name)
  } catch (e) {
    console.error('FAILED:', name)
    throw e
  }
}
async function checkAsync(name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS:', name)
  } catch (e) {
    console.error('FAILED:', name)
    throw e
  }
}

// ======================= A. 行为层（桩连接池） =======================

let handler = null
const calls = []
function record(sql, params) { calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] }) }

const fakePool = {
  async query(sql, params) {
    record(sql, params)
    return handler.query(String(sql), params || [])
  },
  async getConnection() {
    const conn = {
      async beginTransaction() { record('BEGIN') },
      async commit() { record('COMMIT') },
      async rollback() { record('ROLLBACK') },
      release() { record('RELEASE') },
      async query(sql, params) {
        record(sql, params)
        return handler.query(String(sql), params || [])
      }
    }
    return conn
  }
}

function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', fakePool)
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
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
    next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1,
    status: 1, settled_at: null
  }, over || {})
}

function matchRoute(routes) {
  return (sql) => {
    const flat = sql.replace(/\s+/g, ' ')
    for (const key of Object.keys(routes)) {
      if (flat.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + flat.slice(0, 120))
  }
}

// A1. 参加：按顺序分配参赛号
async function testJoin() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow({ next_entry_no: 7 })], []],
    'SELECT nick_name FROM sys_user': [[{ nick_name: '小明' }], []],
    'SELECT next_entry_no FROM photo_contest WHERE id = ? FOR UPDATE': [[{ next_entry_no: 7 }], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[], []],
    'INSERT INTO photo_contest_participant': [{ insertId: 99, affectedRows: 1 }, []],
    'UPDATE photo_contest SET next_entry_no': [{ affectedRows: 1 }, []]
  })
  handler = { query: async (sql) => replies(sql) }
  calls.length = 0
  const req = { userId: 5, body: {} }
  const res = makeRes()
  await controller.join(req, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.participant.entryNo, 7, '参赛号应为行锁读到的 next_entry_no')
  assert.strictEqual(res.body.data.participant.displayName, '小明')
  const insert = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_participant') >= 0)
  // 2026-12-16：participant 增加联系方式列（真实姓名/学号/微信号或手机号/微信号/邮箱，join 未带时入库空串，后续在投稿页补填）
  assert.deepStrictEqual(insert.params, [1, 5, '小明', 7, '', '', '', '', ''])
  const bump = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET next_entry_no') >= 0)
  assert.deepStrictEqual(bump.params, [8, 1])
  assert.ok(calls.some((c) => c.sql === 'COMMIT'))
}

// A2. 投稿：已上传 1 件后再投被拒，且不会写入作品
async function testEntryLimit() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1 FOR UPDATE': [[{ id: 3, user_id: 5, entry_no: 7, real_name: '小明', student_no: '20230001', phone: '13800000000', email: 'a@b.com' }], []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ? AND status <> 0': [[{ total: 1 }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  calls.length = 0
  const res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '晨光', description: '', imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'] } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('每人只能上传1件作品') >= 0, res.body.message)
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO photo_contest_entry') >= 0), '超限时不得写入作品')
  assert.ok(calls.some((c) => c.sql === 'ROLLBACK'))
}

// A3. 投稿：字段校验（标题必填 / 图片地址白名单）
async function testEntryValidation() {
  const replies = matchRoute({ 'FROM photo_contest WHERE id = ?': [[contestRow()], []] })
  handler = { query: async (sql) => replies(sql) }
  let res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '   ', imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'] } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('标题') >= 0)

  res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '晨光', imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'javascript:alert(1)'] } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('图片地址无效') >= 0)
}

// A4. 投票：活动结束（status = 0）不可投
async function testVoteClosed() {
  handler = { query: async () => [[contestRow({ status: 0 })], []] }
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 1 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('不在投票时间') >= 0, res.body.message)
}

// A5. 投票：不能给自己的作品投票
async function testVoteSelf() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT id, user_id, status, vote_count FROM photo_contest_entry': [[{ id: 11, user_id: 5, status: 1, vote_count: 3 }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 1 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '不能给自己的作品投票')
}

// A6. 投票：每日额度用尽（原子扣减 affectedRows = 0）
async function testVoteQuotaExhausted() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT id, user_id, status, vote_count FROM photo_contest_entry': [[{ id: 11, user_id: 9, status: 1, vote_count: 3 }], []],
    'INSERT IGNORE INTO photo_contest_vote_daily': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_vote_daily SET used = used + ?': [{ affectedRows: 0 }, []],
    'SELECT used FROM photo_contest_vote_daily WHERE contest_id = ? AND user_id = ? AND vote_date = ? LIMIT 1': [[{ used: 10 }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 1 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('今日 10 票已用完') >= 0, res.body.message)
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO photo_contest_vote (') >= 0), '额度不足不得写票明细')
}

// A7. 投票：成功（一次投 2 票，可重复投同一张图）
async function testVoteSuccess() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT id, user_id, status, vote_count FROM photo_contest_entry': [[{ id: 11, user_id: 9, status: 1, vote_count: 3 }], []],
    'INSERT IGNORE INTO photo_contest_vote_daily': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_vote_daily SET used = used + ?': [{ affectedRows: 1 }, []],
    'INSERT INTO photo_contest_vote (': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET vote_count = vote_count + ?': [{ affectedRows: 1 }, []],
    'SELECT used FROM photo_contest_vote_daily WHERE contest_id = ? AND user_id = ? AND vote_date = ? LIMIT 1': [[{ used: 2 }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  calls.length = 0
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 2 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.voteCount, 5)
  assert.strictEqual(res.body.data.usedToday, 2)
  assert.strictEqual(res.body.data.remainingToday, 8)
  const quota = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_vote_daily SET used = used + ?') >= 0)
  // 占位符与参数配平（多期次：contest_id 在最前）：votes / contestId / userId / voteDate / votes / limit
  assert.strictEqual(quota.params.length, 6)
  assert.strictEqual(quota.params[0], 2)
  assert.strictEqual(quota.params[1], 1)
  assert.strictEqual(quota.params[5], 10)
  const voteRow = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_vote (') >= 0)
  assert.deepStrictEqual(voteRow.params.slice(0, 5), [1, 11, 5, 2, voteRow.params[4]])
}

// A8. 管理端审核：只能 remove / restore；状态不符返回 409
async function testAdminAudit() {
  let res = makeRes()
  await controller.adminAuditEntry({ userId: 1, body: { action: 'approve' }, params: { id: '11' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('审核操作不正确') >= 0)

  const replies = matchRoute({
    'SELECT contest_id FROM photo_contest_entry WHERE id = ?': [[{ contest_id: 1 }], []],
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'UPDATE photo_contest_entry SET status = ?': [{ affectedRows: 0 }, []]
  })
  handler = { query: async (sql) => replies(sql) }
  res = makeRes()
  await controller.adminAuditEntry({ userId: 1, body: { action: 'remove' }, params: { id: '11' } }, res)
  assert.strictEqual(res.body.code, 409)

  calls.length = 0
  handler = {
    query: async (sql) => {
      const flat = String(sql).replace(/\s+/g, ' ')
      if (flat.indexOf('SELECT contest_id FROM photo_contest_entry WHERE id = ?') >= 0) return [[{ contest_id: 1 }], []]
      if (flat.indexOf('FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
      if (flat.indexOf('UPDATE photo_contest_entry SET status = ?') >= 0) return [{ affectedRows: 1 }, []]
      throw new Error('unexpected ' + flat.slice(0, 120))
    }
  }
  res = makeRes()
  await controller.adminAuditEntry({ userId: 1, body: { action: 'remove', note: '违规' }, params: { id: '11' } }, res)
  assert.strictEqual(res.body.code, 200)
  assert.strictEqual(res.body.data.status, 2)
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_entry SET status = ?') >= 0)
  // 顺序：toStatus=2, note='违规', adminId=1, id=11, contestId=1, fromStatus=1
  assert.deepStrictEqual(upd.params, [2, '违规', 1, 11, 1, 1])
}

// A9. 活动开关：status 只接受 0 / 1
async function testContestStatusValidation() {
  const res = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { status: 2 } }, res)
  assert.strictEqual(res.body.code, 400)
}

// A10. 作品列表：SQL 统计取 countRows[0].total（防 count.total 回归）+ 状态过滤只展示已通过
async function testListEntries() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total': [[{ total: 7 }], []],
    'FROM photo_contest_entry e': [[{
      id: 21, user_id: 9, entry_no: 9, title: '晚霞', description: '操场', image_url: 'https://cdn.example.com/b.jpg',
      vote_count: 4, created_at: '2026-12-16 10:00:00', display_name: '小李', nick_name: '小李', avatar_url: ''
    }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  const res = makeRes()
  await controller.listEntries({ userId: 0, query: { page: '1', pageSize: '10' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.total, 7)
  assert.strictEqual(res.body.data.hasMore, true)
  assert.strictEqual(res.body.data.list[0].voteCount, 4)
  assert.strictEqual(res.body.data.list[0].noText, undefined) // noText 由前端生成
  assert.strictEqual(res.body.data.list[0].author.nickName, '小李')
  const listSql = calls.filter((c) => c.sql.indexOf('FROM photo_contest_entry e') >= 0)
  assert.ok(listSql.length >= 1 && listSql.every((c) => c.sql.indexOf('e.status = 1') >= 0), '公开列表只查已通过作品')
}

// ======================= B. 静态接线 =======================

const MIGRATION = readServer('sql/2026-12-16_photo_contest.sql')
const INIT_SQL = readServer('sql/init.sql')
const MIGRATIONS_JS = readServer('utils/migrations.js')
const CONTROLLER_SRC = readServer('controllers/contestController.js')

const TABLES = ['photo_contest', 'photo_contest_participant', 'photo_contest_entry', 'photo_contest_vote', 'photo_contest_vote_daily']

check('B1. 五张表在迁移 SQL / init.sql / runMigrations 三处都有建表', () => {
  TABLES.forEach((t) => {
    assert.ok(MIGRATION.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`') >= 0, '迁移 SQL 缺表 ' + t)
    assert.ok(INIT_SQL.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`') >= 0, 'init.sql 缺表 ' + t)
    assert.ok(MIGRATIONS_JS.indexOf('CREATE TABLE IF NOT EXISTS ' + t + ' (') >= 0, 'runMigrations 缺表 ' + t)
  })
  assert.ok(MIGRATIONS_JS.indexOf('校园摄影大赛（2026-12-16）') >= 0)
})

check('B2. 路由挂载与权限：前台 /api/v1/contest，后台接口均要求 content.manage（多期次带 attachContest）', () => {
  const app = readServer('app.js')
  assert.ok(/app\.use\("\/api\/v1\/contest", contestRoutes\)/.test(app))
  const routes = read('server/routes/contestRoutes.js')
  ;[
    "router.get('/editions', optionalAuth, contestController.editions)",
    "router.get('/overview', optionalAuth, contestController.attachContest, contestController.overview)",
    "router.get('/entries', optionalAuth, contestController.attachContest, contestController.listEntries)",
    "router.get('/entry/:id', optionalAuth, contestController.attachEntryContest, contestController.entryDetail)",
    "router.post('/join', auth, contestController.attachContest, contestController.join)",
    "router.post('/entry', auth, contentSecurity, contestController.attachContest, contestController.submitEntry)",
    "router.post('/entry/:id/vote', auth, voteLimiter, contestController.attachEntryContest, contestController.vote)",
    "router.delete('/entry/:id', auth, contestController.attachEntryContest, contestController.removeEntry)",
    "router.get('/my', auth, contestController.attachContest, contestController.my)"
  ].forEach((line) => assert.ok(routes.indexOf(line) >= 0, '缺少路由: ' + line))

  const admin = read('server/routes/adminRoutes.js')
  ;[
    "router.get('/contest/list', requireAdmin('content.manage'), contestController.adminListContests)",
    "router.post('/contest/create', requireAdmin('content.manage'), contestController.adminCreateContest)",
    "router.post('/contest/:id/publish', requireAdmin('content.manage'), contestController.adminPublishContest)",
    "router.post('/contest/:id/archive', requireAdmin('content.manage'), contestController.adminArchiveContest)",
    "router.get('/contest/overview', requireAdmin('content.manage'), contestController.attachContest, contestController.adminOverview)",
    "router.get('/contest/entries', requireAdmin('content.manage'), contestController.attachContest, contestController.adminEntries)",
    "router.post('/contest/entries/:id/audit', requireAdmin('content.manage'), contestController.attachContest, contestController.adminAuditEntry)",
    "router.get('/contest/participants', requireAdmin('content.manage'), contestController.attachContest, contestController.adminParticipants)",
    "router.put('/contest', requireAdmin('content.manage'), contestController.attachContest, contestController.adminUpdateContest)",
    "router.put('/contest/:id', requireAdmin('content.manage'), contestController.attachContest, contestController.adminUpdateContest)"
  ].forEach((line) => assert.ok(admin.indexOf(line) >= 0, '缺少后台路由: ' + line))
  // 控制器导出与路由引用一一对应
  ;['overview', 'listEntries', 'entryDetail', 'join', 'submitEntry', 'vote', 'removeEntry', 'my',
    'editions', 'attachContest', 'attachEntryContest',
    'adminOverview', 'adminEntries', 'adminAuditEntry', 'adminParticipants', 'adminUpdateContest',
    'adminListContests', 'adminCreateContest', 'adminPublishContest', 'adminArchiveContest']
    .forEach((fn) => assert.ok(CONTROLLER_SRC.indexOf('exports.' + fn + ' =') >= 0, '控制器缺少导出 ' + fn))
})

check('B3. 三个前台页面已注册且四个文件齐全、都挂更新弹窗', () => {
  const app = JSON.parse(read('app.json'))
  const feature = (app.subPackages || []).find((p) => p.root === 'pkg-feature')
  const pages = ['pages/photo-contest/index', 'pages/photo-contest/submit', 'pages/photo-contest/detail']
  pages.forEach((p) => {
    assert.ok(feature.pages.indexOf(p) >= 0, 'pkg-feature 未注册 ' + p)
    ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      assert.ok(fs.existsSync(path.join(ROOT, 'pkg-feature', p + '.' + ext)), '缺少文件 ' + p + '.' + ext)
    })
    assert.ok(read('pkg-feature/' + p + '.wxml').indexOf('<update-dialog') >= 0, p + ' 未挂 update-dialog')
  })
})

check('B4. 校园活动页：「全部活动」列表首项是校园摄影大赛卡片（复用活动卡样式），点击跳独立展示页', () => {
  const wxml = read('pkg-feature/pages/activity/index.wxml')
  const js = read('pkg-feature/pages/activity/index.js')
  const wxss = read('pkg-feature/pages/activity/index.wxss')
  assert.ok(wxml.indexOf('bindtap="onPhotoContestTap"') >= 0, '活动页缺入口')
  assert.ok(wxml.indexOf('校园摄影大赛') >= 0)
  assert.ok(js.indexOf('onPhotoContestTap(e)') >= 0)
  assert.ok(js.indexOf("url: '/pkg-feature/pages/photo-contest/index'") >= 0)
  // 位置：在活动列表容器 act-list 内、普通活动 wx:for 之前，只挂在「全部活动」tab；旧版顶部独立入口卡已移除
  const listIdx = wxml.indexOf('<view class="act-list"')
  const entryIdx = wxml.indexOf('bindtap="onPhotoContestTap"')
  const forIdx = wxml.indexOf('wx:for="{{list}}"')
  assert.ok(listIdx >= 0 && entryIdx > listIdx && entryIdx < forIdx, '摄影大赛卡片应位于「全部活动」列表内且排在普通活动之前')
  // 卡片在「全部活动」与「报名中」两个 tab 都显示；「我的参与」仅在当前用户已参加（overview.me.joined）时显示
  const slice = wxml.slice(listIdx, entryIdx)
  assert.ok(slice.indexOf('wx:for="{{contestCards}}"') >= 0 && slice.indexOf('item.active') >= 0 && slice.indexOf('item.joined') >= 0, '每期一张摄影卡片：全部活动/报名中(进行中)/我的参与(参加过)按条件显示')
  assert.ok(js.indexOf('contestJoined') >= 0 && js.indexOf('joined: !!c.joined') >= 0, '活动页需按期次 joined 判定是否参加过摄影大赛')
  assert.ok(wxml.indexOf('class="act-joined-chip">已参与') >= 0, '「我的参与」tab 的摄影大赛卡片需显示「已参与」标识')
  assert.ok(wxml.indexOf("wx:if=\"{{loaded && !list.length && activeTab === 'mine' && !contestJoined}}\"") >= 0, '空态提示只在「我的参与」且未参加摄影大赛、无报名活动时出现')
  // 封面：优先展示后台可上传的自定义封面（contestCover = overview.coverUrl），留空回退内置默认封面；
  // 默认图放在 pkg-feature 分包资源里（不进主包体积护栏），使用通用 JPEG（此前本地 WebP 真机 image 组件不显示）
  assert.ok(wxml.indexOf('src="{{item.contestCover || \'/pkg-feature/assets/photo-contest-cover.jpg\'}}"') >= 0, '摄影大赛卡片应优先使用自定义封面并回退默认封面图')
  assert.ok(js.indexOf("contestCover: c.coverUrl || ''") >= 0, '活动页卡片需读取 overview.coverUrl')
  assert.ok(wxml.indexOf('act-cover--fallback"><text>摄</text>') < 0, '旧的「摄」字占位封面应已移除')
  const coverPath = 'pkg-feature/assets/photo-contest-cover.jpg'
  assert.ok(fs.existsSync(path.join(ROOT, coverPath)), '封面图文件不存在: ' + coverPath)
  const coverStat = fs.statSync(path.join(ROOT, coverPath))
  assert.ok(coverStat.size > 5000 && coverStat.size <= 56 * 1024, '封面图体积应 ≤56KB（图片总量护栏剩余额度，实际 ' + coverStat.size + '）')
  assert.ok(wxml.indexOf('pc-entry') < 0, '旧版顶部独立入口卡应已移除')
  // 卡片样式：复用普通活动卡同一套类名（封面/徽标/标题/两行 meta/底部名额+查看）
  ;['act-card', 'act-card--hover', 'act-cover', 'act-cover--fallback', 'act-badge', 'badge-signing', 'act-campus-chip',
    'act-body', 'act-title', 'act-meta', 'act-foot', 'act-quota', 'act-view-btn', 'act-view-btn--hover']
    .forEach((c) => assert.ok(wxss.indexOf('.' + c) >= 0, '活动页缺既有活动卡样式 .' + c))
  ;['act-card fx-card', 'act-cover--fallback', 'act-badge badge-{{item.contestBadgeClass}}', 'act-foot', 'act-view-btn spring-btn', '查看']
    .forEach((c) => assert.ok(wxml.indexOf(c) >= 0, '摄影大赛卡片缺结构片段: ' + c))
  // 卡片状态动态化：接入 /contest/overview，按真实阶段显示（征集中 / 投票中 / 已结束 · 获奖公示）
  ;['api.getContestEditions()', 'loadContestCard()', 'contestCardOf(c)', 'contestCardOf(contest)', "'征集中'", "'投票中'", "'已结束 · 获奖公示'", 'contestBadgeClass'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, '活动页状态动态化缺 ' + s)
  })
  ;['{{item.contestBadgeText}}', '{{item.contestMetaText}}', '{{item.contestTitle}}', '{{item.contestQuotaText}}'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, '活动页卡片缺动态字段 ' + s)
  })
})

check('B5. 管理后台：「概览」之后紧跟「校园摄影」标签，权限 content.manage，面板与方法齐全', () => {
  const js = read('pkg-admin/admin/index.js')
  const wxml = read('pkg-admin/admin/index.wxml')
  const api = read('pkg-admin/utils/admin.js')
  const overviewIdx = js.indexOf("{ key: 'overview', name: '概览' }")
  const contestIdx = js.indexOf("{ key: 'contest', name: '校园摄影' }")
  const postsIdx = js.indexOf("{ key: 'posts', name: '帖子' }")
  assert.ok(overviewIdx > 0 && contestIdx > overviewIdx && contestIdx < postsIdx, '校园摄影未紧跟概览')
  assert.ok(js.indexOf('contest: \'content.manage\'') >= 0, 'TAB_PERMISSIONS 缺 contest')
  assert.ok(js.indexOf("if (tab === 'contest') await this.loadContest(true)") >= 0, 'loadCurrent 缺 contest 分支')
  ;['onContestKeywordInput', 'searchContest', 'switchContestView', 'chooseContestStatus', 'loadMoreContest',
    'loadContest', 'previewContestImage', 'toggleContestEntry', 'toggleContestStatus']
    .forEach((m) => assert.ok(js.indexOf(m + '(') >= 0, '后台缺方法 ' + m))
  assert.ok(wxml.indexOf('<view wx:if="{{activeTab === \'contest\'}}">') >= 0, '缺校园摄影面板')
  ;['toggleContestStatus', 'switchContestView', 'searchContest', 'chooseContestStatus', 'toggleContestEntry', 'previewContestImage', 'loadMoreContest']
    .forEach((m) => assert.ok(wxml.indexOf('bindtap="' + m + '"') >= 0, '面板缺绑定 ' + m))
  ;['contestOverview', 'contestEntries', 'contestParticipants', 'auditContestEntry', 'updateContest']
    .forEach((m) => assert.ok(api.indexOf(m + ':') >= 0, '后台 api 缺 ' + m))
  // 面板在 wxml 里排在「帖子」块之前（与标签顺序一致）
  const panelIdx = wxml.indexOf("activeTab === 'contest'")
  const postsPanelIdx = wxml.indexOf("activeTab === 'posts'")
  assert.ok(panelIdx > 0 && panelIdx < postsPanelIdx)
})

// ======================= C. 一致性（字段同名 / 样式齐全） =======================

check('C1. 前台与后台使用同一套状态口径字段（status 1 已通过 / 2 已下架）', () => {
  assert.ok(CONTROLLER_SRC.indexOf("const ENTRY_STATUS = { APPROVED: 1, REMOVED: 2, DELETED: 0 }") >= 0)
  assert.ok(CONTROLLER_SRC.indexOf("1: '已通过', 2: '已下架', 0: '已删除'") >= 0)
  // 公开列表 / 公开详情只返回 status = 1；后台列表只列 status IN (1,2)
  const publicWhere = CONTROLLER_SRC.split('e.status = 1').length - 1
  assert.ok(publicWhere >= 3, '公开查询应带 e.status = 1')
  assert.ok(CONTROLLER_SRC.indexOf('e.status IN (1, 2)') >= 0)
})

check('C2. 前台展示页用到的字段都在公开列表/详情出参里', () => {
  const js = read('pkg-feature/pages/photo-contest/index.js')
  const jsDetail = read('pkg-feature/pages/photo-contest/detail.js')
  const jsSubmit = read('pkg-feature/pages/photo-contest/submit.js')
  const api = read('utils/api.js')
  ;['getContestOverview', 'getContestEntries', 'getContestEntry', 'voteContestEntry', 'joinContest', 'submitContestEntry', 'removeContestEntry', 'getMyContest']
    .forEach((fn) => {
      assert.ok(api.indexOf('function ' + fn + '(') >= 0, 'api.js 缺 ' + fn)
      assert.ok(api.indexOf(fn + ',') >= 0 || api.indexOf(fn + '\n') >= 0, 'api.js 未导出 ' + fn)
    })
  ;[js, jsDetail, jsSubmit].forEach((src) => assert.ok(src.indexOf('api.') >= 0))
  // 页面调用的 api 方法名都必须存在于 api.js 导出表
  const used = new Set()
  ;[js, jsDetail, jsSubmit].forEach((src) => {
    const re = /api\.(\w+)\(/g
    let m
    while ((m = re.exec(src))) used.add(m[1])
  })
  used.forEach((fn) => {
    const exportBlock = api.slice(api.indexOf('module.exports = {'))
    assert.ok(exportBlock.indexOf(fn) >= 0, '页面调用了 api.' + fn + ' 但 api.js 未导出')
  })
})

function classesOf(css) {
  const set = new Set()
  const re = /\.(-?[A-Za-z_][\w-]*)/g
  let m
  while ((m = re.exec(css))) set.add(m[1])
  return set
}
function staticClasses(wxml) {
  const used = new Set()
  const re = /class="([^"]*)"/g
  let m
  while ((m = re.exec(wxml))) {
    const raw = m[1].trim()
    if (!raw || raw.indexOf('{{') > -1) continue
    raw.split(/\s+/).forEach((t) => { if (t) used.add(t) })
  }
  return used
}

check('C3. 三个新页面 wxml 的静态类名都在各自 wxss、forum-ui 共享层或全局样式里有定义', () => {
  // 详情页评论区 @import 了 pkg-feature/styles/forum-ui.wxss（论坛评论区同款样式共享层）
  const globalDefined = classesOf(read('app.wxss') + '\n' + read('pkg-feature/styles/forum-ui.wxss'))
  ;['index', 'submit', 'detail'].forEach((name) => {
    const wxml = read('pkg-feature/pages/photo-contest/' + name + '.wxml')
    const wxss = read('pkg-feature/pages/photo-contest/' + name + '.wxss')
    const defined = classesOf(wxss)
    const missing = [...staticClasses(wxml)].filter((c) => !defined.has(c) && !globalDefined.has(c))
    assert.deepStrictEqual(missing, [], name + '.wxml 有未定义样式: ' + missing.join(', '))
  })
  // 带 {{}} 的 class 属性里用到的静态片段（pc-sort-item--active 等）也要有定义
  const indexWxss = classesOf(read('pkg-feature/pages/photo-contest/index.wxss'))
  ;['pc-sort-item--active'].forEach((c) => assert.ok(indexWxss.has(c), 'index.wxss 缺 .' + c))
  const detailWxss = classesOf(read('pkg-feature/pages/photo-contest/detail.wxss'))
  // 2026-12-16 晚：评论区改为帖子详情同款（内联评论区 + 底部栏 + composer 面板），旧的自绘输入栏样式已移除
  ;['pd-quick-btn--disabled', 'like-hover', 'pd-award-banner', 'comments-section', 'bar-actions', 'bar-action',
    'pa-bookmark', 'active-follow', 'author-comment-label', 'comment-list'].forEach((c) => {
    assert.ok(detailWxss.has(c), 'detail.wxss 缺 .' + c)
  })
  // 详情页必须 @import 论坛同款样式层（评论区「和论坛一样」的来源），且 import 在最前
  const detailCssSrc = read('pkg-feature/pages/photo-contest/detail.wxss').trimStart()
  assert.ok(detailCssSrc.indexOf('@import "../../styles/forum-ui.wxss";') === 0, 'detail.wxss 顶部必须 @import forum-ui.wxss')
  const indexWxssAll = classesOf(read('pkg-feature/pages/photo-contest/index.wxss'))
  ;['pc-awards', 'pc-awards-title', 'pc-award-group', 'pc-award-level', 'pc-award-level--1', 'pc-award-level--2', 'pc-award-level--3',
    'pc-award-item', 'pc-award-cover', 'pc-award-main', 'pc-award-name', 'pc-award-author', 'pc-award-votes', 'pc-award-badge',
    'pc-award-badge--1', 'pc-award-badge--2', 'pc-award-badge--3'].forEach((c) => {
    assert.ok(indexWxssAll.has(c), 'index.wxss 缺获奖公示样式 .' + c)
  })
  const submitWxss = classesOf(read('pkg-feature/pages/photo-contest/submit.wxss'))
  ;['ps-btn--disabled', 'ps-check--on', 'ps-status--approved', 'ps-status--removed', 'ps-status--deleted'].forEach((c) => {
    assert.ok(submitWxss.has(c), 'submit.wxss 缺 .' + c)
  })
})

check('C4. 后台面板新增静态类名都在 admin wxss 里（其余复用既有后台样式）', () => {
  const defined = classesOf(read('pkg-admin/admin/index.wxss'))
  ;['contest-status-row', 'contest-status-btn', 'contest-entry-row', 'contest-entry-img', 'contest-entry-main', 'contest-entry-act', 'active', 'link', 'danger',
    'contest-award-tag', 'lv1', 'lv2', 'lv3', 'lv4', 'lv5',
    'contest-award-scheme', 'contest-award-scheme-row']
    .forEach((c) => assert.ok(defined.has(c), 'admin wxss 缺 .' + c))
  ;['scope-tabs', 'scope-tab', 'selected', 'metric-grid', 'metric', 'config-hint', 'list-card', 'compact-row', 'row-title', 'row-sub', 'row-actions', 'toolbar', 'chat-apply-status', 'cs-approved', 'cs-rejected', 'logs-more', 'empty']
    .forEach((c) => assert.ok(defined.has(c), 'admin 既有样式缺 .' + c))
})

check('C5. 关键常量与规则：每日 10 票 / 每人 1 件 / 禁止自投 / 每日重置不结转', () => {
  assert.ok(CONTROLLER_SRC.indexOf("daily_vote_limit`") >= 0 || MIGRATION.indexOf('daily_vote_limit') >= 0)
  assert.ok(MIGRATION.indexOf("`daily_vote_limit` tinyint(3) unsigned NOT NULL DEFAULT '10'") >= 0)
  assert.ok(MIGRATION.indexOf("`max_entries_per_user` tinyint(3) unsigned NOT NULL DEFAULT '1'") >= 0, '每人只能上传 1 件作品')
  assert.ok(MIGRATION.indexOf("UNIQUE KEY `uk_contest_user` (`contest_id`,`user_id`)") >= 0, '每人只能参加一次')
  assert.ok(MIGRATION.indexOf("UNIQUE KEY `uk_contest_no` (`contest_id`,`entry_no`)") >= 0, '参赛号唯一')
  assert.ok(CONTROLLER_SRC.indexOf('不能给自己的作品投票') >= 0)
  assert.ok(CONTROLLER_SRC.indexOf('FOR UPDATE') >= 0, '参赛号与投稿上限需行锁串行')
  // 投票明细不设 (entry_id, voter_id) 唯一键：允许同一用户多次投同一张图，只受每日额度约束
  const voteTable = MIGRATION.slice(MIGRATION.indexOf('CREATE TABLE IF NOT EXISTS `photo_contest_vote`'), MIGRATION.indexOf('CREATE TABLE IF NOT EXISTS `photo_contest_vote_daily`'))
  assert.ok(voteTable.indexOf('UNIQUE') < 0, '投票明细不应对 entry+voter 设唯一键')
})

// ======================= 执行 =======================

;(async () => {
  await checkAsync('A1. 参加活动：按顺序分配参赛号并递增 next_entry_no', testJoin)
  await checkAsync('A2. 投稿：已上传 1 件后再次投稿被拒且不写库', testEntryLimit)
  await checkAsync('A3. 投稿：标题必填、图片地址白名单校验', testEntryValidation)
  await checkAsync('A4. 投票：活动结束后拒绝投票', testVoteClosed)
  await checkAsync('A5. 投票：不能给自己的作品投票', testVoteSelf)
  await checkAsync('A6. 投票：每日额度用尽被拒且不写票明细', testVoteQuotaExhausted)
  await checkAsync('A7. 投票：一次投多票 / 同一张图可重复投，额度原子扣减', testVoteSuccess)
  await checkAsync('A8. 管理端审核：下架 / 恢复状态机与参数顺序', testAdminAudit)
  await checkAsync('A9. 管理端：活动开关只接受 0 / 1', testContestStatusValidation)
  await checkAsync('A10. 公开作品列表：分页总数取 countRows[0].total 且只返回已通过作品', testListEntries)
  console.log('\nphoto-contest-module: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
