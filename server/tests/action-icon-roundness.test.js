/**
 * 点赞 / 评论图标「圆润化」护栏（纯静态断言，2026-11-18）
 *
 * 用户需求：
 *   「把界面里的点赞和评论图标改得更圆润：加大轮廓与边角的圆角、线条端点与描边更柔和，
 *     并适当优化图标间距；功能、尺寸比例与整体视觉风格不变。」
 *
 * 为什么必须护栏：
 *   同一对图标以「内联 SVG data-uri」形式在 4 份样式里各存一份 ——
 *     components/post-card/post-card.wxss      （帖子卡片 .act-*）
 *     pkg-post/pages/post-detail/index.wxss             （详情页 .pa-*）
 *     pages/index/index.wxss                   （首页评论面板 .comment-sheet .pa-*、热榜 .stat-*）
 *     pkg-feature/styles/forum-ui.wxss         （评价/意见镜像层 .pa-*）
 *   过去就是「各改各的」，很容易只有列表变圆、详情还是尖角。这里用「四份逐字相同」把它钉死。
 *
 * 断言口径：
 *   A. 四份样式里的 d 完全一致（评论一枚、点赞一枚，各只能有一个值）；
 *   B. 描边态必须 stroke-linecap='round' + stroke-linejoin='round'（柔和端点与拐角）；
 *   C. 路径必须含圆弧 A / 二次曲线 Q（真圆角，而不是把尖角路径留着不动）；
 *   D. 旧的尖角路径不得回退；
 *   E. 图标与数字、图标与图标之间的间距不小于圆润化后的取值。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const FILES = [
  'components/post-card/post-card.wxss',
  'pkg-post/pages/post-detail/index.wxss',
  'pages/index/index.wxss',
  'pkg-feature/styles/forum-ui.wxss'
]

const OLD_SHARP = [
  'M21.99 4c0-1.1-.89-2-1.99-2H4c-1.1 0-2 .9-2 2v12', // 旧评论气泡（直角方框）
  'M1 21h4V9H1v12zm22-11c0-1.1' // 旧点赞大拇指（尖角）
]

let count = 0
function check(fn, msg) {
  fn()
  count += 1
  console.log('PASS:', msg)
}

/** 取出文件里所有 data-uri 内联 SVG 的 { selector, svg }，selector 为 url( 之前最近的规则头 */
function iconsOf(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const re = /url\("data:image\/svg\+xml,([^"]+)"\)/g
  const out = []
  let m
  while ((m = re.exec(src))) {
    const svg = decodeURIComponent(m[1])
    if (!/^<svg[\s\S]*<\/svg>$/.test(svg.trim())) {
      throw new Error(rel + ' 内的 data-uri 不是合法内联 SVG：' + m[1].slice(0, 60))
    }
    const head = src.slice(0, m.index)
    const brace = head.lastIndexOf('{')
    const selector = head.slice(head.lastIndexOf('}', brace) + 1, brace).trim()
    const dMatch = svg.match(/\sd='([^']+)'/)
    out.push({ selector, svg, d: dMatch ? dMatch[1] : '' })
  }
  return out
}

/** 按选择器归类：评论气泡 / 点赞大拇指 */
function kindOf(selector) {
  if (/(^|[\s.])act-comment\b|\.pa-comment\b|\.stat-comment\b/.test(selector)) return 'comment'
  if (/(^|[\s.])act-thumb\b|\.pa-thumb\b|\.stat-thumb\b|\.like-fly-core\b/.test(selector)) return 'thumb'
  return null
}

const ALL = []
FILES.forEach((rel) => {
  iconsOf(rel).forEach((icon) => {
    const kind = kindOf(icon.selector)
    if (kind) ALL.push(Object.assign({ rel, kind }, icon))
  })
})

check(() => {
  assert.ok(ALL.length >= 13, '应至少收集到 13 处点赞/评论图标，实际 ' + ALL.length)
  ;['comment', 'thumb'].forEach((kind) => {
    const rels = [...new Set(ALL.filter((i) => i.kind === kind).map((i) => i.rel))]
    FILES.forEach((rel) => {
      assert.ok(rels.indexOf(rel) >= 0, kind + ' 图标缺少来自 ' + rel + ' 的定义')
    })
  })
}, 'A1：四份样式都覆盖点赞与评论图标')

check(() => {
  ;['comment', 'thumb'].forEach((kind) => {
    const list = ALL.filter((i) => i.kind === kind)
    const ds = [...new Set(list.map((i) => i.d))]
    assert.strictEqual(
      ds.length,
      1,
      kind + ' 图标在四份样式里的路径必须逐字一致，当前出现 ' + ds.length + ' 种写法：\n' + ds.join('\n')
    )
    assert.ok(ds[0] && ds[0].length > 40, kind + ' 图标的 d 不应为空')
  })
}, 'A2：评论 / 点赞图标在四份样式里路径完全一致（改一处必须全改）')

