// 自定义头衔管理（2026-11-25c）
//
// 运营可自行创建并发布头衔：两段名称（主名称前置 + 子名称后缀）+ 配色（15 套预设渐变
// 或自定义三色 + 角度）+ 芯片样式（1 渐变文字 / 2 渐变底白字 / 3 主名色块+子名渐变）。
//
// 状态机：0=草稿 → 1=已发布 → 2=已下架 → 可再发布回 1。
// 只有「已发布」的头衔会进兑换码下拉、且只有它会被 customTitleCache 缓存（下架后
// 即使有人持有也不再展示 —— 运营下架即全局生效）。
//
// 权限：所有接口挂 requireAdmin('item.manage')，与虚拟物品/兑换码同一权限点。
const pool = require('../config/pool')
const { success, fail } = require('../middleware/auth')
const { clampPageSize, safeMessage } = require('../utils/helpers')
const { writeAdminAudit } = require('../utils/adminAudit')
const { TITLE_COLORS } = require('../utils/levelConfig')
const customTitleCache = require('../utils/customTitleCache')

const COLOR_RE = /^#[0-9a-fA-F]{6}$/
const STYLES = [1, 2, 3]
const ANGLES = [0, 45, 90, 135]

function pageParams(query) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1)
  const pageSize = clampPageSize(query.pageSize, 50)
  return { page, pageSize, offset: (page - 1) * pageSize }
}

function intId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : 0
}

async function audit(req, action, targetId, detail) {
  try {
    await writeAdminAudit({ adminId: req.userId, action, targetType: 'custom_title', targetId, detail: detail || {} })
  } catch (e) {
    console.error('[customTitle] audit failed:', e && e.code, e && e.message)
  }
}

// 入参归一化 + 校验：名称长度、配色格式、样式/角度白名单。
// 返回 { error } 或 { value }，避免每个 handler 重复写一遍。
function normalize(body) {
  const main = String(body.mainName || '').trim().slice(0, 12)
  const sub = String(body.subName || '').trim().slice(0, 12)
  if (!main && !sub) return { error: '主名称与子名称至少填一个' }

  const key = String(body.gradientKey || 'g1')
  const isCustom = key === 'custom'
  if (!isCustom && !/^g([1-9]|1[0-5])$/.test(key)) return { error: '配色方案不合法' }

  let from = null
  let mid = null
  let to = null
  if (isCustom) {
    from = String(body.colorFrom || '').trim()
    mid = String(body.colorMid || '').trim() || null
    to = String(body.colorTo || '').trim()
    if (!COLOR_RE.test(from) || !COLOR_RE.test(to)) return { error: '自定义配色需要选择起始色与结束色' }
    if (mid && !COLOR_RE.test(mid)) return { error: '中间色格式不正确' }
  }

  const style = STYLES.indexOf(Number(body.textStyle)) > -1 ? Number(body.textStyle) : 1
  const angle = ANGLES.indexOf(Number(body.colorAngle)) > -1 ? Number(body.colorAngle) : 90
  const remark = String(body.remark || '').trim().slice(0, 100)
  const sort = Math.min(Math.max(parseInt(body.sort, 10) || 0, -9999), 9999)
  const status = Number(body.status) === 1 ? 1 : 0

  return { value: { main, sub, key, from, mid, to, style, angle, remark, sort, status } }
}

