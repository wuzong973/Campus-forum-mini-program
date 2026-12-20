/**
 * 校园摄影大赛 · 作品详情「评论 ··· 菜单」与帖子详情页对齐（2026-12-17）
 *
 * 需求：作品详情页评论区「···」弹出的菜单，要与帖子详情页完全一致：
 *   菜单项与顺序（他人评论：隐藏 / 举报 / 拉黑，管理员或作品作者多一项「删除」；自己的评论只有「隐藏」）、
 *   弹层样式（原生 wx.showActionSheet）、确认弹窗文案、点击后的行为与后续逻辑。
 *
 * 覆盖：
 *   A. 服务端：contestCommentController.removeComment 允许「作品作者」删自己评论区的他人评论（与帖子作者同权）
 *   B. 静态护栏：
 *      - 两处 onCommentMore 的菜单项 / 分支 / 确认文案 / toast 逐条一致（按引号与分号归一化后比对）
 *      - 权限判断：管理员角色表 + 作品作者 / 帖子作者口径
 *      - 隐藏、拉黑、举报、删除 的后续逻辑与帖子详情同款（本地移除 + 计数同步 + 过滤）
 *      - 共享评论模板 data-userid 让两页都能按评论作者判「是否本人」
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
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}

// ======================= 桩（A 行为层） =======================
let poolHandler = null
let connHandler = null
const calls = []
function flat(sql) { return String(sql).replace(/\s+/g, ' ').trim() }
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', {
  async query(sql, params) {
    calls.push({ sql: flat(sql), params: params || [] })
    return (poolHandler || connHandler)(flat(sql), params || [])
  },
  async getConnection() {
    return {
      async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
      async query(sql, params) {
        calls.push({ sql: flat(sql), params: params || [] })
        return (connHandler || poolHandler)(flat(sql), params || [])
      }
    }
  }
})
const commentController = require('../controllers/contestCommentController')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function router(routes) {
  return (sql) => {
    const s = flat(sql)
    for (const key of Object.keys(routes)) {
      if (s.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + s.slice(0, 140))
  }
}

// A1. 作品作者（普通用户）删自己作品下他人的评论 → 200，并标记 asEntryAuthor
async function testEntryAuthorDelete() {
  poolHandler = connHandler = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 77, entry_id: 5, parent_id: 0, user_id: 6 }], []],
    'SELECT user_id FROM photo_contest_entry WHERE id = ?': [[{ user_id: 9 }], []],
    'SELECT id FROM photo_contest_comment WHERE parent_id IN (?) AND status = 1': [[], []],
    'UPDATE photo_contest_comment SET status = 0 WHERE id IN (?) AND status = 1': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?': [{ affectedRows: 1 }, []]
  })
  calls.length = 0
  const res = makeRes()
  await commentController.removeComment({ userId: 9, user: { role: 'user' }, params: { id: '77' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.removed, 1)
  assert.strictEqual(res.body.data.asEntryAuthor, true)
  const entryQuery = calls.find((c) => c.sql.indexOf('SELECT user_id FROM photo_contest_entry WHERE id = ?') >= 0)
  assert.deepStrictEqual(entryQuery.params, [5], '查作品作者须按评论所属 entry_id')
}

// A2. 既非评论作者、非管理员、也非作品作者 → 403，不执行删除
async function testStrangerDeleteDenied() {
  poolHandler = connHandler = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 77, entry_id: 5, parent_id: 0, user_id: 6 }], []],
    'SELECT user_id FROM photo_contest_entry WHERE id = ?': [[{ user_id: 12 }], []]
  })
  calls.length = 0
  const res = makeRes()
  await commentController.removeComment({ userId: 9, user: { role: 'user' }, params: { id: '77' } }, res)
  assert.strictEqual(res.body.code, 403)
  assert.ok(!calls.some((c) => c.sql.indexOf('UPDATE photo_contest_comment SET status = 0') >= 0), '无权时不得执行删除')
}

// A3. 评论作者本人 / 管理员删除时不再多查作品作者（权限直接放行）
async function testOwnerAndAdminSkipEntryLookup() {
  poolHandler = connHandler = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 78, entry_id: 5, parent_id: 0, user_id: 6 }], []],
    'SELECT id FROM photo_contest_comment WHERE parent_id IN (?) AND status = 1': [[], []],
    'UPDATE photo_contest_comment SET status = 0 WHERE id IN (?) AND status = 1': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?': [{ affectedRows: 1 }, []]
  })
  calls.length = 0
  let res = makeRes()
  await commentController.removeComment({ userId: 6, user: { role: 'user' }, params: { id: '78' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.ok(!calls.some((c) => c.sql.indexOf('SELECT user_id FROM photo_contest_entry WHERE id = ?') >= 0), '评论作者本人删除不应多查作品作者')

  calls.length = 0
  res = makeRes()
  await commentController.removeComment({ userId: 1, user: { role: 'content_admin' }, params: { id: '78' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.ok(!calls.some((c) => c.sql.indexOf('SELECT user_id FROM photo_contest_entry WHERE id = ?') >= 0), '管理员删除不应多查作品作者')
}

// ======================= B. 静态护栏 =======================
const CT = read('pkg-feature/pages/photo-contest/detail.js')
const PD = read('pkg-post/pages/post-detail/index.js')
// 归一化：双引号→单引号、行尾分号去掉、空白折叠（两页代码风格不同但语义必须一致）
function norm(src) {
  return String(src).replace(/"/g, "'").replace(/;\s*\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n')
}
const ctN = norm(CT)
const pdN = norm(PD)

check('B1. 菜单项与顺序两页一致：隐藏 / 举报 / 拉黑；管理员或作者多一项「删除」；自己的评论只有「隐藏」', () => {
  const shared = [
    "const base = isOwner ? ['隐藏'] : ['隐藏', '举报', '拉黑']",
    "const itemList = this.canDeleteOtherComment(isOwner) ? ['删除'].concat(base) : base",
    "if (selected === '删除')",
    "else if (selected === '隐藏')",
    "else if (selected === '举报')",
    "else if (selected === '拉黑')",
    'this.deleteCommentAsModerator(commentId)',
    'this.hideComment(commentId)',
    'this.reportComment(commentId)',
    'this.blockCommentAuthor(userId, nick)'
  ]
  shared.forEach((s) => {
    assert.ok(ctN.indexOf(s) >= 0, '作品详情菜单缺（与帖子详情同款）：' + s)
    assert.ok(pdN.indexOf(s) >= 0, '帖子详情菜单缺（对照基准变化请同步）：' + s)
  })
  // 旧实现（回复 / 举报 两项、先 requireLogin）必须已从「···」菜单移除
  const start = CT.indexOf('onCommentMore(e) {')
  assert.ok(start >= 0)
  const block = CT.slice(start, CT.indexOf('deleteCommentAsModerator(commentId) {', start))
  assert.ok(block.indexOf("['回复']") < 0 && block.indexOf("'回复'") < 0, '菜单不应再提供「回复」项（点评论正文即可回复）')
  assert.ok(block.indexOf('promptReport') < 0, '菜单举报不再走旧的可编辑原因弹窗（应与帖子详情一样先确认）')
  assert.ok(block.indexOf('auth.requireLogin') < 0, '打开菜单本身不应先拦登录（隐藏是本地操作；举报/拉黑各自校验）')
  assert.ok(block.indexOf('wx.showActionSheet') >= 0, '弹层应使用原生 wx.showActionSheet（与帖子详情同款）')
})

check('B2. 确认弹窗与 toast 文案与帖子详情逐字一致', () => {
  const shared = [
    "confirmAction('隐藏评论', '隐藏后这条评论将不再展示，确认隐藏吗？')",
    "'已隐藏该评论'",
    "confirmAction('举报评论', '确认提交举报吗？管理员将收到评论编号、举报人和提交时间。')",
    "'举报已提交'",
    "confirmAction('拉黑用户', '将拉黑「' + nick + '」并隐藏其全部评论与私信，确认继续吗？')",
    "'已拉黑'",
    "confirmAction('删除评论', tip)",
    "'删除后该评论及其 ' + replyCount + ' 条回复将对所有用户不再展示，确认删除吗？'",
    "'删除后该评论将对所有用户不再展示，确认删除吗？'",
    "'已删除该评论'",
    "'确认删除'",
    "'确定要删除这条评论吗？其下的 ' + replyCount + ' 条回复会一并删除。'",
    "'确定要删除这条评论吗？'",
    "confirmColor: '#e64340'"
  ]
  shared.forEach((s) => {
    assert.ok(ctN.indexOf(s) >= 0, '作品详情缺（与帖子详情同款）：' + s)
    assert.ok(pdN.indexOf(s) >= 0, '帖子详情对照缺失（请核对）：' + s)
  })
})

check('B3. 权限口径：管理员角色表 + 作品作者（对应帖子作者）；删除他人评论才出现「删除」项', () => {
  ;["['super_admin', 'content_admin'].indexOf(this.currentUserInfo().role) > -1",
    'canManageContestContent()', 'canDeleteOtherComment(isOwner)', 'return false', 'entryAuthorId']
    .forEach((s) => assert.ok(ctN.indexOf(s) >= 0, '作品详情权限判断缺 ' + s))
  assert.ok(/entryAuthorId === Number\(this\.data\.currentUserId\)/.test(ctN), '作品作者判定需比对 entry.userId 与当前用户 id')
  // 帖子详情对照：同样角色表 + 帖子作者
  assert.ok(pdN.indexOf("['super_admin', 'content_admin'].indexOf(userInfo.role) > -1") >= 0, '帖子详情管理员口径应一致')
  assert.ok(pdN.indexOf('postAuthorId === Number(this.data.currentUserId)') >= 0, '帖子详情按帖子作者判定')
  // 服务端：作品作者放行 + 403 条件 + 出参标记
  const ctrl = readServer('controllers/contestCommentController.js')
  ;['SELECT user_id FROM photo_contest_entry WHERE id = ?', 'isEntryAuthor', 'if (!isOwner && !isAdmin && !isEntryAuthor) return fail(res, \'无权删除该评论\', 403)', 'asEntryAuthor: isEntryAuthor && !isAdmin']
    .forEach((s) => assert.ok(ctrl.indexOf(s) >= 0, 'contestCommentController.removeComment 缺 ' + s))
})

check('B4. 隐藏 / 拉黑 / 举报 / 删除 后续逻辑与帖子详情同款：本地移除 + 计数同步 + 加载时过滤', () => {
  ;[
    'collectRemovableComments(list, seedIds) {',
    'filterVisibleComments(list, hiddenCommentIds, blockedUserIds) {',
    'applyCommentRemoval(removed, persistHiddenId) {',
    'const commentTotal = Math.max(0, (Number(this.data.commentTotal) || 0) - removedCount)',
    'this.syncEntryCommentCount(commentTotal)',
    "const blockedIds = (wx.getStorageSync('blocked_user_ids') || []).map(Number)",
    'api.blockUser(Number(userId))',
    'api.reportContestComment(commentId)',
    'api.deleteContestComment(commentId)',
    'this.filterVisibleComments(all, hiddenCommentIds, blockedUserIds)',
    'this._hiddenCommentCount',
    "wx.getStorageSync('hidden_contest_comment_ids')",
    "(Number(res && res.total) || 0) - (this._hiddenCommentCount || 0)"
  ].forEach((s) => assert.ok(CT.indexOf(s) >= 0, '作品详情缺 ' + s))
  // 对照：帖子详情同样具备三个本地处理函数与过滤调用
  ;['collectRemovableComments(list, seedIds) {', 'filterVisibleComments(list, hiddenCommentIds, blockedUserIds) {', 'applyCommentRemoval(removed, persistHiddenId) {',
    'this.filterVisibleComments(list, hiddenCommentIds, blockedUserIds)', "wx.getStorageSync('blocked_user_ids')"].forEach((s) => {
    assert.ok(PD.indexOf(s) >= 0, '帖子详情对照缺 ' + s)
  })
  // 自己的评论删除也改成帖子详情的本地摘除 + 按回复数提示（不再整页 reload）
  const delStart = CT.indexOf('onDeleteComment(e) {')
  const delBlock = CT.slice(delStart, CT.indexOf('onReplyComment(e) {', delStart))
  ;['this.collectRemovableComments(this.data.rawComments, [id])', "' 条回复会一并删除。'", 'this.applyCommentRemoval(removed)']
    .forEach((s) => assert.ok(delBlock.indexOf(s) >= 0, '作品详情自己的评论删除缺 ' + s))
  assert.ok(delBlock.indexOf('this.loadComments(1, false)') < 0, '删除自己的评论应本地摘除，不再整页 reload')
  // 隐藏记录用独立键，避免与帖子评论自增 id 撞号；代码里写明原因
  assert.ok(CT.indexOf('hidden_contest_comment_ids') >= 0 && CT.indexOf('避免与帖子评论 id 撞号') >= 0, '隐藏记录需用独立存储键并注明原因')
})

check('B5. 共享评论模板让两页都能按评论作者判本人：comment-more 带 data-userid，两页都渲染同一 commentSection', () => {
  const tpl = read('templates/comment-shared.wxml')
  ;['catchtap="onCommentMore" data-id="{{item.id}}" data-userid="{{item.userId}}" data-nick="{{item.nickName}}"',
    'catchtap="onCommentMore" data-id="{{reply.id}}" data-userid="{{reply.userId}}" data-nick="{{reply.nickName}}"']
    .forEach((s) => assert.ok(tpl.indexOf(s) >= 0, '共享评论模板 comment-more 缺 ' + s))
  ;['pkg-feature/pages/photo-contest/detail.wxml', 'pkg-post/pages/post-detail/index.wxml'].forEach((rel) => {
    const wxml = read(rel)
    assert.ok(wxml.indexOf('<!-- 评论区') >= 0 && wxml.indexOf('<import src="../../../templates/comment-shared.wxml" />') >= 0, rel + ' 需引入共享评论模板')
    assert.ok(wxml.indexOf('<template is="commentSection"') >= 0 && wxml.indexOf('currentUserId') >= 0, rel + ' 需以 currentUserId 渲染评论区（判断是否本人）')
  })
  // normalizeComment 保留真实 userId（匿名评论也用真实 user_id 判归属），否则「是否本人」恒为 false
  assert.ok(CT.indexOf('userId: Number(c.userId || c.user_id || 0)') >= 0, 'normalizeComment 需保留真实 userId')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 作品作者可删自己作品下他人评论（与帖子作者同权，出参标记 asEntryAuthor）', testEntryAuthorDelete)
  await checkAsync('A2. 既非作者也非管理员也非作品作者 → 403 且不执行删除', testStrangerDeleteDenied)
  await checkAsync('A3. 评论作者本人 / 管理员删除不多查作品作者', testOwnerAndAdminSkipEntryLookup)
  console.log('\nphoto-contest-comment-menu: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
