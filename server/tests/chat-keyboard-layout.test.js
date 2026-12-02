/**
 * 「私信聊天页键盘弹起后整块内容消失」回归测试（无需真机 / 无需数据库）
 *
 * 现象（2026-11-23 用户录屏）：pages/chat 点输入框 → 键盘弹起，
 *   顶部自定义导航（「返回」「回到帖子」）、安全提示栏、消息气泡全部消失，
 *   屏幕只剩输入栏贴在键盘上沿；收起键盘才恢复。
 *
 * 根因：<input> 用的是默认 adjust-position="true"，微信的实现是把整个 WebView 上推一个键盘高度。
 *   本页 .chat-container 是 height:100vh 的 flex 列、页面本身不可滚动，
 *   上推后容器顶部（导航 + 提示 + 首屏消息）落到 y<0，既看不见也滚不回来。
 *
 * 修法（与帖子详情页评论面板、首页评论抽屉同一套约定）：
 *   关掉 adjust-position → bindkeyboardheightchange → 容器 padding-bottom 让出键盘高度。
 *
 * 覆盖：
 *   A. 静态接线：少任何一处都会退回原 bug
 *   B. 行为：高度夹取、归零、同值不重复渲染、可视区变矮后贴底
 *   C. 面板互斥：开表情 / 工具 / 语音必须收键盘并把高度归零，否则面板被键盘盖住（「点了没反应」）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const PAGE_JS = path.join(ROOT, 'pages', 'chat', 'index.js')
const PAGE_WXML = path.join(ROOT, 'pages', 'chat', 'index.wxml')
const PAGE_WXSS = path.join(ROOT, 'pages', 'chat', 'index.wxss')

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
  getStorageSync: () => '',
  setStorageSync: () => undefined,
  hideKeyboard: () => { hideKeyboardCalls++ },
  showToast: () => undefined,
}, { get: (target, prop) => (prop in target ? target[prop] : () => undefined) })

const sandbox = {
  module: { exports: {} }, exports: {}, console, setTimeout, clearTimeout, setImmediate,
  Promise, JSON, Date, Math, Number, String, Array, Object, parseInt, parseFloat, isNaN,
  require: (name) => {
    const s = String(name)
    if (s.indexOf('utils/avatar') > -1) return require(path.join(ROOT, 'utils', 'avatar.js'))
    return {}
  },
  getApp: () => ({ globalData: { userInfo: { id: 1 }, statusBarHeight: 20, navBarHeight: 44 } }),
  getCurrentPages: () => [],
  wx: wxStub,
}

let definition = null
sandbox.Page = (d) => { definition = d }
vm.createContext(sandbox)
vm.runInNewContext(fs.readFileSync(PAGE_JS, 'utf8'), sandbox, { filename: PAGE_JS })

function assignPath(root, pathStr, value) {
  const parts = String(pathStr).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let node = root
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]
    if (node[key] === undefined || node[key] === null) {
      node[key] = /^\d+$/.test(parts[i + 1]) ? [] : {}
    }
    node = node[key]
  }
  node[parts[parts.length - 1]] = value
}

function instantiate() {
  const page = Object.assign({}, definition)
  page.data = JSON.parse(JSON.stringify(definition.data))
  page.setDataCalls = 0
  page.setData = function (patch, cb) {
    this.setDataCalls++
    Object.keys(patch).forEach((k) => {
      if (k.indexOf('.') === -1 && k.indexOf('[') === -1) {
        this.data[k] = patch[k]
        return
      }
      assignPath(this.data, k, patch[k])
    })
    if (typeof cb === 'function') cb()
  }
  return page
}

// 取 wxml 里唯一那个 <input> 的完整开标签（属性跨多行）
function inputTag(wxml) {
  const m = wxml.match(/<input\b[\s\S]*?\/>/)
  return m ? m[0] : ''
}
// 取 wxss 里某个选择器的声明块
function rule(wxss, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = wxss.match(new RegExp(escaped + '\\s*\\{[\\s\\S]*?\\}'))
  return m ? m[0] : ''
}

function main() {
  const wxml = fs.readFileSync(PAGE_WXML, 'utf8')
  const wxss = fs.readFileSync(PAGE_WXSS, 'utf8')
  const js = fs.readFileSync(PAGE_JS, 'utf8')
  const input = inputTag(wxml)

  // ===== A. 静态接线 =====
  check(() => {
    assert.ok(input, 'pages/chat/index.wxml 里找不到 <input>，判据本身失效')
  }, '输入框存在')

  check(() => {
    assert.ok(/adjust-position="\{\{false\}\}"/.test(input),
      '输入框必须 adjust-position="{{false}}"：默认 true 时微信上推整个 WebView，100vh 容器顶部会被推出屏幕')
    assert.ok(!/\badjust-position(?!="\{\{false\}\}")/.test(input),
      '不得残留裸 adjust-position（等于 true），会覆盖上面的修复')
  }, 'adjust-position 已关')

  check(() => {
    assert.ok(/bindkeyboardheightchange="onKeyboardHeightChange"/.test(input),
      '输入框必须绑定 bindkeyboardheightchange，否则关掉 adjust-position 后输入栏会被键盘盖住')
    assert.strictEqual(typeof definition.onKeyboardHeightChange, 'function',
      'wxml 绑了 onKeyboardHeightChange，页面里却没有同名方法（点了不会有任何反应）')
  }, '键盘高度事件接线')

  check(() => {
    assert.ok(/bindblur="onInputBlur"/.test(input), '输入框应绑定 bindblur 做归零兜底')
    assert.strictEqual(typeof definition.onInputBlur, 'function', 'onInputBlur 方法缺失')
  }, '失焦兜底接线')

  check(() => {
    assert.ok(/<view class="chat-container" style="padding-bottom: \{\{keyboardHeight\}\}px;">/.test(wxml),
      '根节点必须按键盘高度让出 padding-bottom（容器总高仍是 100vh，靠内边距收缩内容区）')
    assert.ok(/class="input-area \{\{keyboardHeight \? 'is-keyboard' : ''\}\}"/.test(wxml),
      '输入区必须按键盘状态挂 is-keyboard（用于去掉键盘已覆盖的安全区留白）')
  }, '容器让位接线')

  check(() => {
    const container = rule(wxss, '.chat-container')
    assert.ok(/height:\s*100vh/.test(container), '.chat-container 应保持 100vh（改高度会在键盘动画期间先露白再回弹）')
    assert.ok(/display:\s*flex/.test(container), '.chat-container 应保持 flex 列布局')
  }, '容器布局未被改坏')

  check(() => {
    const list = rule(wxss, '.message-list')
    assert.ok(/min-height:\s*0/.test(list),
      '.message-list 必须 min-height:0：flex 子项默认 min-height:auto 会拒绝收缩，输入栏被顶到键盘下面')
  }, '消息列表可收缩')

  check(() => {
    const kb = rule(wxss, '.input-area.is-keyboard')
    assert.ok(/padding-bottom:\s*0/.test(kb),
      '键盘打开时应把 env(safe-area-inset-bottom) 归零，否则输入栏与键盘之间多一条空隙')
  }, '安全区留白')

  // ===== B. 行为 =====
  check(() => {
    let scroll = 0
    const page = instantiate()
    page.scrollToBottom = () => { scroll++ }
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    assert.strictEqual(page.data.keyboardHeight, 320, '键盘高度应写入 data，容器据此让位')
    assert.strictEqual(scroll, 1, '可视区变矮后应贴底一次，避免最新消息被挡在可视区外')
  }, '键盘弹出')

  check(() => {
    const page = instantiate()
    let scroll = 0
    page.scrollToBottom = () => { scroll++ }
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    const before = page.setDataCalls
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    assert.strictEqual(page.setDataCalls, before, '高度没变不应重复 setData（键盘动画期间会连续回调）')
    assert.strictEqual(scroll, 1, '高度没变也不应重复贴底')
  }, '同值不重复渲染')

  check(() => {
    const page = instantiate()
    page.scrollToBottom = () => undefined
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onKeyboardHeightChange({ detail: { height: 0 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '键盘收起应归零，否则底部留下一条空隙')
  }, '键盘收起')

  check(() => {
    const page = instantiate()
    page.scrollToBottom = () => undefined
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    // 收起键盘可能回调 0 / 负值 / 异常大值：必须一律夹到 0，否则内容被顶出屏幕
    page.onKeyboardHeightChange({ detail: { height: -50 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '负值应归零')
    page.onKeyboardHeightChange({ detail: { height: 1200 } })
    assert.strictEqual(page.data.keyboardHeight, 0, '异常大值应归零（否则整块内容被顶出可视区）')
  }, '异常高度夹取')

  check(() => {
    const page = instantiate()
    page.scrollToBottom = () => undefined
    page.onKeyboardHeightChange()
    assert.strictEqual(page.data.keyboardHeight, 0, '事件对象缺失应容错为 0，不得抛错')
    page.onKeyboardHeightChange({})
    assert.strictEqual(page.data.keyboardHeight, 0, 'detail 缺失应容错为 0')
  }, '事件容错')

  check(() => {
    const page = instantiate()
    page.scrollToBottom = () => undefined
    page.onKeyboardHeightChange({ detail: { height: 599 } })
    assert.strictEqual(page.data.keyboardHeight, 599, '上限内的正常高度不应被丢弃')
  }, '边界内高度')

  check(() => {
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onInputBlur()
    assert.strictEqual(page.data.keyboardHeight, 0, '失焦兜底必须归零（keyboardheightchange 不保证每次都回调）')
  }, '失焦归零')

  // ===== C. 面板互斥 =====
  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleEmoji()
    assert.strictEqual(page.data.activePanel, 'emoji', '应展开表情面板')
    assert.strictEqual(page.data.keyboardHeight, 0, '开表情必须把键盘高度归零（不等可能漏掉的回调）')
    assert.strictEqual(hideKeyboardCalls, 1, '开表情必须显式收键盘，否则面板被键盘盖住 → 看起来「点了没反应」')
    page.onToggleEmoji()
    assert.strictEqual(page.data.activePanel, '', '再点一次应收起表情面板')
  }, '表情面板互斥')

  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleTools()
    assert.strictEqual(page.data.activePanel, 'tools', '应展开工具面板')
    assert.strictEqual(page.data.keyboardHeight, 0, '开工具面板必须把键盘高度归零')
    assert.strictEqual(hideKeyboardCalls, 1, '开工具面板必须显式收键盘')
  }, '工具面板互斥')

  check(() => {
    hideKeyboardCalls = 0
    const page = instantiate()
    page.onKeyboardHeightChange({ detail: { height: 320 } })
    page.onToggleVoice()
    assert.strictEqual(page.data.voiceMode, true, '应切到语音模式')
    assert.strictEqual(page.data.keyboardHeight, 0, '切语音必须把键盘高度归零')
    assert.strictEqual(hideKeyboardCalls, 1, '切语音必须显式收键盘')
  }, '语音模式互斥')

  check(() => {
    // 面板与键盘互斥的语义必须写在代码里，不能只靠 inputFocus=false 隐式触发
    const emoji = js.match(/onToggleEmoji\(\)\s*\{[\s\S]*?\n  \},/)
    const tools = js.match(/onToggleTools\(\)\s*\{[\s\S]*?\n  \},/)
    assert.ok(emoji && /hideKeyboardSafely\(\)/.test(emoji[0]), 'onToggleEmoji 必须显式收键盘')
    assert.ok(tools && /hideKeyboardSafely\(\)/.test(tools[0]), 'onToggleTools 必须显式收键盘')
  }, '收键盘写在代码里')

  console.log(testCount + ' tests passed.')
}

main()
