/**
 * 论坛主题分类统一收敛（2026-12-17）护栏
 *
 * 需求：
 *   1. 首页主题分类仅保留「树洞消息」「校园摄影」「校园交易」三项，按此顺序从左到右排列；
 *   2. 发布页去掉主题分类选择功能，统一固定为「树洞消息」；
 *   3. 已发布但选择了其他主题的帖子全部改为「树洞消息」（校园交易除外）。
 *
 * 覆盖：
 *   A. 行为（桩连接池走真实 postController）：
 *      - create：不传分类 / 传旧主题 → 落库「树洞消息」；传「校园交易」保持
 *      - list / mapPost：旧分类帖子出参归一为「树洞消息」；校园交易保持
 *      - list 筛选：树洞消息 IN 列表含全部旧主题 + 全部交易分类（含旧交易名）；校园交易 IN 列表含旧交易名
 *   B. 静态：首页分类三项与顺序、发布页去掉主题选择并固定树洞消息、迁移与默认值、
 *      前端映射 / 兜底文案 / 失物招领入口
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
    console.log('PASS:', message)
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}
async function checkAsync(fn, message) {
  try {
    await fn()
    testCount++
    console.log('PASS:', message)
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

// ===== 桩连接池 =====
let calls = []
let handler = () => [[], []]
const fakePool = {
  async query(sql, params) {
    calls.push({ sql: String(sql), params: params === undefined ? [] : params })
    return handler(String(sql), params)
  }
}
const stub = (rel, exports) => {
  const p = require.resolve(rel)
  require.cache[p] = { id: p, filename: p, loaded: true, exports }
}
stub('../config/pool', fakePool)
stub('../services/notificationService', { createNotification: () => Promise.resolve({}), withMediaPlaceholder: (c) => c })
stub('../services/expService', { awardExp: () => Promise.resolve(null), isSelfAction: () => false })
stub('../services/mediaCheckService', { filterStoredImages: (x) => (Array.isArray(x) ? x : []) })
stub('../utils/textSecurity', { checkText: () => Promise.resolve(), composeText: () => '', SCENE: { FORUM: 1 } })
stub('../utils/adminAudit', { writeAdminAudit: () => Promise.resolve() })

const postController = require('../controllers/postController')

function makeRes() {
  return {
    locals: {}, statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}

function rowOf(category) {
  return {
    id: 1, user_id: 9, title: '标题', content: '内容', category,
    status: 1, created_at: '2026-12-17 10:00:00', images: null, anonymous_identity: null,
    components: null, contact: null, like_count: 0, comment_count: 0, favorite_count: 0,
    follow_count: 0, share_count: 0, view_count: 0, nick_name: '昵称', avatar_url: '',
    campus: '', is_verified: 0, cert_label: '', allow_anonymous_pm: 1, post_count: 1,
    pinned: 0, review_note: '', trade_type: null, trade_sold: 0, price: null
  }
}

// ======================= A. 行为 =======================

async function testCreateCategory() {
  const cases = [
    [{ content: '普通帖子' }, '树洞消息'],
    [{ content: '旧主题', category: '吃瓜爆料' }, '树洞消息'],
    [{ content: '旧主题', category: '表白交友' }, '树洞消息'],
    [{ content: '旧主题', category: '失物寻物' }, '树洞消息'],
    [{ content: '交易帖', category: '校园交易' }, '校园交易']
  ]
  for (const [body, expected] of cases) {
    calls = []
    handler = (sql) => {
      if (sql.indexOf('INSERT INTO forum_post') >= 0) return [{ insertId: 1 }, []]
      return [[], []]
    }
    const res = makeRes()
    await postController.create({ userId: 9, user: { openid: 'o1' }, body }, res)
    const ins = calls.find((c) => c.sql.indexOf('INSERT INTO forum_post') >= 0)
    assert.ok(ins, 'create 必须写库')
    assert.strictEqual(ins.params[2], expected, 'category 落库应为 ' + expected + '，实际 ' + ins.params[2])
  }
}

async function testListNormalizeAndFilter() {
  // 旧库值出参归一：日常话题 / 吃瓜爆料 → 树洞消息；校园交易保持
  calls = []
  handler = () => [[rowOf('日常话题'), rowOf('吃瓜爆料'), rowOf('校园交易')], []]
  let res = makeRes()
  await postController.list({ query: { page: '1', pageSize: '10' }, userId: 0 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const cats = res.body.data.list.map((p) => p.category)
  assert.deepStrictEqual(cats, ['树洞消息', '树洞消息', '校园交易'], '旧主题出参必须归一为树洞消息，校园交易保持')

  // 树洞消息筛选：IN 列表含旧主题名，并同时包含校园交易（含旧交易名）——交易帖子也显示在树洞消息下
  calls = []
  handler = () => [[rowOf('树洞消息')], []]
  res = makeRes()
  await postController.list({ query: { page: '1', pageSize: '10', category: '树洞消息' }, userId: 0 }, res)
  const q = calls.find((c) => c.sql.indexOf('FROM forum_post p') >= 0 && c.sql.indexOf('p.category IN') >= 0)
  assert.ok(q, '树洞消息筛选必须走 p.category IN')
  ;['树洞消息', '日常话题', '吃瓜爆料', '表白交友', '失物寻物', '树洞吐槽', '组队拼车'].forEach((name) => {
    assert.ok(q.params.indexOf(name) >= 0, '树洞消息筛选 IN 列表缺旧主题 ' + name)
  })
  ;['校园交易', '二手', '旧书交易', '二手闲置'].forEach((name) => {
    assert.ok(q.params.indexOf(name) >= 0, '树洞消息筛选应同时包含交易分类 ' + name)
  })

  // 校园交易筛选：IN 列表含旧交易名，不含树洞消息
  calls = []
  handler = () => [[rowOf('校园交易')], []]
  res = makeRes()
  await postController.list({ query: { page: '1', pageSize: '10', category: '校园交易' }, userId: 0 }, res)
  const q2 = calls.find((c) => c.sql.indexOf('FROM forum_post p') >= 0 && c.sql.indexOf('p.category IN') >= 0)
  assert.ok(q2, '校园交易筛选必须走 p.category IN')
  ;['校园交易', '二手', '旧书交易', '二手闲置'].forEach((name) => {
    assert.ok(q2.params.indexOf(name) >= 0, '校园交易筛选 IN 列表缺 ' + name)
  })
  assert.ok(q2.params.indexOf('树洞消息') < 0, '校园交易筛选不应包含树洞消息')
}

// ======================= B. 静态护栏 =======================

check(() => {
  const js = read('pages', 'index', 'index.js')
  assert.ok(js.indexOf("categories: ['树洞消息', '校园摄影', '校园交易']") >= 0,
    '首页主题分类必须仅保留「树洞消息」「校园摄影」「校园交易」三项且按此顺序')
  assert.ok(js.indexOf("const activeName = this.data.categories[this.data.activeCategory] || ''") >= 0,
    'fetchPosts 需按当前分类名拉取（不再有「最新」空分类特判）')
  assert.ok(js.indexOf("applyCategoryByName('树洞消息')") >= 0, '失物招领入口应切到「树洞消息」')
  assert.ok(js.indexOf("const normalized = (name === '校园摄影' || name === '校园交易') ? name : '树洞消息'") >= 0,
    'applyCategoryByName 需把旧分类名统一归到「树洞消息」')
  const serviceAll = read('pkg-feature', 'pages', 'service-all', 'index.js')
  assert.ok(serviceAll.indexOf("'失物招领': '树洞消息'") >= 0, '全部服务页失物招领入口应映射到「树洞消息」')
  const wxml = read('pages', 'index', 'index.wxml')
  assert.ok(wxml.indexOf("{{item.category || '树洞消息'}}") >= 0, '热榜分类兜底文案应为树洞消息')
}, 'B1. 首页分类三项与顺序、旧分类入口归一')

check(() => {
  const wxml = read('pkg-post', 'pages', 'post-publish', 'index.wxml')
  const js = read('pkg-post', 'pages', 'post-publish', 'index.js')
  assert.ok(wxml.indexOf('主题分类') < 0, '发布页不应再有主题分类设置行')
  assert.ok(wxml.indexOf('openTagPicker') < 0 && wxml.indexOf('showTagPicker') < 0, '发布页不应再有主题分类选择弹层')
  assert.ok(wxml.indexOf('category-grid') < 0, '发布页不应再有分类宫格')
  assert.ok(js.indexOf("const FIXED_CATEGORY = '树洞消息'") >= 0, '发布页主题固定为「树洞消息」')
  assert.ok(js.indexOf('openTagPicker') < 0 && js.indexOf('confirmTag') < 0, '发布页不应再有分类选择逻辑')
  assert.ok(js.indexOf("title: '请选择分类'") < 0, '发布页不应再校验已选分类')
  assert.ok(js.indexOf('category: FIXED_CATEGORY') >= 0, '提交 payload 的 category 必须固定为「树洞消息」')
  ;['日常话题', '吃瓜爆料', '表白交友', '失物寻物', '树洞吐槽', '组队拼车'].forEach((name) => {
    assert.ok(js.indexOf(name) < 0, '发布页不应残留旧主题分类 ' + name)
  })
}, 'B2. 发布页去掉主题分类选择，统一固定「树洞消息」')

check(() => {
  const migrations = read('server', 'utils', 'migrations.js')
  assert.ok(migrations.indexOf("UPDATE forum_post SET category = '树洞消息' WHERE category IS NULL OR (category <> '校园交易' AND category <> '树洞消息')") >= 0,
    '迁移需把除校园交易外的历史帖子分类全部改为「树洞消息」')
  assert.ok(migrations.indexOf("UPDATE post_hidden_preference SET category = '树洞消息'") >= 0,
    '屏蔽整个分类的旧偏好需同步收敛为「树洞消息」')
  const init = read('server', 'sql', 'init.sql')
  assert.ok(init.indexOf("`category` varchar(32) DEFAULT '树洞消息'") >= 0, 'init.sql forum_post.category 默认值应为树洞消息')
  const ctrl = read('server', 'controllers', 'postController.js')
  assert.ok(ctrl.indexOf("const DEFAULT_FORUM_CATEGORY = '树洞消息'") >= 0, '服务端默认分类常量应为树洞消息')
  assert.ok(ctrl.indexOf('normalizeForumCategory(category) || DEFAULT_FORUM_CATEGORY') >= 0, 'create 默认分类应使用 DEFAULT_FORUM_CATEGORY')
  assert.ok(ctrl.indexOf('"日常生活"') < 0, '服务端不应残留旧默认值「日常生活」')
  const api = read('utils', 'api.js')
  assert.ok(api.indexOf('"日常话题": "树洞消息"') >= 0 && api.indexOf('"吃瓜爆料": "树洞消息"') >= 0, '前端映射需把旧主题归一到「树洞消息」')
  assert.ok(api.indexOf('return value === "校园交易" ? "校园交易" : "树洞消息"') >= 0, '前端兜底默认分类应为「树洞消息」')
  const card = read('components', 'post-card', 'post-card.wxml')
  const detail = read('pkg-post', 'pages', 'post-detail', 'index.wxml')
  assert.ok(card.indexOf("{{post.category || '树洞消息'}}") >= 0 && detail.indexOf("{{post.category || '树洞消息'}}") >= 0,
    '帖子卡片/详情默认分类兜底应为「树洞消息」')
}, 'B3. 迁移 / 默认值 / 映射 / 兜底文案全部收敛到树洞消息')

// ======================= 执行 =======================
;(async () => {
  await checkAsync(testCreateCategory, 'A1. 发布：不传分类或传旧主题一律落库「树洞消息」，校园交易保持')
  await checkAsync(testListNormalizeAndFilter, 'A2. 列表：旧分类出参归一「树洞消息」；筛选 IN 列表按新分类口径分组')
  console.log('\nforum-category-consolidation: ' + testCount + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
