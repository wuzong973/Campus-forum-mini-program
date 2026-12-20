/**
 * 帖子详情「评论区」版式回归（2026-11-11 用户两次改版后的定稿）
 *
 * 需求演进：
 *   ① 常态条恢复录屏版式：灰胶囊里放铅笔 + 草稿/占位，右侧赞/蹲贴/评论计数；
 *   ② 点胶囊弹出评论面板：多行输入 + 相册/相机/表情/分身 + 字数 + 发送（表情行默认收起，点笑脸才展开）；
 *
 * 判据（静态断言；每条都做过反向验证：改回单行内联输入 / 彩色按钮版必须 FAIL）：
 *   A. 常态胶囊只是触发器（不是 input），点它调 openComposer；
 *   B. 面板结构齐全，且面板按键盘高度定位（adjust-position=false + bindkeyboardheightchange）；
 *   C. 键盘安全：延时聚焦、关面板清回复态、切分身不再收键盘、旧表情条状态已清除。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
// 评论胶囊 / 评论面板已抽到共享模板 templates/comment-shared.wxml（与作品详情页共用），读组合内容断言
const { composeWxml } = require('./_wxml-compose')

let testCount = 0
function check(fn, message) {
  try { fn(); testCount++; console.log('PASS:', message) }
  catch (err) { console.error('FAILED:', message || err.message); throw err }
}

/** 取指定选择器的规则体；只匹配「选择器完全等于它」的块，避免 .composer 命中 .composer-input */
function cssRule(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css)
  return m ? m[1] : ''
}

const WXML = composeWxml('pkg-post/pages/post-detail/index.wxml')
const WXSS = read('pkg-post/pages/post-detail/index.wxss')
const JS = read('pkg-post/pages/post-detail/index.js')

