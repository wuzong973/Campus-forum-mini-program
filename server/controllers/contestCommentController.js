/**
 * 校园摄影大赛 · 评论区（2026-12-16 二期）
 *
 * 与论坛评论同款交互（回复 / 点赞 / 删除），视觉复用 pkg-feature/styles/forum-ui.wxss：
 *   - 每条作品（photo_contest_entry）独立评论区；评论表 photo_contest_comment /
 *     点赞表 photo_contest_comment_like（唯一键防重复点赞）
 *   - parent_id 存「实际被回复的那条评论」的 id（0 = 顶层），与论坛评论同口径；
 *     接口按顶层评论分页，把其下全部后代挂在 replies 里返回（两级展示，回复回复也能归到正确顶层）
 *   - 活动进行中（photo_contest.status = 1）且作品状态为已通过（status = 1）才可发评论；
 *     活动结束后只读（仍可看评论、仍可点赞？赞也收口为不可新增：仅登录可点赞，评论只读时一并禁止点赞）
 *   - 删除：作者本人或管理员（content.manage）；删顶层连带软删其下全部后代并同步扣减作品评论数
 *   - 评论内容过 contentSecurity（msgSecCheck），长度 ≤ 500（前端 maxlength=500）
 */
const pool = require('../config/pool')
const { success, fail, hasPermission } = require('../middleware/auth')
const { clampPageSize, safeMessage } = require('../utils/helpers')
// 评论 / 回复通知（站内信 + 订阅消息，与论坛评论同一套通知服务）：站内信 scene=contest 让消息页直达作品详情
const { createNotification, withMediaPlaceholder } = require('../services/notificationService')
// 分身身份校验与论坛评论同口径（仅接受内置分身素材池头像；字段非法整体视为未带分身）
const { normalizeLegacyAvatarUrl, normalizeAnonymousAvatarUrl, isAnonymousAvatarUrl, pickAnonymousAvatar } = require('../utils/defaultProfile')
// 评论作者头衔（等级头衔 / 佩戴的自定义头衔）：与论坛评论（commentController.presentComment）同口径
const { authorLevelOfRow } = require('../utils/levelConfig')

const CONTENT_MAX = 500
const COMMENT_IMAGES_MAX = 9
const HTTPS_IMAGE = /^https:\/\/\S{1,480}$/i

function intId(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 0
}

function pad2(n) { return (n < 10 ? '0' : '') + n }

function toDateTimeText(value) {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) {
    return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate())
      + ' ' + pad2(value.getHours()) + ':' + pad2(value.getMinutes()) + ':' + pad2(value.getSeconds())
  }
  return String(value)
}

// 旧头像路径归一（与 success() 相同口径，列表映射时先处理，避免匿名/评论头像展示为空白）
function normalizeAvatar(url) {
  try { return require('../utils/defaultProfile').normalizeLegacyAvatarUrl(url) } catch (e) { return url || '' }
}

function parseJson(value) {
  if (!value) return null
  if (typeof value === 'object') return value
  try { return JSON.parse(value) } catch (e) { return null }
}

function parseAnonymousIdentity(identity) {
  const value = parseJson(identity)
  if (!value || !value.nickName || !value.avatarUrl) return null
  const nickName = String(value.nickName).trim().slice(0, 32)
  const raw = String(value.avatarUrl).trim()
  if (!nickName || raw.indexOf('/assets/avatar1/') !== 0) return null
  const normalized = normalizeLegacyAvatarUrl(normalizeAnonymousAvatarUrl(raw))
  const avatarUrl = isAnonymousAvatarUrl(normalized) ? normalized : pickAnonymousAvatar(nickName)
  return { nickName, avatarUrl }
}

// 评论配图：JSON 列 / 已有数组 → 合法 https 地址数组（历史数据或异常值一律降级为空数组）
function parseImagesField(value) {
  if (!value) return []
  let list = value
  if (typeof value === 'string') {
    try { list = JSON.parse(value) } catch (e) { return [] }
  }
  if (!Array.isArray(list)) return []
  return list.map((url) => String(url || '').trim()).filter((url) => HTTPS_IMAGE.test(url)).slice(0, COMMENT_IMAGES_MAX)
}

