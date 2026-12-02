// ===== 经验发放服务 =====
// 所有经验变更必须走 awardExp，禁止各业务直接 UPDATE sys_user.exp —— 否则每日上限会失守。
// 每日上限靠 exp_daily 计数表：PRIMARY KEY(user_id, day, action)，upsert 计数后与规则比对，
// 超限则不发（不发不报错，主流程无感知）。
//
// 并发说明：upsert + SELECT 在高并发下理论上有微小超发窗口（未用事务包住计数与加经验），
// 经验是纯展示向数值、误差≤1 次动作可接受；加事务会让每个点赞都串行化，不值。

const pool = require('../config/pool')
const wsServer = require('../ws/wsServer')
const { EXP_ACTIONS, levelOf } = require('../utils/levelConfig')

// once 类动作（如首次完善资料）固定落在这一天，靠 dailyCap=不可达实现「终身一次」
const ONCE_DAY = '2000-01-01'

/**
 * 给用户发经验。
 * @param {number} userId 收经验的用户
 * @param {string} action EXP_ACTIONS 里的动作名
 * @returns {object} { awarded, expGained, todayCount, action, label, totalExp, level, title, leveledUp }
 *   awarded=false 表示因超限/未知动作未发放；todayCount 是本次发放对应的当日累计次数
 *   （客户端弹「今日第N次XX 经验+Y」用），随响应原样下发；leveledUp=true 表示本次触发了升级。
 *   任何数据库异常都吞掉并返回 awarded=false —— 经验是增强能力，绝不能影响发帖/点赞主流程。
 */
async function awardExp(userId, action) {
  const empty = { awarded: false, expGained: 0, todayCount: 0, action: null, label: null, totalExp: null, level: null, title: null, leveledUp: false }
  if (!userId) return empty
  const rule = EXP_ACTIONS[action]
  if (!rule) return empty
  try {
    const day = rule.once ? ONCE_DAY : null // null → SQL 里用 CURDATE()
    // once 动作（如首次完善资料）没有 dailyCap，必须按「终身 1 次」判上限。
    // 曾直接拿 rule.dailyCap（undefined）比较 → `count > undefined` 恒为 false，
    // 每次 PUT /user/info 都能再领一次 +20，头衔页点几下就平白升级。
    const cap = rule.once ? 1 : rule.dailyCap
    // upsert 当日（或 once 的固定日）计数
    await pool.query(
      `INSERT INTO exp_daily (user_id, day, action, count) VALUES (?, COALESCE(?, CURDATE()), ?, 1)
       ON DUPLICATE KEY UPDATE count = count + 1`,
      [userId, day, action],
    )
    const [[counter]] = await pool.query(
      'SELECT count FROM exp_daily WHERE user_id = ? AND day = COALESCE(?, CURDATE()) AND action = ?',
      [userId, day, action],
    )
    if (!counter || Number(counter.count) > cap) return empty

    // 记录升级前的等级，用于 leveledUp 判定
    const [[before]] = await pool.query('SELECT exp FROM sys_user WHERE id = ?', [userId])
    if (!before) return empty
    const [result] = await pool.query('UPDATE sys_user SET exp = exp + ? WHERE id = ?', [rule.exp, userId])
    if (!result.affectedRows) return empty
    const totalExp = Number(before.exp || 0) + rule.exp
    const beforeLevel = levelOf(Number(before.exp || 0)).level
    const afterLevel = levelOf(totalExp)
    const leveledUp = afterLevel.level > beforeLevel
    if (leveledUp) {
      // 升级即时提醒（站内 WS；不落地通知表，避免刷通知列表）
      try {
        wsServer.sendToUser(userId, { type: 'levelup', data: { level: afterLevel.level, title: afterLevel.title } })
      } catch (e) { /* WS 不可用不影响升级 */ }
    }
    return { awarded: true, expGained: rule.exp, todayCount: Number(counter.count), action, label: rule.label, totalExp, level: afterLevel.level, title: afterLevel.title, leveledUp }
  } catch (e) {
    console.error('[expService] awardExp failed:', action, e && e.message)
    return empty
  }
}

// 「作者获得」类动作的通用守卫：操作者 = 作者 时不发（点赞/蹲贴自己的内容）
function isSelfAction(operatorId, authorId) {
  return !authorId || Number(operatorId) === Number(authorId)
}

// 2026-11-10：按目标去重的 awardExpOncePerTarget 已随「重复点赞也正常加经验」的需求移除
// （点赞经验改回 awardExp 正常计次，受每日上限兜底；exp_like_grant 表保留但不再写入）。
// 历史去重记录不做清理：表结构与旧数据留作回溯依据。

module.exports = { awardExp, isSelfAction, ONCE_DAY }