check(() => {
  const m = /<view class="bar-field" catchtap="openComposer">([\s\S]*?)<\/view>\s*<view class="bar-actions">/.exec(WXML)
  assert.ok(m, '常态胶囊必须自带 catchtap="openComposer" 且后接 .bar-actions')
  assert.ok(/bar-pencil/.test(m[1]), '铅笔在灰色胶囊内部')
  assert.ok(/class="bar-placeholder/.test(m[1]), '胶囊内是占位/草稿回显（view，可单行截断）')
  assert.ok(!/<input/.test(m[1]), '胶囊里不能再放真 input：否则点它只会弹原生键盘、不会开面板')
  assert.ok(/回复 \' \+ replyToNick|回复 ' \+ replyToNick/.test(m[1]), '回复态写进占位文案')

  const field = cssRule(WXSS, '.bar-field')
  assert.ok(/background:\s*#f3f5f8/.test(field) && /border-radius:\s*36rpx/.test(field) && /height:\s*72rpx/.test(field),
    '胶囊仍是 72rpx 高、36rpx 圆角、#f3f5f8 灰底')
  assert.ok(!/bar-input|bar-hint/.test(WXSS), '旧单行 input 样式必须删干净')
  assert.ok(!/bar-compose-actions|bar-tool|bar-anon\b|bar-send\b/.test(WXSS), '旧聚焦态彩色/图标按钮样式必须删干净')
}, 'A. 常态条：胶囊是触发器（铅笔 + 占位/草稿），不是原生输入框')

check(() => {
  const panel = /<view class="composer" wx:if="\{\{composerOpen\}\}"[\s\S]*?<\/textarea>/.exec(WXML)
  assert.ok(panel, '面板必须由 composerOpen 控制渲染')
  assert.ok(/style="bottom: \{\{composerKeyboardHeight\}\}px;"/.test(WXML), '面板 bottom 必须跟随键盘高度')
  assert.ok(/composer-emojis/.test(WXML) && /composer-emoji/.test(WXML), '面板顶部有表情行')
  assert.ok(/<textarea class="composer-input"/.test(WXML), '面板里是多行 textarea')
  assert.ok(/adjust-position="\{\{false\}\}"/.test(WXML) && /bindkeyboardheightchange="onComposerKeyboard"/.test(WXML),
    'textarea 必须 adjust-position=false + 自己接键盘高度（否则键盘盖住面板）')
  assert.ok(/composer-chip--album/.test(WXML) && /composer-chip--camera/.test(WXML) && /composer-chip--emoji/.test(WXML),
    '工具行有相册/相机/表情三个按钮')
  assert.ok(/composer-anon/.test(WXML) && /分身/.test(WXML), '工具行有分身开关')
  assert.ok(/composer-count/.test(WXML) && /\/500/.test(WXML), '有 0/500 字数')
  assert.ok(/composer-send/.test(WXML) && /发送/.test(WXML), '有发送按钮')
  // 2026-11-11 用户要求：底部「完成」已移除，收起只走顶部把手 / 点面板外空白
  assert.ok(!/composer-done/.test(WXML) && !/composer-done/.test(WXSS), '底部不得再有「完成」按钮（连同样式一起删）')

  // 2026-11-11 修 bug：笑脸按钮点了不生效 —— 表情行必须由 composerEmojiOpen 控制显隐，
  // 按钮高亮绑定同一个状态（上下同源，才不会「按钮变了、上面还挂着」）
  const emojiRow = /<scroll-view class="composer-emojis"[^>]*>/.exec(WXML)
  assert.ok(emojiRow && /wx:if="\{\{composerEmojiOpen\}\}"/.test(emojiRow[0]), '表情行必须由 composerEmojiOpen 控制显隐')
  const emojiBtn = /class="composer-chip composer-chip--emoji([^"]*)"\s+catchtap="([^"]+)"/.exec(WXML)
  assert.ok(emojiBtn, '笑脸按钮必须存在')
  assert.ok(/composerEmojiOpen/.test(emojiBtn[1]), '笑脸按钮高亮必须绑定 composerEmojiOpen（与表情行同源）')
  assert.strictEqual(emojiBtn[2], 'toggleComposerEmoji', '笑脸按钮必须调用 toggleComposerEmoji')

  const composer = cssRule(WXSS, '.composer')
  assert.ok(/position:\s*fixed/.test(composer) && /bottom:\s*0/.test(composer), '面板固定贴底')
  assert.ok(/z-index:\s*30/.test(composer), '面板层级高于常态条（20）')
  assert.ok(/composer-send\.on[^{]*\{[^}]*#3478f6/.test(WXSS), '发送激活态蓝色')
  // 2026-11-11 用户要求：分身开启填充黑色，不要紫色/蓝色
  const anonOn = /\.composer-anon\.on[^{]*\{([^}]*)\}/.exec(WXSS)
  assert.ok(anonOn && /#17181c/.test(anonOn[1]), '分身开启态必须黑色实心 #17181c')
  assert.ok(!/#7b5cff/.test(anonOn[1]) && !/#3478f6/.test(anonOn[1]), '分身开启态不得再用紫色/蓝色')
}, 'B. 评论面板：表情行 + textarea + 工具行 + 字数 + 发送（无底部「完成」）')

check(() => {
  assert.ok(/openComposer\(\)\s*\{[\s\S]*?_composerFocusTimer = setTimeout/.test(JS), '展开面板后延时聚焦（否则首帧没挂载 textarea，键盘不弹）')
  assert.ok(/closeComposer\(\)\s*\{[\s\S]*?replyToNick: ""/.test(JS), '收起面板时无草稿要清掉回复态')
  const toggle = /toggleCommentAnonymous\(\)\s*\{([\s\S]*?)\n  \},/.exec(JS)
  assert.ok(toggle && !/blurCommentInput/.test(toggle[1]), '切分身不得再收键盘（面板要留着）')
  assert.ok(!/showEmojiStrip|toggleEmojiStrip/.test(JS + WXML), '旧表情条状态与处理函数必须删干净')

  // 表情切换：一次点按同时改「表情行显隐」和「键盘」，并且开表情时把键盘收掉
  const emojiToggle = /toggleComposerEmoji\(\)\s*\{([\s\S]*?)\n  \},/.exec(JS)
  assert.ok(emojiToggle, 'toggleComposerEmoji 必须存在')
  assert.ok(/composerEmojiOpen:\s*open/.test(emojiToggle[1]), '切换表情行显隐')
  assert.ok(/commentFocus:\s*!open/.test(emojiToggle[1]), '表情行与键盘互斥（开表情时收键盘）')
  assert.ok(/hideKeyboard/.test(emojiToggle[1]), '开表情时必须显式收键盘')
  assert.ok(/composerKeyboardHeight:\s*open \? 0/.test(emojiToggle[1]), '开表情时把键盘高度归零（不等可能漏掉的回调）')
}, 'C. 键盘安全 + 表情联动：延时聚焦 / 跟随键盘 / 切分身不收键盘 / 表情上下同步')

// ===== D. 面板不能卡死（2026-11-11 录屏：输入框一直挂在底部、切页也不消失）=====
check(() => {
  // 1) 键盘高度必须夹紧：负值/异常大值都会把面板顶出屏幕，底部工具行跟着跑出可视区
  const kb = /onComposerKeyboard\(e\)\s*\{([\s\S]*?)\n  \},/.exec(JS)
  assert.ok(kb, 'onComposerKeyboard 必须存在')
  assert.ok(/raw > 0 && raw < 600 \? raw : 0/.test(kb[1]), '键盘高度必须夹到 [0,600]，负值/异常值一律归零')

  // 2) 遮罩必须四边显式定位：inset 简写在部分安卓 WebView 不生效 → 0×0 → 点空白关不掉
  const mask = cssRule(WXSS, '.composer-mask')
  assert.ok(mask, '.composer-mask 必须存在')
  assert.ok(!/inset:/.test(mask), '遮罩不得用 inset 简写')
  assert.ok(/top:\s*0/.test(mask) && /right:\s*0/.test(mask) && /bottom:\s*0/.test(mask) && /left:\s*0/.test(mask),
    '遮罩必须写全四边（兼容老 WebView）')

  // 3) 必须有一个「永远在可视区顶部」的关闭出口（底部「完成」已删，把手是主出口）
  const grip = /<view class="composer-grip" catchtap="([^"]+)">/.exec(WXML)
  assert.ok(grip, '面板顶部必须有收起把手')
  assert.strictEqual(grip[1], 'closeComposer', '把手必须调用 closeComposer')
  const gripCss = cssRule(WXSS, '.composer-grip')
  assert.ok(/height:\s*44rpx/.test(gripCss), '把手整条可点（44rpx 高）')

  // 4) 切页/切后台要收起：composerOpen 存在 data 里，不主动收会跟着页面实例回来。
  //    唯一例外：选图/拍摄的原生选择器顶起的 onHide（_pickingCommentMedia 标记）——
  //    那不是离开页面，收面板会把回复态按「无草稿」清掉（回复选图后变独立评论的录屏 bug）
  assert.ok(/onHide\(\)\s*\{[\s\S]*?if \(this\._pickingCommentMedia\) return;[\s\S]*?if \(this\.data\.composerOpen\) this\.closeComposer\(\)/.test(JS),
    'onHide 必须收起评论面板，且必须只对选图标记放行（否则切页回来还挂着 / 选图丢回复态）')
  assert.ok(/_pickingCommentMedia = true/.test(JS) && /_pickingCommentMedia = false/.test(JS),
    '选图前必须置 _pickingCommentMedia 标记，complete 里必须清除')

  // 5) 打开面板时高度归零，避免上次的键盘高度把面板顶偏
  assert.ok(/composerOpen: true, composerEmojiOpen: false, composerKeyboardHeight: 0/.test(JS), '展开时重置键盘高度，且表情行默认收起')

  // 6) 先失焦、再卸载：聚焦状态下直接摘掉原生 textarea 会留残影层
  const closeBody = /closeComposer\(\)\s*\{([\s\S]*?)\n  \},/.exec(JS)
  assert.ok(closeBody, 'closeComposer 必须存在')
  assert.ok(/setData\(\{ commentFocus: false \}\)[\s\S]*setTimeout[\s\S]*composerOpen: false/.test(closeBody[1]),
    '关闭顺序必须是「先失焦 → 延时一帧 → 再卸载面板」')
  assert.ok(/openComposer\(\)\s*\{[\s\S]*?_composerCloseTimer/.test(JS), '重开面板要取消上一轮的关闭定时器')
}, 'D. 面板不卡死：键盘高度夹紧 / 遮罩兼容 / 常驻收起把手 / 切页收起 / 先失焦后卸载')

// ===== E. 选图后的呈现（2026-11-28 参考录屏）=====
// 参考版式：选完图回来，缩略图贴在面板最上方（表情行之上），相册按钮右上角带已选数量角标。
// 反向验证：把预览区挪回表情行下面 / 去掉角标 → 必须 FAIL。
check(() => {
  const previewAt = WXML.indexOf('class="comment-preview-images"')
  const emojiAt = WXML.indexOf('class="composer-emojis"')
  assert.ok(previewAt > -1 && emojiAt > -1, '面板必须有预览区与表情行')
  assert.ok(previewAt < emojiAt, '已选媒体必须置顶：预览区要排在表情行之前')

  const album = /<view class="composer-chip composer-chip--album"[^>]*>([\s\S]*?)<\/view>/.exec(WXML)
  assert.ok(album, '相册按钮必须存在')
  assert.ok(/composer-chip-badge/.test(album[1]) && /commentMedia\.length/.test(album[1]),
    '相册按钮要有已选数量角标，且随 commentMedia.length 显隐')
  assert.ok(/\.composer-chip--album\s*\{[^}]*position:\s*relative/.test(WXSS), '相册按钮必须 relative，角标才有定位基准')

  const badge = cssRule(WXSS, '.composer-chip-badge')
  assert.ok(/position:\s*absolute/.test(badge) && /#ff4d4f/.test(badge), '角标绝对定位 + 红色底')
  const item = cssRule(WXSS, '.comment-preview-item')
  assert.ok(/width:\s*82rpx/.test(item) && /height:\s*82rpx/.test(item), '缩略图 82rpx（保持原有尺寸，只改位置）')
}, 'E. 选图后的呈现：缩略图置顶 + 相册按钮数量角标')

// ===== F. 已选媒体可点开预览（2026-11-28 用户反馈「怎么无法点击图片预览」）=====
// 缩略图此前只绑了删除，点了没反应。要求：点图 → wx.previewImage（多图可滑）、点视频 → wx.previewMedia；
// 预览前先失焦，否则原生预览层吞掉 blur，关掉后键盘又弹回来。
check(() => {
  assert.ok(/class="comment-preview-item"[^>]*catchtap="onPreviewComposerMedia"/.test(WXML),
    '已选媒体缩略图必须绑定点击预览')
  const fn = /onPreviewComposerMedia\(e\)\s*\{([\s\S]*?)\n  \},/.exec(JS)
  assert.ok(fn, '必须实现 onPreviewComposerMedia')
  assert.ok(/blurCommentInput\(\)/.test(fn[1]), '预览前必须先失焦（否则关掉预览键盘又弹起来）')
  assert.ok(/wx\.previewImage\(\{ current: item\.path, urls/.test(fn[1]), '图片走 wx.previewImage，且带上全部已选图片')
  assert.ok(/wx\.previewMedia/.test(fn[1]) && /type: "video"/.test(fn[1]), '视频走 wx.previewMedia')
}, 'F. 已选媒体可点开预览（图片/视频）')

console.log(`\n${testCount} tests passed.`)
