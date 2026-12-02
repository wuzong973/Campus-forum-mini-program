/**
 * 页面返回兜底测试（无需真机 / 无需数据库）
 *
 * 背景（2026-11-24 录屏）：从微信群的播报短链（#小程序://帕云校园/xxx）直接冷启动
 * 「订单详情」，点左上角「返回」完全没反应。原因是短链直达的页面栈里只有本页，
 * wx.navigateBack() 直接失败（cannot navigate back at first page），
 * 而页面只写了裸的 wx.navigateBack()，没有任何兜底。
 *
 * 本测试锁四件事：
 *   1) utils/nav.js 的行为：有上一页回退、没有上一页回指定 tab 页、
 *      navigateBack 失败再兜底、非 tab 页降级 reLaunch；
 *   2) 订单详情页真的调用 goBack 时：栈内回上一页，冷启动（栈里只有本页）回接单大厅；
 *   3) 订单详情 / 帖子详情（都是播报短链、订阅消息的落地页）必须走 nav.goBack；
 *   4) 返回按钮的点击事件仍挂在可点的胶囊上。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const NAV_FILE = path.join(ROOT, 'utils', 'nav.js')
const ERRAND_DETAIL_JS = path.join(ROOT, 'pages', 'errand-detail', 'index.js')
const ERRAND_DETAIL_WXML = path.join(ROOT, 'pages', 'errand-detail', 'index.wxml')
const POST_DETAIL_JS = path.join(ROOT, 'pkg-post', 'pages', 'post-detail', 'index.js')

const NAV_SOURCE = fs.readFileSync(NAV_FILE, 'utf8')
const ERRAND_DETAIL_SOURCE = fs.readFileSync(ERRAND_DETAIL_JS, 'utf8')
const POST_DETAIL_SOURCE = fs.readFileSync(POST_DETAIL_JS, 'utf8')
const ERRAND_DETAIL_WXML_SOURCE = fs.readFileSync(ERRAND_DETAIL_WXML, 'utf8')

let passed = 0
function check(fn, message) {
  try {
    fn()
    passed++
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

// ===== 沙箱：utils/nav.js 与页面跑在同一个 vm 上下文里，共享 wx / getCurrentPages =====
// （各自独立上下文会各拿一套桩，页面调 nav 时记录不到调用，测出来是假绿）
function createSandbox({ stack = [], navigateBackFails, switchTabFails, getCurrentPagesThrows }) {
  const calls = { navigateBack: [], switchTab: [], reLaunch: [] }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    getCurrentPages: () => {
      if (getCurrentPagesThrows) throw new Error('no pages')
      return stack.map((route) => ({ route, options: {} }))
    },
    getApp: () => ({ globalData: { statusBarHeight: 20, navBarHeight: 44 } }),
    wx: {
      navigateBack: (options) => {
        calls.navigateBack.push(options || {})
        if (navigateBackFails && options && typeof options.fail === 'function') {
          options.fail({ errMsg: 'navigateBack:fail cannot navigate back at first page' })
        }
      },
      switchTab: (options) => {
        calls.switchTab.push(options.url)
        if (switchTabFails && options && typeof options.fail === 'function') {
          options.fail({ errMsg: 'switchTab:fail not tabBar page' })
        }
      },
      reLaunch: (options) => { calls.reLaunch.push(options.url) },
      showToast: () => {},
      setNavigationBarTitle: () => {}
    }
  }
  vm.createContext(sandbox)
  // 先在同一上下文里把 utils/nav.js 跑起来，页面里的 require 直接用这份实现
  const navModule = { exports: {} }
  sandbox.module = navModule
  sandbox.exports = navModule.exports
  vm.runInContext(NAV_SOURCE, sandbox, { filename: 'utils/nav.js' })
  sandbox.__nav = navModule.exports
  return { sandbox, calls, nav: navModule.exports }
}

// ===== 用例 1~6：utils/nav.js 自身行为 =====

// 有上一页 → 只回退，不切 tab
check(() => {
  const { nav, calls } = createSandbox({ stack: ['pages/index/index', 'pages/errand-detail/index'] })
  nav.goBack('/pages/errand/index')
  assert.strictEqual(calls.navigateBack.length, 1, '有上一页时必须调用 navigateBack')
  assert.strictEqual(calls.switchTab.length, 0, '有上一页时不应切 tab')
}, '有上一页时回退')

// 只有本页（短链冷启动）→ 切到兜底 tab，不再依赖 navigateBack 的失败回调
check(() => {
  const { nav, calls } = createSandbox({ stack: ['pages/errand-detail/index'] })
  nav.goBack('/pages/errand/index')
  assert.strictEqual(calls.navigateBack.length, 0, '页面栈只有本页时不能调用 navigateBack')
  assert.deepStrictEqual(calls.switchTab, ['/pages/errand/index'], '必须兜底切到接单大厅')
}, '冷启动（栈内只有本页）时兜底')

// 拿不到页面栈 → 按无上一页处理
check(() => {
  const { nav, calls } = createSandbox({ stack: [], getCurrentPagesThrows: true })
  nav.goBack('/pages/index/index')
  assert.strictEqual(calls.navigateBack.length, 0, '读不到页面栈时不能调用 navigateBack')
  assert.deepStrictEqual(calls.switchTab, ['/pages/index/index'], '读不到页面栈时走兜底')
}, '读不到页面栈时兜底')

// navigateBack 失败（上一页已被 reLaunch 清掉）→ 仍然落到兜底页
check(() => {
  const { nav, calls } = createSandbox({ stack: ['pages/index/index', 'pages/errand-detail/index'], navigateBackFails: true })
  nav.goBack('/pages/errand/index')
  assert.strictEqual(calls.navigateBack.length, 1, '有上一页时先尝试回退')
  assert.deepStrictEqual(calls.switchTab, ['/pages/errand/index'], '回退失败后必须兜底')
}, 'navigateBack 失败后兜底')

// 兜底页不是 tabBar 页（switchTab 失败）→ 降级 reLaunch，按钮不能白点
check(() => {
  const { nav, calls } = createSandbox({ stack: ['pages/errand-detail/index'], switchTabFails: true })
  nav.goBack('/pages/some-not-tab-page/index')
  assert.deepStrictEqual(calls.switchTab, ['/pages/some-not-tab-page/index'], '先尝试 switchTab')
  assert.deepStrictEqual(calls.reLaunch, ['/pages/some-not-tab-page/index'], 'switchTab 失败后降级 reLaunch')
}, '非 tab 页兜底降级 reLaunch')

// 不传兜底目标时默认回首页
check(() => {
  const { nav, calls } = createSandbox({ stack: ['pages/errand-detail/index'] })
  nav.goBack()
  assert.deepStrictEqual(calls.switchTab, ['/pages/index/index'], '未指定兜底目标时回首页')
}, '默认兜底首页')

// ===== 用例 7~8：真的跑订单详情页的 goBack =====
function loadErrandDetailPage(stack, extra) {
  const env = createSandbox(Object.assign({ stack }, extra))
  let pageDefinition = null
  env.sandbox.Page = (definition) => { pageDefinition = definition }
  env.sandbox.require = (name) => {
    if (/utils\/nav$/.test(name)) return env.sandbox.__nav
    if (/utils\/errand-status$/.test(name)) return { labelOf: () => '' }
    return {}
  }
  vm.runInContext(ERRAND_DETAIL_SOURCE, env.sandbox, { filename: 'pages/errand-detail/index.js' })
  const instance = Object.assign({}, pageDefinition, { data: JSON.parse(JSON.stringify(pageDefinition.data)) })
  return { instance, calls: env.calls }
}

check(() => {
  const { instance, calls } = loadErrandDetailPage(['pages/errand-detail/index'])
  instance.goBack()
  assert.strictEqual(calls.navigateBack.length, 0, '冷启动进入时不能只调 navigateBack（会静默失败）')
  assert.deepStrictEqual(calls.switchTab, ['/pages/errand/index'], '冷启动进入时点返回应到接单大厅')
}, '订单详情冷启动点返回可用')

check(() => {
  const { instance, calls } = loadErrandDetailPage(['pages/errand/index', 'pages/errand-detail/index'])
  instance.goBack()
  assert.strictEqual(calls.navigateBack.length, 1, '正常栈内进入时应回退上一页')
  assert.strictEqual(calls.switchTab.length, 0, '正常栈内进入时不应切 tab')
}, '订单详情栈内返回上一页')

// ===== 用例 9~11：静态接入校验（防止以后改回裸 navigateBack）=====
check(() => {
  assert.ok(/const nav = require\('\.\.\/\.\.\/utils\/nav'\)/.test(ERRAND_DETAIL_SOURCE), '订单详情必须引入 utils/nav')
  assert.ok(/goBack\(\)\s*\{[^}]*nav\.goBack\('\/pages\/errand\/index'\)/.test(ERRAND_DETAIL_SOURCE), '订单详情 goBack 必须走 nav.goBack 并兜底到接单大厅')
  assert.ok(!/wx\.navigateBack\(\)/.test(ERRAND_DETAIL_SOURCE), '订单详情不允许再出现裸 wx.navigateBack()')
}, '订单详情接入返回兜底')

check(() => {
  assert.ok(/bindtap="goBack"/.test(ERRAND_DETAIL_WXML_SOURCE), '订单详情返回按钮必须仍绑定 goBack')
  assert.ok(/class="back-pill[^"]*"[^>]*bindtap="goBack"|bindtap="goBack"[^>]*class="back-pill/.test(ERRAND_DETAIL_WXML_SOURCE), '返回按钮的点击事件必须挂在胶囊本身')
}, '订单详情返回按钮绑定')

check(() => {
  assert.ok(/const nav = require\("\.\.\/\.\.\/\.\.\/utils\/nav"\)/.test(POST_DETAIL_SOURCE), '帖子详情必须引入 utils/nav')
  assert.ok(/onBack\(\)\s*\{[^}]*nav\.goBack\('\/pages\/index\/index'\)/.test(POST_DETAIL_SOURCE), '帖子详情 onBack 必须走 nav.goBack 并兜底到首页')
  assert.ok(!/wx\.navigateBack\(\)/.test(POST_DETAIL_SOURCE), '帖子详情不允许再出现裸 wx.navigateBack()')
}, '帖子详情接入返回兜底')

console.log('page-back-fallback.test.js: ' + passed + ' 项通过')
