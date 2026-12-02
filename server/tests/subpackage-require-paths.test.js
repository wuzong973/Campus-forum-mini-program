/**
 * 分包迁移护栏：页面搬到分包后，相对引用不能少写层级。
 *
 * 背景（2026-11-18 迁移遗留）：`pkg-user/pages/message-detail/index.js` 从主包
 * `pages/message-detail/` 迁到二级分包后，`require('../../utils/request')` 少写了一级
 * （应为 `../../../utils/request`），解析到不存在的 `pkg-user/utils/`。
 * 小程序不会在编译期报错，只有真正点进该页时才抛 `module not found` → 整页白屏，
 * 而 `local-imports.test.js` 只查模块导出、查不到这种路径层级错误。
 *
 * 这里对全部页面/组件做静态解析：
 *   1. js 里所有相对 `require('./...' | '../...')` 必须能落到文件（或 .js / index.js）；
 *   2. wxml 的 `<import>/<include src>` 必须存在；
 *   3. wxml 里相对路径的 `src/poster`（本地图片）必须存在。
 * 任何一条不满足都会 exit 1，并打印具体文件与缺失目标。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))

const pages = []
;(app.pages || []).forEach((p) => pages.push(p))
;(app.subPackages || []).forEach((sp) => (sp.pages || []).forEach((p) => pages.push(sp.root + '/' + p)))

function walk(dir, out, exts) {
  let list = []
  try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  list.forEach((ent) => {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) return
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full, out, exts)
    else if (exts.some((x) => ent.name.endsWith(x))) out.push(full)
  })
  return out
}

const files = []
;['pages', 'pkg-post', 'pkg-user', 'pkg-feature', 'pkg-schedule', 'pkg-admin', 'components'].forEach((d) => {
  const full = path.join(ROOT, d)
  if (fs.existsSync(full)) walk(full, files, ['.js', '.wxml'])
})

const rel = (f) => f.replace(ROOT + path.sep, '').split(path.sep).join('/')
const problems = []

files.forEach((file) => {
  const src = fs.readFileSync(file, 'utf8')
  const dir = path.dirname(file)

  if (file.endsWith('.js')) {
    const re = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g
    let m
    while ((m = re.exec(src))) {
      const base = path.resolve(dir, m[1])
      const ok = fs.existsSync(base) || fs.existsSync(base + '.js') || fs.existsSync(path.join(base, 'index.js'))
      if (!ok) problems.push(rel(file) + ' 的 require("' + m[1] + '") 找不到文件')
    }
  }

  if (file.endsWith('.wxml')) {
    const impRe = /(?:<import|<include)[^>]*src\s*=\s*["']([^"']+)["']/g
    let im
    while ((im = impRe.exec(src))) {
      const base = path.resolve(dir, im[1])
      if (!fs.existsSync(base) && !fs.existsSync(base + '.wxml')) {
        problems.push(rel(file) + ' 的 import/include "' + im[1] + '" 找不到文件')
      }
    }
    const assetRe = /(?:src|poster)\s*=\s*"(\.{1,2}\/[^"{}]+)"/g
    let am
    while ((am = assetRe.exec(src))) {
      if (!fs.existsSync(path.resolve(dir, am[1]))) {
        problems.push(rel(file) + ' 引用的本地资源 "' + am[1] + '" 不存在')
      }
    }
  }
})

assert.ok(files.length > 100, '扫描到的页面/组件文件过少，路径可能不对：' + files.length)
assert.deepStrictEqual(problems, [], '分包相对引用存在断链：\n' + problems.join('\n'))

console.log('subpackage-require-paths: ' + files.length + ' 个文件引用全部可达')
