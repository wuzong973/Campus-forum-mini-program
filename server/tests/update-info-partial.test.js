/**
 * 「只改头衔/设置」的 PUT /user/info 回归（2026-11-27 线上复现）
 *
 * 现场：
 *   1) 经验等级页点头衔，toast 提示成功，但经验一路涨（15 级涨到 30 级）——
 *      根因是 awardExp 对 once 动作把 undefined 当上限比较（`count > undefined` 恒 false），
 *      每次 PUT 都再发一次 profile_complete +20；线上 exp_daily 里某用户 count 已 585。
 *   2) 修 once 判定时又引入一个新崩溃：`const [[beforeProfile]] = cond ? query : [null]`，
 *      [null] 解构会抛 "null is not iterable"，导致「只改头衔/颜色/开关」的请求全部 500。
 *
 * 本文件守住三点：
 *   A. once 动作必须有明确的 cap（不能拿 undefined 比较）；
 *   B. updateInfo 只有真的改了资料字段才查旧值/尝试发经验；
 *   C. 不允许再出现 `: [null]` 解构写法。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const stripComments = (src) => src.split('\n').map((line) => {
  const i = line.indexOf('//')
  return i >= 0 ? line.slice(0, i) : line
}).join('\n')

const expService = stripComments(read('services/expService.js'))
const userController = stripComments(read('controllers/userController.js'))

// A. once 的 cap 必须显式（历史上 undefined 比较导致无限重发）
assert.match(
  expService,
  /const cap = rule\.once \? 1 : rule\.dailyCap/,
  'once 动作必须用 cap=1，不能直接拿 rule.dailyCap（undefined）比较'
)
assert.match(expService, /if \(!counter \|\| Number\(counter\.count\) > cap\) return empty/, '超限判定必须与 cap 比较')

// B. 只在资料字段变动时才尝试发「首次完善资料」经验
const updateBlock = userController.slice(
  userController.indexOf('exports.updateInfo'),
  userController.indexOf('exports.updatePhone')
)
assert.match(
  updateBlock,
  /const profileFieldsTouched = \["nickName", "avatarUrl", "campus"\]\.some/,
  'updateInfo 必须区分「资料字段」与「头衔/开关字段」'
)
assert.match(
  updateBlock,
  /if \(profileFieldsTouched && !profileCompleted\(beforeProfile\)\)/,
  '只有资料字段变动时才允许尝试发放 profile_complete'
)

// C. 禁止 `: [null]` 解构写法（会抛 null is not iterable，整条 PUT 500）
assert.ok(
  updateBlock.indexOf(': [null]') < 0,
  'updateInfo 不允许用 `: [null]` 解构旧资料（null 不可迭代，只改头衔的请求会全 500）'
)
assert.match(
  updateBlock,
  /let beforeProfile = null;?\s*\n\s*if \(profileFieldsTouched\)/,
  '旧资料应先声明为 null，再在需要时查询赋值'
)

console.log('update-info-partial: 全部通过')
