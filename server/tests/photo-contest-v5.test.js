/**
 * 校园摄影大赛 · 第五轮完善护栏（2026-12-17）
 *
 * 对应需求：
 *   1) 我发布评论后：先置顶展示在第一个，再回到它原本的排序位置（与首页帖子详情同口径的乐观上屏）
 *   2) 消息通知点进作品详情：滚动 + 高亮定位到目标评论/回复（图二没有高亮定位）
 *   3) 活动结束后评论区不再关闭，仍可继续评论 / 回复
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}

check('B1. 发布评论：乐观置顶第 1 个并保持置顶，用户刷新后再按当前排序回到原本位置', () => {
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  ;['const tempId = -Date.now()', 'const optimisticComment = this.normalizeComment({',
    "comments: this.buildCommentThreads(rawWithOptimistic, this.data.commentSort, optimisticExpanded, parentId ? null : { rootId: tempId })",
    'const pin = parentId ? null : { rootId: finalComment.id }',
    'moveToTopById(list, id)', 'findCommentRootId(id)',
    'buildCommentThreads(rawComments, sort = this.data.commentSort, expandedReplyIds = this.data.expandedReplyIds, pin = null)',
    'if (pin && pin.rootId) sortedRoots = this.moveToTopById(sortedRoots, pin.rootId)',
    'this.scrollCommentIntoView(anchor)', 'commentText: text,', 'commentMedia: media,'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'detail.js 缺 ' + s)
  })
  // 发布流程不再直接整页重载，也不再自动定时回落：成功后保持置顶，等用户刷新（loadComments 重新拉取按当前排序）再回原位
  const sendStart = js.indexOf('async onSendComment() {')
  const sendBlock = js.slice(sendStart, js.indexOf('onEmojiTap(e) {', sendStart))
  assert.ok(sendBlock.indexOf('await this.loadComments(1, false)') < 0, '发布成功后不应直接整页 reload')
  assert.ok(sendBlock.indexOf('const rollback = () => {') >= 0, '发布失败需回滚乐观评论并恢复草稿')
  assert.ok(sendBlock.indexOf('_settleTimer') < 0 && js.indexOf('_settleTimer') < 0, '不应再自动定时回落：保持置顶直到用户刷新')
  assert.ok(sendBlock.indexOf('const pin = parentId ? null : { rootId: finalComment.id }') >= 0, '成功后顶层评论继续置顶')
  // 刷新路径（onPullDownRefresh → loadDetail → loadComments）按当前排序重建线程，新评论回到原本排序位置
  const refreshStart = js.indexOf('onPullDownRefresh() {')
  const refreshBlock = js.slice(refreshStart, refreshStart + 160)
  assert.ok(refreshBlock.indexOf('this.loadDetail()') >= 0, '下拉刷新需重新加载详情与评论（按当前排序回原位）')
  const loadBlock = js.slice(js.indexOf('loadComments(page = 1, append = false) {'), js.indexOf('loadMoreComments() {'))
  assert.ok(loadBlock.indexOf('comments: this.buildCommentThreads(raw, this.data.commentSort)') >= 0, '刷新/重新拉取按当前排序（默认赞数↓ / 时间）重建')
})

check('B2. 评论定位高亮：消息携带 commentId → 滚动到目标评论/回复并高亮约 2.4s', () => {
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  ;['this._pendingCommentAnchor = Number(options && options.commentId) || 0',
    "if (this._pendingCommentAnchor && this.data.commentSort !== 'time')",
    'applyPendingCommentAnchor() {', 'resolveCommentAnchor(comments, targetId) {',
    'scrollCommentIntoView(anchor) {', 'pulseCommentHighlight(anchor) {',
    'this.setData({ commentHighlight: anchor })', 'this._highlightTimer = setTimeout',
    '}, 2400)', "this.data.commentHighlight === anchor", 'wx.pageScrollTo({ scrollTop: top, duration: 260 })',
    'clearTimeout(this._highlightTimer)'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'detail.js 缺 ' + s)
  })
  // 折叠的回复定位前先展开所属线程
  assert.ok(js.indexOf("expandedReplyIds[root.id] = true") >= 0 && js.indexOf("return 'reply-' + id") >= 0)
  // 定位高亮样式必须真的存在（作品详情用 forum-ui 共享层；曾因缺 .anchored 规则导致「有类名但没高亮」）
  const forumUi = read('pkg-feature/styles/forum-ui.wxss')
  ;['.comment-item.anchored {', '.reply-item.anchored {', '@keyframes anchor-pop', 'background: #fef0c7',
    'border-left-color: #f59e0b', 'box-shadow: 0 0 0 4rpx #f59e0b'].forEach((s) => {
    assert.ok(forumUi.indexOf(s) >= 0, 'forum-ui.wxss 缺定位高亮样式 ' + s)
  })
  assert.ok(js.indexOf('const tryScroll = (attempt) => {') >= 0, '目标节点未渲染时应重试查询定位')
  assert.ok(js.indexOf('setTimeout(() => tryScroll((attempt || 0) + 1), 120)') >= 0)
  // 通知点击：摄影大赛互动通知把 sourceCommentId 作为 commentId 传给作品详情页
  const msg = read('pages/my-messages/index.js')
  const branchStart = msg.indexOf('if (target.contestEntryId) {')
  const branch = msg.slice(branchStart, branchStart + 520)
  assert.ok(branch.indexOf('const commentId = Number(target.sourceCommentId) || 0') >= 0, '消息页应读取 sourceCommentId')
  assert.ok(branch.indexOf("(commentId ? '&commentId=' + commentId : '')") >= 0, '消息页跳作品详情应携带 commentId 以触发定位高亮')
  // 共享模板的锚点 id / anchored 类名（高亮样式依赖）
  const tpl = read('templates/comment-shared.wxml')
  ;['id="comment-{{item.id}}"', 'id="reply-{{reply.id}}"', "commentHighlight === 'comment-' + item.id ? 'anchored' : ''",
    "commentHighlight === 'reply-' + reply.id ? 'anchored' : ''"].forEach((s) => {
    assert.ok(tpl.indexOf(s) >= 0, '共享评论模板缺 ' + s)
  })
})

check('B3. 活动结束后评论区不关闭：前后端均不再拦截评论 / 回复', () => {
  const ctrl = readServer('controllers/contestCommentController.js')
  assert.ok(ctrl.indexOf('活动已结束，评论区已关闭') < 0, '服务端不应再拦截活动结束后的评论')
  assert.ok(ctrl.indexOf('contest_status) !== 1') < 0, '服务端不应再按 contest_status 关闭评论区')
  assert.ok(ctrl.indexOf('活动结束后评论区不关闭') >= 0, '服务端需保留规则说明注释')
  const js = read('pkg-feature/pages/photo-contest/detail.js')
  assert.ok(js.indexOf('评论区已关闭') < 0, '作品详情不应再出现「评论区已关闭」拦截')
  assert.ok(js.indexOf('canComment: true') >= 0, 'canComment 应恒为 true（活动结束不影响评论）')
  const replyStart = js.indexOf('onReplyComment(e) {')
  const replyBlock = js.slice(replyStart, js.indexOf('openComposer() {', replyStart))
  assert.ok(replyBlock.indexOf('this.data.canComment') < 0, 'onReplyComment 不应再校验 canComment')
  const sendStart = js.indexOf('async onSendComment() {')
  const sendBlock = js.slice(sendStart, js.indexOf('onEmojiTap(e) {', sendStart))
  assert.ok(sendBlock.indexOf('this.data.canComment') < 0, 'onSendComment 不应再校验 canComment')
})

console.log('\nphoto-contest-v5: ' + passed + ' tests passed.')