// 列表：管理员要看到全部状态（草稿也要能接着改），所以不按 status 过滤，只按可选 status 筛选
exports.listCustomTitles = async (req, res) => {
  const { page, pageSize, offset } = pageParams(req.query)
  const status = req.query.status === undefined || req.query.status === '' ? null : parseInt(req.query.status, 10)
  try {
    const where = []
    const values = []
    if (status === 0 || status === 1 || status === 2) { where.push('t.status = ?'); values.push(status) }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const [countRows] = await pool.query(`SELECT COUNT(*) total FROM custom_title t ${whereSql}`, values)
    const total = Number((countRows[0] || {}).total || 0)
    const [rows] = await pool.query(
      `SELECT t.*, (SELECT COUNT(*) FROM user_custom_title uc WHERE uc.custom_title_id = t.id) holderCount
       FROM custom_title t ${whereSql} ORDER BY t.sort DESC, t.id DESC LIMIT ? OFFSET ?`,
      values.concat([pageSize, offset]),
    )
    const list = rows.map((row) => ({
      id: row.id,
      mainName: row.main_name || '',
      subName: row.sub_name || '',
      name: [row.main_name, row.sub_name].filter(Boolean).join(' '),
      gradientKey: row.gradient_key,
      colorFrom: row.color_from || '',
      colorMid: row.color_mid || '',
      colorTo: row.color_to || '',
      colorAngle: Number(row.color_angle) || 90,
      textStyle: Number(row.text_style) || 1,
      status: Number(row.status) || 0,
      sort: Number(row.sort) || 0,
      remark: row.remark || '',
      holderCount: Number(row.holderCount) || 0,
      // 直接把 CSS 渐变算好下发：端上不要再实现一份「配色 → 渐变」的换算
      gradient: customTitleCache.buildGradient(row, TITLE_COLORS),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
    success(res, { list, total, page, hasMore: offset + list.length < total })
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

exports.createCustomTitle = async (req, res) => {
  const parsed = normalize(req.body || {})
  if (parsed.error) return fail(res, parsed.error, 400)
  const v = parsed.value
  try {
    const [result] = await pool.query(
      `INSERT INTO custom_title (main_name, sub_name, gradient_key, color_from, color_mid, color_to, color_angle, text_style, status, sort, remark, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [v.main, v.sub, v.key, v.from, v.mid, v.to, v.angle, v.style, v.status, v.sort, v.remark, req.userId],
    )
    await audit(req, 'customTitle.create', result.insertId, { name: [v.main, v.sub].filter(Boolean).join(' '), status: v.status })
    customTitleCache.invalidate()
    success(res, { id: result.insertId })
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

exports.updateCustomTitle = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, '头衔不存在', 404)
  const parsed = normalize(req.body || {})
  if (parsed.error) return fail(res, parsed.error, 400)
  const v = parsed.value
  try {
    const [result] = await pool.query(
      `UPDATE custom_title SET main_name = ?, sub_name = ?, gradient_key = ?, color_from = ?, color_mid = ?, color_to = ?,
              color_angle = ?, text_style = ?, status = ?, sort = ?, remark = ? WHERE id = ?`,
      [v.main, v.sub, v.key, v.from, v.mid, v.to, v.angle, v.style, v.status, v.sort, v.remark, id],
    )
    if (!result.affectedRows) return fail(res, '头衔不存在', 404)
    await audit(req, 'customTitle.update', id, { name: [v.main, v.sub].filter(Boolean).join(' '), status: v.status })
    customTitleCache.invalidate()
    success(res, null)
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

// 发布 / 下架：发布前必须两段名称至少有一个（草稿允许空名，但发布出去会渲染成空芯片）
exports.setCustomTitleStatus = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, '头衔不存在', 404)
  const status = parseInt((req.body || {}).status, 10)
  if (status !== 1 && status !== 2) return fail(res, '状态不合法', 400)
  try {
    if (status === 1) {
      const [[row]] = await pool.query('SELECT main_name, sub_name FROM custom_title WHERE id = ?', [id])
      if (!row) return fail(res, '头衔不存在', 404)
      if (!String(row.main_name || '').trim() && !String(row.sub_name || '').trim()) {
        return fail(res, '主名称与子名称至少填一个才能发布', 400)
      }
    }
    const [result] = await pool.query('UPDATE custom_title SET status = ? WHERE id = ?', [status, id])
    if (!result.affectedRows) return fail(res, '头衔不存在', 404)
    await audit(req, status === 1 ? 'customTitle.publish' : 'customTitle.unpublish', id, { status })
    customTitleCache.invalidate()
    success(res, null)
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

// 删除：仅草稿可删。已发布的头衔可能已经发到用户手里，物理删除会让持有记录变孤儿
// （user_custom_title 指向不存在的头衔），只能下架。
exports.deleteCustomTitle = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, '头衔不存在', 404)
  try {
    const [[row]] = await pool.query(
      'SELECT status, (SELECT COUNT(*) FROM user_custom_title uc WHERE uc.custom_title_id = ?) holderCount FROM custom_title WHERE id = ?',
      [id, id],
    )
    if (!row) return fail(res, '头衔不存在', 404)
    if (Number(row.status) !== 0) return fail(res, '已发布过的头衔只能下架，不能删除', 400)
    if (Number(row.holderCount) > 0) return fail(res, '已有用户持有该头衔，不能删除', 400)
    await pool.query('DELETE FROM custom_title WHERE id = ?', [id])
    await audit(req, 'customTitle.delete', id, {})
    customTitleCache.invalidate()
    success(res, null)
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

// 供兑换码下拉用：只返回已发布的，前端据此分组显示「等级头衔 / 限定头衔」
exports.listPublishedCustomTitles = async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, main_name, sub_name, text_style, gradient_key, color_from, color_mid, color_to, color_angle FROM custom_title WHERE status = 1 ORDER BY sort DESC, id DESC LIMIT 100",
    )
    const list = rows.map((row) => ({
      id: row.id,
      name: [row.main_name, row.sub_name].filter(Boolean).join(' '),
      mainName: row.main_name || '',
      subName: row.sub_name || '',
      textStyle: Number(row.text_style) || 1,
      gradient: customTitleCache.buildGradient(row, TITLE_COLORS),
    }))
    success(res, list)
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}