function mapComment(row, ctx) {
  const viewerId = (ctx && ctx.viewerId) || 0
  const entryOwnerId = (ctx && ctx.entryOwnerId) || 0
  const anonymousIdentity = parseAnonymousIdentity(row.anonymous_identity)
  const isAnonymous = !!anonymousIdentity
  return {
    id: Number(row.id),
    entryId: Number(row.entry_id),
    userId: Number(row.user_id),
    nickName: isAnonymous ? anonymousIdentity.nickName : (row.nick_name || '同学'),
    avatarUrl: isAnonymous ? anonymousIdentity.avatarUrl : normalizeAvatar(row.avatar_url || ''),
    // 分身（匿名）评论：昵称/头像换成分身形象；真实 user_id 仍保留（作者标识/删除权限按真实用户）
    isAnonymous,
    content: row.content || '',
    images: parseImagesField(row.images),
    likeCount: Number(row.like_count) || 0,
    liked: !!(ctx && ctx.likedIds && ctx.likedIds.has(Number(row.id))),
    parentId: Number(row.parent_id) || 0,
    replyToNick: row.parent_nick || '',
    isMine: !!viewerId && Number(row.user_id) === Number(viewerId),
    isAuthor: !!entryOwnerId && Number(row.user_id) === Number(entryOwnerId),
    // 认证标签（如「官方」）：分身评论一律清空，避免通过认证标签反推真实身份
    certLabel: isAnonymous ? '' : (row.cert_label || ''),
    // 头衔经验：与首页帖子评论同口径（佩戴头衔优先、标题显示开关关闭时不下发；分身评论同样下发）
    authorLevel: authorLevelOfRow(row),
    allowAnonymousPm: row.allow_anonymous_pm === undefined || row.allow_anonymous_pm === null
      ? undefined
      : Number(row.allow_anonymous_pm) !== 0,
    createdAt: toDateTimeText(row.created_at)
  }
}

const COMMENT_SELECT = `SELECT c.*, u.nick_name, u.avatar_url, u.cert_label, u.allow_anonymous_pm,
  u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level,
  u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels,
  u.display_custom_title_id AS author_custom_title_id,
  (SELECT pu.nick_name FROM photo_contest_comment pc LEFT JOIN sys_user pu ON pu.id = pc.user_id WHERE pc.id = c.parent_id) AS parent_nick
  FROM photo_contest_comment c LEFT JOIN sys_user u ON u.id = c.user_id`

// 把本页顶层评论 + 该作品全部回复拼成两级结构（回复的回复按父链归到顶层）
function buildTree(rootRows, replyRows, ctx, rootOrder) {
  const byId = {}
  rootRows.concat(replyRows).forEach((row) => { byId[Number(row.id)] = row })
  const rootIdCache = {}
  const rootIdOf = (row) => {
    const startId = Number(row.id)
    if (rootIdCache[startId] !== undefined) return rootIdCache[startId]
    let cur = row
    const seen = {}
    while (cur && Number(cur.parent_id) && byId[Number(cur.parent_id)] && !seen[Number(cur.id)]) {
      seen[Number(cur.id)] = true
      cur = byId[Number(cur.parent_id)]
    }
    rootIdCache[startId] = Number(cur.id)
    return rootIdCache[startId]
  }
  const rootMap = {}
  rootRows.forEach((row) => {
    const item = mapComment(row, ctx)
    item.replies = []
    rootMap[Number(row.id)] = item
  })
  replyRows.forEach((row) => {
    const rootId = rootIdOf(row)
    const root = rootMap[rootId]
    if (!root) return
    root.replies.push(mapComment(row, ctx))
  })
  // 顶层按 rootOrder（分页排序结果）输出；reply 已按 id 升序读取
  return rootOrder.map((id) => rootMap[id]).filter(Boolean)
}

async function likedIdsOf(viewerId, commentIds) {
  const set = new Set()
  if (!viewerId || !commentIds.length) return set
  const placeholders = commentIds.map(() => '?').join(',')
  const [rows] = await pool.query(
    `SELECT comment_id FROM photo_contest_comment_like WHERE user_id = ? AND comment_id IN (${placeholders})`,
    [viewerId].concat(commentIds)
  )
  rows.forEach((row) => set.add(Number(row.comment_id)))
  return set
}

