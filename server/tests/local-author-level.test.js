/**
 * 乐观上屏的「作者头衔」必须与帖子/评论服务端同口径（2026-11-27 用户反馈）
 *
 * 现场：用户佩戴「开服玩家」（粉→绿渐变），自己刚发的评论却显示成橙黄纯色芯片。
 * 根因：发帖/发评论的乐观上屏走 titleMeta.localAuthorLevel(userInfo)，
 *       旧实现只返回 { level, title, worn, color } —— 没有 custom 字段，
 *       title 却是服务端回填的自定义头衔名，芯片组件便回退成等级头衔的纯色样式。
 *
 * 覆盖：佩戴限定头衔 → 返回带渐变的自定义头衔；未佩戴 → 仍走等级头衔。
 */
const assert = require('assert')
const path = require('path')

const titleMeta = require(path.resolve(__dirname, '..', '..', 'utils', 'title-meta'))

const GRADIENT = 'linear-gradient(90deg, #ffa7ca, #f96e70 50%, #4cc6c4)'

// 1. 佩戴限定头衔：必须带 custom（渐变芯片），不能退化成等级纯色
const wearing = titleMeta.localAuthorLevel({
  level: 7,
  levelTitle: '开服玩家',
  displayTitleLevel: null,
  displayTitleColor: null,
  extraTitleLevels: '',
  customTitle: { id: 2, main: '', sub: '开服玩家', name: '开服玩家', style: 2, gradient: GRADIENT }
})
assert.strictEqual(wearing.title, '开服玩家')
assert.strictEqual(wearing.worn, true, '限定头衔佩戴中必须标记 worn，否则芯片不渲染')
assert.strictEqual(wearing.color, null, '自定义头衔不使用等级配色')
assert.deepStrictEqual(wearing.custom, { main: '', sub: '开服玩家', style: 2, gradient: GRADIENT })

// 2. 未佩戴限定头衔：仍走等级头衔（颜色来自归一化下标）
const plain = titleMeta.localAuthorLevel({
  level: 7,
  levelTitle: '小有名气',
  displayTitleLevel: 7,
  displayTitleColor: 3,
  extraTitleLevels: ''
})
assert.strictEqual(plain.custom, undefined, '没有 customTitle 时不能凭空造 custom')
assert.strictEqual(plain.title, '小有名气')
assert.strictEqual(plain.worn, true)
assert.strictEqual(plain.color, 3)

// 3. 未佩戴任何头衔：worn=false（芯片组件据此不渲染）
const none = titleMeta.localAuthorLevel({ level: 7, levelTitle: '小有名气', displayTitleLevel: null })
assert.strictEqual(none.worn, false, '未主动佩戴时 worn 必须为 false')
// 完全没有头衔文案（未登录/缺字段）：null
assert.strictEqual(titleMeta.localAuthorLevel({ level: 7 }), null)

console.log('local-author-level: 全部通过')
