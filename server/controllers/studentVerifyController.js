/**
 * 学生认证 - 用户侧（2026-11-27）
 *
 * 两条认证路径：
 *   - 教务系统认证（即时通过，写 jw_credential）；
 *   - 证件人工审核：本文件负责提交与状态查询，管理端审核见 adminController。
 *
 * 认证通过的唯一判据统一走 utils/studentVerify.verifiedOf，不要各自判断。
 */
const pool = require('../config/pool')
const { success, fail } = require('../middleware/auth')
const { safeMessage } = require('../utils/helpers')
const studentVerify = require('../utils/studentVerify')

const MAX_IMAGES = 3
const MAX_REMARK = 200

function parseImages(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
  } catch (e) {
    return []
  }
}

function mapRequest(row) {
  if (!row) return null
  return {
    id: row.id,
    images: parseImages(row.images),
    remark: row.remark || '',
    status: Number(row.status),
    reviewNote: row.review_note || '',
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
  }
}

// 认证状态：verified/source + 待审申请 + 最近一次申请（含驳回理由）
exports.status = async (req, res) => {
  try {
    const state = await studentVerify.verifiedOf(req.userId)
    const [pendingRows] = await pool.query(
      `SELECT id, images, remark, status, review_note, created_at, reviewed_at
       FROM student_verify_request WHERE user_id = ? AND status = 0 ORDER BY id DESC LIMIT 1`,
      [req.userId],
    )
    const [latestRows] = await pool.query(
      `SELECT id, images, remark, status, review_note, created_at, reviewed_at
       FROM student_verify_request WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [req.userId],
    )
    success(res, {
      verified: state.verified,
      source: state.source,
      jwUsername: state.jwUsername,
      pending: pendingRows.length ? mapRequest(pendingRows[0]) : null,
      latest: latestRows.length ? mapRequest(latestRows[0]) : null,
    })
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}

// 提交证件审核：1-3 张图（https）+ 选填备注（≤200 字）
exports.apply = async (req, res) => {
  const images = Array.isArray(req.body.images)
    ? req.body.images.filter((item) => typeof item === 'string' && /^https:\/\//.test(item)).slice(0, MAX_IMAGES)
    : []
  const remark = String(req.body.remark || '').trim().slice(0, MAX_REMARK)
  if (!images.length) return fail(res, '请上传至少一张证件照片')
  try {
    const state = await studentVerify.verifiedOf(req.userId)
    if (state.verified) return fail(res, '你已完成学生认证，无需重复提交')
    const [pending] = await pool.query(
      'SELECT id FROM student_verify_request WHERE user_id = ? AND status = 0 LIMIT 1',
      [req.userId],
    )
    if (pending.length) return fail(res, '已有待审核的申请，请耐心等待')
    // 驳回后 10 分钟内不允许连续重提：避免用提交刷审核队列
    const [[recent]] = await pool.query(
      `SELECT id FROM student_verify_request
       WHERE user_id = ? AND status = 2 AND reviewed_at > NOW() - INTERVAL 10 MINUTE LIMIT 1`,
      [req.userId],
    )
    if (recent) return fail(res, '刚被驳回，请 10 分钟后再提交')
    const [result] = await pool.query(
      'INSERT INTO student_verify_request (user_id, images, remark, status) VALUES (?, ?, ?, 0)',
      [req.userId, JSON.stringify(images), remark],
    )
    success(res, { id: result.insertId }, '已提交，等待审核')
  } catch (e) {
    fail(res, safeMessage(e), 500)
  }
}
