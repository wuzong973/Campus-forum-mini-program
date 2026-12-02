/**
 * 一周CP 聊天页（pkg-feature/pages/couple/chat）键盘避让回归测试（无需真机 / 无需数据库）
 *
 * 背景：私信聊天页 pages/chat 在 2026-11-23 修过「键盘弹起后顶部导航与消息整块消失」，
 *   本页是同一套 `height:100vh` flex + input 默认 `adjust-position=true` 结构，
 *   属于同一根因的未修副本。这里按同一口径修复并加护栏。
 *
 * 覆盖：
 *   A. 静态接线（少一处就退回原 bug）
 *   B. 行为：高度夹取、归零、同值不重复渲染、可视区变矮后贴底
 *   C. 面板互斥：开表情 / 工具 / 语音必须把高度归零（本页本来就会 wx.hideKeyboard）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const PAGE_JS = path.join(ROOT, 'pkg-feature', 'pages', 'couple', 'chat.js')
const PAGE_WXML = path.join(ROOT, 'pkg-feature', 'pages', 'couple', 'chat.wxml')
const PAGE_WXSS = path.join(ROOT, 'pkg-feature', 'pages', 'couple', 'chat.wxss')

let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

let hideKeyboardCalls = 0
const wxStub = new Proxy({
  hideKeyboard: () => { hideKeyboardCalls++ },
  nextTick: (fn) => { if (typeof fn === 'function') fn() },
  showToast: () => undefined,
}, { get: (target, prop) => (prop in target ? target[prop] : () => undefined) })

const sandbox = {
  module: { exports: {} }, exports: {}, console, setTimeout, clearTimeout, setImmediate,
  Promise, JSON, Date, Math, Number, String, Array, Object, parseInt, parseFloat, isNaN,
  require: () => ({}),
  getApp: () => ({ globalData: { userInfo: { id: 1 } } }),
  getCurrentPages: () => [],
  wx: wxStub,
}

let definition = null
sandbox.Page = (d) => { definition = d }
vm.createContext(sandbox)
vm.runInNewContext(fs.readFileSync(PAGE_JS, 'utf8'), sandbox, { filename: PAGE_JS })

function instantiate() {
  const page = Object.assign({}, definition)
  page.data = JSON.parse(JSON.stringify(definition.data))
  page.setDataCalls = 0
  page.setData = function (patch, cb) {
    this.setDataCalls++
    Object.keys(patch).forEach((k) => { this.data[k] = patch[k] })
    if (typeof cb === 'function') cb()
  }
  return page
}

function rule(wxss, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = wxss.match(new RegExp(escaped + '\\s*\\{[\\s\\S]*?\\}'))
  return m ? m[0] : ''
}

function main() {
  const wxml = fs.readFileSync(PAGE_WXML, 'utf8')
  const wxss = fs.readFileSync(PAGE_WXSS, 'utf8')
  const input = (wxml.match(/<input\b[\s\S]*?\/>/) || [''])[0]

  // ===== A. 静态接线 =====
  check(() => {
    assert.ok(/<view class="chat-page" wx:if="\{\{!loading\}\}" style="padding-bottom: \{\{keyboardHeight\}\}px;">/.test(wxml),
      '根节点必须按键盘高度让出 padding-bottom（容器总高仍是 100vh，靠内边距收缩内容区）')
    assert.ok(/height:\s*100vh/.test(rule(wxss, '.chat-page')), '.chat-page 应保持 100vh flex 列布局')
  }, 'A1 容器让位接线')

  check(() => {
    assert.ok(input, 'chat.wxml 里找不到 <input>，判据本身失效')
    assert.ok(/adjust-position="\{\{false\}\}"/.test(input),
      '输入框必须 adjust-position="{{false}}"：默认 true 时微信上推整个 WebView，100vh 容器顶部会被推出屏幕')
    assert.ok(!/\badjust-position(?!="\{\{false\}\}")/.test(input), '不得残留裸 adjust-position（等于 true）')
    assert.ok(/bindkeyboardheightchange="onKeyboardHeightChange"/.test(input), '必须绑定键盘高度事件')
    assert.ok(/bindblur="onInputBlur"/.test(input), '必须绑定失焦兜底')
    assert.strictEqual(typeof definition.onKeyboardHeightChange, 'function', '页面缺少 onKeyboardHeightChange 方法')
    assert.strictEqual(typeof definition.onInputBlur, 'function', '页面缺少 onInputBlur 方法')
  }, 'A2 输入框接线')

  check(() => {
    assert.ok(/min-height:\s*0/.test(rule(wxss, '.chat-scroll')),
      '消息区必须 min-height:0（flex 子项默认 auto 会拒绝收缩，输入栏被顶到键盘下面）')
  }, 'A3 消息区可收缩')

  check(() => {
    assert.ok(/class="composer \{\{keyboardHeight \? 'is-keyboard' : ''\}\}"/.test(wxml), '输入区要按键盘状态挂 is-keyboard')
    assert.ok(/\.composer\.is-keyboard \{[^}]*padding-bottom: 14rpx/.test(wxss),
      '键盘已盖住安全区，is-keyboard 时要去掉 env(safe-area-inset-bottom) 那段留白')
  }, 'A4 安全区留白')

  // ===== B. 行为 =====
  check(() => {
    let scroll = 0
    const page = instantiate()
    page.scrollBottom = () => { scroll++ }
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    assert.strictEqual(page.data.keyboardHeight, 320, '键盘高度应写入 data')
    assert.strictEqual(scroll, 1, '可视区变矮后应贴底一次')
  }, 'B1 键盘弹出')

  check(() => {
    const page = instantiate()
    let scroll = 0
    page.scrollBottom = () => { scroll++ }
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    const before = page.setDataCalls
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    assert.strictEqual(page.setDataCalls, before, '高度没变不应重复 setData')
    assert.strictEqual(scroll, 1, '高度没变不应重复贴底')
  }, 'B2 同值不重复渲染')

  check(() => {
    const page = instantiate()
    page.scrollBottom = () => undefined
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onKeyboardHeightChange({ detail: { height: 0 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '键盘收起应归零')
  }, 'B3 键盘收起')

  check(() => {
    const page = instantiate()
    page.scrollBottom = () => undefined
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onKeyboardHeightChange({ detail: { height: -50 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '负值应归零')
    page.onKeyboardHeightChange({ detail: { height: 1200 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '异常大值应归零')
  }, 'B4 异常高度夹取')

  check(() => {
    const page = instantiate()
    page.scrollBottom = () => undefined
    page.onKeyboardHeightChange()
    assert.strictEqual(page.data.keyboardHeight, 0, '事件对象缺失应容错为 0')
    page.onKeyboardHeightChange({})
    assert.strictEqual(page.data.keyboardHeight, 0, 'detail 缺失应容错为 0')
  }, 'B5 事件容错')

  check(() => {
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onInputBlur()
    assert.strictEqual(page.data.keyboardHeight, 0, '失焦兜底必须归零')
  }, 'B6 失焦归零')

  // ===== C. 面板互斥 =====
  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleEmoji()
    assert.strictEqual(page.data.activePanel, 'emoji')
    assert.strictEqual(page.data.keyboardHeight, 0, '开表情必须把键盘高度归零')
    assert.strictEqual(hideKeyboardCalls, 1, '开表情必须显式收键盘，否则面板被键盘盖住')
  }, 'C1 表情面板互斥')

  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleTools()
    assert.strictEqual(page.data.activePanel, 'tools')
    assert.strictEqual(page.data.keyboardHeight, 0, '开工具面板必须把键盘高度归零')
    assert.strictEqual(hideKeyboardCalls, 1, '开工具面板必须显式收键盘')
  }, 'C2 工具面板互斥')

  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleVoice()
    assert.strictEqual(page.data.voiceMode, true)
    assert.strictEqual(page.data.keyboardHeight, 0, '切语音必须把键盘高度归零')
    assert.strictEqual(hideKeyboardCalls, 1, '切语音必须显式收键盘')
  }, 'C3 语音模式互斥')

  console.log(testCount + ' tests passed.')
}

main()
