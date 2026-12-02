/**
 * 2026-11-23 全站口径：**身份标识在前，头衔在后**。
 *
 * 反例（用户截图）：`广轻观察 [社区新星] [官方]` —— 头衔跑到「官方」前面了。
 * 正确：`广轻观察 [官方] [社区新星]`（作者/官方/认证标签 → 头衔芯片 → 时间）。
 *
 * 扫描方式：以「昵称」为行起点切行（昵称是每行唯一稳定的起点），
 * 在每一行内比较「身份标识」与「头衔芯片」的下标，标识必须更靠前。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const FILES = [
  'components/post-card/post-card.wxml',
  'pkg-post/pages/post-detail/index.wxml',
  'pages/index/index.wxml',
  'pkg-feature/pages/review/target.wxml',
  'pkg-feature/pages/feedback/index.wxml',
]

// 行起点：评论昵称 / 帖子昵称（「我的」页的 name-nick 不在扫描范围内）
const ROW_START = /(?=<text class="(?:comment-nick|post-nick)")/g
// 头衔芯片（2026-11-25c 起统一是 <title-chip> 组件，等级头衔的 class 在组件内部）；
// 排除「我的」页的 name-level-chip（那是 Lv 标记）与筛选栏的 level-chip--active
const TITLE_CHIP = /<title-chip\b|class="(?:post-)?level-chip"/
const IDENTITY = [
  ['作者/官方徽标', /class="(?:author-comment-label|post-anonymous-label)/],
  ['认证标签', /class="(?:comment-cert|post-cert-label)"/],
]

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

function rowsOf(content) {
  return content.split(ROW_START).slice(1)
}

const scanned = []

FILES.forEach((file) => {
  const content = read(file)
  const rows = rowsOf(content)

  check(() => {
    assert.ok(rows.length > 0, file + '：一行都没切出来，判据失效（昵称标记是否改了？）')
  }, file + ' 行切分')

  rows.forEach((row, i) => {
    const titleMatch = row.match(TITLE_CHIP)
    if (!titleMatch) return
    IDENTITY.forEach(([name, re]) => {
      const m = row.match(re)
      if (!m) return
      scanned.push(file + '#' + i)
      check(() => {
        assert.ok(m.index < titleMatch.index,
          file + ' 第 ' + (i + 1) + ' 行：' + name + ' 必须排在头衔芯片之前（当前头衔在前）')
      }, file + ' 顺序')
    })
  })
})

check(() => {
  assert.ok(scanned.length >= 6,
    '只扫描到 ' + scanned.length + ' 处「标识 + 头衔」同行，判据可能已失效（期望 ≥ 6）')
}, '扫描样本量')

// 截图里那一处：评价页必须「认证标签 → 头衔」
check(() => {
  const review = read('pkg-feature/pages/review/target.wxml')
  const row = rowsOf(review).find((r) => /<title-chip[^>]*level="\{\{item\.authorLevel\}\}"/.test(r) || /\{\{item\.authorLevel\.color\}\}/.test(r)) || ''
  assert.ok(row, '评价页找不到顶层评价行')
  const cert = row.indexOf('class="comment-cert"')
  const chip = row.search(TITLE_CHIP)
  assert.ok(cert > -1 && chip > -1 && cert < chip, '评价页：官方（comment-cert）必须排在头衔芯片之前')
}, '评价页 官方→头衔')

check(() => {
  // 帖子卡片 / 详情页头部：认证标签同样要在头衔之前
  ;['components/post-card/post-card.wxml', 'pkg-post/pages/post-detail/index.wxml'].forEach((file) => {
    const row = rowsOf(read(file)).find((r) => /post-cert-label/.test(r)) || ''
    assert.ok(row, file + '：找不到帖子头部行')
    const cert = row.indexOf('post-cert-label')
    const chip = row.search(TITLE_CHIP)
    assert.ok(cert > -1 && chip > -1 && cert < chip, file + '：认证标签必须排在头衔芯片之前')
  })
}, '帖子头部 认证→头衔')

console.log(testCount + ' tests passed.（扫描 ' + scanned.length + ' 处同行标识）')
