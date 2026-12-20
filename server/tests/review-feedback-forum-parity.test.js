/**
 * 评价 / 意见模块「与论坛一致」护栏（静态断言，无需真机/数据库）
 *
 * 背景（2026-11-18 用户需求）：
 *   「校园评价和意见模块，展示和交互与论坛帖子保持一致：列表项布局、字段顺序、排版、间距、
 *     字体、标签样式、分页效果；评论发布区与论坛评论完全相同。」
 *
 * 做法：
 *   论坛的卡片样式在 components/post-card/post-card.wxss、评论区与输入面板样式在
 *   pkg-post/pages/post-detail/index.wxss，均为主包页面级/组件级样式，分包页面无法 @import，
 *   因此镜像到 pkg-feature/styles/forum-ui.wxss。本用例逐条比对**关键声明**，
 *   任何一边改了而另一边没跟上都会失败（这正是「慢慢就不像了」的根因）。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
// 评论面板 WXML 已抽到共享模板 templates/comment-shared.wxml
const { composeWxml } = require('./_wxml-compose')

const FORUM_CARD = read('components/post-card/post-card.wxss')
const FORUM_DETAIL = read('pkg-post/pages/post-detail/index.wxss')
const SHARED = read('pkg-feature/styles/forum-ui.wxss')

const LIST_WXML = read('pkg-feature/pages/review/list.wxml')
const LIST_JSON = JSON.parse(read('pkg-feature/pages/review/list.json'))
const FB_WXML = read('pkg-feature/pages/feedback/index.wxml')
const FB_JSON = JSON.parse(read('pkg-feature/pages/feedback/index.json'))
const FB_JS = read('pkg-feature/pages/feedback/index.js')
const TARGET_WXML = read('pkg-feature/pages/review/target.wxml')
const TARGET_WXSS = read('pkg-feature/pages/review/target.wxss')
const LIST_WXSS = read('pkg-feature/pages/review/list.wxss')
const FB_WXSS = read('pkg-feature/pages/feedback/index.wxss')

let count = 0
function check(fn, msg) {
  try {
    fn()
    count += 1
    console.log('PASS:', msg)
  } catch (err) {
    console.error('FAILED:', msg || err.message)
    throw err
  }
}

/** 取某选择器的规则体（支持 `a, b {` 这种选择器列表；按花括号配平） */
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

/** 取声明值（不依赖正则转义，避免把 \s 之类写坏） */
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

function sameProp(sel, prop) {
  const forum = decl(ruleOf(FORUM_CARD, sel) || ruleOf(FORUM_DETAIL, sel), prop)
  const shared = decl(ruleOf(SHARED, sel), prop)
  assert.ok(forum !== null, '论坛侧找不到 ' + sel + ' 的 ' + prop)
  assert.strictEqual(shared, forum, 'pkg-feature 共享层的 ' + sel + ' 的 ' + prop + ' 必须与论坛一致（论坛 ' + forum + ' / 当前 ' + shared + '）')
}

// ===== A. 卡片：与 components/post-card 逐条一致 =====
check(() => {
  ;[
    ['.post-card', 'padding'],
    ['.post-card', 'border-radius'],
    ['.post-card', 'box-shadow'],
    ['.post-card', 'margin'],
    ['.post-avatar', 'width'],
    ['.post-avatar', 'height'],
    ['.post-avatar', 'border-radius'],
    ['.post-nick', 'font-size'],
    ['.post-nick', 'font-weight'],
    ['.post-nick', 'color'],
    ['.post-meta', 'font-size'],
    ['.post-meta', 'color'],
    ['.meta-category', 'font-size'],
    ['.meta-category', 'border-radius'],
    ['.post-content', 'font-size'],
    ['.post-content', 'line-height'],
    ['.post-footer', 'border-top'],
    ['.post-footer', 'padding-top'],
    ['.campus-tag', 'font-size'],
    ['.footer-action', 'font-size'],
    // 2026-11-23 意见卡片对齐帖子卡片：昵称行的身份徽标 + 底栏标签容器
    ['.post-anonymous-label', 'background'],
    ['.post-anonymous-label', 'height'],
    ['.post-anonymous-label', 'border-radius'],
    ['.post-anonymous-label', 'font-size'],
    ['.post-anonymous-label', 'font-weight'],
    ['.post-anonymous-main', 'padding'],
    ['.post-anonymous-tag', 'background'],
    ['.post-anonymous-tag', 'font-size'],
    ['.post-topic-meta', 'gap']
  ].forEach(([sel, prop]) => sameProp(sel, prop))
}, 'A1. 帖子卡关键声明与论坛一致（内边距/圆角/阴影/字号/配色）')

