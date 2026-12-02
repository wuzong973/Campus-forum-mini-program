/**
 * 旧路径转发壳回归（无需真机）
 *
 * 背景：帖子详情/发帖/热榜在 2026-11 迁进 pkg-post 分包后，历史分享卡片、
 * 已发出的播报短链、订阅消息仍写着主包旧路径。主包保留 3 个同名转发页，
 * 只做一次 redirectTo，避免旧入口点开白屏。
 *
 * 用例：
 *   1) query 正确透传并 encode；
 *   2) 空值参数被丢弃；
 *   3) 无参数时不带 "?"；
 *   4) redirectTo 失败兜底回首页；
 *   5) 三个转发页都已注册，且目标路径正确。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const calls = []

global.wx = {
  redirectTo(opts) {
    calls.push(['redirectTo', opts.url])
    if (opts.success) opts.success()
  },
  switchTab(opts) {
    calls.push(['switchTab', opts.url])
  }
}

const { redirectLegacy } = require(path.join(ROOT, 'utils', 'legacy-redirect'))

// 1. 参数透传 + 编码
redirectLegacy({ id: '12', commentId: '3', title: '你好 世界' }, '/pkg-post/pages/post-detail/index')
assert.strictEqual(
  calls[0][1],
  '/pkg-post/pages/post-detail/index?id=12&commentId=3&title=%E4%BD%A0%E5%A5%BD%20%E4%B8%96%E7%95%8C',
  '参数没有原样透传/编码'
)

// 2. 空值丢弃
calls.length = 0
redirectLegacy({ id: '9', from: '', to: undefined }, '/pkg-post/pages/hot-rank/index')
assert.strictEqual(calls[0][1], '/pkg-post/pages/hot-rank/index?id=9', '空参数应被丢弃')

// 3. 无参数
calls.length = 0
redirectLegacy({}, '/pkg-post/pages/post-publish/index')
assert.strictEqual(calls[0][1], '/pkg-post/pages/post-publish/index', '无参数时不应带问号')

// 4. 失败兜底
calls.length = 0
global.wx.redirectTo = (opts) => { if (opts.fail) opts.fail() }
redirectLegacy({ id: '1' }, '/pkg-post/pages/post-detail/index')
assert.strictEqual(calls[calls.length - 1][0], 'switchTab', 'redirect 失败应兜底切首页')
assert.strictEqual(calls[calls.length - 1][1], '/pages/index/index')

// 5. 三个转发页已注册且目标正确
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
const cases = [
  ['pages/post-detail/index', '/pkg-post/pages/post-detail/index'],
  ['pages/post-publish/index', '/pkg-post/pages/post-publish/index'],
  ['pages/hot-rank/index', '/pkg-post/pages/hot-rank/index']
]
cases.forEach(([page, target]) => {
  assert.ok(app.pages.indexOf(page) > -1, page + ' 未注册到 app.json 主包')
  const src = fs.readFileSync(path.join(ROOT, page + '.js'), 'utf8')
  assert.ok(src.indexOf("redirectLegacy(options, '" + target + "')") > -1, page + ' 转发目标不正确')
})

console.log('legacy-route-redirect: 全部通过')
