const pool = require('../config/pool')
const { success, fail, hasPermission } = require('../middleware/auth')
const { safeMessage } = require('../utils/helpers')
const { createNotification } = require('../services/notificationService')
// 意见评论「分身」与论坛 / 评价评论同口径：身份走素材池归一化，避免同一评论区头像昵称漂移
const { normalizeAnonymousAvatarUrl, isAnonymousAvatarUrl, pickAnonymousAvatar } = require('../utils/defaultProfile')
// 评论作者头衔：与帖子/评价评论同一口径（levelConfig.authorLevelOfRow）
const { authorLevelOfRow } = require('../utils/levelConfig')

const TYPES = ['功能建议', 'Bug反馈', '体验优化', '其他问题']

function parseJson(value) {
  if (!value) return null
  if (typeof value === 'object') return value
  try { return JSON.parse(value) } catch (e) { return null }
}

// 分身身份：昵称 ≤32 字，头像必须落在素材池内（旧文件名先纠正，仍不合法则按昵称稳定映射）
function parseAnonymousIdentity(identity) {
  const value = parseJson(identity)
  if (!value || !value.nickName || !value.avatarUrl) return null
  const nickName = String(value.nickName).trim().slice(0, 32)
  const raw = String(value.avatarUrl).trim()
  if (raw.indexOf('/assets/avatar1/') !== 0) return null
  const normalized = normalizeAnonymousAvatarUrl(raw)
  const avatarUrl = isAnonymousAvatarUrl(normalized) ? normalized : pickAnonymousAvatar(nickName || raw)
  return { nickName, avatarUrl }
}

function parseImages(images) {
  if (Array.isArray(images)) return images.filter((item) => typeof item === 'string' && item)
  if (typeof images !== 'string') return []
  try {
    const parsed = JSON.parse(images)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item) : []
  } catch (e) {
    return []
  }
}

