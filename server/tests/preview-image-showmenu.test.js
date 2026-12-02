/**
 * 图片预览长按菜单护栏（无需真机 / 无需数据库）
 *
 * 背景（2026-11-24 用户报障）：「更新说明」弹窗里的群二维码点开放大后，长按没有任何响应。
 * 根因是 wx.previewImage 的 `showmenu` **默认 false** —— 不显式打开，微信自带查看器里
 * 长按就是一点反应都没有；这不是样式问题，也不是图片问题。
 *
 * 口径：
 *   1) 全站每一处 wx.previewImage 都必须带 `showmenu: true`（谁调谁负责，不靠记性）；
 *   2) 必须用对象字面量调用，方便静态校验（不接受 wx.previewImage(opts)）；
 *   3) 需要「识别二维码」的场景仍应走 utils/qr.js 的 recognize（页面内菜单），
 *      因为原生查看器的识别能力由微信决定（见 components/update-dialog 的放大层）。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SCAN_ROOTS = ['pages', 'pkg-feature', 'pkg-post', 'pkg-admin', 'pkg-user', 'pkg-schedule', 'components', 'utils', 'custom-tab-bar']
const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '__pycache__'])
const TARGET = 'wx.previewImage('
const BACKSLASH = String.fromCharCode(92)

let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
    console.log('PASS:', message)
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

function jsFiles() {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name))
      } else if (entry.name.endsWith('.js')) {
        out.push(path.join(dir, entry.name))
      }
    }
  }
  for (const root of SCAN_ROOTS) {
    const full = path.join(ROOT, root)
    if (fs.existsSync(full)) walk(full)
  }
  return out
}

// 从 '{' 开始找匹配的 '}'（跳过字符串/注释，避免 fail: () => {} 这类嵌套把边界算错）
function objectEnd(source, start) {
  let depth = 0
  let i = start
  let quote = null
  while (i < source.length) {
    const ch = source[i]
    if (quote) {
      if (ch === BACKSLASH) { i += 2; continue }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; i += 1; continue }
    if (ch === '/' && source[i + 1] === '/') { const nl = source.indexOf('\n', i); i = nl < 0 ? source.length : nl; continue }
    if (ch === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i); i = end < 0 ? source.length : end + 2; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return -1
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length
}

function collectCalls() {
  const calls = []
  for (const file of jsFiles()) {
    const source = fs.readFileSync(file, 'utf8')
    let idx = 0
    while (true) {
      const pos = source.indexOf(TARGET, idx)
      if (pos < 0) break
      const argStart = pos + TARGET.length
      const brace = source.indexOf('{', argStart)
      const rel = path.relative(ROOT, file)
      if (brace < 0 || /^\s*[^\s{][^)]*$/m.test(source.slice(argStart, brace))) {
        calls.push({ file: rel, line: lineOf(source, pos), ok: false, reason: '不是对象字面量调用，无法静态校验' })
        idx = argStart
        continue
      }
      const end = objectEnd(source, brace)
      if (end < 0) {
        calls.push({ file: rel, line: lineOf(source, pos), ok: false, reason: '对象字面量没有闭合' })
        break
      }
      const body = source.slice(brace + 1, end)
      calls.push({
        file: rel,
        line: lineOf(source, pos),
        ok: /showmenu\s*:\s*true/.test(body),
        reason: '缺 showmenu: true（微信预览器里长按将没有任何菜单）'
      })
      idx = end + 1
    }
  }
  return calls
}

const calls = collectCalls()

check(() => {
  assert.ok(calls.length >= 40, '扫描到的 wx.previewImage 调用数量异常（' + calls.length + '），判据可能失效')
}, 'B0. 扫描到全站图片预览调用（' + calls.length + ' 处）')

check(() => {
  const bad = calls.filter((item) => !item.ok)
  assert.deepStrictEqual(
    bad.map((item) => item.file + ':' + item.line + ' ' + item.reason),
    [],
    '以下图片预览缺少 showmenu: true（用户长按会「点了没反应」）：\n  ' +
      bad.map((item) => item.file + ':' + item.line + '  ' + item.reason).join('\n  ')
  )
}, 'B1. 每处 wx.previewImage 都带 showmenu: true')

// utils/qr.js 的「预览大图」是长按菜单的二级出口，同样必须带；这里防它被改回去
check(() => {
  const qrUtil = fs.readFileSync(path.join(ROOT, 'utils', 'qr.js'), 'utf8')
  assert.ok(/wx\.previewImage\(\{[^}]*showmenu:\s*true/.test(qrUtil), 'qr.recognize 的「预览大图」必须带 showmenu: true')
}, 'B2. 长按菜单的「预览大图」出口带 showmenu')

console.log(testCount + ' tests passed.')
