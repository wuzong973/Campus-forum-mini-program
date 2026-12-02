/**
 * 等级提升弹窗回归（2026-11-18，无需真机/数据库）
 *
 * A. utils/level-up：只有「等级变大」才发一次事件；pending 只能消费一次；同一次事件只允许一个实例认领
 * B. 弹窗组件：结构与文案对齐参考图（橙块等级 / 恭喜升级 / Lv.x → Lv.y / 获得新头衔颜色 / 去查看）
 * C. 接入：auth.saveUser 与「我的」页 exp-detail 都上报等级；四个宿主页都挂了标签
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MINI = path.join(ROOT, '..')
const read = (rel) => fs.readFileSync(path.join(MINI, rel), 'utf8')

// 小程序 wx.* 存储桩
const store = new Map()
global.wx = {
  getStorageSync: (k) => (store.has(k) ? store.get(k) : ''),
  setStorageSync: (k, v) => store.set(k, v),
  removeStorageSync: (k) => store.delete(k)
}
const levelUp = require(path.join(MINI, 'utils', 'level-up.js'))

let count = 0
function check(fn, message) {
  try {
    fn()
    count += 1
    console.log('PASS: ' + message)
  } catch (e) {
    console.error('FAIL: ' + message + '\n  ' + e.message)
    process.exit(1)
  }
}

check(() => {
  // 首次下发只对齐水位，不弹
  levelUp.note(9)
  assert.strictEqual(levelUp.takePending(), null, '首次上报不应产生弹窗事件')

  const events = []
  const off = levelUp.onChange((p) => events.push(p))

  levelUp.note(10)
  levelUp.note(10)
  levelUp.note(10)
  assert.strictEqual(events.length, 1, '同一等级连续上报只发一次事件')
  assert.strictEqual(events[0].from, 9, '事件记录旧等级')
  assert.strictEqual(events[0].to, 10, '事件记录新等级')

  const pending = levelUp.takePending()
  assert.ok(pending && pending.to === 10, '待展示事件可被取走')
  assert.strictEqual(levelUp.takePending(), null, 'pending 只能消费一次（换页不重复弹）')

  assert.ok(levelUp.claim(events[0].id), '第一个实例可以认领事件')
  assert.ok(!levelUp.claim(events[0].id), '同一次事件不允许第二个实例再弹')

  // 等级回退（重装/数据重置）只对齐水位
  levelUp.note(8)
  assert.strictEqual(levelUp.takePending(), null, '等级变小时不弹窗')

  // 连跳：8 → 12
  levelUp.note(12)
  const jump = levelUp.takePending()
  assert.strictEqual(jump.from, 8, '连跳时旧等级取水位值')
  assert.strictEqual(jump.to, 12, '连跳时新等级取最新值')

  off()
  levelUp.note(14)
  assert.strictEqual(events.length, 2, '取消订阅后不再收到事件')
  assert.ok(levelUp.takePending(), '取消订阅后事件仍进 pending，由页面挂载时补弹')
}, 'A. level-up：只认等级变大 / 只发一次 / pending 只消费一次 / 事件只被一个实例认领')

check(() => {
  const wxml = read('components/level-up-modal/index.wxml')
  assert.ok(/恭喜升级/.test(wxml), '标题为「恭喜升级」')
  assert.ok(/Lv\.\{\{from\}\} → Lv\.\{\{to\}\}/.test(wxml), '副标题展示 Lv.旧 → Lv.新')
  assert.ok(/\{\{label\}\}/.test(wxml) && /\{\{chipText\}\}/.test(wxml), '面板文案与芯片文案由数据驱动')
  assert.ok(/catchtap="onClose"/.test(wxml) && /去查看/.test(wxml) && /catchtap="onView"/.test(wxml), '有关闭与「去查看」')
  assert.ok(/catchtouchmove="noop"/.test(wxml), '遮罩拦截滚动，避免背后页面跟着动')

  const wxss = read('components/level-up-modal/index.wxss')
  assert.ok(/\.lu-mask \{[^}]*position: fixed/.test(wxss) && /z-index: 900/.test(wxss), '整屏固定遮罩，层级高于页面常规内容')
  assert.ok(/\.lu-badge \{[^}]*width: 168rpx/.test(wxss) && /linear-gradient\(160deg, #ffb226 0%, #ff6a00 100%\)/.test(wxss), '橙色圆角等级块')
  assert.ok(/\.lu-btn \{[^}]*height: 78rpx/.test(wxss) && /border-radius: 39rpx/.test(wxss), '橙色胶囊按钮')

  const js = read('components/level-up-modal/index.js')
  assert.ok(/levelUp\.claim/.test(js), '展示前认领事件，避免页面栈多实例重复弹')
  assert.ok(/to % 2 === 0/.test(js) && /titleMeta\.gradientOf/.test(js), '偶数级给颜色、奇数级给头衔，芯片取真实渐变')
  assert.ok(/pkg-user\/pages\/exp-level\/index/.test(js), '「去查看」跳经验等级页')
  assert.ok(/getCurrentPages/.test(js), '已在经验等级页时只关闭不重复压栈')
}, 'B. 组件：文案/结构/样式/去重/跳转')

check(() => {
  // 项目护栏要求组件在「各页面」的 usingComponents 里注册（不用 app.json 全局注册）
  ;['pages/index/index.json', 'pages/user/index.json', 'pkg-post/pages/post-detail/index.json', 'pkg-user/pages/exp-level/index.json'].forEach((rel) => {
    const cfg = JSON.parse(read(rel))
    assert.ok(cfg.usingComponents && cfg.usingComponents['level-up-modal'], rel + ' 未注册 level-up-modal')
  })

  const auth = read('utils/auth.js')
  assert.ok(/require\('\.\/level-up'\)/.test(auth) && /levelUp\.note\(info\.level/.test(auth), 'saveUser 上报等级')

  const user = read('pages/user/index.js')
  assert.ok(/levelUp\.note\(d\.level/.test(user), '「我的」页 exp-detail 上报等级')

  ;['pages/index/index.wxml', 'pages/user/index.wxml', 'pkg-post/pages/post-detail/index.wxml', 'pkg-user/pages/exp-level/index.wxml'].forEach((rel) => {
    assert.ok(/<level-up-modal\s*\/>/.test(read(rel)), rel + ' 必须挂载 <level-up-modal />')
  })
}, 'C. 接入：页面级注册 / 两处上报 / 四个宿主页挂载')

console.log('\n' + count + ' tests passed.')