// ===== B. 评论区：与 pages/post-detail 逐条一致 =====
check(() => {
  ;[
    ['.comments-tag', 'padding'],
    ['.comments-tag', 'border-radius'],
    ['.comments-tag-text', 'font-size'],
    ['.sort-option', 'padding'],
    ['.sort-option', 'font-size'],
    ['.comment-item', 'padding'],
    ['.comment-item', 'border-radius'],
    ['.comment-item', 'background'],
    ['.comment-item', 'border-left'],
    ['.comment-avatar', 'width'],
    ['.comment-avatar', 'border-radius'],
    ['.comment-nick', 'font-size'],
    ['.comment-nick', 'font-weight'],
    ['.comment-nick', 'color'],
    ['.comment-text', 'font-size'],
    ['.comment-text', 'line-height'],
    ['.comment-text', 'color'],
    ['.comment-text', 'margin-top'],
    ['.comment-like', 'font-size'],
    ['.comment-image', 'width'],
    ['.comment-image', 'border-radius'],
    ['.reply-item', 'padding'],
    ['.reply-item', 'border-left'],
    ['.reply-avatar', 'width'],
    ['.empty-comments-art', 'width'],
    ['.load-more', 'font-size']
  ].forEach(([sel, prop]) => sameProp(sel, prop))
}, 'B1. 评论条目的间距/字号/配色/图片尺寸与论坛一致')

// ===== B2. 意见页评论条目接线：左头像 + 昵称行 + 正文 =====
// 用户截图对齐要求「头像显示规则一致」：论坛评论条目是 60rpx 左头像 + 昵称行 + 正文，
// 意见页原来是「昵称 + 时间 + 正文」的无头像 reply-item。
check(() => {
  const start = FB_WXML.indexOf('class="comment-item"')
  assert.ok(start > -1, '意见页评论条目要用论坛的 comment-item 结构')
  const block = FB_WXML.slice(start)
  const order = ['comment-avatar', 'comment-nick', 'comment-time', 'comment-text'].map((cls) => block.indexOf(cls))
  order.forEach((at, i) => assert.ok(at > -1, '评论条目缺少 ' + ['comment-avatar', 'comment-nick', 'comment-time', 'comment-text'][i]))
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i] > order[i - 1], '评论条目顺序应为 头像 → 昵称 → 时间 → 正文')
  }
  // 管理员回复块与论坛 .reply-item 一样带左头像
  assert.ok(/class="feedback-reply reply-item"[\s\S]{0,120}class="reply-avatar"/.test(FB_WXML), '管理员回复块也要带左头像')
}, 'B2. 意见页评论条目：左头像 + 昵称行 + 正文')

// ===== C. 输入区：与论坛「灰胶囊 + 面板」逐条一致 =====
check(() => {
  ;[
    ['.bottom-bar', 'padding'],
    ['.bottom-bar', 'background'],
    ['.bar-field', 'height'],
    ['.bar-field', 'border-radius'],
    ['.bar-field', 'background'],
    ['.bar-placeholder', 'font-size'],
    ['.composer-input', 'height'],
    ['.composer-input', 'border-radius'],
    ['.composer-input', 'font-size'],
    ['.composer-send', 'height'],
    ['.composer-send', 'border-radius'],
    ['.composer-send', 'background'],
    ['.composer-anon', 'height'],
    ['.composer-anon', 'border-radius'],
    ['.composer-chip-badge', 'background']
  ].forEach(([sel, prop]) => sameProp(sel, prop))
}, 'C1. 评论输入面板与论坛逐条一致（胶囊高度/输入框/发送按钮/分身开关）')

