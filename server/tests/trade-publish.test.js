/**
 * 校园交易独立发布表单回归（无需真机/无需数据库）
 *
 * 需求（2026-11-06）：校园交易入口的「发布交易」改为独立表单，不再复用发布帖子页：
 *   ① 顶部标题 =「发布交易」；② 类型固定「校园交易」不可选；
 *   ③ 字段适配交易场景（出售/求购、价格、图片、联系方式）；
 *   ④ 发布后的卡片/详情展示价格与交易类型。
 *
 * 覆盖：
 *   A. 数据库：forum_post 的 trade_type/price 列（迁移 + init.sql）
 *   B. 服务端：create 校验落库（仅校园交易写交易字段、价格边界、类型白名单）
 *   C. 读路径：mapPost/mapProfilePost 透传交易字段
 *   D. 前端表单：标题、固定分类、无分类选择器、字段齐全
 *   E. 展示：卡片/详情交易信息行（类型徽标 + 价格/面议）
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
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }
function readMini(rel) { return fs.readFileSync(path.join(MINI_ROOT, rel), 'utf8') }

// ===== A. 数据库 =====
check(() => {
  const migrations = read('utils/migrations.js')
  assert.ok(/ensureColumn\('forum_post', 'trade_type'/.test(migrations), '迁移必须建 trade_type 列')
  assert.ok(/ensureColumn\('forum_post', 'price', 'DECIMAL\(10,2\)/.test(migrations), '迁移必须建 price 列')
  const sql = read('sql/init.sql')
  assert.ok(/`trade_type` varchar\(8\) DEFAULT NULL/.test(sql), 'init.sql 建 trade_type')
  assert.ok(/`price` decimal\(10,2\) DEFAULT NULL/.test(sql), 'init.sql 建 price')
}, 'A. forum_post 交易列：迁移与 init.sql 在位')

// ===== B. 服务端 create =====
check(() => {
  const ctrl = read('controllers/postController.js')
  assert.ok(/normalizedTradeCategory === '校园交易'/.test(ctrl), '仅校园交易分类写交易字段')
  assert.ok(/\['出售', '求购'\]\.includes/.test(ctrl), '交易类型白名单：出售/求购')
  assert.ok(/n <= 0 \|\| n > 99999/.test(ctrl), '价格边界 0.01-99999')
  assert.ok(/INSERT INTO forum_post \(user_id, title, category, trade_type, price, content, images, contact, anonymous_identity, components\)/.test(ctrl),
    'INSERT 列含 trade_type/price')
  // 占位符与参数个数必须配平：SQL 字面量 10 个 ?；参数清单含 tradeType/price 且 10 项
  // （整体配平由 sql-placeholder-param-count 全仓扫描兜底，这里锁「列清单 + 字面量占位符数」）
  const insert = ctrl.match(/INSERT INTO forum_post \(user_id, title, category, trade_type[\s\S]*?"\s*,\s*\[/)
  assert.ok(insert, '找不到完整 INSERT 语句')
  const marks = (insert[0].match(/\?/g) || []).length
  assert.strictEqual(marks, 10, 'INSERT 占位符应为 10 个，实际 ' + marks)
  assert.ok(/tradeType,\n\s*price,/.test(ctrl), '参数清单必须包含 tradeType 与 price')
}, 'B. create：交易字段校验与落库，占位符配平')

// ===== C. 读路径 =====
check(() => {
  const post = read('controllers/postController.js')
  assert.ok(/tradeType: r\.trade_type \|\| null/.test(post), 'mapPost 透传 tradeType')
  assert.ok(/price: r\.price === undefined \? undefined/.test(post), 'mapPost 透传 price（NULL→null 面议）')
  const user = read('controllers/userController.js')
  assert.ok(/tradeType: item\.trade_type \|\| null/.test(user), 'mapProfilePost 透传 tradeType')
}, 'C. 读路径：交易字段透传（列表/主页）')

// ===== D. 前端表单 =====
check(() => {
  const appJson = JSON.parse(readMini('app.json'))
  const pkg = appJson.subPackages.find((s) => s.root === 'pkg-feature')
  assert.ok(pkg && pkg.pages.indexOf('pages/trade/publish/index') > -1, '发布交易页必须注册在 pkg-feature')
  const js = readMini('pkg-feature/pages/trade/publish/index.js')
  const wxml = readMini('pkg-feature/pages/trade/publish/index.wxml')
  // ① 类型固定：payload 硬编码校园交易，页面里不得出现分类选择器
  assert.ok(/category: TRADE_CATEGORY/.test(js) && /TRADE_CATEGORY = '校园交易'/.test(js), '类型固定为校园交易')
  assert.ok(!/showTagPicker|categoryIndex|请选择主题分类/.test(wxml + js), '独立表单不得再有分类选择逻辑')
  // ② 表单字段齐全
  assert.ok(/tradeTypes: \['出售', '求购'\]/.test(js), '交易类型二选一')
  assert.ok(/price/.test(js) && /价格需为 0\.01 - 99999/.test(js), '价格字段与边界校验')
  // 2026-11-10：联系方式改为微信 + 手机号两个输入框直接平铺 + 「使用上次」开关（不再用类型选择器）
  assert.ok(/contactWechat/.test(js) && /contactPhone/.test(js), '联系方式微信/手机号双字段')
  assert.ok(!/contactTypes\s*:/.test(js) && !/onContactTypeChange/.test(js), '不再保留联系方式类型选择器')
  assert.ok(/onUseLastSwitchChange/.test(js) && /last_publish_contact/.test(js), '「使用上次」开关复用同一联系方式存储')
  // 2026-11-11：联系方式微信 / 手机号「任填一项」即可，不得退化成两个都必填
  assert.ok(/任填一项|任选一项/.test(wxml), '联系方式标题必须注明任填一项')
  // 2026-11-11 晚：用户要求去掉两框之间的「或」分隔线（只留文案说明）
  assert.ok(!/contact-or/.test(wxml) && !/contact-or/.test(readMini('pkg-feature/pages/trade/publish/index.wxss')), '不得再加「或」分隔线')
  assert.ok(/if \(contactWechat\) contacts\.push/.test(js) && /if \(contactPhone\) contacts\.push/.test(js),
    '微信/手机号各自独立入参：只填一个即可提交')
  // 图片张数不限：可多次选择追加，仅单次选择受微信平台上限约束
  assert.ok(!/MAX_IMAGES = 3/.test(js), '图片不得写死 3 张上限')
  assert.ok(/const CHOOSE_COUNT = 9/.test(js), '单次选择上限 9 张（微信 chooseMedia 限制）')
  assert.ok(!/images\.length < 3/.test(wxml), '上传按钮不得按 3 张隐藏')
  assert.ok(!/最多\s*\{\{3\}\}\s*张|最多\s*3\s*张/.test(wxml), '图片提示文案不得写死 3 张')
  // ③ 与发帖页解耦：不再跳 post-publish
  assert.ok(!/post-publish/.test(js), '发布交易不得再复用发布帖子页')
  const trade = readMini('pkg-feature/pages/trade/index.js')
  assert.ok(/trade\/publish\/index/.test(trade), '交易页「发布交易」按钮必须跳独立表单')
  assert.ok(/trade_need_refresh/.test(trade) && /trade_need_refresh/.test(js), '发布成功后交易列表要刷新（storage 标记）')
  assert.ok(/requirePublishReady/.test(js), '发布门槛与发帖一致（资料完善）')
}, 'D. 独立发布表单：标题/固定分类/字段/入口/刷新')

check(() => {
  const json = JSON.parse(readMini('pkg-feature/pages/trade/publish/index.json'))
  assert.strictEqual(json.navigationBarTitleText, '发布交易', '表单标题必须为「发布交易」')
}, 'D2. 表单标题 =「发布交易」')

// ===== E. 展示 =====
check(() => {
  const card = readMini('components/post-card/post-card.wxml')
  const cardWxss = readMini('components/post-card/post-card.wxss')
  assert.ok(/post-trade-row/.test(card), '卡片交易信息行')
  assert.ok(/trade-type--\{\{post\.tradeType === '求购' \? 'buy' : 'sell'\}\}/.test(card), '卡片类型徽标按 tradeType 渲染（修饰符用 ASCII，中文类名会被 WXSS 编译拒绝）')
  assert.ok(/\.trade-type--sell \{ background: #2e9e5b/.test(cardWxss) && /\.trade-type--buy \{ background: #e8830c/.test(cardWxss), '类型徽标配色：出售绿/求购橙')
  assert.ok(!/^\s*\.[\w-]*[\u4e00-\u9fff]/m.test(cardWxss.replace(/\/\*[\s\S]*?\*\//g, '')), 'post-card.wxss 类选择器不能含中文（WXSS 编译报 unexpected token）')
  const detailWxss = readMini('pkg-post/pages/post-detail/index.wxss')
  assert.ok(/\.trade-type--sell/.test(detailWxss) && /\.trade-type--buy/.test(detailWxss), '详情页交易徽标配色同步用 ASCII 修饰符')
  assert.ok(!/^\s*\.[\w-]*[\u4e00-\u9fff]/m.test(detailWxss.replace(/\/\*[\s\S]*?\*\//g, '')), 'post-detail/index.wxss 类选择器不能含中文')
  assert.ok(/价格面议/.test(card), '价格为空显示「价格面议」')
  const detail = readMini('pkg-post/pages/post-detail/index.wxml')
  // 2026-11-08：详情页顶部交易行移入操作栏中位（徽标 + 价格随操作栏常驻）
  assert.ok(/trade-action-trade/.test(detail) && !/detail-trade-row/.test(detail), '详情页交易信息在操作栏中位（顶部行已移除）')
  assert.ok(/trade-action-badge trade-type--\{\{post\.tradeType === '求购' \? 'buy' : 'sell'\}\}/.test(detail), '操作栏徽标按 tradeType 渲染')
  // 位置：交易信息在右侧组内、紧靠分享按钮左边（不在正中间）
  assert.ok(detail.indexOf('trade-action-trade') > -1 && detail.indexOf('trade-action-trade') < detail.indexOf('onSharePost'), '交易信息位于分享按钮左侧')
  const api = readMini('utils/api.js')
  assert.ok(/tradeType: r\.tradeType \|\| null/.test(api), '前端 mapPost 透传 tradeType/price')
  assert.ok(/price: r\.price === undefined/.test(api), '前端 mapPost 透传 price')
}, 'E. 卡片/详情：价格与类型徽标展示')

console.log(testCount + ' tests passed.')
process.exit(0)
