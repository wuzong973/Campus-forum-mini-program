/**
 * 「标记用了、样式没了」护栏（静态扫描，无需真机）
 *
 * 背景（2026-11-18 线上问题）：
 *   评价/意见模块改版时，意见卡的 `.card-more` / `.card-more-icon` 样式随旧卡片块一起被删，
 *   但 WXML 里仍保留 `<image class="card-more-icon" src=".../more.png">`。
 *   小程序 `<image>` 没有宽高时会退回**默认 320×240**，于是「…」图标被放大成三个灰色八角点，
 *   整行被撑成 240rpx 高、昵称与标签被挤成一条 —— 截图看起来像「头衔错位」。
 *
 *   这类问题编译不报错、真机才看得出，因此用静态扫描固化：
 *   三个页面的 WXML 里出现的每一个静态类名，必须在
 *   「页面自己的 wxss / pkg-feature 共享层 / app.wxss 全局样式」中至少有一处定义。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const PAGES = [
  { name: '评价列表', wxml: 'pkg-feature/pages/review/list.wxml', wxss: 'pkg-feature/pages/review/list.wxss' },
  { name: '评价详情', wxml: 'pkg-feature/pages/review/target.wxml', wxss: 'pkg-feature/pages/review/target.wxss' },
  { name: '意见', wxml: 'pkg-feature/pages/feedback/index.wxml', wxss: 'pkg-feature/pages/feedback/index.wxss' }
]

const GLOBAL_POOL = ['app.wxss', 'pkg-feature/styles/forum-ui.wxss']

let count = 0
function check(fn, msg) {
  try {
    fn()
    count += 1
    console.log('PASS:', msg)
  } catch (err) {
    console.error('FAILED:', msg || err.message)
    throw err
  }
}

/** 从 CSS 里收集所有类名 */
function classesOf(css) {
  const set = new Set()
  const re = /\.(-?[A-Za-z_][\w-]*)/g
  let m
  while ((m = re.exec(css))) set.add(m[1])
  return set
}

/** 从 WXML 里收集静态类名（含 {{}} 的整段跳过，动态拼接的无法静态判定） */
function usedClasses(wxml) {
  const used = new Set()
  const re = /class="([^"]*)"/g
  let m
  while ((m = re.exec(wxml))) {
    const raw = m[1].trim()
    if (!raw || raw.indexOf('{{') > -1) continue
    raw.split(/\s+/).forEach((token) => {
      if (token) used.add(token)
    })
  }
  return used
}

const globalDefined = new Set()
GLOBAL_POOL.forEach((rel) => classesOf(read(rel)).forEach((c) => globalDefined.add(c)))

PAGES.forEach((page) => {
  check(() => {
    const defined = new Set(globalDefined)
    classesOf(read(page.wxss)).forEach((c) => defined.add(c))
    const used = usedClasses(read(page.wxml))
    const missing = Array.from(used).filter((c) => !defined.has(c)).sort()
    assert.deepStrictEqual(missing, [],
      page.name + '页存在「WXML 用了但没有任何样式定义」的类名（<image> 会退回 320×240）：' + missing.join(', '))
  }, 'A. ' + page.name + '页的类名都有样式定义')
})

check(() => {
  // 直接锁住本次事故点：意见卡的「…」图标必须有明确尺寸
  const wxss = read('pkg-feature/pages/feedback/index.wxss')
  assert.ok(/\.card-more-icon\s*\{[^}]*width:\s*32rpx/.test(wxss), '.card-more-icon 必须显式给宽度（否则 <image> 默认 320×240）')
  assert.ok(/\.card-more-icon\s*\{[^}]*height:\s*32rpx/.test(wxss), '.card-more-icon 必须显式给高度')
  const wxml = read('pkg-feature/pages/feedback/index.wxml')
  assert.ok(wxml.indexOf('card-more-icon') > -1, '意见卡仍保留右上角管理入口')
}, 'B. 意见卡「…」图标尺寸护栏')

check(() => {
  // <image> 必须有尺寸来源：要么自己带 class（样式里定宽高），
  // 要么由 `.upload-item image {}` 这类后代选择器兜住 —— 否则微信按 320×240 渲染（本次事故成因）
  PAGES.forEach((page) => {
    const wxss = read(page.wxss)
    const wxml = read(page.wxml)
    const uploadStyled = /\.upload-item\s+image\s*\{/.test(wxss)
    const re = /<image\b([^>]*)>/g
    let m
    while ((m = re.exec(wxml))) {
      const attrs = m[1]
      if (attrs.indexOf('class=') > -1) continue
      if (uploadStyled && attrs.indexOf('src="{{item}}"') > -1) continue
      assert.fail(page.name + '页存在没有 class、也没有祖先兜住尺寸的 <image>（小程序默认 320×240）：' + m[0].slice(0, 80))
    }
  })
}, 'C. 页面里的 <image> 都有尺寸来源')

console.log(count + ' tests passed.')
process.exit(0)
