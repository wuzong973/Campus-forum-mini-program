/**
 * 校园摄影大赛 · 第四轮完善护栏（2026-12-17）
 *
 * 需求：
 *   1) 作品广场状态条中间新增「作品排名」：只显示用户自己已发布作品的实时排名
 *   2) 未登录用户也可以投票、参赛（不用登录）：wx.login 静默换取游客身份（/user/guest-login）
 *
 * 覆盖：
 *   A. 行为：guestLogin（新建游客 / 复用已有 / 缺 code）、overview 返回 myRank（已发布才查排名）
 *   B. 静态护栏：排名列位置与样式、投票 / 参赛 / 首页摄影分类免登录链路、路由注册与前端封装
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8').replace(/\r\n/g, '\n')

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
const fakePool = {
  async query(sql, params) {
    calls.push({ sql: flat(sql), params: params || [] })
    return handler(flat(sql), params || [])
  }
}
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
// 强制游客登录走开发桩分支（dev_ + code），避免测试环境发起真实微信请求
stub('../config/wechat', { appId: 'your_appid', appSecret: 'your_appsecret' })
stub('../config/pool', fakePool)
stub('../controllers/postController', { presentComponents: () => [] })
stub('../services/expService', { awardExp: async () => ({ awarded: false }), ONCE_DAY: {} })
stub('../utils/wechatToken', { getAccessToken: async () => 'token' })
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
stub('../services/contestSettleService', {
  parseQuota: () => ({ mode: 'fixed', first: 1, second: 2, third: 3 }),
  AWARD_TEXT: { 1: '第一名', 2: '第二名', 3: '第三名', 4: '第4—50名', 5: '第51—100名' },
  AWARD_PRIZE: { 1: '800元消费代金券', 2: '500元消费代金券', 3: '300元消费代金券', 4: '20元消费代金券', 5: '10元消费代金券' },
  resolveAwardTiers: () => [
    { level: 1, name: '第一名', prize: '800元消费代金券', maxRank: 1 },
    { level: 2, name: '第二名', prize: '500元消费代金券', maxRank: 2 },
    { level: 3, name: '第三名', prize: '300元消费代金券', maxRank: 3 },
    { level: 4, name: '第4—50名', prize: '20元消费代金券', maxRank: 50 },
    { level: 5, name: '第51—100名', prize: '10元消费代金券', maxRank: 100 }
  ]
})

const userController = require('../controllers/userController')
const contestController = require('../controllers/contestController')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function routes(map) {
  return (sql) => {
    for (const key of Object.keys(map)) {
      if (sql.indexOf(key) >= 0) return map[key]
    }
    throw new Error('未预期的 SQL: ' + sql.slice(0, 150))
  }
}

// ======================= A. 行为 =======================

// A1. 游客静默登录：新 openid 建基础账号（不写 phone）并返回可用 token
async function testGuestLoginCreate() {
  const replies = routes({
    'SELECT * FROM sys_user WHERE openid = ?': [[], []],
    'INSERT INTO sys_user (openid, nick_name, avatar_url)': [{ insertId: 88, affectedRows: 1 }, []]
  })
  handler = replies
  calls.length = 0
  const res = makeRes()
  await userController.guestLogin({ body: { code: 'abc123456789' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.id, 88)
  assert.ok(typeof data.token === 'string' && data.token.length > 10, '应签发登录 token')
  assert.strictEqual(data.guest, true, '无手机号的游客账号标记 guest=true')
  assert.strictEqual(data.phone, '')
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO sys_user') >= 0)
  assert.ok(ins, '新 openid 应创建游客账号')
  assert.strictEqual(ins.params[0], 'dev_abc123456789', 'dev 分支 openid = dev_ + code 前 16 位')
  assert.ok(ins.sql.indexOf('openid, nick_name, avatar_url') >= 0 && ins.sql.indexOf('phone') < 0, '游客账号不写 phone（保持 NULL，避免唯一键冲突）')
}

// A2. 游客静默登录：已有 openid 复用原账号，不重复建号
async function testGuestLoginReuse() {
  const replies = routes({
    'SELECT * FROM sys_user WHERE openid = ?': [[{
      id: 9, openid: 'dev_existingcode', nick_name: '老用户', avatar_url: '', phone: '13800138000',
      exp: 0, role: 'user', status: 1
    }], []]
  })
  handler = replies
  calls.length = 0
  const res = makeRes()
  await userController.guestLogin({ body: { code: 'existingcode' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.id, 9)
  assert.strictEqual(res.body.data.phone, '13800138000')
  assert.strictEqual(res.body.data.guest, false)
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO sys_user') >= 0), '已有 openid 不应重复建号')
}

// A3. 游客静默登录：缺少 code 返回 400 且不查库
async function testGuestLoginValidation() {
  handler = () => { throw new Error('缺 code 不应查库') }
  calls.length = 0
  const res = makeRes()
  await userController.guestLogin({ body: {} }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '缺少登录code')
  assert.strictEqual(calls.length, 0)
}

// A4. 作品广场概览：me.myRank = 自己已发布作品实时排名（票数高于本作品数 + 1）；未发布不查排名
async function testOverviewMyRank() {
  const contest = {
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 1, settled_at: null
  }
  const build = (entriesRows) => routes({
    'FROM photo_contest WHERE id = ?': [[contest], []],
    'AS participants': [[{ participants: 1, entries: 1, votes: 25 }], []],
    'SELECT used FROM photo_contest_vote_daily': [[{ used: 2 }], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[{
      id: 3, user_id: 5, display_name: '小张', entry_no: 1, real_name: '张三', phone: '13800138000', email: '', created_at: '2026-12-16 10:00:00'
    }], []],
    'FROM photo_contest_entry e': [entriesRows, []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?': [[{ total: entriesRows.length }], []],
    'SELECT COUNT(*) AS ahead FROM photo_contest_entry WHERE contest_id = ? AND status = 1 AND vote_count > ?': [[{ ahead: 2 }], []]
  })

  const published = {
    id: 11, contest_id: 1, participant_id: 3, user_id: 5, entry_no: 1, title: '我的作品', description: '',
    image_url: 'https://cdn.example.com/a.jpg', images: null, status: 1, audit_note: '', vote_count: 25,
    like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-16 10:00:00', award_level: 0
  }
  handler = build([published])
  calls.length = 0
  let res = makeRes()
  await contestController.overview({ userId: 5 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.me.myRank, 3, '有 2 件作品票数更高时实时排名为第 3 名')
  const rankCall = calls.find((c) => c.sql.indexOf('SELECT COUNT(*) AS ahead FROM photo_contest_entry') >= 0)
  assert.ok(rankCall, '已发布作品应查询实时排名')
  assert.deepStrictEqual(rankCall.params, [1, 25])

  // 没有已发布作品（仅下架作品）：不查排名，myRank = 0（前端显示占位）
  const removed = Object.assign({}, published, { id: 12, status: 2, vote_count: 0 })
  const baseHandler = build([removed])
  handler = (sql) => {
    if (sql.indexOf('AS ahead') >= 0) throw new Error('未发布作品不应查询排名')
    return baseHandler(sql)
  }
  res = makeRes()
  await contestController.overview({ userId: 5 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.me.myRank, 0)
}

// ======================= B. 静态护栏 =======================

check('B1. 状态条中间新增「作品排名」列：只展示自己已发布作品的实时排名', () => {
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  const joinedStart = wxml.indexOf('pc-me--joined')
  const joinedBlock = wxml.slice(joinedStart, wxml.indexOf('pc-me-progress-row', joinedStart))
  const noIdx = joinedBlock.indexOf('我的参赛号')
  const rankIdx = joinedBlock.indexOf('作品排名')
  const slotsIdx = joinedBlock.indexOf('已传作品')
  const voteIdx = joinedBlock.indexOf('今日剩余票')
  assert.ok(joinedStart >= 0 && noIdx > 0 && rankIdx > noIdx && rankIdx < slotsIdx && slotsIdx < voteIdx, '作品排名应位于我的参赛号与已传作品之间')
  assert.ok(wxml.indexOf("{{me.myRank ? '第' + me.myRank + '名' : '—'}}") >= 0, '排名展示：有排名显示第N名、未发布显示占位')
  assert.ok(wxml.indexOf('pc-me-value--rank') >= 0, '排名数值应有强调样式')
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  assert.ok(css.indexOf('.pc-me-value--rank {') >= 0, 'index.wxss 缺 .pc-me-value--rank')
  assert.ok(css.indexOf('color: #ff8a00;') >= 0)
  const ctrl = readServer('controllers/contestController.js')
  ;['myRank', "Number(row.status) !== 1", 'SELECT COUNT(*) AS ahead FROM photo_contest_entry WHERE contest_id = ? AND status = 1 AND vote_count > ?',
    'row.live_rank = (Number(rankRows[0] && rankRows[0].ahead) || 0) + 1'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, 'contestController 缺 ' + s)
  })
})

check('B2. 未登录可投票 / 参赛：静默游客登录接口 + 前端免登录链路', () => {
  // 服务端：游客登录路由 + 控制器
  const routesSrc = readServer('routes/userRoutes.js')
  assert.ok(routesSrc.indexOf("router.post('/guest-login', userController.guestLogin)") >= 0, 'userRoutes 缺游客登录路由（无需鉴权）')
  const uc = readServer('controllers/userController.js')
  ;['exports.guestLogin = async (req, res) => {', 'SELECT * FROM sys_user WHERE openid = ? LIMIT 1',
    'INSERT INTO sys_user (openid, nick_name, avatar_url)', 'phone: null', 'guest: !user.phone',
    'jwt.sign({ userId: user.id }'].forEach((s) => {
    assert.ok(uc.indexOf(s) >= 0, 'userController 缺 ' + s)
  })
  // 前端请求封装
  const wechat = read('utils/wechat.js')
  ;['function silentLogin()', "request\n          .post(\"/user/guest-login\", { code: res.code }, false)", 'function ensureLogin()',
    'if (auth.isLoggedIn()) return Promise.resolve(auth)', 'silentLogin, ensureLogin'].forEach((s) => {
    assert.ok(wechat.indexOf(s) >= 0, 'utils/wechat.js 缺 ' + s)
  })
  // 作品广场：卡片投票 / 立即参赛 均不再拦登录
  const idx = read('pkg-feature/pages/photo-contest/index.js')
  const voteStart = idx.indexOf('onVoteTap(e) {')
  const voteBlock = idx.slice(voteStart, idx.indexOf('onGoSubmit() {', voteStart))
  assert.ok(voteBlock.indexOf('投票前请先登录') < 0 && voteBlock.indexOf('auth.requireLogin') < 0, '卡片投票不应再弹登录拦截')
  assert.ok(voteBlock.indexOf('wechat.ensureLogin()') >= 0 && voteBlock.indexOf('confirmVoteAndSend(id)') >= 0, '未登录应先静默换取游客身份再投票')
  const goSubmitStart = idx.indexOf('onGoSubmit() {')
  const goSubmitBlock = idx.slice(goSubmitStart, idx.indexOf('onGoMyVotes() {', goSubmitStart))
  assert.ok(goSubmitBlock.indexOf('requireLogin') < 0, '立即参赛不应再弹登录拦截')
  assert.ok(goSubmitBlock.indexOf('/pkg-feature/pages/photo-contest/submit') >= 0)
  // 作品详情：投票不再拦登录，静默身份后刷新详情再投
  const det = read('pkg-feature/pages/photo-contest/detail.js')
  const detVoteStart = det.indexOf('onVote(e) {')
  const detVoteBlock = det.slice(detVoteStart, det.indexOf('doVote(votes) {', detVoteStart))
  assert.ok(detVoteBlock.indexOf('投票前请先登录') < 0, '详情页投票不应再弹登录拦截')
  assert.ok(detVoteBlock.indexOf('wechat.ensureLogin()') >= 0 && detVoteBlock.indexOf('this.loadDetail()') >= 0, '未登录投票：静默登录后刷新详情再投')
  assert.ok(detVoteBlock.indexOf('confirmVote(votes)') >= 0)
  // 投稿页（参赛）：进入即静默获取身份；保存联系方式 / 领取参赛号 / 提交作品 不再强制登录
  const sub = read('pkg-feature/pages/photo-contest/submit.js')
  assert.ok(sub.indexOf('wechat.ensureLogin()') >= 0, '投稿页需静默获取游客身份')
  ;['保存联系方式前请先登录', '参加活动前请先登录', '提交作品前请先登录'].forEach((s) => {
    assert.ok(sub.indexOf(s) < 0, '参赛链路不应再要求登录：' + s)
  })
  const subOnShow = sub.slice(sub.indexOf('onShow() {'), sub.indexOf('retryEnter() {'))
  assert.ok(subOnShow.indexOf('wechat.ensureLogin()') >= 0 && subOnShow.indexOf('this.loadMy()') >= 0, '投稿页 onShow 静默登录后加载参赛状态')
  const subWxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  assert.ok(subWxml.indexOf('登录后参加摄影大赛') < 0, '投稿页不应再出现登录门槛页')
  assert.ok(subWxml.indexOf('bindtap="retryEnter"') >= 0, '静默身份获取失败时提供重试入口')
  // 首页摄影分类快捷投票同样免登录
  const home = read('pages/index/index.js')
  const homeVoteStart = home.indexOf('onPhotoVoteTap(e) {')
  const homeVoteBlock = home.slice(homeVoteStart, homeVoteStart + 1400)
  assert.ok(homeVoteBlock.indexOf('投票前请先登录') < 0, '首页摄影分类投票不应再弹登录拦截')
  assert.ok(homeVoteBlock.indexOf('wechat.ensureLogin()') >= 0, '首页摄影分类投票应静默换取游客身份')
  // 首页「校园摄影」分类默认按投票数排序（hot = vote_count DESC）
  assert.ok(home.indexOf("api.getContestEntries({ page, pageSize: 10, sort: 'hot' })") >= 0, '首页摄影分类作品列表应默认按投票数排序')
  assert.ok(home.indexOf("api.getContestEntries({ page, pageSize: 10, sort: 'latest' })") < 0, '首页摄影分类不应再默认按最新排序')
})

check('B3. 投稿页「我的作品」卡片：票数左侧显示作品实时排名（仅已通过作品）', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  const ctrl = readServer('controllers/contestController.js')
  const rankIdx = wxml.indexOf('class="ps-entry-rank"')
  const votesIdx = wxml.indexOf('class="ps-entry-votes"')
  assert.ok(rankIdx >= 0, '投稿页我的作品卡片缺排名展示 ps-entry-rank')
  assert.ok(rankIdx < votesIdx, '排名应显示在票数左边')
  assert.ok(wxml.indexOf("wx:if=\"{{item.liveRank > 0}}\">第{{item.liveRank}}名</text>") >= 0, '排名文案：第N名，未发布/下架不显示')
  assert.ok(css.indexOf('.ps-entry-rank {') >= 0, 'submit.wxss 缺 .ps-entry-rank')
  // 服务端：loadMe 给已发布作品写 live_rank，mapMyEntry 出参 liveRank
  assert.ok(ctrl.indexOf('row.live_rank = (Number(rankRows[0] && rankRows[0].ahead) || 0) + 1') >= 0, 'loadMe 需为已发布作品计算实时排名')
  assert.ok(ctrl.indexOf('liveRank: Number(row.live_rank) || 0') >= 0, 'mapMyEntry 需返回 liveRank')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 游客静默登录：新 openid 建基础账号（phone NULL）并签发 token', testGuestLoginCreate)
  await checkAsync('A2. 游客静默登录：已有 openid 复用原账号，不重复建号', testGuestLoginReuse)
  await checkAsync('A3. 游客静默登录：缺少 code 400 且不查库', testGuestLoginValidation)
  await checkAsync('A4. 概览 me.myRank：自己已发布作品实时排名；未发布不查排名', testOverviewMyRank)
  console.log('\nphoto-contest-v4: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
