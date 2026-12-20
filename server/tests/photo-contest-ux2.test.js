/**
 * 校园摄影大赛 · 体验优化第二轮护栏（2026-12-17）
 *
 * 对应 7 张截图需求：
 *   图一：被下架作品可删除并重新上传（不死胡同）
 *   图二：删除确认弹窗已有票数时明确提示「票数清零」
 *   图三：联系方式预填小程序已有学号 / 手机号，提交时自动保存不再「填了没保存」
 *   图四：今日票用完后按钮置灰 + 详情页引导出口 + 服务端报错文案按 limit 拼接
 *   图五：详情页非作者显式分享入口（open-type=share，不挤占底栏）+ 分享标题带票数邀请语
 *   图六：领号成功后展示下一步引导卡（① 完善联系方式 ② 上传作品）并自动滚动
 *   图七：我的投票记录保留已下架 / 已删除作品占位（不暴露原图与标题，票数口径一致）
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

// ======================= 桩（行为层） =======================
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
  },
  async getConnection() {
    return {
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
      async query(sql, params) {
        calls.push({ sql: flat(sql), params: params || [] })
        return handler(flat(sql), params || [])
      }
    }
  }
})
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
function match(routes) {
  return (sql) => {
    for (const key of Object.keys(routes)) {
      if (sql.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + sql.slice(0, 140))
  }
}
function contestRow(over) {
  return Object.assign({
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }, over || {})
}
const has = (text, s, label) => assert.ok(text.indexOf(s) >= 0, (label || '') + ' 缺 ' + s)

// A1. 票用完报错文案按后台配置的每日票数拼接（不再写死「今日 10 票」）
async function testQuotaMessageUsesLimit() {
  const replies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow({ daily_vote_limit: 5 })], []],
    'SELECT id, user_id, status, vote_count FROM photo_contest_entry': [[{ id: 11, user_id: 9, status: 1, vote_count: 3 }], []],
    'INSERT IGNORE INTO photo_contest_vote_daily': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_vote_daily SET used = used + ?': [{ affectedRows: 0 }, []],
    'SELECT used FROM photo_contest_vote_daily WHERE contest_id = ? AND user_id = ? AND vote_date = ? LIMIT 1': [[{ used: 5 }], []]
  })
  handler = (sql) => replies(sql)
  const res = makeRes()
  await controller.vote({ userId: 5, body: { votes: 1 }, params: { id: '11' }, ip: '1.1.1.1' }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '今日 5 票已用完，明天再来', '文案应跟随 daily_vote_limit')
}

// A2. 我的投票记录：被作者删除（status=0）的作品同样保留占位，占位行不含原图 / 标题
async function testMyVotesDeletedPlaceholder() {
  const replies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'FROM photo_contest_vote': [[{
      id: 31, user_id: 6, entry_no: 6, title: '不应外泄的标题', description: '', image_url: 'https://cdn.example.com/x.jpg',
      vote_count: 1, like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-16 09:00:00', status: 0,
      display_name: '小陈', nick_name: '小陈', avatar_url: '', award_level: null, rank_no: null,
      my_votes: 4, voted_at: '2026-12-16 19:00:00'
    }], []]
  })
  handler = (sql) => replies(sql)
  calls.length = 0
  const res = makeRes()
  await controller.myVotes({ userId: 7 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.totalVotes, 4, '已删除作品的票数仍计入已投出票数')
  assert.strictEqual(data.list[0].offline, true)
  assert.strictEqual(data.list[0].offlineText, '该作品已被作者删除')
  assert.strictEqual(data.list[0].title, '')
  assert.strictEqual(data.list[0].imageUrl, '')
  assert.strictEqual(data.list[0].description, '')
  const sql = calls.find((c) => c.sql.indexOf('FROM photo_contest_vote') >= 0)
  assert.ok(sql.sql.indexOf('e.status') >= 0, 'SQL 需查出 e.status 用于区分在架 / 非在架')
  assert.ok(sql.sql.indexOf('AND e.status = 1') < 0, 'SQL 不应过滤非在架作品')
}

// ======================= 静态护栏 =======================
check('B1. 图一：被下架作品（status=2）展示「删除并重新上传」，并区分提示文案', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  has(wxml, 'wx:elif="{{item.status === 2 && contest.entryOpen}}"', 'submit.wxml')
  has(wxml, "data-id=\"{{item.id}}\" bindtap=\"onDeleteEntry\"", 'submit.wxml')
  has(wxml, '删除并重新上传', 'submit.wxml')
  has(wxml, '作品已下架，删除后可重新上传', 'submit.wxml')
  has(wxml, '你的作品已被下架，可在下方「删除并重新上传」后重新投稿', 'submit.wxml')
  has(wxml, 'ps-entry-offline-tip', 'submit.wxml')
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  has(css, '.ps-entry-offline-tip {', 'submit.wxss')
  // 下架作品也走同一个删除确认（status !== 0 均可删，服务端 removeEntry 本来就允许）
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  has(js, "Number(entry.status) === 2", 'submit.js')
})

check('B2. 图二：删除确认弹窗已有票数时提示「当前 X 票将清零」', () => {
  const sub = read('pkg-feature/pages/photo-contest/submit.js')
  const start = sub.indexOf('onDeleteEntry(e) {')
  const block = sub.slice(start, sub.indexOf('doDelete(id) {', start))
  assert.ok(start >= 0)
  ;['entry.voteCount', 'votes > 0', '票，删除后票数将清零', '从 0 票开始', '确定删除该下架作品吗'].forEach((s) => has(block, s, 'submit.js onDeleteEntry'))
  const det = read('pkg-feature/pages/photo-contest/detail.js')
  const dStart = det.indexOf('onDeleteMine() {')
  const dBlock = det.slice(dStart, det.indexOf('onShareAppMessage() {', dStart))
  ;['entry.voteCount', 'votes > 0', '票，删除后票数将清零', '从 0 票开始'].forEach((s) => has(dBlock, s, 'detail.js onDeleteMine'))
})

check('B3. 图三：联系方式用小程序已有手机号 / 微信号预填 + 提交时自动保存', () => {
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  ;['userInfo.phone || userInfo.wechatId', 'contactPrefilled', 'contactPayload()'].forEach((s) => has(js, s, 'submit.js'))
  assert.ok(js.indexOf('userInfo.studentId') < 0, '学号已去掉，不再用 studentId 预填')
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  has(wxml, 'ps-prefill-tip', 'submit.wxml')
  has(wxml, '已为你自动填入小程序里已有的手机号 / 微信号', 'submit.wxml')
  // 提交：本地四项合法但还没保存时，先 saveContestContact 再上传图片（不再拦用户去点保存）
  const sStart = js.indexOf('onSubmit() {')
  const block = js.slice(sStart, js.indexOf('// ===== 投稿成功弹窗', sStart))
  ;['contactErrorOf(this.data.contact)', 'api.saveContestContact(this.contactPayload(), this.data.contestId)', 'contactStep', 'contactComplete'].forEach((s) => has(block, s, 'submit.js onSubmit'))
  assert.ok(block.indexOf('api.saveContestContact(this.contactPayload(), this.data.contestId)') < block.indexOf('wechat.uploadImages'), '自动保存联系方式先于上传图片')
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  has(css, '.ps-prefill-tip {', 'submit.wxss')
})

check('B4. 图四：票用完后按钮置灰 + 详情页引导出口 + 投票弹层文案 + 服务端按 limit 拼接', () => {
  // 详情页：耗尽态引导块（看投票记录 / 再逛逛），不再渲染空的快捷票档
  const dWxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;['pd-exhaust', 'wx:if="{{remainingToday === 0}}"', '今日 {{dailyLimit}} 票已用完', 'bindtap="onGoMyVotes"', 'bindtap="onBackPlaza"', '我的投票记录', '再逛逛其他作品'].forEach((s) => has(dWxml, s, 'detail.wxml'))
  has(dWxml, '今日票数已用完，明天 0 点刷新后可继续投票', 'detail.wxml')
  const dJs = read('pkg-feature/pages/photo-contest/detail.js')
  ;['onGoMyVotes() {', 'onBackPlaza() {', "wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/index' })"].forEach((s) => has(dJs, s, 'detail.js'))
  const dCss = read('pkg-feature/pages/photo-contest/detail.wxss')
  ;['.pd-exhaust {', '.pd-exhaust-title {', '.pd-exhaust-desc {', '.pd-exhaust-actions {', '.pd-exhaust-btn {', '.pd-exhaust-btn--ghost {', '.pd-exhaust-btn--hover {'].forEach((s) => has(dCss, s, 'detail.wxss'))
  assert.ok(/scale\(0\.96\)/.test(dCss.slice(dCss.indexOf('.pd-exhaust-btn--hover {'), dCss.indexOf('.pd-exhaust-btn--hover {') + 160)), '引导按钮按压需 scale(0.96)')
  // 广场：卡片按钮置灰「今日票已用完」+ 点击兜底提示
  const iWxml = read('pkg-feature/pages/photo-contest/index.wxml')
  ;['pc-vote-btn--disabled', '今日票已用完', 'me && me.remainingToday === 0'].forEach((s) => has(iWxml, s, 'photo-contest/index.wxml'))
  const iJs = read('pkg-feature/pages/photo-contest/index.js')
  has(iJs, "this.data.me && this.data.me.remainingToday === 0", 'photo-contest/index.js')
  has(read('pkg-feature/pages/photo-contest/index.wxss'), '.pc-vote-btn--disabled {', 'photo-contest/index.wxss')
  // 首页摄影分类：同样置灰 + 兜底
  const hWxml = read('pages/index/index.wxml')
  ;['photo-vote-btn--disabled', 'photoQuota && photoQuota.remaining === 0', '今日票已用完'].forEach((s) => has(hWxml, s, 'pages/index/index.wxml'))
  has(read('pages/index/index.js'), "this.data.photoQuota && this.data.photoQuota.remaining === 0", 'pages/index/index.js')
  has(read('pages/index/index.wxss'), '.photo-vote-btn--disabled {', 'pages/index/index.wxss')
  // 投票成功弹层：最后一票投完提示「今日票已用完，明天再来」
  ;['pkg-feature/pages/photo-contest/index.wxml', 'pkg-feature/pages/photo-contest/detail.wxml', 'pages/index/index.wxml'].forEach((rel) => {
    const wxml = read(rel)
    has(wxml, '今日还剩', rel)
    has(wxml, '今日票已用完，明天再来', rel)
  })
  // 服务端：不再写死「今日 10 票已用完」
  const ctrl = readServer('controllers/contestController.js')
  has(ctrl, ': `今日 ${limit} 票已用完，明天再来`', 'contestController')
  assert.ok(ctrl.indexOf("'今日 10 票已用完") < 0, '服务端不应再写死今日 10 票')
})

check('B5. 图五：非作者分享入口直接套用作品投票海报模板（跳海报页，位于投票卡不挤占底栏）+ 分享标题带票数', () => {
  const wxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;['<view class="pd-share-btn', 'bindtap="goEntryPoster"', 'wx:if="{{!entry.isMine}}"', '分享给好友', '帮 TA 拉票'].forEach((s) => has(wxml, s, 'detail.wxml'))
  // 分享按钮不再走 open-type=share 转发卡片，而是直接进海报页（图二模板）
  const shareStart = wxml.indexOf('class="pd-share-btn')
  const shareTagStart = wxml.lastIndexOf('<', shareStart)
  const shareTagEnd = wxml.indexOf('>', shareStart)
  const shareTag = wxml.slice(shareTagStart, shareTagEnd)
  assert.ok(shareTag.indexOf('open-type="share"') < 0, '分享按钮应改为跳海报页，不再直接 open-type=share')
  assert.ok(shareTag.indexOf('bindtap="goEntryPoster"') >= 0, '分享按钮应跳海报页模板 goEntryPoster')
  // 仍在底栏之外：底栏保持「说点什么 + 赞/收藏/评论」三动作
  const barStart = wxml.indexOf('<view class="bottom-bar"')
  const barEnd = wxml.indexOf('<!-- 评论面板', barStart)
  const barBlock = wxml.slice(barStart, barEnd)
  ;['open-type="share"', 'pd-share-btn', '分享给好友'].forEach((s) => {
    assert.ok(barBlock.indexOf(s) < 0, '底栏不应塞入分享按钮：' + s)
  })
  assert.strictEqual((barBlock.match(/class="bar-action /g) || []).length, 3, '底栏动作应保持 3 个')
  assert.ok(shareStart > wxml.indexOf('pd-vote-card'), '分享按钮应在投票卡内')
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  const sStart = js.indexOf('onShareAppMessage() {')
  const block = js.slice(sStart, js.indexOf('\n  }\n})', sStart))
  assert.ok(sStart >= 0, 'detail.js 缺 onShareAppMessage')
  ;["'帮 TA 投一票！'", "'已有 ' + votes + ' 票，就差你一票'", "'我参加了校园摄影大赛，快来为我的作品投一票：'", 'imageUrl: entry.imageUrl || undefined', 'if (!entry) {', "'/pkg-feature/pages/photo-contest/index'"].forEach((s) => has(block, s, 'detail.js onShareAppMessage'))
  const css = read('pkg-feature/pages/photo-contest/detail.wxss')
  ;['.pd-share-btn {', '.pd-share-btn::after {', '.pd-share-btn-main {', '.pd-share-btn-sub {', '.pd-share-btn--hover {'].forEach((s) => has(css, s, 'detail.wxss'))
  assert.ok(/scale\(0\.96\)/.test(css.slice(css.indexOf('.pd-share-btn--hover {'), css.indexOf('.pd-share-btn--hover {') + 160)), '分享按钮按压需 scale(0.96)')
})

check('B6. 图六：领号成功引导卡（① 完善联系方式 ② 上传作品）+ 自动滚动', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  ;['ps-guide', '领号成功，还差两步完成参赛', '完善个人联系方式', '上传参赛作品', 'bindtap="onGuideContact"', 'bindtap="onGuideUpload"', '去填写', '去上传', 'id="uploadCard"'].forEach((s) => has(wxml, s, 'submit.wxml'))
  has(wxml, 'wx:if="{{contest.entryOpen && (!contactComplete || !me.entries.length)}}"', 'submit.wxml')
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  ;['justJoined: false', 'justJoined: true', 'onGuideContact() {', 'onGuideUpload() {', "selector: '#uploadCard'", "selector: '#contactCard'"].forEach((s) => has(js, s, 'submit.js'))
  const jStart = js.indexOf('onJoin() {')
  const block = js.slice(jStart, js.indexOf('// ===== 选图', jStart))
  ;['justJoined: true', 'this.loadMy().then', 'wx.pageScrollTo'].forEach((s) => has(block, s, 'submit.js onJoin'))
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  ;['.ps-guide {', '.ps-guide-title {', '.ps-guide-step {', '.ps-guide-num {', '.ps-guide-body {', '.ps-guide-btn {', '.ps-guide-step--done .ps-guide-num {'].forEach((s) => has(css, s, 'submit.wxss'))
})

check('B7. 图七：我的投票记录保留下架 / 已删除占位（不暴露原图标题），点击不跳详情', () => {
  const wxml = read('pkg-feature/pages/photo-contest/my-votes.wxml')
  ;['item.offline', 'mv-item--offline', 'mv-cover--offline', 'mv-offline-mark', 'item.offlineText', 'offlineCount', '我已投 {{item.myVotes}} 票', 'bindtap="onEntryTap"', '还没有投过票'].forEach((s) => has(wxml, s, 'my-votes.wxml'))
  assert.ok(wxml.indexOf('item.title ||') >= 0, '在架作品标题展示保持不变')
  const js = read('pkg-feature/pages/photo-contest/my-votes.js')
  ;['offlineCount', 'item.offline', 'offlineText', "detail?id=' + id"].forEach((s) => has(js, s, 'my-votes.js'))
  const css = read('pkg-feature/pages/photo-contest/my-votes.wxss')
  ;['.mv-item--offline {', '.mv-cover--offline {', '.mv-offline-mark {', '.mv-summary-offline {', '.mv-title--offline {'].forEach((s) => has(css, s, 'my-votes.wxss'))
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 票用完报错文案跟随 daily_vote_limit 拼接', testQuotaMessageUsesLimit)
  await checkAsync('A2. 我的投票记录：被作者删除的作品保留占位且不暴露内容', testMyVotesDeletedPlaceholder)
  console.log('\nphoto-contest-ux2: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
