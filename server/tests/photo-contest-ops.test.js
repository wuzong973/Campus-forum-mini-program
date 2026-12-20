/**
 * 校园摄影大赛 · 运营与体验完善护栏（2026-12-16）
 *
 * 覆盖本轮 6 项优化：
 *   1. 校园活动列表卡片状态动态化（接入 /contest/overview 实际阶段）
 *   2. 领号与投稿联系方式拆两步：先填昵称领号无门槛，投稿前再补全联系方式 + 输入示例
 *   3. 「我的作品」列表补查看详情 / 编辑 / 生成海报入口
 *   4. 活动页卡片投票防误触：首次轻量确认 + 常驻「不可撤回」提示
 *   5. 管理后台举报行一键下架作品 / 删除评论并自动解决
 *   6. 批量运营：排序（最新/票数/举报最多）、批量下架/恢复、获奖名单导出、获奖公示海报页
 *
 * A. 服务端行为（桩连接池走真实控制器）
 * B. 前后端静态接线与页面护栏
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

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

function containsAll(text, arr, label) {
  arr.forEach((s) => assert.ok(text.indexOf(s) >= 0, label + ' 缺 ' + s))
}

// ======================= 桩：连接池 / 审计 / 控制器 =======================

let handler = null
const calls = []
function record(sql, params) {
  calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] })
}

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

const auditLogs = []
stub('../config/pool', fakePool)
stub('../utils/adminAudit', {
  writeAdminAudit: async (req, action, targetType, targetId, detail) => {
    auditLogs.push({ action, targetType, targetId, detail })
  }
})
const controller = require('../controllers/contestController')
const wxacodeController = require('../controllers/wxacodeController')
const realAwardWxacode = wxacodeController.contestAwardWxacode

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
    status: 1, settled_at: null, award_scheme: null
  }, over || {})
}

function matchRoute(routes) {
  return (sql) => {
    const flat = sql.replace(/\s+/g, ' ')
    for (const key of Object.keys(routes)) {
      if (flat.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + flat.slice(0, 140))
  }
}

// ======================= A. 服务端行为 =======================

// A1. 批量审核参数校验：非法 action / 空 ids / 超 100 / 备注超长 均 400 且不查库
async function testBatchAuditValidation() {
  handler = { query: async () => { throw new Error('校验失败时不应查询数据库') } }
  const cases = [
    { body: { ids: [1, 2], action: 'approve' }, msg: '审核操作不正确' },
    { body: { ids: [], action: 'remove' }, msg: '请先选择作品' },
    { body: { ids: ['a', 0, -1], action: 'remove' }, msg: '请先选择作品' },
    { body: { ids: Array.from({ length: 101 }, (_, i) => i + 1), action: 'remove' }, msg: '一次最多批量处理 100 件作品' },
    { body: { ids: [1], action: 'remove', note: 'x'.repeat(101) }, msg: '审核备注不能超过100个字' }
  ]
  for (const item of cases) {
    calls.length = 0
    const res = makeRes()
    await controller.adminBatchAuditEntries({ userId: 1, body: item.body }, res)
    assert.strictEqual(res.body.code, 400, JSON.stringify(res.body))
    assert.ok(res.body.message.indexOf(item.msg) >= 0, item.msg + ' -> ' + res.body.message)
    assert.strictEqual(calls.length, 0, '非法入参不应触发 SQL')
  }
}

// A2. 批量下架：ids 去重过滤、参数顺序 [toStatus,note,userId,...ids,contestId,fromStatus]、返回 updated/skipped
async function testBatchAuditRemove() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'UPDATE photo_contest_entry': [{ affectedRows: 2 }, []]
  })
  handler = { query: async (sql) => replies(sql) }
  calls.length = 0
  auditLogs.length = 0
  const res = makeRes()
  await controller.adminBatchAuditEntries(
    { userId: 9, body: { ids: [5, '6', 5, 'bad', 6, 7], action: 'remove', note: '违规合集' } },
    res
  )
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data, { updated: 2, skipped: 1, status: 2, statusText: '已下架' })
  const update = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_entry') >= 0)
  assert.ok(update, '应执行批量更新')
  assert.deepStrictEqual(update.params, [2, '违规合集', 9, 5, 6, 7, 1, 1])
  assert.ok(update.sql.indexOf('WHERE id IN (?,?,?)') >= 0, '占位符数量应与去重后的 ids 一致')
  assert.ok(update.sql.indexOf('AND contest_id = ? AND status = ?') >= 0)
  const audit = auditLogs.find((a) => a.action === 'contest.entry.batch_remove')
  assert.ok(audit, '应写管理审计')
  assert.deepStrictEqual(audit.detail.ids, [5, 6, 7])
  assert.strictEqual(audit.detail.updated, 2)
}

// A3. 批量恢复：fromStatus=2 -> toStatus=1，空备注
async function testBatchAuditRestore() {
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'UPDATE photo_contest_entry': [{ affectedRows: 1 }, []]
  })
  handler = { query: async (sql) => replies(sql) }
  calls.length = 0
  const res = makeRes()
  await controller.adminBatchAuditEntries({ userId: 1, body: { ids: [8], action: 'restore' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.status, 1)
  assert.strictEqual(res.body.data.statusText, '已通过')
  assert.strictEqual(res.body.data.updated, 1)
  assert.strictEqual(res.body.data.skipped, 0)
  const update = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_entry') >= 0)
  assert.deepStrictEqual(update.params, [1, '', 1, 8, 1, 2])
}

// A4. 作品列表：sort=hot / reported / latest 的排序 SQL、举报数列与 reportCount 映射
async function testAdminEntriesSortAndReports() {
  const entryRow = (id, extra) => Object.assign({
    id, participant_id: 3, user_id: 8, entry_no: id, title: '作品' + id, description: '',
    image_url: 'https://cdn.example.com/' + id + '.jpg', status: 1, audit_note: '', audited_at: null,
    vote_count: 12, comment_count: 2, created_at: '2026-12-16 10:00:00',
    display_name: '小张', nick_name: '张同学', avatar_url: '', award_level: 0, rank_no: 0,
    report_count: 0
  }, extra || {})

  const makeReplies = (rows) => matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total': [[{ total: rows.length }], []],
    'SELECT e.id, e.participant_id': [rows, []]
  })

  // 默认（非法 sort 回退 latest）
  const badHandler = makeReplies([entryRow(10, { report_count: 3 })])
  handler = { query: async (sql) => badHandler(sql) }
  calls.length = 0
  let res = makeRes()
  await controller.adminEntries({ query: { page: '1', pageSize: '30', sort: 'bogus' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.sort, 'latest')
  assert.strictEqual(res.body.data.list[0].reportCount, 3, '应映射 reportCount')
  assert.strictEqual(res.body.data.list[0].author.displayName, '小张')
  const listSqlLatest = calls.filter((c) => c.sql.indexOf('SELECT e.id, e.participant_id') >= 0).pop()
  assert.ok(listSqlLatest.sql.indexOf('ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?') >= 0, '默认按最新发布排序')
  assert.ok(listSqlLatest.sql.indexOf('COALESCE(rp.report_count, 0) AS report_count') >= 0, '查询需带举报计数')
  assert.ok(listSqlLatest.sql.indexOf("target_type = 'contest_entry' AND status IN ('pending', 'processing')") >= 0, '仅统计待处理/处理中举报')

  // hot：票数最高
  handler = { query: async (sql) => makeReplies([entryRow(11, { vote_count: 99 })])(sql) }
  calls.length = 0
  res = makeRes()
  await controller.adminEntries({ query: { sort: 'hot' } }, res)
  assert.strictEqual(res.body.data.sort, 'hot')
  const listSqlHot = calls.filter((c) => c.sql.indexOf('SELECT e.id, e.participant_id') >= 0).pop()
  assert.ok(listSqlHot.sql.indexOf('ORDER BY e.vote_count DESC, e.id DESC LIMIT ? OFFSET ?') >= 0, '票数排序 SQL')

  // reported：待处理举报最多优先；并带 status 过滤参数
  handler = { query: async (sql) => makeReplies([entryRow(12, { report_count: 5, status: 2 })])(sql) }
  calls.length = 0
  res = makeRes()
  await controller.adminEntries({ query: { sort: 'reported', status: 'removed' } }, res)
  assert.strictEqual(res.body.data.sort, 'reported')
  const listSqlReported = calls.filter((c) => c.sql.indexOf('SELECT e.id, e.participant_id') >= 0).pop()
  assert.ok(listSqlReported.sql.indexOf('ORDER BY COALESCE(rp.report_count, 0) DESC, e.created_at DESC, e.id DESC LIMIT ? OFFSET ?') >= 0, '举报最多排序 SQL')
  assert.ok(listSqlReported.sql.indexOf('AND e.status = 2') >= 0, 'status=removed 需过滤已下架')
  assert.strictEqual(listSqlReported.params[0], 1)
  assert.strictEqual(res.body.data.list[0].reportCount, 5)
}

// A5. 获奖名单导出：含联系方式 + 后台自定义奖项文案/奖品
async function testAdminAwardExport() {
  const scheme = JSON.stringify([{ level: 1, name: '金奖', prize: '拍立得相机' }])
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow({ status: 0, settled_at: '2026-12-16 12:00:00', award_scheme: scheme })], []],
    'FROM photo_contest_award a': [[{
      entry_id: 21, award_level: 1, rank_no: 1, vote_count: 88, entry_no: 6, title: '晨光',
      display_name: '小张', real_name: '张三', student_no: '2023012345', phone: '13800138000',
      wechat: '', email: 'zs@example.com', nick_name: '张同学'
    }], []]
  })
  handler = { query: async (sql) => replies(sql) }
  const res = makeRes()
  await controller.adminAwardExport({}, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.total, 1)
  const row = res.body.data.list[0]
  assert.strictEqual(row.awardText, '金奖')
  assert.strictEqual(row.awardPrize, '拍立得相机')
  assert.strictEqual(row.entryNo, 6)
  assert.strictEqual(row.authorName, '小张')
  assert.strictEqual(row.realName, '张三')
  assert.strictEqual(row.studentNo, '2023012345')
  assert.strictEqual(row.phone, '13800138000')
  assert.strictEqual(row.email, 'zs@example.com')
  assert.strictEqual(res.body.data.contest.title, '校园摄影大赛')
}

// A6. 获奖公示海报数据：按奖项分组、过滤空组、带活动页小程序码；小程序码失败时降级为空串
async function testAdminAwardPoster() {
  const scheme = JSON.stringify([{ level: 2, name: '银奖', prize: '蓝牙耳机' }])
  const awardRows = [
    {
      entry_id: 31, award_level: 2, rank_no: 2, vote_count: 50, entry_no: 9, title: '晚霞',
      display_name: '小李', nick_name: '李同学'
    },
    {
      entry_id: 32, award_level: 4, rank_no: 4, vote_count: 10, entry_no: 12, title: '图书馆',
      display_name: '', nick_name: '王同学'
    }
  ]
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow({ status: 0, award_scheme: scheme, settled_at: '2026-12-16 12:00:00' })], []],
    'FROM photo_contest_award a': [awardRows, []]
  })
  handler = { query: async (sql) => replies(sql) }

  let qrCalls = 0
  wxacodeController.contestAwardWxacode = async () => {
    qrCalls++
    return 'data:image/png;base64,QRDATA'
  }
  let res = makeRes()
  await controller.adminAwardPoster({}, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(qrCalls, 1, '应生成活动页小程序码')
  assert.strictEqual(data.totalAwards, 2)
  assert.strictEqual(data.qrDataUrl, 'data:image/png;base64,QRDATA')
  assert.deepStrictEqual(data.groups.map((g) => g.level), [2, 4], '空奖项组应被过滤')
  assert.strictEqual(data.groups[0].name, '银奖')
  assert.strictEqual(data.groups[0].prize, '蓝牙耳机')
  assert.strictEqual(data.groups[0].items.length, 1)
  assert.deepStrictEqual(
    {
      entryId: data.groups[0].items[0].entryId,
      entryNo: data.groups[0].items[0].entryNo,
      title: data.groups[0].items[0].title,
      authorName: data.groups[0].items[0].authorName,
      voteCount: data.groups[0].items[0].voteCount,
      rankNo: data.groups[0].items[0].rankNo
    },
    { entryId: 31, entryNo: 9, title: '晚霞', authorName: '小李', voteCount: 50, rankNo: 2 }
  )
  assert.strictEqual(data.groups[1].items[0].authorName, '王同学', '无展示昵称时回退账号昵称')

  // 小程序码生成失败：整体仍成功返回，qrDataUrl 为空串（海报不画二维码）
  wxacodeController.contestAwardWxacode = async () => { throw new Error('mock wxacode fail') }
  res = makeRes()
  await controller.adminAwardPoster({}, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.qrDataUrl, '')
  assert.strictEqual(res.body.data.groups.length, 2)
  wxacodeController.contestAwardWxacode = realAwardWxacode
}

// A7. 获奖公示海报小程序码：活动页纯路径 + scene=from=award + base64 data URL + 失败抛错
function testAwardWxacodeSource() {
  const src = readServer('controllers/wxacodeController.js')
  const start = src.indexOf('exports.contestAwardWxacode')
  assert.ok(start > 0, 'wxacodeController 缺 contestAwardWxacode')
  const block = src.slice(start)
  containsAll(block, [
    'page: "pkg-feature/pages/photo-contest/index"',
    'scene: cid ? `from=award&cid=${cid}` : "from=award"',
    'width: 430',
    'check_path: false',
    'responseType: "arraybuffer"',
    'data:${mime};base64,',
    'throw new Error("小程序码生成失败")'
  ], 'contestAwardWxacode')
  assert.ok(block.indexOf('?') < 0 || block.indexOf('?id=') < 0, 'page 不应带 query')
}

// ======================= B. 静态接线与页面护栏 =======================

check('B1. 校园活动列表卡片状态动态化：接入概览按真实阶段显示 征集中/投票中/已结束·获奖公示', () => {
  const js = read('pkg-feature/pages/activity/index.js')
  containsAll(js, [
    'function contestCardOf(contest)',
    'api.getContestEditions()',
    'this.loadContestCard()',
    'const card = contestCardOf(c)',
    'editionNo',
    "'征集中'",
    "'投票中'",
    "'已结束'",
    "'已结束 · 获奖公示'",
    "'征集中 · 投稿截止 '",
    "'投票中 · 截止 '",
    'shortDate(c.entryCloseAt)',
    'shortDate(c.voteCloseAt)',
    'contestBadgeClass',
    'contestTitle:', 'contestBadgeText:', 'contestBadgeClass:', 'contestMetaText:', 'contestQuotaText:'
  ], 'activity/index.js')
  // onShow 与下拉刷新都要同步最新赛程状态
  assert.ok(js.indexOf('this.loadContestCard()') > js.indexOf('this.loadList(1)'), 'onShow 应同时加载大赛卡片')
  assert.ok(js.indexOf('this.loadContestCard()') >= 0 && js.split('this.loadContestCard()').length >= 3, '下拉刷新也应刷新卡片状态')
  const wxml = read('pkg-feature/pages/activity/index.wxml')
  containsAll(wxml, [
    'class="act-badge badge-{{item.contestBadgeClass}}">{{item.contestBadgeText}}',
    '{{item.contestTitle}}',
    '{{item.contestMetaText}}',
    '{{item.contestQuotaText}}'
  ], 'activity/index.wxml')
  assert.ok(wxml.indexOf('act-badge badge-signing') < 0, '不能再写死 badge-signing')
  assert.ok(wxml.indexOf('即日起 · 作品征集中') < 0, '不能再写死赛程文案')
  const css = read('pkg-feature/pages/activity/index.wxss')
  containsAll(css, ['.badge-signing', '.badge-notStarted', '.badge-ended'], 'activity/index.wxss')
})

check('B2. 投稿页两步走 + 联系方式输入示例 + 我的作品查看详情/编辑/生成海报', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  containsAll(wxml, [
    'id="contactCard"',
    'placeholder="请填写真实姓名，如：张三"',
    'placeholder="如：13800138000 或 wx_abc123"',
    'placeholder="如：name@example.com"',
    'placeholder="填写公开展示的昵称，如：校园小张（最多16字）"',
    'ps-placeholder',
    '先领取参赛号，投稿前再补全联系方式即可',
    '领取参赛号',
    'bindtap="onViewEntry"',
    'bindtap="onEditEntry"',
    'bindtap="onPosterEntry"',
    '查看详情',
    '生成海报',
    '{{item.awardText}}',
    'ps-entry-actions',
    'ps-entry-act--danger'
  ], 'submit.wxml')
  // 领号区块不含联系方式输入（无门槛）
  const joinBlock = wxml.slice(wxml.indexOf('me && !me.joined'), wxml.indexOf('me && me.joined'))
  ;['realName', 'studentNo', 'phone', 'email', 'bindinput="onContactInput"'].forEach((s) => {
    assert.ok(joinBlock.indexOf(s) < 0, '领号区块不应包含联系方式字段：' + s)
  })
  // 三个联系方式输入框（学号已去掉，邮箱选填）各带示例 placeholder
  assert.strictEqual((wxml.match(/bindinput="onContactInput"/g) || []).length, 3, '应只有 3 个联系方式输入框')
  assert.ok((wxml.match(/placeholder="[^"]*如：/g) || []).length >= 4, '各输入框需带示例')

  const js = read('pkg-feature/pages/photo-contest/submit.js')
  const onJoinBlock = js.slice(js.indexOf('onJoin()'), js.indexOf('// ===== 选图'))
  assert.ok(onJoinBlock.indexOf('contactErrorOf(this.data.contact)') < 0, '领号不校验联系方式')
  assert.ok(onJoinBlock.indexOf('api.joinContest(name, null, this.data.contestId)') >= 0, '领号只传昵称（附带当前期次）')
  const onSubmitBlock = js.slice(js.indexOf('onSubmit()'), js.indexOf('// ===== 我的作品'))
  containsAll(onSubmitBlock, [
    '!this.data.contactComplete',
    '请先填写并保存个人联系方式',
    "wx.pageScrollTo({ selector: '#contactCard'"
  ], 'submit.js onSubmit')
  assert.ok(onSubmitBlock.indexOf('!this.data.contactComplete') < onSubmitBlock.indexOf('wechat.uploadImages'), '联系方式校验先于上传图片')
  containsAll(js, [
    'onViewEntry(e) {', 'onEditEntry(e) {', 'onPosterEntry(e) {',
    "detail?id=' + id", "edit?id=' + id", "poster?id=' + id"
  ], 'submit.js 作品入口')

  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  containsAll(css, [
    '.ps-entry-award {', '.ps-entry-actions {', '.ps-entry-act {',
    '.ps-entry-act--danger {', '.ps-entry-act--hover {', '.ps-placeholder {'
  ], 'submit.wxss')
  const hover = css.slice(css.indexOf('.ps-entry-act--hover {'), css.indexOf('.ps-entry-act--hover {') + 160)
  assert.ok(/scale\(0\.96\)/.test(hover), '按钮按压反馈需 scale(0.96)')
})

check('B3. 活动页卡片投票防误触：首次确认弹窗（记住已确认）+ 常驻不可撤回提示', () => {
  const js = read('pkg-feature/pages/photo-contest/index.js')
  const block = js.slice(js.indexOf('onVoteTap(e) {'), js.indexOf('doVote(id, votes)'))
  containsAll(block, [
    'contestVoteConfirmAck',
    'wx.getStorageSync(\'contestVoteConfirmAck\') === 1',
    'if (acked) { this.doVote(id, 1); return }',
    'wx.showModal({',
    "title: '确认投票'",
    "content: '将给该作品投 1 票，投出后不可撤回，确定吗？'",
    "confirmText: '确认投票'",
    "cancelText: '再想想'",
    'if (!res.confirm) return',
    "wx.setStorageSync('contestVoteConfirmAck', 1)",
    'this.doVote(id, 1)',
    '!contest.voteOpen',
    'entry.isMine',
    '不能给自己的作品投票'
  ], 'photo-contest/index.js onVoteTap')
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  containsAll(wxml, [
    'pc-vote-hint',
    'wx:if="{{contest && contest.voteOpen}}"',
    '每人每天 {{contest.dailyVoteLimit}} 票 · 投出后不可撤回 · 不能给自己的作品投票'
  ], 'photo-contest/index.wxml')
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  assert.ok(css.indexOf('.pc-vote-hint {') >= 0, 'index.wxss 缺 .pc-vote-hint')
})

check('B4. 管理后台举报一键处理：摄影作品下架 / 摄影评论删除并自动标记已解决', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  containsAll(wxml, [
    '摄影作品 / 摄影评论类举报可直接一键处理',
    'class="list-card report-card',
    'class="row-actions report-actions"',
    "item.targetType === 'contest_entry'",
    "item.targetType === 'contest_comment'",
    'bindtap="reportRemoveContestEntry">下架作品',
    'bindtap="reportDeleteContestComment">删除评论'
  ], 'admin/index.wxml')
  const js = read('pkg-admin/admin/index.js')
  containsAll(js, [
    'async reportRemoveContestEntry(e) {',
    'async reportDeleteContestComment(e) {',
    "admin.auditContestEntry(entryId, { action: 'remove', note: '举报核实下架' })",
    'admin.deleteContestComment(commentId)',
    "admin.updateReport(reportId, 'resolved', '已下架被举报作品')",
    "admin.updateReport(reportId, 'resolved', '已删除被举报评论')",
    '已下架作品并解决举报',
    '已删除评论并解决举报'
  ], 'admin/index.js 举报一键处理')
  const css = read('pkg-admin/admin/index.wxss')
  containsAll(css, ['.report-card {', '.report-actions {'], 'admin/index.wxss')
})

check('B5. 管理后台批量运营：排序 / 批量下架恢复 / 获奖名单导出 / 公示海报入口', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  containsAll(wxml, [
    'contest-awards-head',
    'bindtap="exportContestAwards">导出名单',
    'bindtap="goContestAwardPoster">生成公示海报',
    'contest-sort-row',
    'data-sort="latest" bindtap="chooseContestSort">最新发布',
    'data-sort="hot" bindtap="chooseContestSort">票数最高',
    'data-sort="reported" bindtap="chooseContestSort">举报最多',
    'batch-bar contest-batch-bar',
    '已选 {{contestSelectedIds.length}} 项',
    'bindtap="clearContestSelection">取消选择',
    'data-action="remove" bindtap="batchAuditContestEntries"',
    'data-action="restore" bindtap="batchAuditContestEntries"',
    '批量下架',
    '批量恢复',
    '<checkbox-group bindchange="selectContestEntries">',
    '<checkbox class="contest-entry-check" value="{{item.id}}" checked="{{item.checked}}"',
    'item.reportCount > 0',
    '被举报 {{item.reportCount}} 次'
  ], 'admin/index.wxml 批量运营')
  const js = read('pkg-admin/admin/index.js')
  containsAll(js, [
    "contestSort: 'hot'",
    'contestSelectedIds: []',
    'chooseContestSort(e) {',
    'selectContestEntries(e) {',
    'clearContestSelection() {',
    'batchAuditContestEntries(e) {',
    'exportContestAwards() {',
    'goContestAwardPoster() {',
    'admin.batchAuditContestEntries(ids, action,',
    'admin.contestAwardExport(this.data.contestActiveId)',
    "wx.navigateTo({ url: '/pkg-admin/admin/award-poster/index' + (cid ? '?contestId=' + cid : '') })",
    "const header = ['奖项', '名次', '参赛号', '作品标题', '展示昵称', '真实姓名', '微信号或手机号', '邮箱', '票数', '奖品']",
    'wx.setClipboardData({',
    'params.sort = this.data.contestSort',
    'reportCount: Number(row.reportCount) || 0',
    'if (reset) this.setData({ contestSelectedIds: [] })'
  ], 'admin/index.js 批量运营')
  const css = read('pkg-admin/admin/index.wxss')
  containsAll(css, [
    '.contest-entry-check {', '.contest-awards-head {', '.contest-sort-row {',
    '.contest-batch-bar {', '.contest-batch-btns {', '.contest-report-tag {'
  ], 'admin/index.wxss 批量运营')

  // admin.js API 封装
  const adminApi = read('pkg-admin/utils/admin.js')
  containsAll(adminApi, [
    "batchAuditContestEntries: (ids, action, note, contestId) => post('/contest/entries/batch-audit', { ids: ids || [], action, note: note || '', contestId: contestId || undefined })",
    "contestAwardExport: (contestId) => get('/contest/awards/export', contestId ? { contestId } : {})",
    "contestAwardPoster: (contestId) => get('/contest/award-poster', contestId ? { contestId } : {})"
  ], 'pkg-admin/utils/admin.js')

  // 服务端路由：均要求 content.manage，且挂在 :id 路由之后避免吞路径（batch-audit 必须在 /entries/:id 前无冲突，POST 方法不冲突）
  const routes = readServer('routes/adminRoutes.js')
  containsAll(routes, [
    "router.post('/contest/entries/batch-audit', requireAdmin('content.manage'), contestController.attachContest, contestController.adminBatchAuditEntries)",
    "router.get('/contest/awards/export', requireAdmin('content.manage'), contestController.attachContest, contestController.adminAwardExport)",
    "router.get('/contest/award-poster', requireAdmin('content.manage'), contestController.attachContest, contestController.adminAwardPoster)"
  ], 'adminRoutes.js')

  // 服务端控制器静态接线
  const ctrl = readServer('controllers/contestController.js')
  containsAll(ctrl, [
    'exports.adminBatchAuditEntries = async (req, res) => {',
    'exports.adminAwardExport = async (req, res) => {',
    'exports.adminAwardPoster = async (req, res) => {',
    "const sort = ['latest', 'hot', 'reported'].indexOf(req.query.sort) >= 0 ? req.query.sort : 'latest'",
    'reportCount: Number(row.report_count) || 0',
    'wxacodeController.contestAwardWxacode(contest.id)'
  ], 'contestController.js')
})

check('B6. 管理端获奖公示海报页：四件套齐全、canvas 绘制/保存相册、注册分包与页面清单排除', () => {
  ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
    assert.ok(exists('pkg-admin/admin/award-poster/index.' + ext), '缺文件 award-poster/index.' + ext)
  })
  const json = JSON.parse(read('pkg-admin/admin/award-poster/index.json'))
  assert.strictEqual(json.navigationBarTitleText, '获奖公示海报')
  const wxml = read('pkg-admin/admin/award-poster/index.wxml')
  containsAll(wxml, [
    'canvas id="awardPosterCanvas" type="2d"',
    'show-menu-by-longpress="{{true}}"',
    'bindtap="onSavePoster"',
    'bindtap="retry"',
    'class="ap-poster"',
    'ap-poster-wrap',
    '<update-dialog auto />'
  ], 'award-poster/index.wxml')
  const js = read('pkg-admin/admin/award-poster/index.js')
  containsAll(js, [
    "require('../../utils/admin')",
    'admin.contestAwardPoster(this.data.contestId)',
    '暂无获奖名单，请先结束活动并完成结算',
    'drawAll(payload)',
    'buildLayout(ctx, payload)',
    'paint(ctx, payload, layout, geo, qrImg)',
    'ctx.createLinearGradient(0, 0, 0, H)',
    'ctx.drawImage(qrImg',
    'wx.canvasToTempFilePath({',
    'wx.saveImageToPhotosAlbum({',
    'wx.openSetting()'
  ], 'award-poster/index.js')
  const css = read('pkg-admin/admin/award-poster/index.wxss')
  containsAll(css, ['.ap-page {', '.ap-stage {', '.ap-poster {', '.ap-actions {', '.ap-btn {', '.ap-btn--hover {'], 'award-poster/index.wxss')
  const hover = css.slice(css.indexOf('.ap-btn--hover {'), css.indexOf('.ap-btn--hover {') + 120)
  assert.ok(/scale\(0\.96\)/.test(hover), '按键需 scale(0.96) 按压反馈')
  // 分包注册 + 页面清单排除（不给运营配跳转）
  const app = JSON.parse(read('app.json'))
  const adminPkg = (app.subPackages || []).find((p) => p.root === 'pkg-admin')
  assert.ok(adminPkg && adminPkg.pages.indexOf('admin/award-poster/index') >= 0, 'app.json 未注册获奖公示海报页')
  const pageList = require(path.join(ROOT, 'utils/page-list.js'))
  assert.ok(pageList.EXCLUDED['/pkg-admin/admin/award-poster/index'], 'page-list EXCLUDED 未登记获奖公示海报页')
})

// ======================= 执行 =======================

;(async () => {
  await checkAsync('A1. adminBatchAuditEntries 参数校验：非法 action / 空 ids / 超 100 / 备注超长 均 400 且不查库', testBatchAuditValidation)
  await checkAsync('A2. adminBatchAuditEntries 批量下架：ids 去重、参数顺序正确、返回 updated/skipped 并写审计', testBatchAuditRemove)
  await checkAsync('A3. adminBatchAuditEntries 批量恢复：fromStatus=2 -> toStatus=1，空备注', testBatchAuditRestore)
  await checkAsync('A4. adminEntries 排序与举报计数：latest/hot/reported 排序 SQL、reportCount 映射、状态筛选', testAdminEntriesSortAndReports)
  await checkAsync('A5. adminAwardExport：含联系方式与自定义奖项文案/奖品', testAdminAwardExport)
  await checkAsync('A6. adminAwardPoster：按奖项分组过滤空组、小程序码成功与失败降级', testAdminAwardPoster)
  check('A7. wxacodeController.contestAwardWxacode：活动页纯路径 + scene=from=award + data URL + 失败抛错', testAwardWxacodeSource)
  console.log('\nphoto-contest-ops: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