// GET /api/v1/contest/entry/:id/comments?page=1&pageSize=10&sort=time|hot
// 2026-12-17：作品评论区默认按赞数排序（sort 缺省 = hot）；显式传 sort=time 才按时间
exports.listComments = async (req, res) => {
  const entryId = intId(req.params.id)
  if (!entryId) return fail(res, 'Invalid entry id', 400)
  const page = Math.max(1, parseInt(req.query.page, 10) || 1)
  const pageSize = clampPageSize(req.query.pageSize || 10, 50)
  const offset = (page - 1) * pageSize
  const sort = req.query.sort === 'time' ? 'time' : 'hot'
  const orderSql = sort === 'hot' ? 'c.like_count DESC, c.id DESC' : 'c.id DESC'
  const viewerId = req.userId || 0
  try {
    const [entries] = await pool.query(
      'SELECT id, user_id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1',
      [entryId]
    )
    if (!entries.length) return fail(res, '作品不存在或已下架', 404)
    const entry = entries[0]
    const [[countRows], [rootCountRows], [rootIdRows]] = await Promise.all([
      pool.query('SELECT COUNT(*) AS total FROM photo_contest_comment WHERE entry_id = ? AND status = 1', [entryId]),
      pool.query('SELECT COUNT(*) AS total FROM photo_contest_comment WHERE entry_id = ? AND status = 1 AND parent_id = 0', [entryId]),
      pool.query(
        `SELECT c.id FROM photo_contest_comment c WHERE c.entry_id = ? AND c.status = 1 AND c.parent_id = 0 ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
        [entryId, pageSize, offset]
      )
    ])
    const total = Number(countRows[0] && countRows[0].total) || 0
    const rootTotal = Number(rootCountRows[0] && rootCountRows[0].total) || 0
    const rootIds = rootIdRows.map((row) => Number(row.id))
    let list = []
    if (rootIds.length) {
      const placeholders = rootIds.map(() => '?').join(',')
      const [rootRows] = await pool.query(
        `${COMMENT_SELECT} WHERE c.id IN (${placeholders}) ORDER BY ${orderSql}`,
        rootIds
      )
      const [replyRows] = await pool.query(
        `${COMMENT_SELECT} WHERE c.entry_id = ? AND c.status = 1 AND c.parent_id <> 0 ORDER BY c.id ASC LIMIT 500`,
        [entryId]
      )
      const allIds = rootRows.concat(replyRows).map((row) => Number(row.id))
      const ctx = {
        viewerId,
        entryOwnerId: Number(entry.user_id),
        likedIds: await likedIdsOf(viewerId, allIds)
      }
      list = buildTree(rootRows, replyRows, ctx, rootIds)
    }
    success(res, {
      list,
      total,
      page,
      pageSize,
      sort,
      hasMore: offset + rootIds.length < rootTotal
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/entry/:id/comments { content, parentId? }
exports.createComment = async (req, res) => {
  const entryId = intId(req.params.id)
  if (!entryId) return fail(res, 'Invalid entry id', 400)
  const body = req.body || {}
  const content = String(body.content === undefined || body.content === null ? '' : body.content).trim()
  const parentId = intId(body.parentId) || 0
  // 配图（首页评论抽屉同款）：最多 9 张 https 地址（前端限制 3 张），可纯图片评论
  const rawImages = Array.isArray(body.images) ? body.images : []
  const images = rawImages.map((url) => String(url === undefined || url === null ? '' : url).trim()).filter((url) => !!url)
  if (images.length > COMMENT_IMAGES_MAX) return fail(res, `评论图片最多${COMMENT_IMAGES_MAX}张`, 400)
  if (images.some((url) => !HTTPS_IMAGE.test(url))) return fail(res, '图片地址无效，请重新上传', 400)
  if (!content && !images.length) return fail(res, '说点什么再发布吧', 400)
  if (content.length > CONTENT_MAX) return fail(res, `评论不能超过${CONTENT_MAX}字`, 400)
  // 分身（匿名）身份：可选，格式与论坛评论一致
  const anonymousIdentity = body.anonymousIdentity ? parseAnonymousIdentity(body.anonymousIdentity) : null
  if (body.anonymousIdentity && !anonymousIdentity) return fail(res, '分身身份格式不正确', 400)
  try {
    const [entries] = await pool.query(
      `SELECT e.id, e.contest_id, e.user_id, e.title, e.status, c.status AS contest_status
       FROM photo_contest_entry e JOIN photo_contest c ON c.id = e.contest_id
       WHERE e.id = ? LIMIT 1`,
      [entryId]
    )
    if (!entries.length || Number(entries[0].status) !== 1) return fail(res, '作品不存在或已下架', 404)
    // 2026-12-17：活动结束后评论区不关闭，仍可继续评论 / 回复（只要求作品未下架）
    let parentAuthorId = 0
    if (parentId) {
      const [parents] = await pool.query(
        'SELECT id, entry_id, user_id, status FROM photo_contest_comment WHERE id = ? LIMIT 1',
        [parentId]
      )
      if (!parents.length || Number(parents[0].status) !== 1) return fail(res, '被回复的评论不存在或已删除', 404)
      if (Number(parents[0].entry_id) !== entryId) return fail(res, '被回复的评论不属于当前作品', 400)
      parentAuthorId = Number(parents[0].user_id) || 0
    }
    const [result] = await pool.query(
      'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [entries[0].contest_id, entryId, req.userId, content, images.length ? JSON.stringify(images) : null, anonymousIdentity ? JSON.stringify(anonymousIdentity) : null, parentId]
    )
    await pool.query(
      'UPDATE photo_contest_entry SET comment_count = comment_count + 1 WHERE id = ? AND status = 1',
      [entryId]
    )
    const [rows] = await pool.query(`${COMMENT_SELECT} WHERE c.id = ? LIMIT 1`, [result.insertId])
    const entryOwnerId = Number(entries[0].user_id) || 0
    const entryTitle = entries[0].title || '校园摄影大赛'
    const comment = rows.length ? mapComment(rows[0], { viewerId: req.userId, entryOwnerId }) : null
    const [countRows] = await pool.query('SELECT comment_count FROM photo_contest_entry WHERE id = ? LIMIT 1', [entryId])

    // ===== 站内信 + 订阅消息（与论坛评论同口径，2026-12-16 三期）=====
    // 分身评论只暴露分身形象；普通评论取真实昵称/头像快照
    let actor = anonymousIdentity
      ? { id: null, nickName: anonymousIdentity.nickName, avatarUrl: anonymousIdentity.avatarUrl }
      : null
    if (!actor) {
      try {
        const [users] = await pool.query('SELECT nick_name, avatar_url FROM sys_user WHERE id = ? LIMIT 1', [req.userId])
        actor = users.length
          ? { id: Number(req.userId), nickName: users[0].nick_name || '同学', avatarUrl: normalizeAvatar(users[0].avatar_url || '') }
          : { id: null, nickName: '同学', avatarUrl: '' }
      } catch (e) {
        actor = { id: null, nickName: '同学', avatarUrl: '' }
      }
    }
    const commentContent = withMediaPlaceholder(content, images)
    const actorSnapshot = { actorUserId: actor.id, actorNick: actor.nickName || '', actorAvatar: actor.avatarUrl || '' }
    const commenterId = Number(req.userId)
    // 1) 作品作者：你的作品有新评论（若被回复者就是作者，由下面的 reply 通知覆盖，避免同一事件发两条）
    if (entryOwnerId && entryOwnerId !== commenterId && !(parentAuthorId && parentAuthorId === entryOwnerId)) {
      createNotification(Object.assign({
        userId: entryOwnerId,
        type: 'comment',
        scene: 'contest',
        title: '你的作品有新评论',
        content: commentContent,
        relatedId: entryId,
        sourceCommentId: result.insertId,
        postTitle: entryTitle,
        commentImages: images
      }, actorSnapshot)).catch(() => {})
    }
    // 2) 被回复的评论作者：有人回复了你的评论
    if (parentAuthorId && parentAuthorId !== commenterId) {
      createNotification(Object.assign({
        userId: parentAuthorId,
        type: 'reply',
        scene: 'contest',
        title: '有人回复了你的评论',
        content: commentContent,
        relatedId: entryId,
        sourceCommentId: result.insertId,
        postTitle: entryTitle,
        commentImages: images
      }, actorSnapshot)).catch(() => {})
    }
    success(res, {
      comment,
      commentCount: Number(countRows[0] && countRows[0].comment_count) || 0,
      parentId
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/comment/:id/like —— 登录用户点赞 / 取消点赞（切换）
exports.likeComment = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid comment id', 400)
  try {
    const [comments] = await pool.query(
      'SELECT id, entry_id FROM photo_contest_comment WHERE id = ? AND status = 1 LIMIT 1',
      [id]
    )
    if (!comments.length) return fail(res, '评论不存在或已删除', 404)
    const [existing] = await pool.query(
      'SELECT id FROM photo_contest_comment_like WHERE comment_id = ? AND user_id = ? LIMIT 1',
      [id, req.userId]
    )
    let liked
    if (existing.length) {
      await pool.query('DELETE FROM photo_contest_comment_like WHERE comment_id = ? AND user_id = ?', [id, req.userId])
      liked = false
    } else {
      // 唯一键 + INSERT IGNORE 挡并发重复点赞
      await pool.query('INSERT IGNORE INTO photo_contest_comment_like (comment_id, user_id) VALUES (?, ?)', [id, req.userId])
      liked = true
    }
    // 计数值按明细表重算，避免并发下 +1/-1 失真
    await pool.query(
      'UPDATE photo_contest_comment SET like_count = (SELECT COUNT(*) FROM photo_contest_comment_like WHERE comment_id = ?) WHERE id = ?',
      [id, id]
    )
    const [rows] = await pool.query('SELECT like_count FROM photo_contest_comment WHERE id = ? LIMIT 1', [id])
    success(res, { liked, likeCount: Number(rows[0] && rows[0].like_count) || 0 })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// PUT /api/v1/contest/comment/:id —— 作者本人编辑评论内容（仅文字，配图不变）
exports.updateComment = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid comment id', 400)
  const content = String((req.body && req.body.content) === undefined || req.body.content === null ? '' : req.body.content).trim()
  if (!content) return fail(res, '内容不能为空', 400)
  if (content.length > CONTENT_MAX) return fail(res, `评论不能超过${CONTENT_MAX}字`, 400)
  try {
    const [comments] = await pool.query(
      'SELECT id, user_id, status FROM photo_contest_comment WHERE id = ? AND status = 1 LIMIT 1',
      [id]
    )
    if (!comments.length) return fail(res, '评论不存在或已删除', 404)
    if (Number(comments[0].user_id) !== Number(req.userId)) return fail(res, '只能编辑自己的评论', 403)
    await pool.query('UPDATE photo_contest_comment SET content = ? WHERE id = ?', [content, id])
    success(res, { id, content })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// DELETE /api/v1/contest/comment/:id —— 作者本人或管理员（content.manage）删除；顶层连带其下全部后代
exports.removeComment = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid comment id', 400)
  try {
    const [comments] = await pool.query(
      'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1 LIMIT 1',
      [id]
    )
    if (!comments.length) return fail(res, '评论不存在或已删除', 404)
    const comment = comments[0]
    const isOwner = Number(comment.user_id) === Number(req.userId)
    const isAdmin = hasPermission((req.user || {}).role, 'content.manage')
    // 与帖子评论删除同口径：评论作者 / 管理员 / 作品作者（自己作品评论区的他人评论）均可删
    let isEntryAuthor = false
    if (!isOwner && !isAdmin) {
      const [entries] = await pool.query(
        'SELECT user_id FROM photo_contest_entry WHERE id = ? LIMIT 1',
        [Number(comment.entry_id)]
      )
      isEntryAuthor = !!(entries.length && Number(entries[0].user_id) === Number(req.userId))
    }
    if (!isOwner && !isAdmin && !isEntryAuthor) return fail(res, '无权删除该评论', 403)

    const removedIds = [id]
    if (!Number(comment.parent_id)) {
      // 顶层评论：沿 parent_id 逐层收集全部后代（回复的回复也能删干净，不留孤儿）
      let frontier = [id]
      while (frontier.length) {
        const placeholders = frontier.map(() => '?').join(',')
        const [children] = await pool.query(
          `SELECT id FROM photo_contest_comment WHERE parent_id IN (${placeholders}) AND status = 1`,
          frontier
        )
        if (!children.length) break
        frontier = children.map((item) => Number(item.id))
        removedIds.push(...frontier)
      }
    }
    const placeholders = removedIds.map(() => '?').join(',')
    const [result] = await pool.query(
      `UPDATE photo_contest_comment SET status = 0 WHERE id IN (${placeholders}) AND status = 1`,
      removedIds
    )
    const removed = Number(result.affectedRows) || removedIds.length
    await pool.query(
      'UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?',
      [removed, Number(comment.entry_id)]
    )
    success(res, { id, removed, asEntryAuthor: isEntryAuthor && !isAdmin })
  } catch (e) { fail(res, safeMessage(e), 500) }
}
