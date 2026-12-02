/**
 * 投票「吃瓜」开关（vm 加载真实 pkg-post/pages/post-publish/index.js）
 *
 * 需求（2026-11-18 参考图）：投票编辑弹窗在「选项列表」与「＋ 添加选项」之间加一行
 * 「吃瓜🍉」+ 开关；开启后发布时自动追加一个「吃瓜🍉」选项，不占选项输入框。
 *
 * 关键约束：服务端 `postController` 校验 `options.length <= 8`，
 * 所以手动选项上限必须留一位给吃瓜（≤7），否则「8 个选项 + 吃瓜」会在发布时被服务端拒绝。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const PAGE_JS = 'pkg-post/pages/post-publish/index.js'
const PAGE_WXML = 'pkg-post/pages/post-publish/index.wxml'
const CTRL = 'server/controllers/postController.js'
const MELON = '吃瓜🍉'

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
function sameJson(actual, expected) {
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected))
}

function loadPage() {
  let definition = null
  const sandbox = {
    module: { exports: {} }, exports: {}, console,
    setTimeout, clearTimeout, setImmediate, Promise, JSON, Date, Math, Number, String,
    Array, Object, parseInt, parseFloat, isNaN, RegExp, Error,
    require: () => new Proxy({}, { get: () => () => undefined }),
    Page: (d) => { definition = d },
    getApp: () => ({ globalData: {} }),
    wx: new Proxy({ getStorageSync: () => '', setStorageSync: () => undefined }, {
      get: (t, p) => (p in t ? t[p] : () => undefined)
    })
  }
  vm.createContext(sandbox)
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, PAGE_JS), 'utf8'), sandbox, { filename: PAGE_JS })
  assert.ok(definition, '发布页必须注册 Page({...})')
  const page = Object.assign({}, definition)
  page.data = JSON.parse(JSON.stringify(definition.data))
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => {
      // 只用到一层路径（'poll.eatMelon'），够用即可
      if (k.indexOf('.') > -1) {
        const parts = k.split('.')
        let node = this.data
        for (let i = 0; i < parts.length - 1; i += 1) node = node[parts[i]]
        node[parts[parts.length - 1]] = patch[k]
        return
      }
      this.data[k] = patch[k]
    })
    if (typeof cb === 'function') cb()
  }
  return page
}

function pollFixture(eatMelon) {
  return {
    id: 1,
    question: '今晚吃啥',
    mode: 'single',
    eatMelon,
    options: [{ value: '食堂' }, { value: '外卖' }]
  }
}

// ===== A. 不开吃瓜：选项原样 =====
{
  const page = loadPage()
  page.data.polls = [pollFixture(false)]
  check(() => {
    sameJson(page.buildComponents()[0].options, [
      { text: '食堂', votes: 0 },
      { text: '外卖', votes: 0 }
    ])
  }, '不开吃瓜时不得多出选项')
}

// ===== B. 开吃瓜：追加且排最后 =====
{
  const page = loadPage()
  page.data.polls = [pollFixture(true)]
  check(() => {
    sameJson(page.buildComponents()[0].options, [
      { text: '食堂', votes: 0 },
      { text: '外卖', votes: 0 },
      { text: MELON, votes: 0 }
    ])
  }, '吃瓜必须追加在最后')
}

// ===== C. 空选项不吃瓜：过滤逻辑仍生效 =====
{
  const page = loadPage()
  const poll = pollFixture(true)
  poll.options = [{ value: '食堂' }, { value: '  ' }, { value: '外卖' }]
  page.data.polls = [poll]
  check(() => {
    sameJson(page.buildComponents()[0].options.map((o) => o.text), ['食堂', '外卖', MELON])
  }, '空选项要先过滤再追加吃瓜')
}

// ===== D. 开关写回 poll.eatMelon =====
{
  const page = loadPage()
  page.data.poll = pollFixture(false)
  page.togglePollEatMelon({ detail: { value: true } })
  check(() => assert.strictEqual(page.data.poll.eatMelon, true, '开关打开要写回 true'), '吃瓜开关打开')
  page.togglePollEatMelon({ detail: { value: false } })
  check(() => assert.strictEqual(page.data.poll.eatMelon, false, '开关关闭要写回 false'), '吃瓜开关关闭')
}

// ===== E. 手动选项上限 + 服务端上限：加起来不能超过 8 =====
{
  const src = fs.readFileSync(path.join(ROOT, PAGE_JS), 'utf8')
  const ctrl = fs.readFileSync(path.join(ROOT, CTRL), 'utf8')
  check(() => {
    assert.ok(/options\.length > 8/.test(ctrl), '服务端选项上限应为 8（改了这里要同步改发布页上限）')
    const add = /addPollOption\(\)\s*\{[^}]*options\.length < (\d+)/.exec(src)
    assert.ok(add, '找不到 addPollOption 的上限判断')
    assert.ok(Number(add[1]) <= 7, '手动选项上限必须 ≤ 7（留一位给吃瓜，否则 8+1 会被服务端拒绝）')
  }, '选项上限与服务端契约')
}

// ===== F. WXML 接线：位置 + 开关 =====
{
  const wxml = fs.readFileSync(path.join(ROOT, PAGE_WXML), 'utf8')
  check(() => {
    const row = /<view class="eat-melon-row">[\s\S]*?<\/view>/.exec(wxml)
    assert.ok(row, '必须有 .eat-melon-row')
    assert.ok(/吃瓜/.test(row[0]), '行内文案要是「吃瓜」')
    assert.ok(/<switch[^>]*checked="\{\{poll\.eatMelon\}\}"/.test(row[0]), '开关要绑定 poll.eatMelon')
    assert.ok(/bindchange="togglePollEatMelon"/.test(row[0]), '开关要调 togglePollEatMelon')
    assert.ok(/#07c160/i.test(row[0]), '开关开启色为绿色（参考图）')
    // 位置：选项循环之后、添加选项之前
    const loopAt = wxml.indexOf('wx:for="{{poll.options}}"')
    const rowAt = wxml.indexOf('class="eat-melon-row"')
    const addAt = wxml.indexOf('class="add-option"')
    assert.ok(loopAt > -1 && rowAt > -1 && addAt > -1, '选项列表 / 吃瓜行 / 添加选项 都必须存在')
    assert.ok(loopAt < rowAt && rowAt < addAt, '吃瓜行必须夹在选项列表与「＋ 添加选项」之间')
  }, '吃瓜行的位置与开关接线')
}

console.log(testCount + ' tests passed.')