check(() => {
  ALL.filter((i) => /fill='none'/.test(i.svg)).forEach((i) => {
    assert.ok(/stroke-linecap='round'/.test(i.svg), i.rel + ' 的 ' + i.selector + ' 缺少圆头线端（stroke-linecap=round）')
    assert.ok(/stroke-linejoin='round'/.test(i.svg), i.rel + ' 的 ' + i.selector + ' 缺少圆角拐点（stroke-linejoin=round）')
  })
}, 'B1：描边态统一圆头端点 + 圆角拐点')

check(() => {
  ;['comment', 'thumb'].forEach((kind) => {
    const d = ALL.filter((i) => i.kind === kind)[0].d
    const arcs = (d.match(/A/g) || []).length
    const quads = (d.match(/Q/g) || []).length
    assert.ok(arcs >= 2, kind + ' 图标应使用圆弧（A）做圆角，当前 ' + arcs + ' 处')
    assert.ok(quads >= 1, kind + ' 图标应使用二次曲线（Q）收尾/过渡，当前 ' + quads + ' 处')
  })
}, 'C1：两枚图标都用圆弧与二次曲线做出真圆角（不是尖角路径）')

check(() => {
  FILES.forEach((rel) => {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    OLD_SHARP.forEach((frag) => {
      assert.ok(src.indexOf(frag) < 0, rel + ' 仍残留旧的尖角图标路径：' + frag.slice(0, 24))
    })
  })
}, 'D1：旧的尖角路径不得回退')

/** 取选择器里 gap 的 rpx 值 */
function gapOf(rel, selector) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const lines = src.split('\n')
  for (const line of lines) {
    const brace = line.indexOf('{')
    if (brace < 0) continue
    if (line.slice(0, brace).trim() !== selector) continue
    const m = line.slice(brace).match(/gap:\s*(\d+)rpx/)
    return m ? Number(m[1]) : null
  }
  return null
}

check(() => {
  const pairs = [
    ['components/post-card/post-card.wxss', '.footer-action', 6],
    ['components/post-card/post-card.wxss', '.footer-actions', 18],
    ['pkg-feature/styles/forum-ui.wxss', '.footer-action', 6],
    ['pkg-feature/styles/forum-ui.wxss', '.footer-actions', 18],
    ['pkg-post/pages/post-detail/index.wxss', '.post-action', 6],
    ['pkg-post/pages/post-detail/index.wxss', '.post-action-group', 18]
  ]
  pairs.forEach(([rel, sel, min]) => {
    const gap = gapOf(rel, sel)
    assert.ok(gap !== null, rel + ' 找不到 ' + sel + ' 的 gap')
    assert.ok(gap >= min, rel + ' 的 ' + sel + ' 间距应 ≥ ' + min + 'rpx（圆润图标需要留呼吸），当前 ' + gap + 'rpx')
  })
  // 卡片与详情、论坛与评价镜像层必须同值，避免「列表松、详情紧」
  assert.strictEqual(gapOf('components/post-card/post-card.wxss', '.footer-action'), gapOf('pkg-feature/styles/forum-ui.wxss', '.footer-action'), '卡片与 forum-ui 的图标—数字间距必须一致')
  assert.strictEqual(gapOf('components/post-card/post-card.wxss', '.footer-actions'), gapOf('pkg-feature/styles/forum-ui.wxss', '.footer-actions'), '卡片与 forum-ui 的动作间距必须一致')
}, 'E1：图标间距已放宽且四处口径一致')

check(() => {
  // 点赞飘起的小图标不另存一份 SVG：模板给它挂上 act-thumb/pa-thumb + on，直接复用实心大拇指。
  // 主包余量只剩 ~200KB，这里顺手把「别再复制一份路径」也钉住。
  const pairs = [
    ['components/post-card/post-card.wxml', /class="like-fly-core act-thumb on"/, 'components/post-card/post-card.wxss', '.like-fly-core'],
    ['pkg-post/pages/post-detail/index.wxml', /class="like-fly-core pa-thumb on"/, 'pkg-post/pages/post-detail/index.wxss', '.like-fly-core']
  ]
  pairs.forEach(([wxml, re, wxss, sel]) => {
    assert.ok(re.test(read(wxml)), wxml + ' 的飘心节点必须复用图标类（class="like-fly-core …-thumb on"）')
    const block = fs.readFileSync(path.join(ROOT, wxss), 'utf8').match(/\.like-fly-core\s*\{[^}]*\}/)
    assert.ok(block, wxss + ' 缺少 .like-fly-core 规则')
    assert.ok(block[0].indexOf('background-image') < 0, wxss + ' 的 .like-fly-core 不应再自带一份 background-image（复用 .act-thumb.on / .pa-thumb.on）')
  })
}, 'F1：点赞飘起图标复用实心大拇指，不再重复存一份 SVG')

console.log('action-icon-roundness.test.js OK — ' + count + ' 项断言通过')
