/**
 * 限定头衔与等级头衔「互斥佩戴」回归（2026-11-27 用户录屏反馈）
 *
 * 现场（录屏）：
 *   用户点「限定头衔 → 开服玩家」佩戴，toast 提示「已佩戴「开服玩家」」，
 *   但「已解锁」里的等级头衔（13 级/29 级）仍然挂着绿色勾，
 *   限定头衔本身也没有任何佩戴标记 —— 看起来像没生效，用户会反复点，
 *   第二次点又变成取消佩戴，来回抖动。
 *
 * 根因：
 *   1. exp-detail 回传的 displayTitleLevel 只由 sys_user.display_title_level 决定，
 *      没考虑「当前佩戴的是限定头衔」→ 前端 buildTitles 仍把旧等级头衔标成 worn；
 *   2. updateInfo 佩戴等级头衔时不写 display_custom_title_id = NULL，
 *      而展示层 levelFields 是 custom 优先 → 点了等级头衔看起来没反应；
 *   3. 前端本地翻转只改了 customTitles，没有同步摘掉等级头衔的勾。
 *
 * 覆盖：服务端两处互斥口径 + 前端两处本地同步 + 兜底。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
// 断言前先剥掉行注释：否则把调用注释掉（// fields.push(...)）依然能匹配到字符串，
// 护栏就变成了摆设 —— 本文件的反向验证专门盯着这一点。
const stripComments = (src) => src.split('\n').map((line) => {
  const i = line.indexOf('//')
  return i >= 0 ? line.slice(0, i) : line
}).join('\n')

// ===== 服务端 =====
const server = stripComments(read('server/controllers/userController.js'))

assert.match(
  server,
  /displayTitleLevel: customWorn \? null : wornTitleLevelOf\(/,
  'exp-detail 佩戴限定头衔时必须回 displayTitleLevel=null（否则等级头衔仍亮勾）'
)

// 佩戴等级头衔时要顺手清掉限定头衔（互斥写入）；只看 displayCustomTitleId 分支之前的代码块
const pickTitleBlock = server.slice(
  server.indexOf('if (displayTitleLevel !== undefined)'),
  server.indexOf('if (displayTitleColor !== undefined)')
)
assert.match(
  pickTitleBlock,
  /fields\.push\("display_custom_title_id = NULL"\)/,
  'updateInfo 佩戴等级头衔时必须同时把 display_custom_title_id 置空（否则展示层仍按限定头衔优先，点了没反应）'
)

// ===== 前端 =====
const page = stripComments(read('pkg-user/pages/exp-level/index.js'))

assert.match(
  page,
  /const wornTitleLevel = d\.displayCustomTitleId \? null : titleMeta\.wornTitleLevel\(/,
  '经验等级页加载时，佩戴了限定头衔就不能再点亮等级头衔'
)

const customTap = page.slice(
  page.indexOf('onCustomTitleTap(e)'),
  page.indexOf('onColorTap(e)')
)
assert.match(
  customTap,
  /if \(value\) \{[\s\S]{0,160}wornTitleLevel = null/,
  '点限定头衔佩戴后，本地要立即把等级头衔的佩戴态摘掉（不等重拉）'
)
assert.match(
  customTap,
  /titles = this\.data\.titles\.map\(\(t\) => Object\.assign\(\{\}, t, \{ worn: false \}\)\)/,
  '点限定头衔佩戴后，本地要清掉等级头衔列表的 worn 标记'
)

const titleTap = page.slice(
  page.indexOf('onTitleTap(e)'),
  page.indexOf('openRedeem()')
)
assert.match(
  titleTap,
  /if \(value\) \{[\s\S]{0,160}customTitles: this\.data\.customTitles\.map/,
  '点等级头衔佩戴后，本地要摘掉限定头衔的勾（服务端已互斥写入）'
)
assert.match(
  titleTap,
  /customTitle: null/,
  '点等级头衔佩戴后，本地缓存要清掉 customTitle（否则发帖/评论的乐观上屏仍是渐变芯片）'
)

console.log('title-custom-mutex: 全部通过')
