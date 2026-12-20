/**
 * 校园摄影大赛：作品广场搜索（序号 / 标题）+ 投票海报显示分享者名称与作品序号（2026-12-16）
 *   A. 服务端 listEntries keyword 搜索：纯数字 / 001 / No.1 / #1 匹配 entry_no，文本匹配标题，空词不过滤
 *   B. 静态：搜索框在排序栏上方、接线与样式；海报顶部「分享者名称 想邀请你投票」+ 图片左上角作品序号角标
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
function contestRow() {
  return {
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 5, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }
}
function entryRow(over) {
  return Object.assign({
    id: 5, user_id: 9, entry_no: 1, title: '你再猜', description: '说明', image_url: 'https://cdn.example.com/a.jpg',
    vote_count: 3, like_count: 1, favorite_count: 2, comment_count: 0, created_at: '2026-12-16 21:52:00',
    display_name: 'A.Twelve', nick_name: '小A', avatar_url: '', award_level: null, rank_no: null
  }, over || {})
}
function setup(rows, total) {
  calls.length = 0
  handler = (sql) => {
    if (sql.indexOf('FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    if (sql.indexOf('SELECT COUNT(*) AS total FROM photo_contest_entry e') === 0) return [[{ total: total === undefined ? rows.length : total }], []]
    if (sql.indexOf('SELECT e.id, e.user_id, e.entry_no') === 0) return [rows, []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 100))
  }
}
async function query(keyword, extra) {
  const res = makeRes()
  const q = Object.assign({ page: '1', pageSize: '10', sort: 'latest' }, extra || {})
  if (keyword !== undefined) q.keyword = keyword
  await controller.listEntries({ userId: 0, query: q }, res)
  return res
}
function sqlOf(fragment) { return calls.find((c) => c.sql.indexOf(fragment) >= 0) }

async function testSeqSearch() {
  for (const kw of ['No.001', '001', '#1', '1']) {
    setup([entryRow()])
    const res = await query(kw)
    assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
    const count = sqlOf('SELECT COUNT(*) AS total')
    const list = sqlOf('SELECT e.id, e.user_id, e.entry_no')
    assert.ok(count.sql.indexOf('AND (e.title LIKE ? OR e.entry_no = ?)') >= 0, kw + ' 应按标题模糊或序号精确过滤')
    assert.deepStrictEqual(count.params, [1, '%' + kw + '%', 1], kw + ' 的 count 参数错误')
    assert.deepStrictEqual(list.params, [1, '%' + kw + '%', 1, 10, 0], kw + ' 的 list 参数错误')
    assert.strictEqual(res.body.data.keyword, kw)
    assert.strictEqual(res.body.data.total, 1)
    assert.strictEqual(res.body.data.list[0].entryNo, 1)
    assert.strictEqual(res.body.data.list[0].title, '你再猜')
  }
}

async function testTitleSearch() {
  setup([entryRow({ id: 8, entry_no: 4, title: '晚霞下的操场' })])
  const res = await query('晚霞')
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const count = sqlOf('SELECT COUNT(*) AS total')
  assert.ok(count.sql.indexOf('e.entry_no = ?') < 0, '非序号关键词只按标题过滤')
  assert.ok(count.sql.indexOf('AND e.title LIKE ?') >= 0)
  assert.deepStrictEqual(count.params, [1, '%晚霞%'])
  const list = sqlOf('SELECT e.id, e.user_id, e.entry_no')
  assert.deepStrictEqual(list.params, [1, '%晚霞%', 10, 0])
  assert.strictEqual(res.body.data.list.length, 1)
  assert.strictEqual(res.body.data.list[0].entryNo, 4)
}

async function testEmptyKeyword() {
  setup([entryRow()], 1)
  const res = await query('   ')
  assert.strictEqual(res.body.code, 200)
  const count = sqlOf('SELECT COUNT(*) AS total')
  assert.ok(count.sql.indexOf('LIKE') < 0 && count.sql.indexOf('entry_no = ?') < 0, '空白关键词不得加过滤条件')
  assert.deepStrictEqual(count.params, [1])
  assert.strictEqual(res.body.data.keyword, '')
}

async function testNoResult() {
  setup([], 0)
  const res = await query('不存在的标题')
  assert.strictEqual(res.body.code, 200)
  assert.strictEqual(res.body.data.total, 0)
  assert.deepStrictEqual(res.body.data.list, [])
  assert.strictEqual(res.body.data.hasMore, false)
}

async function testSearchWithPagingAndSort() {
  setup([entryRow({ id: 6, entry_no: 5 })], 20)
  const res = await query('05', { page: '2', pageSize: '10', sort: 'hot' })
  assert.strictEqual(res.body.code, 200)
  const list = sqlOf('SELECT e.id, e.user_id, e.entry_no')
  assert.ok(list.sql.indexOf('ORDER BY e.vote_count DESC, e.id DESC') >= 0, '搜索时排序仍生效')
  assert.deepStrictEqual(list.params, [1, '%05%', 5, 10, 10])
  assert.strictEqual(res.body.data.hasMore, true, 'offset 10 + 1 条 < total 20 时应还有下一页')
  assert.strictEqual(res.body.data.sort, 'hot')
}

// ======================= B. 静态 =======================
check('B1. 作品广场：搜索框位于「最新/最热」排序栏上方，接线/清空/命中数/空态齐全', () => {
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  const searchIdx = wxml.indexOf('<view class="pc-search">')
  const toolbarIdx = wxml.indexOf('<view class="pc-toolbar">')
  assert.ok(searchIdx >= 0 && toolbarIdx > searchIdx, '搜索框必须在排序栏（图二）上方')
  ;['placeholder="搜索作品序号或标题"', 'bindinput="onSearchInput"', 'bindconfirm="onSearchConfirm"',
    'catchtap="onClearSearch"', 'bindtap="onSearchConfirm"', 'pc-search-icon', '/assets/icons/search.png',
    "searchKeyword ? '找到 ' + searchTotal + ' 件作品'", "searchKeyword ? '没有找到相关作品'"].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, '作品页缺搜索结构 ' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/index.js')
  assert.ok(js.indexOf('keyword: this.data.searchKeyword') >= 0, 'loadEntries 必须带搜索关键词（排序/分页/上拉一致）')
  ;['onSearchInput', 'onSearchConfirm', 'onClearSearch', 'searchTotal'].forEach((m) => {
    assert.ok(js.indexOf(m) >= 0, 'index.js 缺 ' + m)
  })
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  ;['.pc-search {', '.pc-search-box {', '.pc-search-icon {', '.pc-search-input {', '.pc-search-ph {', '.pc-search-clear {', '.pc-search-btn {', '.pc-search-btn--hover {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'index.wxss 缺搜索样式 ' + s))
  const hoverBlock = css.slice(css.indexOf('.pc-search-btn--hover {'))
  assert.ok(/scale\(0\.96\)/.test(hoverBlock.slice(0, 300)), '搜索按钮按压需带 scale(0.96) 反馈')
})

check('B2. 投票海报：顶部显示转发者头像/昵称「某某 想邀请你投票」，中间显示原作者参赛昵称，图片左上角「作品序号 No.001」', () => {
  const js = read('pkg-feature/pages/photo-contest/poster.js')
  ;["shareName + ' 想邀请你投票'", '作品序号 No.', '_shareUser', 'getApp()',
    'String(userInfo.nickName || cached.nickName', 'shareAvatar',
    'const nick = String(author.displayName || author.nickName',
    '_authorAvatarPath', 'authorAvatarImg'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'poster.js 缺转发者/原作者昵称/原作者头像/序号展示 ' + s)
  })
  // 中间副信息行：参赛号 · 原作者小圆头像（紧挨昵称左侧）+ 原作者参赛昵称 · 邀你投票
  const subStart = js.indexOf('// --- 副信息：')
  const subEnd = js.indexOf('// --- 动态信息')
  assert.ok(subStart >= 0 && subEnd > subStart, 'poster.js 缺副信息块（原作者头像 + 昵称）')
  const subBlock = js.slice(subStart, subEnd)
  assert.ok(subBlock.indexOf('assets.authorAvatarImg') >= 0, '副信息行需绘制原作者头像')
  assert.ok(subBlock.indexOf('const nickX = subAvatarX + subAvatar + subGap') >= 0, '头像需位于昵称左侧（昵称 x 由头像 x 推算）')
  assert.ok(subBlock.indexOf("const subSuffix = ' · 邀你投票'") >= 0, '副信息行需显示原作者参赛昵称与「邀你投票」')
  // 顶部转发者头像与文字左移，左边缘对齐作品图片左边缘（cardX）
  assert.ok(js.indexOf('const avatarX = cardX') >= 0, '顶部头像需左移对齐图片左边缘')
  // 顶部文案不再是无主语的「想邀请你投票」
  assert.ok(js.indexOf("c.fillText('想邀请你投票'") < 0, '旧的固定「想邀请你投票」应已替换为带转发者名称的文案')
  assert.ok(js.indexOf('noBadge') >= 0 && js.indexOf("'作品序号 No.' + this.data.noText") >= 0, '封面需绘制作品序号角标')
  // 角标绘制在图片之后、标题之前
  assert.ok(js.indexOf('noBadge') < js.indexOf('// --- 作品标题（粉蓝渐变字）---'), '序号角标应在作品标题之前绘制')
})

;(async () => {
  await checkAsync('A1. 序号搜索：No.001 / 001 / #1 / 1 都命中 entry_no=1 并带标题模糊', testSeqSearch)
  await checkAsync('A2. 标题搜索：非纯数字关键词只按标题 LIKE 过滤', testTitleSearch)
  await checkAsync('A3. 空白关键词：不加任何搜索条件', testEmptyKeyword)
  await checkAsync('A4. 无结果：total=0/list=[]/hasMore=false', testNoResult)
  await checkAsync('A5. 搜索 + 分页 + 最热排序参数正确', testSearchWithPagingAndSort)

  console.log('\nphoto-contest-search: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
