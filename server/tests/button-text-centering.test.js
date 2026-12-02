const assert = require('assert')
const fs = require('fs')
const path = require('path')
const cheerio = require('cheerio')

const ROOT = path.join(__dirname, '..', '..')
const DIRS = ['pages', 'pkg-admin', 'pkg-feature', 'pkg-post', 'pkg-schedule', 'pkg-user', 'components', 'custom-tab-bar']
const SKIP_DIRS = new Set(['node_modules', '.git'])

function walk(dir, extension, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file, extension, files)
    else if (file.endsWith(extension)) files.push(file)
  }
  return files
}

function parseRules(file, sourceRank = 0) {
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  let order = 0
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectorText = match[1].trim()
    if (!selectorText || selectorText.startsWith('@')) continue
    const declarations = {}
    for (const declaration of match[2].split(';')) {
      const colon = declaration.indexOf(':')
      if (colon < 0) continue
      const key = declaration.slice(0, colon).trim().toLowerCase()
      const value = declaration.slice(colon + 1).trim()
      if (key && value) declarations[key] = value
    }
    for (const selector of selectorText.split(',')) {
      const value = selector.trim()
      if (!value || value.includes('::') || /:(?:active|hover|focus|visited|link)\b/.test(value)) continue
      const specificity = (value.match(/#[\w-]+/g) || []).length * 100
        + (value.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length * 10
        + (value.match(/(?:^|[\s>+~])(?:button|view|text)\b/g) || []).length
      rules.push({ selector: value, declarations, specificity, order: sourceRank * 100000 + order++ })
    }
  }
  return rules
}

function computedStyle($, element, rules) {
  const style = {}
  const matches = rules
    .filter(rule => {
      try { return $(element).is(rule.selector) } catch { return false }
    })
    .sort((a, b) => a.specificity - b.specificity || a.order - b.order)
  for (const rule of matches) Object.assign(style, rule.declarations)
  return style
}

function numericLength(value) {
  const match = String(value || '').trim().match(/^(-?\d+(?:\.\d+)?)rpx$/)
  return match ? Number(match[1]) : null
}

function horizontalPadding(style) {
  const parts = String(style.padding || '').split(/\s+/).filter(Boolean)
  const shorthandLeft = parts[3] || parts[1] || parts[0] || '0'
  const shorthandRight = parts[1] || parts[0] || '0'
  return [style['padding-left'] || shorthandLeft, style['padding-right'] || shorthandRight]
}

function centeringProblem(style, requireFlex) {
  const display = String(style.display || '').toLowerCase()
  const align = String(style['align-items'] || '').toLowerCase()
  const justify = String(style['justify-content'] || '').toLowerCase()
  const flexCentered = (display === 'flex' || display === 'inline-flex')
    && align === 'center' && justify === 'center'
  const textAlign = String(style['text-align'] || '').toLowerCase()
  const intentionallySideAligned = textAlign === 'left' || textAlign === 'right'
  const height = numericLength(style.height)
  const lineHeight = numericLength(style['line-height'])
  const lineBoxCentered = !intentionallySideAligned && (!textAlign || textAlign === 'center')
    && height !== null && lineHeight !== null && height === lineHeight
  const nativeDefaultCentered = !requireFlex && !intentionallySideAligned
    && !display && !textAlign && height === null && lineHeight === null
  if (!flexCentered && !lineBoxCentered && !nativeDefaultCentered && !intentionallySideAligned) {
    return '缺少 display:flex + align-items:center + justify-content:center，或等值 height/line-height + text-align:center'
  }
  if (requireFlex && !flexCentered) return 'loading 图标与文字必须使用 flex 双轴居中，不能依赖行高基线'
  const [left, right] = horizontalPadding(style)
  if (numericLength(left) !== numericLength(right)) return '按钮左右内边距不对称，文字会偏离视觉中心'
  return ''
}

const appRules = parseRules(path.join(ROOT, 'app.wxss'))
const offenders = []
let buttonCount = 0
let loadingCount = 0

for (const dir of DIRS) {
  for (const wxmlFile of walk(path.join(ROOT, dir), '.wxml')) {
    const rel = path.relative(ROOT, wxmlFile).split(path.sep).join('/')
    const $ = cheerio.load(fs.readFileSync(wxmlFile, 'utf8'), { xmlMode: true })
    const wxssFile = wxmlFile.replace(/\.wxml$/, '.wxss')
    const rules = appRules.concat(fs.existsSync(wxssFile) ? parseRules(wxssFile, 1) : [])
    $('button').each((_, element) => {
      buttonCount++
      const loading = Object.prototype.hasOwnProperty.call(element.attribs, 'loading')
      if (loading) loadingCount++
      const classValue = (element.attribs.class || '').replace(/\{\{[\s\S]*?\}\}/g, ' ')
      const style = computedStyle($, element, rules)
      const problem = centeringProblem(style, loading)
      if (problem) offenders.push(`${rel}:${element.startIndex + 1} class="${classValue.trim()}"${loading ? ' loading' : ''} -> ${problem}`)
    })
  }
}

const symbolCases = [
  ['custom-tab-bar/index.wxml', 'custom-tab-bar/index.wxss', '.publish-button'],
  ['components/avatar-sheet/index.wxml', 'components/avatar-sheet/index.wxss', '.anon-sheet-close'],
  ['components/post-card/post-card.wxml', 'components/post-card/post-card.wxss', '.anon-sheet-close']
]
for (const [wxmlRel, wxssRel, selector] of symbolCases) {
  const $ = cheerio.load(fs.readFileSync(path.join(ROOT, wxmlRel), 'utf8'), { xmlMode: true })
  const element = $(selector).first()
  assert.ok(element.length, `${wxmlRel} 缺少 ${selector}`)
  const style = computedStyle($, element[0], appRules.concat(parseRules(path.join(ROOT, wxssRel), 1)))
  const problem = centeringProblem(style, true)
  if (problem) offenders.push(`${wxmlRel} ${selector} -> ${problem}`)
}

assert.ok(buttonCount > 150, `原生按钮扫描范围异常：${buttonCount}`)
assert.ok(loadingCount >= 35, `loading 按钮扫描范围异常：${loadingCount}`)
assert.deepStrictEqual(offenders, [], `按钮文字居中检查失败：\n${offenders.join('\n')}`)
console.log(`button text centering guard passed. (${buttonCount} buttons, ${loadingCount} loading buttons, ${symbolCases.length} symbol controls)`)