// ===== C2. 分身开关：未开启态中性灰 + 切换时不收键盘（2026-11-18 录屏要求）=====
// 用户录屏反馈两件事：① 点「分身」键盘被收起；② 没点分身时胶囊是紫底紫字，要求恢复常规外观。
check(() => {
  ;[
    ['论坛页面', FORUM_DETAIL],
    ['pkg-feature 共享层', SHARED]
  ].forEach(([name, src]) => {
    const block = ruleOf(src, '.composer-anon')
    assert.ok(block, name + ' 缺少 .composer-anon 规则')
    // 未开启态 = 用户给的参考图：白底 + 1rpx 细灰描边 + 灰字（不是灰底填充，更不能是紫色）
    const bg = decl(block, 'background')
    assert.strictEqual(bg, '#ffffff', name + ' 的分身未开启态应为白底描边胶囊（当前 ' + bg + '）')
    const border = decl(block, 'border')
    assert.ok(/^1rpx solid #d/i.test(border || ''), name + ' 的分身未开启态要有 1rpx 细灰描边（当前 ' + border + '）')
    const color = decl(block, 'color')
    assert.ok(color && !/#f3eeff|#7b5cff|#b3a1ff/i.test(color), name + ' 的分身未开启态文字不得用紫色（当前 ' + color + '）')
    const dot = decl(ruleOf(src, '.composer-anon-dot'), 'background')
    assert.ok(dot && !/#b3a1ff|#7b5cff/i.test(dot), name + ' 的分身圆点未开启态不得用紫色')
  })
  // 开启态仍是黑色实心（2026-11-11 用户要求，本次不动）；描边必须同色，否则黑胶囊外圈会留一圈灰边
  const anonOn = ruleOf(SHARED, '.composer-anon.on')
  assert.strictEqual(decl(anonOn, 'background'), '#17181c', '分身开启态保持黑色实心')
  assert.strictEqual(decl(anonOn, 'border-color'), '#17181c', '分身开启态的描边必须与填充同色')
  // 三处「分身」开关都必须在切换后把焦点还给输入框，否则键盘会被收起
  ;[
    ['帖子详情', read('pkg-post/pages/post-detail/index.js'), 'toggleCommentAnonymous', 'commentFocus'],
    ['评价详情', read('pkg-feature/pages/review/target.js'), 'onToggleAnonymous', 'inputFocus'],
    ['意见页', FB_JS, 'onToggleAnonymous', 'commentFocus']
  ].forEach(([name, src, method, focusField]) => {
    const fn = new RegExp(method + '\\(\\)\\s*\\{([\\s\\S]*?)\\n  \\},').exec(src)
    assert.ok(fn, name + ' 找不到分身开关方法 ' + method)
    assert.ok(new RegExp(focusField + ': true').test(fn[1]), name + ' 的分身开关必须回焦（' + focusField + ': true），否则键盘会被收起')
    assert.ok(!/blurCommentInput|hideKeyboard/.test(fn[1]), name + ' 的分身开关不得主动收键盘')
  })
  // 根本手段：面板输入框开 hold-keyboard，点面板内按钮时微信不收起键盘
  ;[
    ['帖子详情', composeWxml('pkg-post/pages/post-detail/index.wxml')],
    ['评价详情', TARGET_WXML],
    ['意见页', FB_WXML]
  ].forEach(([name, src]) => {
    const ta = /<textarea[^>]*class="composer-input"[^>]*>/.exec(src)
    assert.ok(ta, name + ' 找不到评论输入框')
    assert.ok(/hold-keyboard="\{\{true\}\}"/.test(ta[0]), name + ' 的评论输入框必须开 hold-keyboard，否则点分身键盘会收起')
  })
}, 'C2. 分身开关：未开启态为白底描边胶囊、切换时不收键盘')

// ===== D. 页面接线：共享层 + 共享组件 =====
// 2026-11-19 用户反转：评价列表恢复旧版 target-card 版式（方形图标 + ★分徽标，参照图五/图六），
// 不再走帖子卡结构 —— 共享层/共享组件断言只保留意见页与评价详情页。
check(() => {
  assert.ok(/@import\s+"\.\.\/\.\.\/styles\/forum-ui\.wxss"/.test(FB_WXSS), '意见页必须引入共享视觉层')
  assert.ok(/@import\s+"\.\.\/\.\.\/styles\/forum-ui\.wxss"/.test(TARGET_WXSS), '评价详情页必须引入共享视觉层')
  assert.ok(/class="feedback-card post-card/.test(FB_WXML), '意见列表项仍要用帖子卡结构')
  assert.ok(FB_JSON.usingComponents && FB_JSON.usingComponents['empty-state'], '意见页要注册 empty-state')
  assert.ok(FB_JSON.usingComponents && FB_JSON.usingComponents['load-more'], '意见页要注册 load-more')
  assert.ok(/<empty-state/.test(FB_WXML) && /<load-more/.test(FB_WXML), '意见列表要使用共享空态与分页组件')
}, 'D1. 页面接线：共享样式层 + 共享空态/分页组件')

// ===== E. 字段顺序：头像 → 昵称+标签 → 元信息 → 内容 → 图片 → 底部 =====
check(() => {
  ;[
    { name: '意见列表', src: FB_WXML, start: 'class="feedback-card post-card' }
  ].forEach((item) => {
    const seg = item.src.slice(item.src.indexOf(item.start))
    const order = ['post-header', 'post-avatar', 'post-nick-row', 'post-meta', 'post-content', 'post-footer']
      .map((cls) => seg.indexOf(cls))
    order.forEach((at, i) => assert.ok(at > -1, item.name + ' 缺少 ' + ['post-header', 'post-avatar', 'post-nick-row', 'post-meta', 'post-content', 'post-footer'][i]))
    for (let i = 1; i < order.length; i += 1) {
      assert.ok(order[i] > order[i - 1], item.name + ' 的字段顺序应为 头部 → 头像 → 昵称行 → 元信息 → 正文 → 底部')
    }
  })
  // 意见页的管理员回复与评论都排在正文之后、底部之前
  const fb = FB_WXML.slice(FB_WXML.indexOf('class="feedback-card post-card'))
  assert.ok(fb.indexOf('post-content') < fb.indexOf('feedback-reply'), '管理员回复应排在正文之后')
  assert.ok(fb.indexOf('comment-list') < fb.indexOf('post-footer'), '评论预览应排在底部信息之前')
}, 'E1. 列表项字段顺序与论坛一致')

// ===== F. 评论发布区：回复入口与提交行为 =====
check(() => {
  assert.ok(/comment-reply-trigger"[\s\S]{0,120}onReplyComment/.test(TARGET_WXML), '评价页点评论正文进入回复态')
  assert.ok(/catchtap="onReplyComment"/.test(TARGET_WXML), '回复入口用 catchtap（防冒泡覆盖回复目标）')
  assert.ok(/composerOpen/.test(FB_WXML) && /composerOpen/.test(TARGET_WXML), '两页都要有评论面板开合态')
  assert.ok(/onCommentEntry/.test(FB_WXML) && /onCommentEntry/.test(FB_JS), '意见页底部评论入口要能拉起面板')
  // 空内容不提交（论坛口径：按钮置灰 + 提交内不做脏提示；可以只发图不写字）
  assert.ok(/if \(!content && !images\.length\)/.test(read('pkg-feature/pages/review/target.js')), '评价页空内容不提交（与论坛一致）')
  assert.ok(/if \(!content && !images\.length\)/.test(FB_JS), '意见页空内容不提交（与论坛一致，允许只发图）')
}, 'F1. 评论发布区：回复入口、面板开合、空内容校验')

// ===== F2. 意见页评论面板工具条（2026-11-18 用户截图对齐） =====
// 用户给的三张图：图一是帖子详情的面板（图片/相机/表情/分身），图二图三是意见页（只有计数+发送）。
// 结论：意见页补齐「图片 / 相机 / 表情 / 分身」四个按钮，与图一逐项一致；
// 「分身」与论坛/评价评论同口径（复用同一意见内的分身身份），评论内容仍然只渲染一份。
check(() => {
  assert.ok(/class="composer-chip composer-chip--album"/.test(FB_WXML), '意见页面板要有「图片」按钮')
  assert.ok(/class="composer-chip composer-chip--camera"/.test(FB_WXML), '意见页面板要有「相机」按钮')
  assert.ok(/class="composer-chip composer-chip--emoji/.test(FB_WXML), '意见页面板要有「表情」按钮')
  assert.ok(/toggleComposerEmoji/.test(FB_WXML) && /toggleComposerEmoji\(\)/.test(FB_JS), '表情按钮要能开合表情面板')
  assert.ok(/class="composer-emojis"/.test(FB_WXML) && /onEmojiTap/.test(FB_WXML), '表情面板要能插入表情')
  assert.ok(/catchtap="onPickCommentImage" data-source="album"/.test(FB_WXML), '图片按钮走相册入口')
  assert.ok(/catchtap="onPickCommentImage" data-source="camera"/.test(FB_WXML), '相机按钮走拍摄入口')
  assert.ok(/onPickCommentImage\(e\)/.test(FB_JS) && /wechat\.uploadImages\(/.test(FB_JS), '选图后必须真的上传')
  assert.ok(/class="comment-preview-images"/.test(FB_WXML), '已选图片要有预览与删除入口')
  // 分身：按钮在、开关在、身份真的随请求上送（不是死按钮）
  assert.ok(/class="composer-anon \{\{commentAnonymous \? 'on' : ''\}\}" catchtap="onToggleAnonymous"/.test(FB_WXML), '意见页面板要有可切换的「分身」开关')
  assert.ok(/onToggleAnonymous\(\)\s*\{/.test(FB_JS) && /commentAnonymous:\s*!this\.data\.commentAnonymous/.test(FB_JS), '分身开关要真的切换状态')
  assert.ok(/getOrCreateFeedbackPersona\(\)/.test(FB_JS) && /anonymousIdentity\.generate\(\)/.test(FB_JS), '分身身份要用素材池生成')
  assert.ok(/anonymousIdentity: anonymous/.test(FB_JS), '分身身份必须随评论请求上送（否则只是视觉开关）')
  // 单一实例：整个页面只能有一个评论面板、一个评论列表
  assert.strictEqual((FB_WXML.match(/class="composer"/g) || []).length, 1, '评论面板只能渲染一份')
  assert.strictEqual((FB_WXML.match(/class="composer-input"/g) || []).length, 1, '输入框只能渲染一份')
  assert.strictEqual((FB_WXML.match(/class="comment-list"/g) || []).length, 1, '评论列表只能渲染一份')
}, 'F2. 意见页评论面板工具条（图片/相机/表情/分身）')

// ===== F3. 选图后的呈现：缩略图置顶 + 相册按钮数量角标（2026-11-28 参考录屏） =====
// 参考版式：选完图回来缩略图贴在面板最上方（表情行之上），相册按钮右上角红色角标显示已选数量。
// 三页必须同款；任一边把预览区挪回表情行下面或去掉角标都要失败。
check(() => {
  ;[
    ['帖子详情', composeWxml('pkg-post/pages/post-detail/index.wxml')],
    ['评价详情', TARGET_WXML],
    ['意见页', FB_WXML]
  ].forEach(([name, src]) => {
    const previewAt = src.indexOf('class="comment-preview-images"')
    const emojiAt = src.indexOf('class="composer-emojis"')
    assert.ok(previewAt > -1 && emojiAt > -1, name + ' 面板缺少预览区或表情行')
    assert.ok(previewAt < emojiAt, name + ' 的已选图片必须置顶（排在表情行之前）')
    assert.ok(/composer-chip--album"[^>]*><view class="composer-chip-badge"/.test(src), name + ' 的相册按钮要有已选数量角标')
    const previewBlock = src.slice(previewAt, emojiAt)
    assert.ok(/catchtap="onPreviewComposerMedia"|catchtap="onPreviewCommentImage"/.test(previewBlock),
      name + ' 的已选图片要能点开预览（点了没反应是 2026-11-28 的反馈）')
  })
}, 'F3. 选图后的呈现：缩略图置顶 + 相册按钮角标（三页同款）')

// ===== G. 意见列表不再挂常驻输入条（2026-11-18 用户反馈） =====
// 「怎么下面的输入一直存在」：列表页没有「当前意见」，那条灰胶囊点了只会提示「请先点选一条意见」，
// 属于点了没用的假入口。评论入口收敛到卡片底部「💬 N」。
// 2026-11-20 图八版式：点卡片本体改为展开/收起回复与评论（onCardTap）。
check(() => {
  assert.ok(!/class="bottom-bar"/.test(FB_WXML), '意见列表不应再有常驻灰胶囊输入条')
  assert.ok(!/class="bar-field"/.test(FB_WXML), '意见列表不应再有 .bar-field')
  // 面板本身必须还在，且仍由卡片的评论入口拉起
  assert.ok(/class="composer"/.test(FB_WXML) && /class="composer-input"/.test(FB_WXML), '评论面板必须保留')
  assert.ok(/catchtap="onCommentEntry"/.test(FB_WXML), '卡片底部的评论入口要保留')
  assert.ok(/bindtap="onCardTap"/.test(FB_WXML) && /onCardTap/.test(FB_JS), '点卡片展开/收起回复与评论（图八版式）')
  assert.ok(/openFeedbackId === feedback\.id/.test(FB_WXML) && /openFeedbackId/.test(FB_JS), '回复与评论默认收起，展开态由 openFeedbackId 控制')
  // 悬浮按钮：图八版式单支笔 FAB（与评分页同款），不能掉到安全区外
  const fbWxss = read('pkg-feature/pages/feedback/index.wxss')
  const fabRule = (fbWxss.match(/\.publish-fab\s*\{[^}]*\}/) || [''])[0]
  assert.ok(/bottom:\s*calc\(120rpx \+ env\(safe-area-inset-bottom\)\)/.test(fabRule), '悬浮笔按钮应落在安全区上方')
  assert.ok(!/\.float-actions\s*\{/.test(fbWxss), '旧的「填写/顶部」双悬浮按钮应已移除')
  const listRule = (fbWxss.match(/\.feedback-list\s*\{[^}]*\}/) || [''])[0]
  assert.ok(/padding: 18rpx 24rpx calc\(200rpx \+ env\(safe-area-inset-bottom\)\)/.test(listRule), '列表底部留白要容得下悬浮按钮')
}, 'G1. 意见列表去掉常驻输入条（点卡片展开 / 💬 拉面板 / 单笔 FAB）')

// ===== H1. 状态呈现：图八版式三段 tabs（全部/待解决/已解决）+ 卡片自身状态 =====
// 2026-11-20 用户要求把意见页改成参考图八的样子：顶部 tabs 切换状态筛选；
// 当时把卡片上的状态胶囊与红色印章一并删了。
// 2026-11-23 用户反馈「卡片上看不到已解决状态」——「全部」tab 下 tabs 只表达筛选条件、
// 不表达单卡状态，故卡片状态必须回来：未解决用底部胶囊，已解决用右侧红章。
check(() => {
  assert.ok(/class="fb-tabs"/.test(FB_WXML) && /class="fb-tab /.test(FB_WXML), '意见页顶部要有状态 tabs')
  assert.ok((FB_WXML.match(/fb-tab--active/g) || []).length >= 1, 'tabs 要有选中态')
  assert.ok(/statusTabs/.test(FB_JS) && /onStatusTabTap/.test(FB_JS), 'JS 要有 tabs 数据与切换处理')
  assert.ok(/statusFilter !== 'all'\) query\.status/.test(FB_JS), '非全部 tab 要把 status 传给服务端')
  assert.ok(/class="resolved-stamp" wx:if="\{\{feedback\.status === 'resolved'\}\}"/.test(FB_WXML),
    '「已解决」必须在卡片上可见（红色印章）：tabs 只是筛选条件，不表达单卡状态')
  assert.ok(/class="campus-tag status-tag \{\{feedback\.status\}\}" wx:if="\{\{feedback\.status !== 'resolved'\}\}"/.test(FB_WXML),
    '未解决状态用底部胶囊标签显示（与印章互斥，避免同卡双状态）')
  assert.ok(/\.resolved-stamp \{/.test(FB_WXSS) && /\.status-tag \{/.test(FB_WXSS), '两种状态样式都要在位')
  assert.ok(/statusText: item\.status === 'resolved' \? '已解决'/.test(FB_JS), 'statusText 由 status 派生，文案不能写死')
  const controller = read('server/controllers/feedbackController.js')
  assert.ok(/req\.query\.status/.test(controller) && /f\.status <> 'resolved'/.test(controller), '服务端 /feedback 支持 status 筛选（待解决=未标记已解决）')
  assert.ok(/u\.campus/.test(controller), '服务端下发作者校区（卡片昵称下方学校行）')
}, 'H1. 状态呈现：三段 tabs 筛选 + 卡片状态（胶囊/印章）')

// ===== I1. 意见卡片与帖子卡片同构（2026-11-23）=====
// 用户要求：意见卡的布局/字体/配色/间距与帖子卡统一。做法是把卡片拆成与 post-card
// 相同的三段：昵称行（昵称 + 身份徽标）/ 元信息行（类型标签 · 时间）/ 底栏（校区标签 + 动作）。
check(() => {
  const start = FB_WXML.indexOf('<view class="post-header">')
  const end = FB_WXML.indexOf('<view class="post-content">')
  assert.ok(start > -1 && end > start, '意见卡片应复用 .post-header / .post-content 结构')
  const header = FB_WXML.slice(start, end)

  assert.ok(/class="post-anonymous-label"/.test(header),
    '昵称行要有身份徽标（与帖子卡片的「作者」同位同款）')
  assert.ok(/class="post-anonymous-tag" wx:if="\{\{feedback\.anonymousIdentity\}\}"/.test(header),
    '分身意见要追加 AN 角标')

  const nickRow = header.indexOf('class="post-nick-row"')
  const metaRow = header.indexOf('class="post-meta"')
  const typeChip = header.indexOf('meta-category')
  assert.ok(nickRow > -1 && metaRow > nickRow && typeChip > metaRow,
    '类型标签必须在元信息行（昵称行只放昵称 + 身份徽标，与帖子卡片一致）')
  assert.ok(/class="post-meta">[\s\S]{0,200}meta-dot[\s\S]{0,80}timeText/.test(header),
    '元信息行格式：类型标签 · 时间（与帖子卡片的「分类 · 时间」同构）')
}, 'I1. 意见卡片头部与帖子卡片同构')

check(() => {
  assert.ok(/<view class="post-topic-meta">/.test(FB_WXML),
    '底栏左侧要用 .post-topic-meta 容器（与帖子卡片同款）')
  assert.ok(/class="post-topic-meta">[\s\S]{0,400}class="campus-tag"/.test(FB_WXML),
    '底栏要显示校区标签（原先是纯文本日期，与帖子卡片不一致）')
  assert.ok(!/footer-time/.test(FB_WXML) && !/\.footer-time/.test(FB_WXSS),
    '旧的「底栏日期」应已移除（时间移到元信息行）')
  assert.ok(/class="footer-action"[\s\S]{0,200}pa-comment/.test(FB_WXML),
    '评论入口保留（图标 + 数字，与帖子卡片同款）')
}, 'I2. 意见卡片底栏与帖子卡片同构')

console.log(count + ' tests passed.')
process.exit(0)
