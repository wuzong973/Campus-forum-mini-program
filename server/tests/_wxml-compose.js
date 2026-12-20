/**
 * 测试用 WXML 组合器（2026-12-17）
 *
 * 评论相关 WXML 抽到共享模板 templates/comment-shared.wxml 后，静态护栏测试需要同时看到
 * 「页面自身 + import 的模板内容」才能继续断言原有评论结构。
 * 本模块把 <import src="..."> 指向的 <template name="x"> 收集起来，再把页面里的
 * <template is="x" ... /> 原位替换成模板内容（仅拼接文本，不执行 WXML 语义）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')

function composeWxml(rel) {
  const absPage = path.join(ROOT, rel)
  let src = fs.readFileSync(absPage, 'utf8')
  const templates = {}
  const importRe = /<import\s+src=["']([^"']+)["']\s*\/?>/g
  let m
  while ((m = importRe.exec(src))) {
    const absTpl = path.resolve(path.dirname(absPage), m[1])
    const candidates = [absTpl, absTpl + '.wxml']
    const hit = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
    if (!hit) continue
    const tplSrc = fs.readFileSync(hit, 'utf8')
    const tplRe = /<template\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/template>/g
    let t
    while ((t = tplRe.exec(tplSrc))) templates[t[1]] = t[2]
  }
  return src.replace(/<template\s+is=["']([^"']+)["'][^>]*\/>/g, (full, name) => (
    templates[name] !== undefined ? templates[name] : full
  ))
}

module.exports = { composeWxml }
