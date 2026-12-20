/**
 * 摄影大赛「回顾往期」入口与回顾页护栏（2026-12-17）
 *
 * 需求：作品展示页「共 X 件作品」左侧加渐变「回顾往期」按钮（仅当已发布期次 > 1 时显示）；
 *      点击进入新页面，整体样式参照校园活动页，但只展示摄影大赛各期卡片，不展示其他活动。
 * 覆盖：A. 行为层（vm 跑真实 history.js：加载期次、tab 筛选、点击跳转、不请求普通活动）；
 *      B. 静态接线（按钮显隐条件 / 渐变样式 / 新页面四件套 / 注册 / 页面清单 / 仅摄影数据）。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let passed = 0
async function check(name, fn) {
  await fn()
  passed++
  console.log('PASS:', name)
}

const HISTORY_DIR = 'pkg-feature/pages/photo-contest/history'
const INDEX_WXML = read('pkg-feature/pages/photo-contest/index.wxml')
const INDEX_JS = read('pkg-feature/pages/photo-contest/index.js')
const INDEX_WXSS = read('pkg-feature/pages/photo-contest/index.wxss')
const HISTORY_JS = read(HISTORY_DIR + '.js')
const HISTORY_WXML = read(HISTORY_DIR + '.wxml')
const HISTORY_WXSS = read(HISTORY_DIR + '.wxss')

// ======================= A. 行为层（vm 跑真实 history.js） =======================
const EDITIONS = [
  {
    id: 2, editionNo: 2, title: '2026 秋季摄影大赛', coverUrl: 'https://cdn.example.com/2.jpg',
    status: 1, active: true, archived: false, entryOpen: true, voteOpen: false,
    entryCloseAt: '2026-12-31 23:59:59', dailyVoteLimit: 10, maxEntriesPerUser: 1, joined: true
  },
  {
    id: 1, editionNo: 1, title: '2026 春季摄影大赛', coverUrl: '',
    status: 0, active: false, archived: false, entryOpen: false, voteOpen: false,
    settled: true, settledAt: '2026-06-01 20:00:00', dailyVoteLimit: 10, maxEntriesPerUser: 1, joined: false
  }
]

function bootHistoryPage(list) {
  let def = null
  const nav = { redirect: [], navigate: [] }
  const sandbox = {
    Page: (d) => { def = d },
    require: (p) => {
      if (p.indexOf('utils/api') >= 0) return { getContestEditions: () => Promise.resolve({ currentId: 2, list }) }
      if (p.indexOf('utils/motion') >= 0) return { isCardFxOff: () => false }
      throw new Error('history 页面不应依赖其他模块: ' + p)
    },
    wx: {
      vibrateShort() {},
      stopPullDownRefresh() {},
      redirectTo(o) { nav.redirect.push(o.url) },
      navigateTo(o) { nav.navigate.push(o.url) }
    },
    console
  }
  vm.runInNewContext(HISTORY_JS, sandbox, { filename: 'history.js' })
  assert.ok(def, 'history.js 未调用 Page()')
  const inst = Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    setData(patch) { Object.assign(this.data, patch) }
  })
  return { inst, nav }
}

async function testHistoryBehavior() {
  const { inst, nav } = bootHistoryPage(EDITIONS)
  await inst.loadList()
  assert.strictEqual(inst.data.loaded, true)
  assert.strictEqual(inst.data.cards.length, 2, '应展示两期卡片')
  assert.strictEqual(inst.data.visibleCards.length, 2, '默认「全部」tab 展示所有已发布期次')
  const first = inst.data.visibleCards[0]
  assert.strictEqual(first.contestTitle, '2026 秋季摄影大赛', '标题原样展示管理员填写标题，不加「第N期」前缀')
  assert.ok(first.contestTitle.indexOf('第2期') < 0)
  assert.strictEqual(first.contestBadgeText, '征集中')
  assert.strictEqual(first.contestCover, 'https://cdn.example.com/2.jpg')
  const second = inst.data.visibleCards[1]
  assert.strictEqual(second.contestBadgeText, '已结束')
  assert.strictEqual(second.contestMetaText, '已结束 · 获奖公示')
  assert.strictEqual(second.contestCover, '', '无自定义封面时回退默认图的判断留空')

  // tab 筛选
  inst.chooseTab({ currentTarget: { dataset: { key: 'ended' } } })
  assert.strictEqual(inst.data.activeTab, 'ended')
  assert.deepStrictEqual(inst.data.visibleCards.map((c) => c.contestId), [1])
  assert.ok(inst.data.emptyText.indexOf('已结束') >= 0)
  inst.chooseTab({ currentTarget: { dataset: { key: 'mine' } } })
  assert.deepStrictEqual(inst.data.visibleCards.map((c) => c.contestId), [2])
  assert.strictEqual(inst.data.visibleCards[0].joined, true)
  inst.chooseTab({ currentTarget: { dataset: { key: 'all' } } })
  assert.strictEqual(inst.data.visibleCards.length, 2)

  // 点击卡片 → 跳到对应期次的作品展示页
  inst.onCardTap({ currentTarget: { dataset: { id: 1 } } })
  assert.deepStrictEqual(nav.redirect, ['/pkg-feature/pages/photo-contest/index?contestId=1'])
  // 不会去加载普通校园活动
  assert.strictEqual(nav.navigate.length, 0)

  // 只有一期时也能正常加载出一张卡片（页面本身按入口显隐控制）
  const single = bootHistoryPage([EDITIONS[1]])
  await single.inst.loadList()
  assert.strictEqual(single.inst.data.visibleCards.length, 1)
}

// ======================= B. 静态接线 =======================

async function testEntryButton() {
  // 按钮位于工具栏「共 X 件作品」左侧，且仅 editions.length > 1 时显示
  const toolbarIdx = INDEX_WXML.indexOf('<view class="pc-toolbar">')
  const btnIdx = INDEX_WXML.indexOf('bindtap="onGoHistory"')
  const countIdx = INDEX_WXML.indexOf('class="pc-count"')
  assert.ok(toolbarIdx >= 0 && btnIdx > toolbarIdx && btnIdx < countIdx, '「回顾往期」按钮应在工具栏内且位于作品总数文字左侧')
  const slice = INDEX_WXML.slice(toolbarIdx, countIdx)
  assert.ok(slice.indexOf('wx:if="{{editions.length > 1}}"') >= 0, '只有多于一期时才显示回顾往期按钮')
  assert.ok(slice.indexOf('回顾往期') >= 0)
  assert.ok(slice.indexOf('pc-history-btn') >= 0)
  assert.ok(slice.indexOf('pc-toolbar-right') >= 0)
  // 按钮视觉细节：高光层 + CSS 时钟图标 + 文字 + 箭头
  ;['pc-history-shine', 'pc-history-icon', 'pc-history-hand--h', 'pc-history-hand--m', 'pc-history-text', 'pc-history-arrow']
    .forEach((cls) => assert.ok(slice.indexOf(cls) >= 0, '回顾往期按钮缺结构 ' + cls))

  // 点击跳转新页面
  assert.ok(INDEX_JS.indexOf('onGoHistory()') >= 0)
  assert.ok(INDEX_JS.indexOf("wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/history' })") >= 0)

  // 渐变色样式 + 按压态（press-spring 共享层要求 hover 含 scale(0.96)）
  const btnCss = INDEX_WXSS.slice(INDEX_WXSS.indexOf('.pc-history-btn {'), INDEX_WXSS.indexOf('.pc-history-btn--hover'))
  assert.ok(btnCss.indexOf('linear-gradient(') >= 0, '回顾往期按钮需为渐变样式')
  assert.ok(btnCss.indexOf('border-radius') >= 0 && btnCss.indexOf('color: #ffffff') >= 0)
  const hoverCss = INDEX_WXSS.slice(INDEX_WXSS.indexOf('.pc-history-btn--hover'))
  assert.ok(hoverCss.slice(0, 400).indexOf('scale(0.96)') >= 0, 'hover 需含 scale(0.96)')
  // 美化细节：渐变多色标 + 描边高光 + 时钟图标 / 箭头样式齐备
  assert.ok(btnCss.indexOf('0.38') >= 0 && btnCss.indexOf('inset 0 2rpx 2rpx') >= 0, '按钮需有渐变描边与内高光')
  ;['.pc-history-shine', '.pc-history-icon', '.pc-history-hand--h', '.pc-history-hand--m', '.pc-history-text', '.pc-history-arrow']
    .forEach((cls) => assert.ok(INDEX_WXSS.indexOf(cls) >= 0, '回顾往期按钮缺样式 ' + cls))
}

async function testHistoryPageFiles() {
  ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
    assert.ok(fs.existsSync(path.join(ROOT, HISTORY_DIR + '.' + ext)), '缺 history.' + ext)
  })
  const app = JSON.parse(read('app.json'))
  const feature = (app.subPackages || []).find((p) => p.root === 'pkg-feature')
  assert.ok(feature && feature.pages.indexOf('pages/photo-contest/history') >= 0, 'app.json 未注册摄影往期回顾页')
  const pageList = require(path.join(ROOT, 'utils/page-list.js'))
  assert.ok(pageList.PAGE_PATH_SET['/pkg-feature/pages/photo-contest/history'], '页面清单缺摄影往期回顾')

  // 只展示摄影大赛内容：只调用期次接口，不请求普通活动
  assert.ok(HISTORY_JS.indexOf('api.getContestEditions()') >= 0)
  assert.ok(HISTORY_JS.indexOf('getActivities') < 0 && HISTORY_JS.indexOf('onActivityTap') < 0, '回顾页不得加载普通校园活动')
  assert.ok(HISTORY_WXML.indexOf('wx:for="{{visibleCards}}"') >= 0)
  assert.ok(HISTORY_WXML.indexOf('bindtap="onCardTap"') >= 0)
  assert.ok(HISTORY_WXML.indexOf('<update-dialog auto />') >= 0, '回顾页需挂更新弹窗')
  assert.ok(HISTORY_WXML.indexOf('getActivities') < 0 && HISTORY_WXML.indexOf('onActivityTap') < 0)

  // 样式参照校园活动页：同款 tab-track / act-card / 徽标 / 查看按钮 + 卡片动效共享层
  assert.ok(HISTORY_WXSS.indexOf('@import "../../../styles/card-fx.wxss"') >= 0)
  ;['.tab-track', '.tab-item', '.tab-item--active', '.act-list', '.act-card', '.act-card .fx-body', '.act-card--hover',
    '.act-cover', '.act-badge', '.badge-signing', '.badge-notStarted', '.badge-ended', '.act-title', '.act-meta',
    '.act-foot', '.act-quota', '.act-view-btn', '.act-view-btn--hover', '.act-campus-chip', '.act-joined-chip',
    '.empty-box', '.empty-text'].forEach((cls) => {
    assert.ok(HISTORY_WXSS.indexOf(cls + ' ') >= 0 || HISTORY_WXSS.indexOf(cls + ' {') >= 0 || HISTORY_WXSS.indexOf(cls + ',') >= 0, 'history.wxss 缺样式 ' + cls)
  })
  assert.ok(HISTORY_WXSS.indexOf('scale(0.96)') >= 0, '卡片 hover 需含 scale(0.96)')
  // 页面文案与 tab
  ;['全部', '已结束', '我参与的', '查看'].forEach((s) => assert.ok(HISTORY_WXML.indexOf(s) >= 0 || HISTORY_JS.indexOf(s) >= 0, '回顾页缺文案 ' + s))
  assert.ok(HISTORY_JS.indexOf('redirectTo({ url: \'/pkg-feature/pages/photo-contest/index?contestId=\' + id })') >= 0, '点击卡片应带 contestId 进入对应期次')
}

;(async () => {
  await check('A1. 回顾页行为：按期次出卡片（标题原样）、全部/已结束/我参与的筛选、点击带 contestId 跳转、不请求普通活动', testHistoryBehavior)
  await check('B1. 作品页入口：仅 editions.length > 1 显示；位于「共X件作品」左侧；渐变按钮；点击跳回顾页', testEntryButton)
  await check('B2. 回顾页接线：四件套 + 注册 + 页面清单 + 样式参照活动页 + 仅摄影数据', testHistoryPageFiles)
  console.log('photo-contest-history: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
