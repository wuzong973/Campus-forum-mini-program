/**
 * 校园摄影大赛 · 第三轮完善护栏（2026-12-17）
 *
 * 对应 5 张截图需求：
 *   图一：联系方式去掉学号，邮箱改为选填（真实姓名 + 微信号或手机号必填）
 *   图二：作品评论区默认按赞数排序 + 点击评论头像可私信（avatar-sheet）
 *   图三：作品广场卡片前三名右上角显著标识（实时排名 1-3）
 *   （多图）每件作品可上传 3-6 张图片（至少 3 张），第一张默认封面，进详情展示其余
 *   图四：投票海报 / 获奖公示海报底部品牌「广轻校园圈」改为「广轻工论坛」
 *   图五：评论区头衔照搬首页帖子规则（等级/自定义头衔 + 官方/作者标签），评论后不再丢失
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
// 评论 WXML 抽到共享模板 templates/comment-shared.wxml 后，读页面 + 模板组合内容断言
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
stub('../config/pool', fakePool)
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
stub('../services/notificationService', {
  createNotification: async () => {},
  withMediaPlaceholder: (content) => content
})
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

const controller = require('../controllers/contestController')
const commentController = require('../controllers/contestCommentController')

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
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 1, settled_at: null
  }, over || {})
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

// A1. 多图投稿：imageUrls（3-6 张）入库 images JSON，第一张作为封面 image_url，出参带 imageUrls
async function testSubmitMultiImages() {
  const urls = ['https://cdn.example.com/1.jpg', '/uploads/2.jpg', 'https://cdn.example.com/3.jpg']
  const replies = routes({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'FOR UPDATE': [[{ id: 3, user_id: 5, entry_no: 1, real_name: '张三', phone: '13800138000', email: '' }], []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?': [[{ total: 0 }], []],
    'INSERT INTO photo_contest_entry': [{ insertId: 77, affectedRows: 1 }, []],
    'SELECT * FROM photo_contest_entry WHERE id = ?': [[{
      id: 77, contest_id: 1, participant_id: 3, user_id: 5, entry_no: 1, title: '多图作品', description: '',
      image_url: urls[0], images: JSON.stringify(urls), status: 1, audit_note: '',
      vote_count: 0, like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-17 10:00:00'
    }], []]
  })
  handler = replies
  calls.length = 0
  const res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '多图作品', description: '', imageUrls: urls } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.entry.imageUrl, urls[0], '第一张默认为封面')
  assert.deepStrictEqual(res.body.data.entry.imageUrls, urls, '出参应带完整图片列表')
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_entry') >= 0)
  assert.ok(ins, '应写入作品')
  assert.ok(ins.sql.indexOf('image_url, images, status') >= 0, 'INSERT 需写入 images 列')
  assert.deepStrictEqual(ins.params, [1, 3, 5, 1, '多图作品', '', urls[0], JSON.stringify(urls), 1])
}

// A2. 多图投稿校验：少于 3 张 / 超过 6 张 / 含非法地址 / 空列表 全部 400 且不查库
async function testSubmitMultiImagesValidation() {
  handler = () => { throw new Error('校验失败不应查询数据库') }
  const cases = [
    [{ title: 'x', imageUrls: Array.from({ length: 7 }, (_, i) => 'https://cdn.example.com/' + i + '.jpg') }, '最多上传6张作品图片'],
    [{ title: 'x', imageUrls: ['https://cdn.example.com/ok.jpg', 'javascript:alert(1)', 'https://cdn.example.com/3.jpg'] }, '图片地址无效'],
    [{ title: 'x', imageUrls: ['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg'] }, '请至少上传3张作品图片'],
    [{ title: 'x', imageUrls: ['https://cdn.example.com/1.jpg'] }, '请至少上传3张作品图片'],
    [{ title: 'x', imageUrls: [] }, '请至少上传3张作品图片'],
    [{ title: 'x', imageUrl: 'https://cdn.example.com/only.jpg' }, '请至少上传3张作品图片']
  ]
  for (const [body, msg] of cases) {
    calls.length = 0
    const res = makeRes()
    await controller.submitEntry({ userId: 5, body }, res)
    assert.strictEqual(res.body.code, 400, JSON.stringify(res.body))
    assert.ok(res.body.message.indexOf(msg) >= 0, msg + ' -> ' + res.body.message)
    assert.strictEqual(calls.length, 0, '非法入参不应查库')
  }
}

// A3. 作品列表：每件返回实时 liveRank（前三名标识）与 imageUrls（旧数据回退封面）
async function testListEntriesRankAndImages() {
  const row1 = {
    id: 11, user_id: 8, entry_no: 1, title: '晨光', description: '',
    image_url: 'https://cdn.example.com/cover1.jpg',
    images: JSON.stringify(['https://cdn.example.com/cover1.jpg', 'https://cdn.example.com/2.jpg']),
    vote_count: 25, like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-17 09:00:00',
    display_name: '小张', nick_name: '', avatar_url: '', award_level: 0, rank_no: 0, ahead_count: 0
  }
  const row2 = {
    id: 12, user_id: 9, entry_no: 2, title: '你好', description: '',
    image_url: 'https://cdn.example.com/cover2.jpg', images: null,
    vote_count: 1, like_count: 0, favorite_count: 0, comment_count: 0, created_at: '2026-12-17 09:05:00',
    display_name: '小李', nick_name: '', avatar_url: '', award_level: 0, rank_no: 0, ahead_count: 1
  }
  const replies = routes({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total': [[{ total: 2 }], []],
    'SELECT e.id, e.user_id, e.entry_no': [[row1, row2], []]
  })
  handler = replies
  calls.length = 0
  const res = makeRes()
  await controller.listEntries({ userId: 0, query: { page: '1', pageSize: '10' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const list = res.body.data.list
  assert.strictEqual(list[0].liveRank, 1)
  assert.deepStrictEqual(list[0].imageUrls, ['https://cdn.example.com/cover1.jpg', 'https://cdn.example.com/2.jpg'])
  assert.strictEqual(list[1].liveRank, 2)
  assert.deepStrictEqual(list[1].imageUrls, ['https://cdn.example.com/cover2.jpg'], '旧数据无 images 列时回退封面')
  const listSql = calls.find((c) => c.sql.indexOf('SELECT e.id, e.user_id, e.entry_no') >= 0)
  assert.ok(listSql.sql.indexOf('AS ahead_count') >= 0, '列表 SQL 需计算领先作品数（liveRank）')
  assert.ok(listSql.sql.indexOf('e.images') >= 0, '列表 SQL 需带 images 列')
  assert.ok(listSql.sql.indexOf('e2.vote_count > e.vote_count') >= 0, '排名口径：票数严格高于本作品数 + 1')
}

// A4. 作品评论列表：默认按赞数排序 + 返回头衔 / 官方认证 / 是否允许分身私信（照搬首页帖子规则）
async function testCommentListDefaultHotAndTitles() {
  const rootRow = {
    id: 2, entry_id: 5, user_id: 3, content: '赞最多的评论', parent_id: 0, like_count: 5,
    created_at: '2026-12-17 09:00:00', nick_name: '小明', avatar_url: '',
    cert_label: '官方', allow_anonymous_pm: 1, author_exp: 100, author_title_visible: 1,
    display_title_level: null, display_title_color: null, extra_title_levels: null,
    display_custom_title_id: null, parent_nick: null
  }
  const build = () => routes({
    'SELECT id, user_id FROM photo_contest_entry WHERE id = ? AND status = 1': [[{ id: 5, user_id: 9 }], []],
    'AND parent_id = 0': [[{ total: 1 }], []],
    'SELECT c.id FROM photo_contest_comment c WHERE c.entry_id = ?': [[{ id: 2 }], []],
    'WHERE c.id IN': [[rootRow], []],
    'AND c.parent_id <> 0 ORDER BY c.id ASC': [[], []],
    'SELECT COUNT(*) AS total FROM photo_contest_comment WHERE entry_id = ? AND status = 1': [[{ total: 1 }], []]
  })

  handler = build()
  calls.length = 0
  let res = makeRes()
  await commentController.listComments({ userId: 0, params: { id: '5' }, query: { page: '1', pageSize: '10' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.sort, 'hot', '未传 sort 时默认 hot（按赞数）')
  const rootSql = calls.find((c) => c.sql.indexOf('SELECT c.id FROM photo_contest_comment c') >= 0)
  assert.ok(rootSql.sql.indexOf('ORDER BY c.like_count DESC, c.id DESC') >= 0, '默认排序 SQL 按赞数降序')
  const comment = data.list[0]
  assert.strictEqual(comment.certLabel, '官方', '官方认证标签需下发')
  assert.ok(comment.authorLevel && comment.authorLevel.title, '评论需下发头衔（authorLevel）')
  assert.strictEqual(comment.allowAnonymousPm, true, '需下发是否允许分身私信')

  // 显式 sort=time 仍按时间（id 倒序）
  handler = build()
  calls.length = 0
  res = makeRes()
  await commentController.listComments({ userId: 0, params: { id: '5' }, query: { page: '1', pageSize: '10', sort: 'time' } }, res)
  assert.strictEqual(res.body.data.sort, 'time')
  const timeSql = calls.find((c) => c.sql.indexOf('SELECT c.id FROM photo_contest_comment c') >= 0)
  assert.ok(timeSql.sql.indexOf('ORDER BY c.id DESC') >= 0, 'sort=time 时按时间倒序')
  // COMMENT_SELECT 需查齐帖子评论同款用户字段
  const ctrl = readServer('controllers/contestCommentController.js')
  ;['u.cert_label', 'u.allow_anonymous_pm', 'author_exp', 'author_title_visible', 'author_display_title_level',
    'author_display_title_color', 'author_extra_title_levels', 'author_custom_title_id', 'authorLevelOfRow(row)',
    "req.query.sort === 'time' ? 'time' : 'hot'"].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, 'contestCommentController 缺 ' + s)
  })
}

// ======================= B. 静态护栏 =======================

check('B1. 评论区：默认按赞数、头像点击私信、头衔/官方/作者标识照搬首页帖子', () => {
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  ;["commentSort: 'hot'", 'authorLevel: c.authorLevel || c.author_level || null',
    "certLabel: (c.isAnonymous || c.is_anonymous) ? '' : (c.certLabel || c.cert_label || '')",
    'allowAnonymousPm:', "this.selectComponent('#avatarSheet')", 'sheet.open({', 'fromPostId: 0',
    'mode: ds.anonymous ? \'anon\' : \'normal\'', 'allowAnonymousPm: ds.allowpm'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'detail.js 缺 ' + s)
  })
  // 头像点击不再只是 toast / 直达主页，而是打开与首页帖子同款 avatar-sheet（含私信）
  const tapStart = js.indexOf('onCommentAvatarTap(e) {')
  const tapBlock = js.slice(tapStart, tapStart + 900)
  assert.ok(tapBlock.indexOf('对方使用分身身份评论') < 0, '头像点击不应再只弹 toast')
  assert.ok(tapBlock.indexOf('avatarSheet') >= 0 && tapBlock.indexOf('sheet.open') >= 0)
  const wxml = composeWxml('pkg-feature/pages/photo-contest/detail.wxml')
  ;['<title-chip extra-class="level-chip" level="{{item.authorLevel}}"',
    '<title-chip extra-class="level-chip" level="{{reply.authorLevel}}"',
    "item.certLabel === '官方' && !item.isAnonymous", "reply.certLabel === '官方' && !reply.isAnonymous",
    'author-comment-label is-official', 'data-cert="{{item.certLabel}}"', 'data-allowpm="{{item.allowAnonymousPm}}"',
    'data-cert="{{reply.certLabel}}"', 'data-allowpm="{{reply.allowAnonymousPm}}"',
    '<avatar-sheet id="avatarSheet" />',
    'class="pd-avatar" src="{{entry.author.avatarUrl}}" mode="aspectFill" catchtap="onAuthorAvatarTap"',
    'class="pd-avatar pd-avatar--fallback" catchtap="onAuthorAvatarTap"',
    'class="pd-author-main" catchtap="onAuthorAvatarTap"'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'detail.wxml + 共享评论模板 缺 ' + s)
  })
  // 作品详情顶部作者头像 / 昵称：点开同一套 avatar-sheet（个人主页 + 私信），不再是死区
  const rawDetailWxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;['catchtap="onAuthorAvatarTap"'].forEach((s) => {
    assert.ok(rawDetailWxml.indexOf(s) >= 0, 'detail.wxml 作者头像缺点击绑定 ' + s)
  })
  assert.ok(rawDetailWxml.indexOf('catchtap="onAuthorAvatarTap"') !== rawDetailWxml.lastIndexOf('catchtap="onAuthorAvatarTap"') ||
    (rawDetailWxml.match(/catchtap="onAuthorAvatarTap"/g) || []).length >= 2, '头像图片与兜底首字都要可点')
  const authorTapStart = js.indexOf('onAuthorAvatarTap() {')
  assert.ok(authorTapStart >= 0, 'detail.js 缺 onAuthorAvatarTap')
  const authorTapBlock = js.slice(authorTapStart, authorTapStart + 700)
  ;["this.selectComponent('#avatarSheet')", 'sheet.open({', 'userId', "mode: 'normal'", 'allowAnonymousPm:', 'fromPostId: 0'].forEach((s) => {
    assert.ok(authorTapBlock.indexOf(s) >= 0, '作者头像点击应打开 avatar-sheet 支持私信，缺 ' + s)
  })
  // 服务端详情接口下发 allow_anonymous_pm，作者对象带 allowAnonymousPm，头像弹层才能正确区分 私信 / 分身私信
  const ctrl = read('server/controllers/contestController.js')
  const detailSql = ctrl.slice(ctrl.indexOf('exports.entryDetail = async'), ctrl.indexOf('exports.vote = async'))
  assert.ok(detailSql.indexOf('u.allow_anonymous_pm') >= 0, 'entryDetail 查询需带 u.allow_anonymous_pm')
  assert.ok(ctrl.indexOf('allowAnonymousPm: row.allow_anonymous_pm === undefined') >= 0, 'mapPublicEntry 作者对象需下发 allowAnonymousPm')
  const json = JSON.parse(read('pkg-feature/pages/photo-contest/detail.json'))
  const uc = json.usingComponents || {}
  assert.strictEqual(uc['title-chip'], '/components/title-chip/index', 'detail.json 需注册 title-chip')
  assert.strictEqual(uc['avatar-sheet'], '/components/avatar-sheet/index', 'detail.json 需注册 avatar-sheet')
  const css = read('pkg-feature/pages/photo-contest/detail.wxss')
  assert.ok(css.indexOf('.author-comment-label.is-official {') >= 0, 'detail.wxss 缺官方标签黑底样式')
  // 首页帖子评论页面本身规则不动（评价/帖子评论仍由业务侧传 sort 控制）
  assert.ok(composeWxml('pkg-post/pages/post-detail/index.wxml').indexOf('title-chip') >= 0, '首页帖子评论区头衔规则作为参照源（与作品详情共用共享模板）')
  // 2026-12-17：作品详情页评论相关 WXML 不再各自复制，统一与首页帖子详情共用 templates/comment-shared.wxml
  const postDetailWxml = read('pkg-post/pages/post-detail/index.wxml')
  const contestDetailWxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;[['帖子详情', postDetailWxml], ['作品详情', contestDetailWxml]].forEach(([name, src]) => {
    assert.ok(src.indexOf('<import src="../../../templates/comment-shared.wxml" />') >= 0, name + '应 import 共享评论模板')
    ;['commentSection', 'commentBarField', 'commentComposer'].forEach((tpl) => {
      assert.ok(src.indexOf('<template is="' + tpl + '"') >= 0, name + '应使用共享模板 ' + tpl)
    })
    // 评论区大段内联标记已移出页面，避免两页各维护一份
    assert.ok(src.indexOf('class="comments-section"') < 0, name + '不应再内联评论区标记（应走共享模板）')
    assert.ok(src.indexOf('class="composer-mask"') < 0, name + '不应再内联评论面板标记（应走共享模板）')
  })
  const sharedTpl = read('templates/comment-shared.wxml')
  ;['<template name="commentSection">', '<template name="commentBarField">', '<template name="commentComposer">',
    'data-urls="{{item.images}}"', 'catchtap="onCommentAvatarTap"', 'catchtap="onCommentMore" data-id="{{item.id}}" data-userid="{{item.userId}}"',
    'wx:if="{{item.userId === currentUserId}}"', 'commentHighlight === \'comment-\' + item.id', 'commentHighlight === \'reply-\' + reply.id'].forEach((s) => {
    assert.ok(sharedTpl.indexOf(s) >= 0, '共享评论模板缺 ' + s)
  })
})

check('B2. 作品广场前三名标识：卡片封面右上角金/银/铜胶囊（实时名次 1-3 且已有票）', () => {
  const js = read('pkg-feature/pages/photo-contest/index.js')
  ;['function rankBadgeOf(item)', 'Number(item.liveRank)', '🥇 第1名', '🥈 第2名', '🥉 第3名',
    "rankBadgeClass: 'pc-rank-badge--' + rank", 'rankBadgeText: badge.rankBadgeText', 'if (item.awardText) return null'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'photo-contest/index.js 缺 ' + s)
  })
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  ;['class="pc-rank-badge {{item.rankBadgeClass}}" wx:if="{{item.rankBadgeText}}"', '{{item.rankBadgeText}}'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'photo-contest/index.wxml 缺 ' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  ;['.pc-rank-badge {', '.pc-rank-badge--1 {', '.pc-rank-badge--2 {', '.pc-rank-badge--3 {', '.pc-rank-badge--other {'].forEach((s) => {
    assert.ok(css.indexOf(s) >= 0, 'photo-contest/index.wxss 缺 ' + s)
  })
  // 第 4 名起也显示「第N名」普通标识（与前三名金银铜样式区分）
  assert.ok(js.indexOf("rankBadgeText: '第' + rank + '名'") >= 0 && js.indexOf("rankBadgeClass: 'pc-rank-badge--other'") >= 0, '第 4 名起应显示普通「第N名」标识')
  // 首页「校园摄影」分类卡片同样显示名次标识（同口径：前三名奖牌 + 第 4 名起普通「第N名」）
  const homeJs = read('pages/index/index.js')
  const homeWxml = read('pages/index/index.wxml')
  const homeCss = read('pages/index/index.wxss')
  ;['function photoRankBadgeOf(item)', "rankBadgeClass: 'photo-rank-badge--' + rank",
    "rankBadgeText: '第' + rank + '名'", "rankBadgeClass: 'photo-rank-badge--other'"].forEach((s) => {
    assert.ok(homeJs.indexOf(s) >= 0, 'pages/index/index.js 缺 ' + s)
  })
  assert.ok(homeWxml.indexOf('class="photo-rank-badge {{item.rankBadgeClass}}" wx:if="{{item.rankBadgeText}}"') >= 0 && homeWxml.indexOf('{{item.rankBadgeText}}') >= 0, '首页摄影卡片缺名次标识')
  ;['.photo-rank-badge {', '.photo-rank-badge--1 {', '.photo-rank-badge--2 {', '.photo-rank-badge--3 {', '.photo-rank-badge--other {'].forEach((s) => {
    assert.ok(homeCss.indexOf(s) >= 0, 'pages/index/index.wxss 缺 ' + s)
  })
  const badgeBlock = css.slice(css.indexOf('.pc-rank-badge {'), css.indexOf('.pc-rank-badge {') + 320)
  assert.ok(/top:\s*14rpx/.test(badgeBlock) && /right:\s*14rpx/.test(badgeBlock), '名次标识应在封面右上角')
  const ctrl = readServer('controllers/contestController.js')
  ;['AS ahead_count', 'liveRank: row.ahead_count', 'liveRank: Number(row.liveRank !== undefined ? row.liveRank : row.live_rank) || 0'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0 || s.indexOf('row.ahead_count') >= 0, 'contestController 缺 ' + s)
  })
  assert.ok(ctrl.indexOf('liveRank: row.ahead_count === undefined || row.ahead_count === null ? 0 : Number(row.ahead_count) + 1') >= 0)
})

check('B3. 多图上传：3-6 张（至少 3 张、最多 6 张）、第一张为封面、详情展示全部图片', () => {
  const ctrl = readServer('controllers/contestController.js')
  ;['const ENTRY_IMAGES_MIN = 3', 'const ENTRY_IMAGES_MAX = 6', 'minEntryImages: ENTRY_IMAGES_MIN', 'maxEntryImages: ENTRY_IMAGES_MAX',
    'function parseEntryImages(rawImages, coverUrl)', 'imageUrls: parseEntryImages(row.images, row.image_url)',
    'Array.isArray(body.imageUrls)', 'const imageUrl = imageUrls[0]', 'JSON.stringify(imageUrls)',
    '请至少上传${ENTRY_IMAGES_MIN}张作品图片', '最多上传${ENTRY_IMAGES_MAX}张作品图片',
    'e.image_url, e.images, e.vote_count'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, 'contestController 缺 ' + s)
  })
  const initSql = readServer('sql/init.sql')
  assert.ok(initSql.indexOf('`images` json DEFAULT NULL COMMENT \'作品图片列表（3-6 张，第一张为封面）\'') >= 0, 'init.sql 缺 photo_contest_entry.images')
  assert.ok(readServer('sql/2026-12-16_photo_contest.sql').indexOf('`images` json DEFAULT NULL') >= 0, '迁移 SQL 缺 images 列')
  assert.ok(readServer('utils/migrations.js').indexOf("ensureColumn('photo_contest_entry', 'images', 'JSON DEFAULT NULL')") >= 0, 'runMigrations 缺 images 补列')

  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  ;['需上传 3-6 张图片（至少 3 张），第一张默认为封面图', '每件需上传 3-6 张图片，第一张为封面', '需选择 3-6 张照片（第一张为封面）',
    'ps-image-grid', 'ps-image-cover-tag', '封面', 'bindtap="onPreviewPickedImage"',
    'catchtap="onRemoveImage"', 'bindtap="onPickImage"', 'imageList.length < 6', '继续添加', '选择照片'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'submit.wxml 缺 ' + s)
  })
  assert.ok(wxml.indexOf('1-6') < 0, 'submit.wxml 不应残留旧文案「1-6」')
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  ;['const ENTRY_IMAGES_MIN = 3', 'const ENTRY_IMAGES_MAX = 6', 'imageList: []', 'count: remain', 'onPreviewPickedImage(e) {', 'onRemoveImage(e) {',
    'wx.previewImage({ current:', 'showmenu: true', 'wechat.uploadImages(needIndexes.map', 'imageUrls: validUrls',
    '最多上传 \' + ENTRY_IMAGES_MAX + \' 张图片', '请至少选择 \' + ENTRY_IMAGES_MIN + \' 张作品图片'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'submit.js 缺 ' + s)
  })
  assert.ok(js.indexOf('请至少选择一张作品图片') < 0, 'submit.js 不应残留旧文案「请至少选择一张作品图片」')
  const css = read('pkg-feature/pages/photo-contest/submit.wxss')
  ;['.ps-upload-tip {', '.ps-image-grid {', '.ps-image-item {', '.ps-image-thumb {', '.ps-image-cover-tag {',
    '.ps-image-remove {', '.ps-image-add {', '.ps-image-add-plus {', '.ps-image-add-text {'].forEach((s) => {
    assert.ok(css.indexOf(s) >= 0, 'submit.wxss 缺 ' + s)
  })

  // 详情页：多图 swiper + 页码指示 + 预览全部
  const dWxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;['entry.imageUrls.length > 1', 'pd-cover-swiper', 'pd-cover-count', '{{coverIndex + 1}}/{{entry.imageUrls.length}}',
    'bindchange="onCoverChange"', 'data-index="{{index}}" bindtap="onPreview"'].forEach((s) => {
    assert.ok(dWxml.indexOf(s) >= 0, 'detail.wxml 缺 ' + s)
  })
  const dJs = read('pkg-feature/pages/photo-contest/detail.js')
  ;['coverIndex: 0', 'onCoverChange(e) {', 'const imageUrls = (Array.isArray(entry.imageUrls) && entry.imageUrls.length',
    'wx.previewImage({ urls, current, showmenu: true })'].forEach((s) => {
    assert.ok(dJs.indexOf(s) >= 0, 'detail.js 缺 ' + s)
  })
  const dCss = read('pkg-feature/pages/photo-contest/detail.wxss')
  ;['.pd-cover-swiper {', '.pd-cover-count {'].forEach((s) => {
    assert.ok(dCss.indexOf(s) >= 0, 'detail.wxss 缺 ' + s)
  })
})

check('B4. 海报品牌文案：「广轻校园圈」改为「广轻工论坛」', () => {
  const poster = read('pkg-feature/pages/photo-contest/poster.js')
  assert.ok(poster.indexOf('广轻工论坛 · 校园摄影大赛') >= 0, '投票海报底部品牌应为广轻工论坛')
  assert.ok(poster.indexOf('广轻校园圈') < 0, '投票海报不应残留广轻校园圈')
  const awardPoster = read('pkg-admin/admin/award-poster/index.js')
  assert.ok(awardPoster.indexOf("'广轻工论坛 · ' + title") >= 0, '获奖公示海报底部品牌应为广轻工论坛')
  assert.ok(awardPoster.indexOf('广轻校园圈') < 0, '获奖公示海报不应残留广轻校园圈')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 多图投稿：imageUrls 入库 images JSON，第一张为封面，出参带 imageUrls', testSubmitMultiImages)
  await checkAsync('A2. 多图投稿校验：超 6 张 / 非法地址 / 空列表 全部 400 且不查库', testSubmitMultiImagesValidation)
  await checkAsync('A3. 作品列表：liveRank 实时名次 + imageUrls（旧数据回退封面）', testListEntriesRankAndImages)
  await checkAsync('A4. 评论列表默认按赞数排序 + 头衔/官方认证/允许分身私信字段', testCommentListDefaultHotAndTitles)
  console.log('\nphoto-contest-v3: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
