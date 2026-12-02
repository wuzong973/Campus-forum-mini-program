/**
 * 校园交易「标记已售出」回归（无需真机/无需数据库）
 *
 * 需求（2026-11-10，用户图一/图二）：校园交易帖的帖主可以在三个点菜单把帖子
 * 标记为「已售出」，展示层盖绿色「已售出」印章（圆形 + 斜删线，详情页/交易卡/帖子卡）；
 * 再次操作可取消标记。
 *
 * 覆盖：
 *   A. 数据库：forum_post.trade_sold 列（迁移 + init.sql）
 *   B. 服务端：POST /post/:id/trade-sold 路由 + 控制器（仅帖主/内容管理员、仅交易分类、可切换）
 *   C. 数据透传：mapPost / 前端 mapPost / api.markPostSold
 *   D. 展示：详情页印章 + 三个点菜单项；trade-card 印章 + 菜单项；post-card 印章
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MINI_ROOT = path.join(ROOT, '..')
let testCount = 0
function check(fn, message) {
  try { fn(); testCount++; console.log('PASS:', message) }
  catch (err) { console.error('FAILED:', message || err.message); throw err }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readMini = (rel) => fs.readFileSync(path.join(MINI_ROOT, rel), 'utf8')

// ===== A. 数据库 =====
check(() => {
  const migrations = read('utils/migrations.js')
  assert.ok(/ensureColumn\('forum_post', 'trade_sold'/.test(migrations), '迁移必须建 forum_post.trade_sold')
  assert.ok(/`trade_sold` tinyint\(1\) NOT NULL DEFAULT 0/.test(read('sql/init.sql')), 'init.sql 建 trade_sold')
}, 'A. forum_post.trade_sold：迁移与 init.sql 在位')

// ===== B. 服务端 =====
check(() => {
  const routes = read('routes/postRoutes.js')
  assert.ok(/router\.post\('\/:id\/trade-sold', auth, postController\.markTradeSold\)/.test(routes), '注册 trade-sold 路由（auth 守卫）')
  const ctrl = read('controllers/postController.js')
  assert.ok(/exports\.markTradeSold/.test(ctrl), '控制器提供 markTradeSold')
  assert.ok(/只有帖主可以标记已售出/.test(ctrl), '仅帖主可标记（管理员豁免）')
  assert.ok(/只有校园交易帖子可以标记已售出/.test(ctrl), '仅校园交易分类可标记')
  assert.ok(/UPDATE forum_post SET trade_sold = \? WHERE id = \?/.test(ctrl), '落库切换 trade_sold')
}, 'B. 服务端：路由与控制器（帖主/分类门禁 + 可切换）')

// ===== C. 数据透传 =====
check(() => {
  const ctrl = read('controllers/postController.js')
  assert.ok(/tradeSold: !!r\.trade_sold/.test(ctrl), '服务端 mapPost 透传 tradeSold')
  const api = readMini('utils/api.js')
  assert.ok(/tradeSold: !!r\.tradeSold/.test(api), '前端 mapPost 透传 tradeSold')
  assert.ok(/function markPostSold\(postId, sold\)/.test(api) && /\/trade-sold/.test(api), 'api.markPostSold 包装接口')
  assert.ok(/\n  markPostSold,/.test(api), 'markPostSold 必须导出')
}, 'C. 透传：mapPost 两端 + api 包装')

// ===== D. 展示 =====
check(() => {
  // 详情页：印章 + 菜单
  const detailWxml = readMini('pkg-post/pages/post-detail/index.wxml')
  assert.ok(/trade-sold-mark[\s\S]*?trade-sold-stamp/.test(detailWxml), '详情页绿色印章 + 斜删线')
  assert.ok(/wx:if="\{\{post\.tradeSold\}\}"/.test(detailWxml), '印章按 tradeSold 显隐')
  const detailWxss = readMini('pkg-post/pages/post-detail/index.wxss')
  assert.ok(/\.trade-sold-stamp/.test(detailWxss) && /\.trade-sold-line/.test(detailWxss), '详情页印章样式（圆章 + 删线）')
  const detailJs = readMini('pkg-post/pages/post-detail/index.js')
  assert.ok(/标记已售出/.test(detailJs) && /取消已售出/.test(detailJs), '详情页三个点菜单提供标记/取消')
  assert.ok(/markTradeSold\(sold\)/.test(detailJs) && /api\.markPostSold/.test(detailJs), '详情页调用标记接口')
  // trade-card：印章 + 菜单
  const cardWxml = readMini('components/trade-card/trade-card.wxml')
  assert.ok(/tc-sold-stamp/.test(cardWxml), '交易卡封面盖已售出印章')
  const cardWxss = readMini('components/trade-card/trade-card.wxss')
  assert.ok(/\.tc-sold-stamp/.test(cardWxss), '交易卡印章样式')
  const cardJs = readMini('components/trade-card/trade-card.js')
  assert.ok(/标记已售出/.test(cardJs) && /toggleSold/.test(cardJs) && /api\.markPostSold/.test(cardJs), '交易卡菜单提供标记/取消')
  // post-card：最新流里的交易帖同样盖章
  const feedWxml = readMini('components/post-card/post-card.wxml')
  assert.ok(/post-sold-stamp/.test(feedWxml), '帖子卡片盖已售出印章')
  const feedWxss = readMini('components/post-card/post-card.wxss')
  assert.ok(/\.post-sold-stamp/.test(feedWxss), '帖子卡片印章样式')
  // 配色：统一绿色系（与「已售出」语义一致，不得沿用灰色删除章）
  assert.ok(/13, 148, 94/.test(readMini('components/post-card/post-card.wxss')), '卡片印章用绿色系')
}, 'D. 展示：详情/交易卡/帖子卡印章与菜单在位')

// ===== E. 详情页印章不得遮挡可点元素（2026-11-11 录屏发现的 bug）=====
check(() => {
  const wxss = readMini('pkg-post/pages/post-detail/index.wxss')
  const num = (re) => {
    const m = re.exec(wxss)
    return m ? Number(m[1]) : NaN
  }
  const markTop = num(/\.trade-sold-mark \{[^}]*?top:\s*(-?\d+)rpx/)
  const stampTop = num(/\.trade-sold-stamp \{[^}]*?top:\s*(-?\d+)rpx/)
  const stampRight = num(/\.trade-sold-stamp \{[^}]*?right:\s*(-?\d+)rpx/)
  // 头部高度 = 头像 60rpx；印章顶边必须落在头部下方，否则会盖住右上角「…」菜单
  assert.ok(markTop + stampTop >= 96, `印章顶边(${markTop + stampTop}rpx)必须在头部(96rpx)之下，不得压住「…」菜单`)
  // 操作栏右侧图标距右边缘约 70rpx；印章再靠右就会盖住点赞/评论图标
  assert.ok(stampRight >= 80, `印章右边距(${stampRight}rpx)需 ≥80rpx，避免盖住操作栏右侧图标`)
  // 兜底：头部/操作栏/联系区层级高于印章（即使内容很短、几何上撞上，也不会被遮住/点不到）
  assert.ok(/\.post-header, \.post-actions, \.contact-info \{[^}]*?position:\s*relative;[^}]*?z-index:\s*3/.test(wxss),
    '头部/操作栏/联系区必须压在印章之上')
  const markZ = num(/\.trade-sold-mark \{[^}]*?z-index:\s*(\d+)/)
  assert.ok(markZ < 3, `印章层级(${markZ})必须低于可点元素(3)`)
  // 印章整体不吃点击，避免透明区域挡住「…」与操作栏
  assert.ok(/\.trade-sold-mark \{[^}]*?pointer-events:\s*none/.test(wxss), '印章必须 pointer-events: none')
}, 'E. 印章让位：不遮挡「…」菜单与操作栏')

console.log(testCount + ' tests passed.')
process.exit(0)
