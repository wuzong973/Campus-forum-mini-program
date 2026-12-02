/**
 * 学生认证判定（2026-11-27）
 *
 * 两条等价路径：
 *   1. jw_credential 有记录 —— 用学号 + 教务密码验证过（即时通过）；
 *   2. student_verify_request.status = 1 —— 证件人工审核通过。
 *
 * 接单门槛（errandController.accept）、认证状态接口、前端守卫都走这里，避免三处口径不一致。
 * 注意：不要再用 sys_user.is_verified —— 那是旧「骑手认证」的标记，与现在的学生认证无关。
 */
const pool = require('../config/pool')

async function verifiedOf(userId, conn) {
  const q = conn || pool
  const [jwRows] = await q.query(
    'SELECT id, username FROM jw_credential WHERE user_id = ? LIMIT 1',
    [userId],
  )
  if (jwRows.length) {
    return { verified: true, source: 'jw', jwUsername: jwRows[0].username || '' }
  }
  const [manualRows] = await q.query(
    'SELECT id, source FROM student_verify_request WHERE user_id = ? AND status = 1 ORDER BY id DESC LIMIT 1',
    [userId],
  )
  if (manualRows.length) {
    // rider = 旧骑手认证的历史记录（2026-11-27 迁入），manual = 新证件审核
    return { verified: true, source: manualRows[0].source === 'rider' ? 'rider' : 'manual', jwUsername: '' }
  }
  return { verified: false, source: null, jwUsername: '' }
}

module.exports = { verifiedOf }
