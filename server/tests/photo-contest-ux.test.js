/**
 * 校园摄影大赛 · 体验优化护栏（2026-12-16）
 *
 * 覆盖三块截图需求：
 *   一、返回刷新：作品广场 onShow 同时刷新概览与第一页列表（保留排序/搜索词）
 *   二、拉票传播：投稿成功弹窗（查看作品 / 生成海报）、详情页作者可见拉票海报按钮、
 *       底栏访客分享按钮、海报展示当前票数/排名、小程序码直达作品详情页
 *   三、投票体验：列表 myVotes（已投角标）+ 我的投票记录页、投票后提示剩余票数、
 *       登录未参赛用户展示今日剩余票、不可撤回文案与多票二次确认
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
// 评论 WXML 已抽到共享模板 templates/comment-shared.wxml
const { composeWxml } = require('./_wxml-compose')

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
function contestRow() {
  return {
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }
}
function entryRow(over) {
  return Object.assign({
    id: 21, user_id: 9, entry_no: 9, title: '晚霞', description: '操场',
    image_url: 'https://cdn.example.com/b.jpg', vote_count: 4, like_count: 1, favorite_count: 0,
    comment_count: 0, created_at: '2026-12-16 10:00:00',
    display_name: '小李', nick_name: '小李', avatar_url: '', award_level: null, rank_no: null
  }, over || {})
}

// A1. 公开列表：登录用户返回 myVotes（已投 X 票角标数据源），未登录不查投票明细
async function testListMyVotes() {
  const replies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry e': [[{ total: 7 }], []],
    'SELECT e.id, e.user_id, e.entry_no': [[entryRow()], []],
    'photo_contest_entry_like WHERE user_id = ?': [[], []],
    'photo_contest_entry_favorite WHERE user_id = ?': [[], []],
    'SELECT entry_id, COALESCE(SUM(votes), 0) AS total FROM photo_contest_vote WHERE voter_id = ?': [[{ entry_id: 21, total: 3 }], []]
  })
  handler = (sql) => replies(sql)
  calls.length = 0
  const res = makeRes()
  await controller.listEntries({ userId: 5, query: { page: '1', pageSize: '10' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.list[0].myVotes, 3, '列表应附带当前用户已投该作品的票数')
  assert.strictEqual(res.body.data.list[0].voteCount, 4)
  const voteSql = calls.find((c) => c.sql.indexOf('SELECT entry_id, COALESCE(SUM(votes), 0) AS total FROM photo_contest_vote') >= 0)
  assert.ok(voteSql, '登录用户应查询投票明细汇总')
  assert.deepStrictEqual(voteSql.params, [5, 21])

  // 未登录：不查 vote 明细，myVotes 兜底 0
  const guestReplies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry e': [[{ total: 7 }], []],
    'SELECT e.id, e.user_id, e.entry_no': [[entryRow()], []]
  })
  handler = (sql) => guestReplies(sql)
  calls.length = 0
  const guestRes = makeRes()
  await controller.listEntries({ userId: 0, query: { page: '1', pageSize: '10' } }, guestRes)
  assert.strictEqual(guestRes.body.data.list[0].myVotes, 0)
  assert.ok(!calls.some((c) => c.sql.indexOf('FROM photo_contest_vote WHERE voter_id = ?') >= 0), '未登录不应查投票明细')
}

// A2. 作品详情：返回 realtime liveRank（票数高于本作品数 + 1）与 myVotes
async function testDetailLiveRank() {
  const replies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'WHERE e.id = ? AND e.contest_id = ? AND e.status = 1 LIMIT 1': [[entryRow({ vote_count: 4 })], []],
    'photo_contest_entry_like WHERE user_id = ?': [[], []],
    'photo_contest_entry_favorite WHERE user_id = ?': [[], []],
    'SELECT COALESCE(SUM(votes), 0) AS total FROM photo_contest_vote WHERE voter_id = ? AND entry_id = ?': [[{ total: 2 }], []],
    'SELECT used FROM photo_contest_vote_daily': [[{ used: 3 }], []],
    'SELECT COUNT(*) AS ahead FROM photo_contest_entry WHERE contest_id = ? AND status = 1 AND vote_count > ?': [[{ ahead: 2 }], []]
  })
  handler = (sql) => replies(sql)
  calls.length = 0
  const res = makeRes()
  await controller.entryDetail({ userId: 5, params: { id: '21' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.liveRank, 3, '有 2 件作品票数更高 → 实时第 3 名')
  assert.strictEqual(res.body.data.myVotes, 2)
  assert.strictEqual(res.body.data.remainingToday, 7)
  assert.strictEqual(res.body.data.entry.myVotes, 2)
  const rankSql = calls.find((c) => c.sql.indexOf('SELECT COUNT(*) AS ahead') >= 0)
  assert.deepStrictEqual(rankSql.params, [1, 4])
}

// A3. 我的投票记录：按作品聚合我投出的票数 + 最近投票时间；已下架 / 已删除作品保留占位（不暴露原图与标题）
async function testMyVotesEndpoint() {
  const replies = match({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'FROM photo_contest_vote': [[{
      id: 21, user_id: 9, entry_no: 9, title: '晚霞', description: '操场', image_url: 'https://cdn.example.com/b.jpg',
      vote_count: 4, like_count: 1, favorite_count: 0, comment_count: 0, created_at: '2026-12-16 10:00:00', status: 1,
      display_name: '小李', nick_name: '小李', avatar_url: '', award_level: null, rank_no: null,
      my_votes: 3, voted_at: '2026-12-16 21:00:00'
    }, {
      id: 22, user_id: 8, entry_no: 8, title: '被下架的作品', description: '', image_url: 'https://cdn.example.com/c.jpg',
      vote_count: 9, like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-16 09:00:00', status: 2,
      display_name: '小王', nick_name: '小王', avatar_url: '', award_level: null, rank_no: null,
      my_votes: 2, voted_at: '2026-12-16 20:00:00'
    }], []]
  })
  handler = (sql) => replies(sql)
  calls.length = 0
  const res = makeRes()
  await controller.myVotes({ userId: 7 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.total, 2)
  assert.strictEqual(data.totalVotes, 5)
  assert.strictEqual(data.list[0].myVotes, 3)
  assert.strictEqual(data.list[0].votedAt, '2026-12-16 21:00:00')
  assert.strictEqual(data.list[0].author.nickName, '小李')
  assert.strictEqual(data.list[0].isMine, false)
  assert.ok(!data.list[0].offline, '在架作品不应标记 offline')
  // 下架作品：只留占位，不暴露标题 / 原图 / 作者；票数仍计入 totalVotes
  assert.strictEqual(data.list[1].offline, true)
  assert.strictEqual(data.list[1].offlineText, '该作品已下架')
  assert.strictEqual(data.list[1].title, '')
  assert.strictEqual(data.list[1].imageUrl, '')
  assert.strictEqual(data.list[1].author.nickName, '')
  assert.strictEqual(data.list[1].myVotes, 2)
  const sql = calls.find((c) => c.sql.indexOf('FROM photo_contest_vote') >= 0)
  assert.ok(sql.sql.indexOf('WHERE e.contest_id = ?') >= 0, '我的投票记录按 contest 过滤')
  assert.ok(sql.sql.indexOf('AND e.status = 1') < 0, '我的投票记录不再过滤非在架作品（保留下架 / 已删除占位）')
  assert.deepStrictEqual(sql.params, [7, 1, 1])
}

// ======================= 静态护栏 =======================
check('B1. 作品广场：onShow 同时刷新概览与列表（保留排序/搜索词），并接入我的投票记录入口', () => {
  const js = read('pkg-feature/pages/photo-contest/index.js')
  const start = js.indexOf('onShow() {')
  const body = js.slice(start, js.indexOf('\n  },', start))
  assert.ok(start >= 0, '缺 onShow')
  assert.ok(body.indexOf('this.loadOverview()') >= 0, 'onShow 需刷新概览')
  assert.ok(body.indexOf('this.loadEntries(1)') >= 0, 'onShow 需刷新第一页列表')
  assert.ok(js.indexOf('sort: this.data.sort') >= 0 && js.indexOf('keyword: this.data.searchKeyword') >= 0, 'loadEntries 仍沿用当前排序/搜索词')
  ;['voteUsedPctOf', 'onGoMyVotes', '/pkg-feature/pages/photo-contest/my-votes',
    "myVotes: (Number(item.myVotes) || 0) + votes", 'showVotePop', 'voteUsedPct'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'index.js 缺 ' + s)
  })
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  ;['wx:elif="{{me}}"', '今日剩余票', '已投 {{me.usedToday}}/{{contest.dailyVoteLimit}} 票', '投出后不可撤回',
    'bindtap="onGoMyVotes"', '我的投票记录', 'pc-me-progress', 'pc-voted-badge', '已投 {{item.myVotes}} 票'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'index.wxml 缺 ' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  ;['.pc-me-progress {', '.pc-me-progress-fill {', '.pc-me-progress-row {', '.pc-me--quota {', '.pc-record--hover {', '.pc-voted-badge {']
    .forEach((s) => {
      assert.ok(css.indexOf(s) >= 0, 'index.wxss 缺 ' + s)
      if (s === '.pc-record--hover {') {
        assert.ok(/scale\(0\.96\)/.test(css.slice(css.indexOf(s), css.indexOf(s) + 200)), 'pc-record--hover 需 scale(0.96)')
      }
    })
})

check('B2. 投稿成功弹窗：直接给「查看我的作品 / 生成拉票海报」两个动作', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  ;['successVisible', 'ps-success-mask', 'bindtap="onSuccessView"', 'bindtap="onSuccessPoster"',
    '查看我的作品', '生成拉票海报', 'catchtap="onSuccessClose"', 'catchtap="noop"'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'submit.wxml 缺 ' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  ;['successVisible: false', 'successEntryId: 0', 'successVisible: true', 'onSuccessView()', 'onSuccessPoster()',
    'noop() {}', "detail?id=' + id", "poster?id=' + id"].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'submit.js 缺 ' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  ;['.ps-success-mask {', '.ps-success {', '.ps-success-btn {', '.ps-success-btn--ghost {', '.ps-success-btn--primary {', '.ps-success-skip {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'submit.wxss 缺 ' + s))
})

check('B3. 作品详情：作者可见拉票海报按钮、底栏评论区保持原样（说点什么 + 赞/收藏/评论三个动作）、不可撤回提示与多票二次确认', () => {
  const wxml = composeWxml('pkg-feature/pages/photo-contest/detail.wxml')
  ;['pd-poster-btn', 'bindtap="goEntryPoster"', '生成拉票海报', '投出后不可撤回',
    'comment-bar', 'bar-field', 'bar-placeholder', '说点什么...', 'class="bar-actions"'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'detail.wxml 缺 ' + s)
  })
  // 底栏恢复为原来的三个动作（赞 / 收藏 / 评论），不再塞入分享按钮挤压输入胶囊
  const barStart = wxml.indexOf('<view class="bottom-bar"')
  const barEnd = wxml.indexOf('<!-- 评论面板', barStart)
  const barBlock = wxml.slice(barStart, barEnd)
  assert.strictEqual((barBlock.match(/class="bar-action /g) || []).length, 3, '底栏动作应保持原样 3 个（赞/收藏/评论）')
  ;['open-type="share"', 'bar-share-btn', 'pa-share', '分享'].forEach((s) => {
    assert.ok(barBlock.indexOf(s) < 0, '底栏不应再出现分享按钮相关标记：' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  const voteStart = js.indexOf('onVote(e) {')
  const voteBody = js.slice(voteStart, js.indexOf('\n  doVote(votes) {', voteStart))
  assert.ok(voteBody.indexOf('wx.showModal') >= 0 && voteBody.indexOf('投出后不可撤回') >= 0, '多票需二次确认并说明不可撤回')
  assert.ok(voteBody.indexOf('确认投票') >= 0)
  ;['doVote(votes)', 'showVotePop', 'goEntryPoster()'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'detail.js 缺 ' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/detail.wxss')
  ;['.pd-poster-btn {', '.pd-poster-btn--hover {', '.bar-actions {', '.bar-action {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'detail.wxss 缺 ' + s))
  ;['.bar-share-btn', '.pa-share'].forEach((s) => {
    assert.ok(css.indexOf(s) < 0, 'detail.wxss 应清理分享按钮样式：' + s)
  })
  assert.ok(/scale\(0\.96\)/.test(css.slice(css.indexOf('.pd-poster-btn--hover {'), css.indexOf('.pd-poster-btn--hover {') + 200)))
})

check('B4. 投票海报：展示当前票数 / 实时排名（或获奖名次），小程序码直达作品详情页', () => {
  const poster = read('pkg-feature/pages/photo-contest/poster.js')
  ;['Number(res.liveRank) || 0', 'drawPoster(canvas, entry, contest, W, dpr, assets, liveRank)',
    '当前 0 票 · 期待你的一票', "'当前 ' + voteCount + ' 票'", "' · 暂列第 '", 'entry.awardText', 'statsH'].forEach((s) => {
    assert.ok(poster.indexOf(s) >= 0, 'poster.js 缺 ' + s)
  })
  const wxacode = readServer('controllers/wxacodeController.js')
  assert.ok(wxacode.indexOf('page: "pkg-feature/pages/photo-contest/detail"') >= 0, '小程序码应直达作品详情页')
  assert.ok(wxacode.indexOf('scene: `id=${entryId}`') >= 0)
  assert.ok(wxacode.indexOf('wxacode-contest-entry-detail-v3-') >= 0, '缓存 key 需升级，避免复用旧的落首页码')
  const entryWxacodeBlock = wxacode.slice(wxacode.indexOf('exports.entryWxacode'), wxacode.indexOf('exports.contestAwardWxacode'))
  assert.ok(entryWxacodeBlock.indexOf('page: "pkg-feature/pages/photo-contest/index"') < 0, '作品码不应再落到大赛首页')
  const detail = read('pkg-feature/pages/photo-contest/detail.js')
  assert.ok(detail.indexOf('scene.match(/(?:^|&)id=(\\d+)/)') >= 0, '详情页已兼容 scene=id=xx')
  const index = read('pkg-feature/pages/photo-contest/index.js')
  assert.ok(index.indexOf('wx.redirectTo({ url: \'/pkg-feature/pages/photo-contest/detail?id=\' + sceneEntryId })') >= 0, '旧码落到活动首页时也应转跳作品详情')
})

check('B5. 首页摄影分类：投票后提示剩余票数 + 今日进度条 + 已投角标', () => {
  const js = read('pages/index/index.js')
  ;['buildPhotoQuota', 'loadPhotoQuota()', 'api.getContestOverview()', 'photoQuota', 'photoVotePopVisible',
    'myVotes: (Number(item.myVotes) || 0) + 1'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'pages/index/index.js 缺 ' + s)
  })
  const wxml = read('pages/index/index.wxml')
  ;['photo-quota', 'photo-quota-fill', '今日已投 {{photoQuota.used}}/{{photoQuota.limit}} 票', 'photo-voted', '已投 {{item.myVotes}} 票']
    .forEach((s) => assert.ok(wxml.indexOf(s) >= 0, '首页 wxml 缺 ' + s))
  const css = read('pages/index/index.wxss')
  ;['.photo-quota {', '.photo-quota-bar {', '.photo-quota-fill {', '.photo-quota-text {', '.photo-voted {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, '首页 wxss 缺 ' + s))
})

check('B6. 我的投票记录：页面四件套 / 路由 / API / 页面清单均已接线', () => {
  ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
    assert.ok(fs.existsSync(path.join(ROOT, 'pkg-feature/pages/photo-contest/my-votes.' + ext)), '缺 my-votes.' + ext)
  })
  const wxml = read('pkg-feature/pages/photo-contest/my-votes.wxml')
  ;['<update-dialog', 'mv-item', 'bindtap="onEntryTap"', '我已投 {{item.myVotes}} 票', '还没有投过票', 'bindtap="onGoVote"']
    .forEach((s) => assert.ok(wxml.indexOf(s) >= 0, 'my-votes.wxml 缺 ' + s))
  const js = read('pkg-feature/pages/photo-contest/my-votes.js')
  ;['api.getMyContestVotes(this.data.contestId)', 'onEntryTap(e)', 'onGoVote()', "detail?id=' + id"].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'my-votes.js 缺 ' + s)
  })
  const app = JSON.parse(read('app.json'))
  const feature = (app.subPackages || []).find((p) => p.root === 'pkg-feature')
  assert.ok(feature.pages.indexOf('pages/photo-contest/my-votes') >= 0, 'app.json 未注册 my-votes')
  const pageList = require(path.join(ROOT, 'utils/page-list.js'))
  assert.ok(pageList.PAGE_PATH_SET['/pkg-feature/pages/photo-contest/my-votes'], 'page-list 缺我的摄影投票入口')
  const routes = read('server/routes/contestRoutes.js')
  assert.ok(routes.indexOf("router.get('/my/votes', auth, contestController.attachContest, contestController.myVotes)") >= 0, '缺 /contest/my/votes 路由')
  const ctrl = readServer('controllers/contestController.js')
  ;['exports.myVotes =', 'async function attachMyVotes', 'liveRank', 'offline: true', 'offlineText'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, 'contestController 缺 ' + s)
  })
  const api = read('utils/api.js')
  assert.ok(api.indexOf('function getMyContestVotes(contestId)') >= 0 && api.indexOf('getMyContestVotes,') >= 0, 'api.js 缺 getMyContestVotes')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 公开列表附带 myVotes（登录用户）/ 未登录不查明细', testListMyVotes)
  await checkAsync('A2. 作品详情返回实时 liveRank 与 myVotes', testDetailLiveRank)
  await checkAsync('A3. 我的投票记录：聚合票数 / 最近投票时间 / 下架作品保留占位', testMyVotesEndpoint)
  console.log('\nphoto-contest-ux: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
