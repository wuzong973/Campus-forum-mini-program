/**
 * 分身帖「左侧竖色条」护栏（静态断言，无需真机）
 *
 * 需求（2026-11-21 参考图）：列表卡片里**只有分身发布的帖子**左侧带一条竖色条，
 * 普通帖不加；只作用于 components/post-card（首页 / 热榜 / 我的帖子 / 搜索 / 评价列表共用）。
 *
 * 两个容易改坏的点：
 *   1) 用 `border-left` 实现 → 卡片内容整体右移，同屏里分身卡与普通卡内文左右不齐；
 *   2) 色条圆角与卡片圆角脱钩 → 卡片改圆角后，色条左端会戳出圆角外面。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const WXML = read('components/post-card/post-card.wxml')
const WXSS = read('components/post-card/post-card.wxss')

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

function ruleOf(src, sel) {
  const lines = src.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const brace = lines[i].indexOf('{')
    if (brace < 0) continue
    const sels = lines[i].slice(0, brace).split(',').map((x) => x.trim())
    if (sels.indexOf(sel) < 0) continue
    let body = lines[i].slice(brace + 1)
    let depth = 1
    while (depth > 0 && i + 1 < lines.length) {
      i += 1
      const line = lines[i]
      for (const ch of line) {
        if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
      }
      if (depth === 0) body += '\n' + line.slice(0, line.lastIndexOf('}'))
      else body += '\n' + line
    }
    return body
  }
  return null
}

function decl(block, prop) {
  if (!block) return null
  const parts = block.split(';')
  for (const part of parts) {
    const at = part.indexOf(':')
    if (at < 0) continue
    if (part.slice(0, at).trim() !== prop) continue
    return part.slice(at + 1).replace(/\/\*[\s\S]*?\*\//g, '').trim()
  }
  return null
}

// ===== A. 只有分身帖挂 is-anon =====
check(() => {
  const root = /<view class="post-card([^"]*)"\s+bindtap="onTap">/.exec(WXML)
  assert.ok(root, '找不到卡片根节点')
  assert.ok(/\{\{post\.isAnonymous \? 'is-anon' : ''\}\}/.test(root[1]),
    'is-anon 必须由 post.isAnonymous 控制（普通帖不得带色条）')
}, 'A. 分身帖才挂 is-anon')

// ===== B. 用背景渐变绘制：不用 border-left（会顶动内容），也不用伪元素（盖不住圆角） =====
check(() => {
  const base = ruleOf(WXSS, '.post-card')
  assert.ok(base, '缺少 .post-card 规则')
  assert.strictEqual(decl(base, 'border-left'), null, '不能用 border-left（会让分身卡内容整体右移）')

  // 伪元素方案在圆角卡片上必然漏角（内缩就留缺口、不内缩就戳出去）→ 必须用背景渐变
  assert.strictEqual(ruleOf(WXSS, '.post-card.is-anon::before'), null,
    '不得再用伪元素画色条（盖不住左上/左下圆角），应改用背景渐变')

  const anon = ruleOf(WXSS, '.post-card.is-anon')
  assert.ok(anon, '缺少 .post-card.is-anon 规则')
  const bg = decl(anon, 'background') || ''
  assert.ok(/^linear-gradient\(/.test(bg), '色条必须用背景渐变绘制（才会被 border-radius 裁切）')
  assert.ok(/#c9d8ee 0(px|rpx)?, #c9d8ee 8rpx/.test(bg), '色条颜色 #c9d8ee、宽度 8rpx（当前 ' + bg + '）')
  assert.ok(/#ffffff 8rpx/.test(bg), '色条右侧必须接回卡片白底')

  // 按压态要保留同款渐变，否则一按色条就没了
  const active = decl(ruleOf(WXSS, '.post-card.is-anon:active'), 'background') || ''
  assert.ok(/#c9d8ee 0(px|rpx)?, #c9d8ee 8rpx/.test(active), '按压态必须保留同款色条（当前 ' + active + '）')
}, 'B. 背景渐变绘制，覆盖四角')

// ===== C. 色条参数集中在渐变的两个 stop 上，别再引入内缩/圆角变量 =====
// 注意：ruleOf 对「单行规则」会连带吞掉后面的行（花括号配平的副作用），
// 这里要判「某属性不存在」，必须只看规则所在的那一行，不能整块扫。
check(() => {
  const line = WXSS.split('\n').filter((l) => l.trim().indexOf('.post-card.is-anon {') === 0)[0]
  assert.ok(line, '找不到 .post-card.is-anon 单行规则')
  assert.ok(line.indexOf('top:') < 0, '渐变方案不需要 top 内缩（有内缩就说明又改回伪元素了）')
  assert.ok(line.indexOf('bottom:') < 0, '渐变方案不需要 bottom 内缩')
  assert.ok(line.indexOf('border-radius:') < 0, '渐变的圆角由卡片自身 border-radius 决定，不要再单独给')
}, 'C. 色条不再依赖内缩与额外圆角')

// ===== D. 帖子详情页同款：同一套取值，且两处必须完全一致 =====
// 卡片在 components/post-card（主包组件），详情页在 pkg-post，分包页面无法 @import 组件样式，
// 只能镜像一份 —— 两边一旦漂移，同一个帖在列表和详情页的观感就不一样了。
check(() => {
  const detailWxml = read('pkg-post/pages/post-detail/index.wxml')
  const detailWxss = read('pkg-post/pages/post-detail/index.wxss')
  const root = /<view class="post-detail([^"]*)">/.exec(detailWxml)
  assert.ok(root, '详情页找不到 .post-detail 容器')
  assert.ok(/\{\{post\.isAnonymous \? 'is-anon' : ''\}\}/.test(root[1]), '详情页的 is-anon 也必须由 post.isAnonymous 控制')

  assert.strictEqual(ruleOf(detailWxss, '.post-detail.is-anon::before'), null,
    '详情页也不得用伪元素画色条')
  const detailAnon = ruleOf(detailWxss, '.post-detail.is-anon')
  assert.ok(detailAnon, '详情页缺少 .post-detail.is-anon 规则')
  assert.strictEqual(decl(detailAnon, 'background'), decl(ruleOf(WXSS, '.post-card.is-anon'), 'background'),
    '详情页色条的 background 必须与卡片完全一致')
}, 'D. 详情页同款色条且与卡片取值一致')

console.log(testCount + ' tests passed.')
