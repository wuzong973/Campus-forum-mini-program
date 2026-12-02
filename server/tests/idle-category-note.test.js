/**
 * 「校园交易」分类说明与排除规则测试（无需真机/无需数据库）
 *
 * 演进（2026-11-06）：原「二手闲置」分类统一更名「校园交易」，并从首页分类 tab
 * 收拢为独立交易页（pkg-feature/pages/trade），tab 栏加号与全部服务页直达。
 * 提醒文案随之收敛为两处：
 *   1. 发布页「主题分类」弹层 —— 分类宫格下方、确认按钮之前（作者选分类时就能看到）；
 *   2. 校园交易页顶部说明条 —— 解释「为什么最新里没有」（原首页分类说明迁移至此）。
 *
 * 演进（2026-11-08）：发布页分类宫格不再提供「校园交易」（交易发布统一走独立的
 * 发布交易页），原说明条随之移除；分类宫格与首页 tab 新增「吃瓜爆料」独立分类
 * （不再归并到「树洞吐槽」）。
 *
 * 演进（2026-11-10）：「校园交易」内容同步进首页「最新」流，服务端不再排除该分类；
 * 独立交易页与首页「校园交易」分类 tab 保留为分类浏览留存（交易大厅不再作为唯一出口，
 * tab 栏发布面板与服务宫格改为直达「发布交易」表单或首页分类）。
 *
 * 覆盖：
 *   A. 发布页：校园交易说明条已移除、分类宫格在位
 *   B. 首页：旧分类 tab 与说明行已移除（避免指向已收拢的分类）
 *   C. 校园交易页：页面在位，说明条与发布入口齐全
 *   D. 前后端分类常量对齐（吃瓜爆料独立成类；历史「二手闲置」经服务端别名兼容）
 *   E. 服务端行为与文案对齐：「最新」列表包含校园交易（含旧名归一），交易分类页正常出帖
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const MINI_PROGRAM_ROOT = path.join(__dirname, '..', '..')
const NOTE_TEXT = '校园交易帖子不显示在「最新」页面'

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

setTimeout(() => {
  fs.writeSync(2, 'WATCHDOG: tests hung, force-fail\n')
  process.exit(3)
}, 8000)

function read(rel) { return fs.readFileSync(path.join(MINI_PROGRAM_ROOT, rel), 'utf8') }

const publishWxml = read('pkg-post/pages/post-publish/index.wxml')
const indexWxml = read('pages/index/index.wxml')

// ===== A. 发布页 =====
// 演进（2026-11-08）：发布页分类宫格不再提供「校园交易」（交易发布统一走独立页），
// 原分类说明条随之移除。
check(() => {
  assert.ok(publishWxml.indexOf(NOTE_TEXT) === -1, '发布页弹层不应再有校园交易说明条（发布入口已收拢到发布交易页）')
  assert.ok(publishWxml.indexOf('class="category-grid"') > -1, '分类宫格必须在位')
  assert.ok(/吃瓜爆料/.test(read('pkg-post/pages/post-publish/index.js')), '发布页分类应提供「吃瓜爆料」')
}, 'A1. 发布页：说明条已移除，宫格在位并提供吃瓜爆料')

check(() => {
  assert.ok(!/class="category-note"/.test(publishWxml), '发布页不应残留 category-note 节点')
}, 'A2. 发布页：category-note 节点已移除')

// ===== B. 首页：旧分类 tab 与说明行已移除 =====
check(() => {
  const indexJs = read('pages/index/index.js')
  assert.ok(indexWxml.indexOf('category-note') === -1, '首页说明行已随「二手闲置」tab 收拢而移除')
  assert.ok(!/categories:\s*\[[^\]]*'二手闲置'/.test(indexJs), '首页 categories 不应再含「二手闲置」（改为独立交易页）')
}, 'B1. 首页：旧分类 tab 与说明行已移除')

// ===== C. 校园交易页 =====
check(() => {
  const tradeWxml = read('pkg-feature/pages/trade/index.wxml')
  const appJson = JSON.parse(read('app.json'))
  const pkg = appJson.subPackages.find((s) => s.root === 'pkg-feature')
  assert.ok(pkg && pkg.pages.indexOf('pages/trade/index') > -1, '校园交易页必须注册在 pkg-feature 分包')
  assert.ok(tradeWxml.indexOf('同步显示在「最新」') > -1, '交易页顶部说明条应说明「内容已同步进最新流」')
  // 2026-11-06 交易页改为双列瀑布流专用卡片（trade-card），不再复用论坛 post-card
  assert.ok(tradeWxml.indexOf('trade-card') > -1 && tradeWxml.indexOf('post-card') === -1,
    '交易列表用双列 trade-card（对齐运营参考图），不得再挂单列 post-card')
  const tradeJs = read('pkg-feature/pages/trade/index.js')
  assert.ok(/category:\s*CATEGORY/.test(tradeJs) && /'校园交易'/.test(tradeJs), '交易页必须按「校园交易」分类拉取帖子')
}, 'C1. 校园交易页：说明条、trade-card 列表与分类参数在位')

// ===== D. 前后端分类常量对齐 =====
check(() => {
  const publishJs = read('pkg-post/pages/post-publish/index.js')
  assert.ok(publishJs.indexOf("'吃瓜爆料'") > -1, '发布页分类必须提供「吃瓜爆料」')
  assert.ok(publishJs.indexOf("'校园交易'") === -1, '发布页不应再提供「校园交易」分类（交易发布走独立页）')
  assert.ok(publishJs.indexOf("'二手闲置'") === -1, '发布页不得残留旧名「二手闲置」')
  const indexJs = read('pages/index/index.js')
  assert.ok(indexJs.indexOf("'吃瓜爆料'") > -1, '首页 tab 应提供「吃瓜爆料」')
  const apiJs = read('utils/api.js')
  assert.ok(/"二手闲置":\s*"校园交易"/.test(apiJs), '前端分类映射必须把历史「二手闲置」归一到「校园交易」')
  // 「吃瓜爆料」是独立分类：前后端都不得再把它归并到「树洞吐槽」
  assert.ok(!/"吃瓜爆料":\s*"树洞吐槽"/.test(apiJs), '前端映射不得再把「吃瓜爆料」归并到「树洞吐槽」')
  const ctrl = read('server/controllers/postController.js')
  assert.ok(!/'吃瓜爆料':\s*'树洞吐槽'/.test(ctrl), '服务端映射不得再把「吃瓜爆料」归并到「树洞吐槽」')
}, 'D1. 分类常量对齐：吃瓜爆料独立成类，交易发布走独立页')

// ===== E. 服务端行为与文案对齐 =====
check(() => {
  const ctrl = read('server/controllers/postController.js')
  // 2026-11-10：交易内容同步进「最新」，服务端不得再排除校园交易
  assert.ok(
    !/LATEST_EXCLUDED/.test(ctrl) && !/p\.category NOT IN/.test(ctrl),
    '「最新」流不得再排除任何分类（校园交易内容已同步进最新）'
  )
  assert.ok(/'二手闲置':\s*'校园交易'/.test(ctrl), '服务端分类映射必须把历史「二手闲置」归一到「校园交易」')
  assert.ok(
    /categoryFilter/.test(ctrl) && /p\.category IN \(/.test(ctrl),
    '指定分类查询必须走 IN，保证校园交易分类页能正常出帖'
  )
  // 历史数据迁移必须与常量同批（只改常量不迁数据 = 老帖凭空消失）
  const migrations = read('server/utils/migrations.js')
  assert.ok(/UPDATE forum_post SET category = '校园交易' WHERE category = '二手闲置'/.test(migrations),
    '迁移必须把历史「二手闲置」帖子改名为「校园交易」')
}, 'E. 服务端行为对齐：「最新」包含校园交易（含旧名归一），交易分类页正常出帖且迁移在位')

console.log(testCount + ' tests passed.')
process.exit(0)