function normalizeImages(images, max) {
  const limit = Number(max) > 0 ? Number(max) : 4
  if (!Array.isArray(images) || images.length > limit) return null
  const list = images.map((item) => String(item || '').trim()).filter(Boolean)
  if (list.length !== images.length || list.some((url) => url.length > 512 || !/^https:\/\//.test(url))) return null
  return list
}

exports.create = async (req, res) => {
  const body = req.body || {}
  const type = String(body.type || '').trim()
  const content = String(body.content || '').trim()
  const contact = String(body.contact || '').trim()
  const images = normalizeImages(body.images || [])
  // 分身发布：身份校验与评论分身同口径（昵称 ≤32 字，头像必须落在素材池内）
  const anonymousIdentity = parseAnonymousIdentity(body.anonymousIdentity)
  if (body.anonymousIdentity && !anonymousIdentity) return fail(res, '分身身份不合法，请重新生成后再发布')
  if (!TYPES.includes(type)) return fail(res, '请选择有效的反馈类型')
  if (content.length < 10 || content.length > 500) return fail(res, '反馈内容应为10至500个字符')
  if (contact.length > 128) return fail(res, '联系方式不能超过128个字符')
  if (!images) return fail(res, '图片格式无效，请重新上传')

  try {
    const [result] = await pool.query(
      'INSERT INTO user_feedback (user_id, type, content, contact, images, anonymous_identity) VALUES (?, ?, ?, ?, ?, ?)',
      [req.userId, type, content, contact, JSON.stringify(images), anonymousIdentity ? JSON.stringify(anonymousIdentity) : null]
    )
    success(res, { id: result.insertId }, '反馈已提交')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 意见墙仅返回公开内容；联系方式始终只供管理员在后台处理时查看。
// 管理员回复（reply）与用户评论（feedback_comment）同样公开展示给所有用户。
exports.listPublic = async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1)
  const pageSize = Math.min(30, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 20))
  const offset = (page - 1) * pageSize
  // 状态筛选（意见反馈页 tabs：全部 / 待解决 / 已解决）：
  // 待解决 = 未被管理员标记「已解决」（含已回复/处理中），已解决 = resolved。
  // 实现用两个开关占位符把条件全参数化：flag1=1 时要求 f.status <> 'resolved'，
  // flag2=1 时要求 f.status = 'resolved'；全部 = [0,0]（不筛选）。SQL 全静态、零拼接。
  const statusFilter = String(req.query.status || '').trim()
  const flagNotResolved = statusFilter === 'pending' ? 1 : 0
  const flagResolved = statusFilter === 'resolved' ? 1 : 0
  const statusWhere = " WHERE (? = 0 OR f.status <> 'resolved') AND (? = 0 OR f.status = 'resolved')"
  const countParams = [flagNotResolved, flagResolved]
  const listParams = [flagNotResolved, flagResolved].concat([pageSize, offset])
  try {
    const [[count], [rows]] = await Promise.all([
      // COUNT 与主查询共用同一 f 别名和同一 where：漏别名会报 Unknown column 'f.status'
      pool.query('SELECT COUNT(*) total FROM user_feedback f' + statusWhere, countParams),
      pool.query(
        `SELECT f.id, f.user_id userId, f.type, f.content, f.images, f.status, f.reply, f.reply_user_id replyUserId, f.reply_at replyAt,
          ru.nick_name replyNickName, ru.avatar_url replyAvatarUrl, f.created_at createdAt, f.anonymous_identity,
          u.nick_name nickName, u.avatar_url avatarUrl, u.campus
         FROM user_feedback f
         LEFT JOIN sys_user u ON u.id = f.user_id
         LEFT JOIN sys_user ru ON ru.id = f.reply_user_id${statusWhere}
         ORDER BY f.created_at DESC, f.id DESC
         LIMIT ? OFFSET ?`,
        listParams
      )
    ])
    // 一次性取回本页意见的全部用户评论，避免列表逐条查询
    const ids = rows.map((row) => row.id)
    let commentRows = []
    if (ids.length) {
      ;[commentRows] = await pool.query(
        `SELECT c.id, c.feedback_id feedbackId, c.user_id userId, c.reply_to replyTo, c.reply_to_nick replyToNick,
          c.content, c.images, c.anonymous_identity anonymousIdentity, c.created_at createdAt,
          u.nick_name nickName, u.avatar_url avatarUrl,
          u.exp AS author_exp, u.title_visible AS author_title_visible,
          u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id
         FROM feedback_comment c
         LEFT JOIN sys_user u ON u.id = c.user_id
         WHERE c.feedback_id IN (?)
         ORDER BY c.created_at ASC, c.id ASC`,
        [ids]
      )
    }
    const commentsByFeedback = {}
    for (const row of commentRows) {
      const list = commentsByFeedback[row.feedbackId] || (commentsByFeedback[row.feedbackId] = [])
      // 分身评论：昵称/头像以分身存档为准，真实身份不下发
      const anon = parseAnonymousIdentity(row.anonymousIdentity)
      list.push({
        id: row.id,
        userId: row.userId,
        nickName: anon ? anon.nickName : (row.nickName || '校园同学'),
        avatarUrl: anon ? anon.avatarUrl : (row.avatarUrl || '/assets/icons/avatar.png'),
        isAnonymous: !!anon,
        // 头衔芯片：与帖子/评价评论同口径（关闭「头衔显示」时不下发）
        authorLevel: authorLevelOfRow(row),
        replyToNick: row.replyToNick || '',
        content: row.content,
        images: parseImages(row.images),
        createdAt: row.createdAt
      })
    }
    const total = Number((count[0] && count[0].total) || 0)
    success(res, {
      list: rows.map((row) => {
        const comments = commentsByFeedback[row.id] || []
        // 分身发布的意见：昵称/头像以分身身份为准，真实资料不下发
        const persona = parseAnonymousIdentity(row.anonymous_identity)
        return {
          id: row.id,
          userId: row.userId,
          type: row.type,
          content: row.content,
          images: parseImages(row.images),
          status: row.status,
          reply: row.reply || '',
          replyUserId: row.replyUserId || 0,
          replyAt: row.replyAt,
          replyNickName: row.replyNickName || '管理员',
          replyAvatarUrl: row.replyAvatarUrl || '/assets/icons/avatar.png',
          comments,
          commentCount: comments.length,
          createdAt: row.createdAt,
          nickName: persona ? persona.nickName : (row.nickName || '校园同学'),
          avatarUrl: persona ? persona.avatarUrl : (row.avatarUrl || '/assets/icons/avatar.png'),
          campus: persona ? '' : (row.campus || ''),
          anonymousIdentity: persona || null
        }
      }),
      total,
      page,
      hasMore: offset + rows.length < total
    })
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 管理员回复意见：仅 content_admin/super_admin 可操作。回复后状态置为 replied（已回复），
// 只有管理员显式「已解决」才置为 resolved；通过站内通知（含 WebSocket 实时推送）告知提交人。
exports.reply = async (req, res) => {
  const feedbackId = Number(req.params.id)
  const content = String((req.body || {}).content || '').trim()
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  if (content.length < 2 || content.length > 500) return fail(res, '回复内容应为2至500个字符')
  try {
    const [rows] = await pool.query('SELECT id, user_id FROM user_feedback WHERE id = ? LIMIT 1', [feedbackId])
    if (!rows.length) return fail(res, '意见不存在')
    await pool.query(
      "UPDATE user_feedback SET reply = ?, reply_user_id = ?, reply_at = NOW(), status = IF(status = 'resolved', 'resolved', 'replied') WHERE id = ?",
      [content, req.userId, feedbackId]
    )
    let replyNickName = '管理员'
    try {
      const [admins] = await pool.query('SELECT nick_name FROM sys_user WHERE id = ? LIMIT 1', [req.userId])
      if (admins.length && admins[0].nick_name) replyNickName = admins[0].nick_name
    } catch (e) { /* 昵称查询失败不阻断回复 */ }
    if (rows[0].user_id && Number(rows[0].user_id) !== Number(req.userId)) {
      await createNotification({
        userId: rows[0].user_id,
        type: 'system',
        title: '你的意见已被回复',
        content: content.slice(0, 100),
        relatedId: feedbackId
      }).catch(() => {})
    }
    success(res, { id: feedbackId, reply: content, replyNickName, replyAt: new Date().toISOString() }, '回复已发布')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 编辑管理员回复：仅回复者本人可改，回复时间随之更新；状态保持不变。
exports.updateReply = async (req, res) => {
  const feedbackId = Number(req.params.id)
  const content = String((req.body || {}).content || '').trim()
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  if (content.length < 2 || content.length > 500) return fail(res, '回复内容应为2至500个字符')
  try {
    const [rows] = await pool.query('SELECT id, reply_user_id FROM user_feedback WHERE id = ? LIMIT 1', [feedbackId])
    if (!rows.length || !rows[0].reply_user_id) return fail(res, '回复不存在')
    if (Number(rows[0].reply_user_id) !== Number(req.userId)) return fail(res, '只能编辑自己的回复', 403)
    await pool.query('UPDATE user_feedback SET reply = ?, reply_at = NOW() WHERE id = ?', [content, feedbackId])
    success(res, { id: feedbackId, reply: content, replyAt: new Date().toISOString() }, '回复已更新')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 删除管理员回复：仅回复者本人可删；未解决的意见回到「待回复」，已解决状态保持不变。
exports.removeReply = async (req, res) => {
  const feedbackId = Number(req.params.id)
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  try {
    const [rows] = await pool.query('SELECT id, reply_user_id FROM user_feedback WHERE id = ? LIMIT 1', [feedbackId])
    if (!rows.length || !rows[0].reply_user_id) return fail(res, '回复不存在')
    if (Number(rows[0].reply_user_id) !== Number(req.userId)) return fail(res, '只能删除自己的回复', 403)
    await pool.query("UPDATE user_feedback SET reply = NULL, reply_user_id = NULL, reply_at = NULL, status = IF(status = 'resolved', 'resolved', 'pending') WHERE id = ?", [feedbackId])
    success(res, { id: feedbackId }, '回复已删除')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 用户发表评论：直接评论意见（replyTo = 0）或回复某条评论（replyTo = 评论 id）。
// 回复管理员的回复时（replyTo = 0 且带 replyToNick），通知对象为该意见的管理员回复人。
exports.addComment = async (req, res) => {
  const feedbackId = Number(req.params.id)
  const body = req.body || {}
  const content = String(body.content || '').trim()
  const replyTo = Number(body.replyTo) || 0
  let replyToNick = String(body.replyToNick || '').trim()
  const images = normalizeImages(body.images || [], 3)
  const anonymousIdentity = body.anonymousIdentity ? parseAnonymousIdentity(body.anonymousIdentity) : null
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  if (body.anonymousIdentity && !anonymousIdentity) return fail(res, '分身身份格式不正确')
  if (!images) return fail(res, '图片格式无效，请重新上传')
  // 与论坛评论一致：可以只发图不写字，但两者不能都为空
  if ((!content && !images.length) || content.length > 500) return fail(res, '评论内容应为1至500个字符')
  if (replyToNick.length > 64) replyToNick = replyToNick.slice(0, 64)
  try {
    const [feedbackRows] = await pool.query('SELECT id, user_id, reply_user_id FROM user_feedback WHERE id = ? LIMIT 1', [feedbackId])
    if (!feedbackRows.length) return fail(res, '意见不存在')
    let notifyUserId = 0
    let notifyTitle = '你的意见有新评论'
    if (replyTo > 0) {
      const [targets] = await pool.query(
        `SELECT c.user_id, u.nick_name FROM feedback_comment c
         LEFT JOIN sys_user u ON u.id = c.user_id
         WHERE c.id = ? AND c.feedback_id = ? LIMIT 1`,
        [replyTo, feedbackId]
      )
      if (!targets.length) return fail(res, '回复的评论不存在或已删除')
      replyToNick = targets[0].nick_name || '校园同学'
      notifyUserId = Number(targets[0].user_id) || 0
      notifyTitle = '你的评论有新回复'
    } else if (replyToNick) {
      // 回复的是管理员的回复
      notifyUserId = Number(feedbackRows[0].reply_user_id) || 0
      notifyTitle = '你的回复有新评论'
    } else {
      notifyUserId = Number(feedbackRows[0].user_id) || 0
    }
    // 同一意见内身份一致性：该用户在此意见下已有匿名评论时，一律复用首次存档的分身身份，
    // 不再采用客户端本次随机生成的（与论坛 / 评价评论同款，避免同一评论区头像昵称各不相同）
    let effectiveIdentity = anonymousIdentity
    if (effectiveIdentity) {
      const [archived] = await pool.query(
        'SELECT anonymous_identity FROM feedback_comment WHERE feedback_id = ? AND user_id = ? AND anonymous_identity IS NOT NULL ORDER BY id DESC LIMIT 1',
        [feedbackId, req.userId]
      )
      const existingIdentity = archived.length ? parseAnonymousIdentity(archived[0].anonymous_identity) : null
      if (existingIdentity) effectiveIdentity = existingIdentity
    }
    const [result] = await pool.query(
      'INSERT INTO feedback_comment (feedback_id, user_id, reply_to, reply_to_nick, content, images, anonymous_identity) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [feedbackId, req.userId, replyTo, replyToNick, content, JSON.stringify(images), effectiveIdentity ? JSON.stringify(effectiveIdentity) : null]
    )
    // 管理员在评论区回复同样算「已回复」：此前只有「回复」按钮那条链（exports.reply）会改状态，
    // 管理员用评论面板回复后卡片一直显示「待回复」（2026-11-23 用户实测反馈）。
    // 只升不降：已解决 / 已关闭 保持原状，普通用户的评论不影响状态。
    if (hasPermission((req.user || {}).role, 'content.manage')) {
      await pool.query(
        "UPDATE user_feedback SET status = IF(status IN ('resolved', 'closed'), status, 'replied') WHERE id = ?",
        [feedbackId]
      )
    }
    let nickName = '校园同学'
    let avatarUrl = ''
    // 头衔芯片：与列表同口径（关闭「头衔显示」/缺列时为 null）
    let authorLevel = null
    try {
      const [users] = await pool.query(
        'SELECT nick_name, avatar_url, exp AS author_exp, title_visible AS author_title_visible, display_title_level AS author_display_title_level, display_title_color AS author_display_title_color, extra_title_levels AS author_extra_title_levels, display_custom_title_id AS author_custom_title_id FROM sys_user WHERE id = ? LIMIT 1',
        [req.userId]
      )
      if (users.length) {
        if (users[0].nick_name) nickName = users[0].nick_name
        avatarUrl = users[0].avatar_url || ''
        authorLevel = authorLevelOfRow(users[0])
      }
    } catch (e) { /* 昵称查询失败不阻断评论 */ }
    if (notifyUserId && notifyUserId !== Number(req.userId)) {
      createNotification({
        userId: notifyUserId,
        type: 'system',
        title: notifyTitle,
        content: content.slice(0, 100) || '[图片]',
        relatedId: feedbackId
      }).catch(() => {})
    }
    success(res, {
      id: result.insertId,
      userId: req.userId,
      // 分身开启时用分身形象上屏，绝不回传真实昵称/头像
      nickName: effectiveIdentity ? effectiveIdentity.nickName : nickName,
      avatarUrl: effectiveIdentity ? effectiveIdentity.avatarUrl : (avatarUrl || '/assets/icons/avatar.png'),
      isAnonymous: !!effectiveIdentity,
      // 头衔：分身评论同样下发（等级来自真实账号，与匿名互不影响，与帖子评论同口径）
      authorLevel,
      anonymousIdentity: effectiveIdentity,
      replyTo,
      replyToNick,
      content,
      images,
      createdAt: new Date().toISOString()
    }, '评论已发布')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 删除评论：评论作者本人或管理员（content.manage 权限）可删。
exports.deleteComment = async (req, res) => {
  const commentId = Number(req.params.commentId)
  if (!Number.isInteger(commentId) || commentId < 1) return fail(res, '评论不存在')
  try {
    const [rows] = await pool.query('SELECT id, feedback_id, user_id FROM feedback_comment WHERE id = ? LIMIT 1', [commentId])
    if (!rows.length) return fail(res, '评论不存在')
    if (Number(rows[0].user_id) !== Number(req.userId) && !hasPermission(req.user.role, 'content.manage')) {
      return fail(res, '只能删除自己的评论', 403)
    }
    await pool.query('DELETE FROM feedback_comment WHERE id = ?', [commentId])
    success(res, { id: commentId, feedbackId: rows[0].feedback_id }, '评论已删除')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 管理员标记意见状态：resolved（已解决）/ pending（取消解决）。
exports.setStatus = async (req, res) => {
  const feedbackId = Number(req.params.id)
  const status = String((req.body || {}).status || '').trim()
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  if (!['resolved', 'pending'].includes(status)) return fail(res, '状态无效')
  try {
    const [result] = await pool.query('UPDATE user_feedback SET status = ? WHERE id = ?', [status, feedbackId])
    if (!result.affectedRows) return fail(res, '意见不存在')
    success(res, { id: feedbackId, status }, status === 'resolved' ? '已标记为已解决' : '已取消解决')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 编辑意见：仅作者本人可修改（管理员也不代改他人内容）；联系方式不在此接口内更新。
exports.update = async (req, res) => {
  const feedbackId = Number(req.params.id)
  const body = req.body || {}
  const type = String(body.type || '').trim()
  const content = String(body.content || '').trim()
  const images = normalizeImages(body.images || [])
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  if (!TYPES.includes(type)) return fail(res, '请选择有效的反馈类型')
  if (content.length < 10 || content.length > 500) return fail(res, '反馈内容应为10至500个字符')
  if (!images) return fail(res, '图片格式无效，请重新上传')
  try {
    const [result] = await pool.query(
      'UPDATE user_feedback SET type = ?, content = ?, images = ? WHERE id = ? AND user_id = ?',
      [type, content, JSON.stringify(images), feedbackId, req.userId]
    )
    if (!result.affectedRows) return fail(res, '意见不存在或无权修改', 403)
    success(res, { id: feedbackId }, '意见已更新')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

// 删除意见：作者本人或管理员（content.manage 权限）可删。
exports.remove = async (req, res) => {
  const feedbackId = Number(req.params.id)
  if (!Number.isInteger(feedbackId) || feedbackId < 1) return fail(res, '意见不存在')
  try {
    const [rows] = await pool.query('SELECT id, user_id FROM user_feedback WHERE id = ? LIMIT 1', [feedbackId])
    if (!rows.length) return fail(res, '意见不存在')
    if (Number(rows[0].user_id) !== Number(req.userId) && !hasPermission(req.user.role, 'content.manage')) {
      return fail(res, '只能删除自己的意见', 403)
    }
    await pool.query('DELETE FROM user_feedback WHERE id = ?', [feedbackId])
    success(res, { id: feedbackId }, '意见已删除')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

exports.report = async (req, res) => {
  const body = req.body || {}
  const targetType = String(body.targetType || '').trim()
  const targetId = Number(body.targetId)
  const reason = String(body.reason || '').trim()
  if (!['post', 'comment', 'user', 'contest_entry', 'contest_comment'].includes(targetType) || !Number.isInteger(targetId) || targetId < 1) return fail(res, '举报对象无效')
  if (reason.length < 2 || reason.length > 500) return fail(res, '举报原因应为2至500个字符')
  try {
    if (targetType === 'user') {
      if (targetId === req.userId) return fail(res, '不能举报自己')
      const [users] = await pool.query('SELECT id FROM sys_user WHERE id = ? AND status = 1 LIMIT 1', [targetId])
      if (!users.length) return fail(res, '被举报用户不存在')
    }
    // 校园摄影大赛：只接受仍公开的作品 / 仍显示的评论（已下架或已删除的无需再受理）
    if (targetType === 'contest_entry') {
      const [rows] = await pool.query('SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1', [targetId])
      if (!rows.length) return fail(res, '被举报的作品不存在或已下架')
    }
    if (targetType === 'contest_comment') {
      const [rows] = await pool.query('SELECT id FROM photo_contest_comment WHERE id = ? AND status = 1 LIMIT 1', [targetId])
      if (!rows.length) return fail(res, '被举报的评论不存在或已删除')
    }
    const [result] = await pool.query(
      'INSERT INTO content_report (reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?)',
      [req.userId, targetType, targetId, reason]
    )
    success(res, { id: result.insertId }, '举报已提交，我们会尽快处理')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

module.exports.normalizeImages = normalizeImages
