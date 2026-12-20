/**
 * 校园摄影大赛 · 作品点赞 / 收藏（2026-12-16，详情页底栏与首页帖子同款「赞 / 收藏 / 评论」三动作）
 *   A. 行为（桩连接池走真实 controller）：点赞切换、收藏切换、作品不存在/已下架 404、计数按明细重算
 *   B. 静态：列/表迁移、路由鉴权、API 封装、详情页底栏三动作与首页同款图标样式、不计入获奖票数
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
stub('../services/contestSettleService', {
  parseQuota: () => ({ mode: 'fixed', first: 1, second: 2, third: 3 }),
  AWARD_TEXT: {},
  resolveAwardTiers: () => [
    { level: 1, name: '第一名', prize: '800元银准创意园消费代金券', maxRank: 1 },
    { level: 2, name: '第二名', prize: '500元银准创意园消费代金券', maxRank: 2 },
    { level: 3, name: '第三名', prize: '300元银准创意园消费代金券', maxRank: 3 },
    { level: 4, name: '第4—50名', prize: '20元银准创意园消费代金券', maxRank: 50 },
    { level: 5, name: '第51—100名', prize: '10元银准创意园消费代金券', maxRank: 100 }
  ]
})
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })

const controller = require('../controllers/contestController')

function makeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function router(routes) {
  return (sql) => {
    for (const key of Object.keys(routes)) {
      if (sql.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + sql.slice(0, 140))
  }
}

async function testLikeOn() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1': [[{ id: 11 }], []],
    'SELECT id FROM photo_contest_entry_like WHERE entry_id = ? AND user_id = ? LIMIT 1': [[], []],
    'INSERT IGNORE INTO photo_contest_entry_like (entry_id, user_id)': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET like_count = (SELECT COUNT(*) FROM photo_contest_entry_like WHERE entry_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT like_count AS total FROM photo_contest_entry WHERE id = ? LIMIT 1': [[{ total: 5 }], []]
  })
  const res = makeRes()
  await controller.likeEntry({ userId: 7, params: { id: '11' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data, { liked: true, likeCount: 5 })
  const ins = calls.find((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_entry_like') >= 0)
  assert.deepStrictEqual(ins.params, [11, 7])
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_entry SET like_count') >= 0)
  assert.deepStrictEqual(upd.params, [11, 11], '按明细表重算：两个占位符都传作品 id')
  // 赞/收藏计数与投票完全独立：不改 vote_count / photo_contest_vote
  assert.ok(!calls.some((c) => /vote_count|photo_contest_vote/.test(c.sql)), '点赞不得触碰投票数据')
}

async function testLikeOff() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1': [[{ id: 11 }], []],
    'SELECT id FROM photo_contest_entry_like WHERE entry_id = ? AND user_id = ? LIMIT 1': [[{ id: 31 }], []],
    'DELETE FROM photo_contest_entry_like WHERE entry_id = ? AND user_id = ?': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET like_count = (SELECT COUNT(*) FROM photo_contest_entry_like WHERE entry_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT like_count AS total FROM photo_contest_entry WHERE id = ? LIMIT 1': [[{ total: 4 }], []]
  })
  const res = makeRes()
  await controller.likeEntry({ userId: 7, params: { id: '11' } }, res)
  assert.deepStrictEqual(res.body.data, { liked: false, likeCount: 4 })
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_entry_like') >= 0))
}

async function testFavoriteOn() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1': [[{ id: 11 }], []],
    'SELECT id FROM photo_contest_entry_favorite WHERE entry_id = ? AND user_id = ? LIMIT 1': [[], []],
    'INSERT IGNORE INTO photo_contest_entry_favorite (entry_id, user_id)': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET favorite_count = (SELECT COUNT(*) FROM photo_contest_entry_favorite WHERE entry_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT favorite_count AS total FROM photo_contest_entry WHERE id = ? LIMIT 1': [[{ total: 3 }], []]
  })
  const res = makeRes()
  await controller.favoriteEntry({ userId: 7, params: { id: '11' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data, { favorited: true, favoriteCount: 3 })
  const ins = calls.find((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_entry_favorite') >= 0)
  assert.deepStrictEqual(ins.params, [11, 7])
}

async function testFavoriteOff() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1': [[{ id: 11 }], []],
    'SELECT id FROM photo_contest_entry_favorite WHERE entry_id = ? AND user_id = ? LIMIT 1': [[{ id: 41 }], []],
    'DELETE FROM photo_contest_entry_favorite WHERE entry_id = ? AND user_id = ?': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET favorite_count = (SELECT COUNT(*) FROM photo_contest_entry_favorite WHERE entry_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT favorite_count AS total FROM photo_contest_entry WHERE id = ? LIMIT 1': [[{ total: 2 }], []]
  })
  const res = makeRes()
  await controller.favoriteEntry({ userId: 7, params: { id: '11' } }, res)
  assert.deepStrictEqual(res.body.data, { favorited: false, favoriteCount: 2 })
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_entry_favorite') >= 0))
}

async function testMissingOrHidden() {
  ;[['likeEntry', 'photo_contest_entry_like'], ['favoriteEntry', 'photo_contest_entry_favorite']].forEach(() => {})
  handler = router({ 'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1': [[], []] })
  let res = makeRes()
  await controller.likeEntry({ userId: 7, params: { id: '99' } }, res)
  assert.strictEqual(res.body.code, 404)
  assert.ok(res.body.message.indexOf('作品不存在或已下架') >= 0)
  res = makeRes()
  await controller.favoriteEntry({ userId: 7, params: { id: '99' } }, res)
  assert.strictEqual(res.body.code, 404)
  res = makeRes()
  await controller.likeEntry({ userId: 7, params: { id: 'abc' } }, res)
  assert.strictEqual(res.body.code, 400)
}

// ======================= 静态 =======================
check('B1. 表结构：entry 增加 like_count / favorite_count；新建 like / favorite 明细表（init + runMigrations）', () => {
  const init = readServer('sql/init.sql')
  const mig = readServer('utils/migrations.js')
  ;['like_count', 'favorite_count'].forEach((col) => {
    assert.ok(init.indexOf('`' + col + '` int(10) unsigned NOT NULL DEFAULT \'0\'') >= 0, 'init.sql 缺列 ' + col)
    assert.ok(mig.indexOf("ensureColumn('photo_contest_entry', '" + col + "'") >= 0, 'runMigrations 缺 ensureColumn ' + col)
  })
  ;['photo_contest_entry_like', 'photo_contest_entry_favorite'].forEach((t) => {
    assert.ok(init.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`') >= 0, 'init.sql 缺表 ' + t)
    const block = init.slice(init.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`'), init.indexOf('ENGINE=InnoDB', init.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`')))
    assert.ok(/UNIQUE KEY `[^`]+` \(`entry_id`,`user_id`\)/.test(block), t + ' 需 (entry_id,user_id) 唯一键')
    assert.ok(mig.indexOf('CREATE TABLE IF NOT EXISTS ' + t + ' (') >= 0, 'runMigrations 缺表 ' + t)
  })
})

check('B2. 路由与 API：like / favorite 需登录且有限流；前端 api 已封装并导出', () => {
  const routes = read('server/routes/contestRoutes.js')
  assert.ok(routes.indexOf("router.post('/entry/:id/like', auth, markLimiter, contestController.likeEntry)") >= 0)
  assert.ok(routes.indexOf("router.post('/entry/:id/favorite', auth, markLimiter, contestController.favoriteEntry)") >= 0)
  assert.ok(routes.indexOf('const markLimiter = rateLimit(') >= 0)
  const ctrl = readServer('controllers/contestController.js')
  assert.ok(ctrl.indexOf('exports.likeEntry = async') >= 0 && ctrl.indexOf('exports.favoriteEntry = async') >= 0)
  const api = read('utils/api.js')
  assert.ok(api.indexOf('function likeContestEntry(id)') >= 0 && api.indexOf('"/contest/entry/" + id + "/like"') >= 0)
  assert.ok(api.indexOf('function favoriteContestEntry(id)') >= 0 && api.indexOf('"/contest/entry/" + id + "/favorite"') >= 0)
  assert.ok(api.indexOf('  likeContestEntry,') >= 0 && api.indexOf('  favoriteContestEntry,') >= 0)
})

check('B3. 公开列表/详情出参带 likeCount / favoriteCount / liked / favorited（按登录用户附加状态）', () => {
  const ctrl = readServer('controllers/contestController.js')
  ;['likeCount: Number(row.like_count) || 0', 'favoriteCount: Number(row.favorite_count) || 0', 'liked: !!row.liked', 'favorited: !!row.favorited']
    .forEach((s) => assert.ok(ctrl.indexOf(s) >= 0, 'mapPublicEntry 缺 ' + s))
  assert.ok(ctrl.indexOf('async function attachViewerFlags(rows, viewerId)') >= 0)
  assert.ok(ctrl.indexOf('photo_contest_entry_like WHERE user_id = ?') >= 0)
  assert.ok(ctrl.indexOf('photo_contest_entry_favorite WHERE user_id = ?') >= 0)
  // 列表与详情都 select 了两列计数，并调用 attachViewerFlags
  const listPart = ctrl.slice(ctrl.indexOf('exports.listEntries = async'), ctrl.indexOf('exports.entryDetail = async'))
  const detailPart = ctrl.slice(ctrl.indexOf('exports.entryDetail = async'), ctrl.indexOf('exports.awards = async'))
  ;[listPart, detailPart].forEach((part) => {
    assert.ok(part.indexOf('e.like_count, e.favorite_count') >= 0, '查询缺点赞/收藏计数列')
    assert.ok(part.indexOf('attachViewerFlags(') >= 0, '缺 attachViewerFlags 附加当前用户状态')
  })
})

check('B4. 详情页底栏：赞 / 收藏 / 评论三动作与首页帖子详情同款（图标/文案/计数/方法齐全）', () => {
  const wxml = read('pkg-feature/pages/photo-contest/detail.wxml')
  ;['catchtap="onLikeEntry"', 'catchtap="onFavoriteEntry"', 'catchtap="openComposer"',
    'pa-icon pa-thumb', 'pa-icon pa-bookmark', 'pa-icon pa-comment',
    'entry.likeCount || 0', 'entry.favoriteCount || 0', 'commentTotal || 0',
    "entry.liked ? 'active-like'", "entry.favorited ? 'active-follow'"].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, '底栏缺 ' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  ;['onLikeEntry', 'onFavoriteEntry', 'likeContestEntry', 'favoriteContestEntry', 'likeCount', 'favoriteCount']
    .forEach((s) => assert.ok(js.indexOf(s) >= 0, 'detail.js 缺 ' + s))
  const css = read('pkg-feature/pages/photo-contest/detail.wxss')
  ;['.pa-bookmark {', '.pa-bookmark.on {', '.active-follow {', '.bar-actions {', '.bar-action {', '.pa-thumb', '.active-like']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0 || read('pkg-feature/styles/forum-ui.wxss').indexOf(s) >= 0, '样式缺 ' + s))
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 点赞（未赞→已赞）：INSERT IGNORE + 按明细重算 like_count，不动投票', testLikeOn)
  await checkAsync('A2. 取消点赞（已赞→未赞）：DELETE + 按明细重算 like_count', testLikeOff)
  await checkAsync('A3. 收藏（未藏→已藏）：INSERT IGNORE + 按明细重算 favorite_count', testFavoriteOn)
  await checkAsync('A4. 取消收藏（已藏→未藏）：DELETE + 按明细重算 favorite_count', testFavoriteOff)
  await checkAsync('A5. 作品不存在/已下架 404；非法 id 400', testMissingOrHidden)

  console.log('\nphoto-contest-marks: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
