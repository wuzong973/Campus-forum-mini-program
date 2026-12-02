/**
 * 投票交互行为测试（vm 加载真实 pkg-post/pages/post-detail/index.js，无需真机/数据库）
 *
 * 需求（2026-11-18 用户给的两段参考视频）：
 *   1) 单选 / 多选在**投票前都不显示票数与占比**，投完才出结果；
 *   2) **单选点选项即完成投票**，没有确认按钮；
 *   3) 多选先多选、再点「提交投票」；未选任何项时不出现该按钮；
 *   4) 已投过的投票，点选项不再发请求。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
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
const tick = () => new Promise((r) => setTimeout(r, 0))

// vm 里创建的数组/对象原型属于另一个 realm，deepStrictEqual 会因原型不同而误判 → 统一按 JSON 比对
function sameJson(actual, expected) {
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected))
}

function loadPage(votePost) {
  let definition = null
  const sandbox = {
    module: { exports: {} }, exports: {}, console,
    setTimeout, clearTimeout, setImmediate, Promise, JSON, Date, Math, Number, String,
    Array, Object, parseInt, parseFloat, isNaN, RegExp, Error,
    require: (name) => {
      const s = String(name)
      if (s.indexOf('utils/api') > -1) return { votePost }
      if (s.indexOf('utils/auth') > -1) return { requireLogin: () => true, isLoggedIn: () => true }
      return new Proxy({}, { get: () => () => undefined })
    },
    Page: (d) => { definition = d },
    getApp: () => ({ globalData: {} }),
    wx: new Proxy({ getStorageSync: () => '', setStorageSync: () => undefined }, {
      get: (t, p) => (p in t ? t[p] : () => undefined)
    })
  }
  vm.createContext(sandbox)
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'pkg-post/pages/post-detail/index.js'), 'utf8'), sandbox, {
    filename: 'pkg-post/pages/post-detail/index.js'
  })
  assert.ok(definition, '页面必须注册 Page({...})')
  const page = Object.assign({}, definition)
  page.data = JSON.parse(JSON.stringify(definition.data))
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => { this.data[k] = patch[k] })
    if (typeof cb === 'function') cb()
  }
  return page
}

function pollFixture(mode, voted) {
  return {
    id: 55,
    components: [{
      type: 'poll',
      mode,
      question: '选哪个',
      options: [{ text: 'A', votes: 0 }, { text: 'B', votes: 1 }],
      selectedOptionIndexes: voted ? [1] : []
    }]
  }
}

function seed(page, mode, voted) {
  // 真实链路上 post 一定过一遍 withPollPercent（voted 标记来自这里），fixture 也要走同一路径
  page.data.post = page.withPollPercent(pollFixture(mode, voted))
  page.data.pollSelections = [voted ? [1] : []]
  page.data.pollChecked = page.buildPollChecked(page.data.post.components, page.data.pollSelections)
  page.data.submittingVote = false
}

function voteResult(components) {
  return Promise.resolve({ components })
}

async function main() {
  // ===== A. 单选：点选项即投票，不发确认 =====
  {
    const calls = []
    const page = loadPage((postId, indexes, pollIndex) => {
      calls.push({ postId, indexes, pollIndex })
      return voteResult([{
        type: 'poll', mode: 'single', question: '选哪个',
        options: [{ text: 'A', votes: 0 }, { text: 'B', votes: 1 }],
        selectedOptionIndexes: [1]
      }])
    })
    seed(page, 'single', false)
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 1 } } })
    check(() => {
      assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [{ postId: 55, indexes: [1], pollIndex: 0 }], '单选点选项必须立刻发投票请求')
    }, '单选点选项即投票')
    await tick()
    await tick()
    check(() => {
      assert.strictEqual(page.data.post.components[0].voted, true, '投完标记为已投（结果才会显示）')
      assert.strictEqual(page.data.post.components[0].options[1]._pct, 100, '投完要算出占比')
      assert.strictEqual(page.data.submittingVote, false, 'loading 必须复位')
    }, '单选投票后出结果')
  }

  // ===== B. 单选：已投过再点不发请求 =====
  {
    const calls = []
    const page = loadPage((...args) => { calls.push(args); return voteResult([]) })
    seed(page, 'single', true)
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 0 } } })
    check(() => assert.strictEqual(calls.length, 0, '已投过不得再发请求'), '已投票不可重复投')
  }

  // ===== C. 多选：先只选中，不提交 =====
  {
    const calls = []
    const page = loadPage((...args) => { calls.push(args); return voteResult([]) })
    seed(page, 'multiple', false)
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 0 } } })
    check(() => {
      assert.strictEqual(calls.length, 0, '多选点选项不能直接提交')
      assert.strictEqual(page.data.pollChecked[0][0], true, '多选点选项要进入选中态')
    }, '多选先选后提交')
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 1 } } })
    check(() => sameJson(page.data.pollSelections[0], [0, 1]), '多选可多选')
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 0 } } })
    check(() => sameJson(page.data.pollSelections[0], [1]), '再次点选可取消')
  }

  // ===== D. 多选：点「提交投票」才发请求 =====
  {
    const calls = []
    const page = loadPage((postId, indexes, pollIndex) => {
      calls.push({ postId, indexes, pollIndex })
      return voteResult([{
        type: 'poll', mode: 'multiple', question: '选哪个',
        options: [{ text: 'A', votes: 1 }, { text: 'B', votes: 0 }],
        selectedOptionIndexes: [0]
      }])
    })
    seed(page, 'multiple', false)
    page.onPollOptionTap({ currentTarget: { dataset: { pollIndex: 0, optionIndex: 0 } } })
    page.onSubmitVote({ currentTarget: { dataset: { pollIndex: 0 } } })
    check(() => {
      assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [{ postId: 55, indexes: [0], pollIndex: 0 }], '多选提交要带上已选项')
    }, '多选提交投票')
  }

  // ===== E. 结果可见性：voted 标记 =====
  {
    const page = loadPage(() => voteResult([]))
    const unvoted = page.withPollPercent(pollFixture('single', false))
    const voted = page.withPollPercent(pollFixture('multiple', true))
    check(() => {
      assert.strictEqual(unvoted.components[0].voted, false, '未投票 → 不显示结果')
      assert.strictEqual(voted.components[0].voted, true, '已投票 → 显示结果')
    }, '投票前后结果可见性')
  }

  // ===== F. WXML 接线：票数/占比只在已投后渲染，按钮只给「多选 + 未投 + 已选」=====
  {
    const wxml = fs.readFileSync(path.join(ROOT, 'pkg-post/pages/post-detail/index.wxml'), 'utf8')
    check(() => {
      const fill = /<view class="poll-option-fill"[^>]*>/.exec(wxml)
      assert.ok(fill, '进度条必须存在')
      assert.ok(/wx:if="\{\{item\.voted\}\}"/.test(fill[0]), '投票前进度条必须隐藏')
      const count = /<text class="poll-option-count"[^>]*>/.exec(wxml)
      assert.ok(count, '票数必须存在')
      assert.ok(/wx:if="\{\{item\.voted\}\}"/.test(count[0]), '投票前票数必须隐藏')
      const btn = /<button[^>]*onSubmitVote[^>]*>/.exec(wxml)
      assert.ok(btn, '提交按钮必须存在')
      assert.ok(/wx:if="\{\{item\.mode === 'multiple' && !item\.voted && pollSelections\[compIndex\]\.length\}\}"/.test(btn[0]),
        '提交按钮只在「多选 + 未投 + 已选」时出现（单选没有按钮）')
      assert.ok(!/已投票/.test(btn[0]), '按钮文案不再出现「已投票」（投完直接隐藏）')
    }, '投票结果与按钮的渲染条件')
  }

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
