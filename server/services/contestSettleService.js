/**
 * 校园摄影大赛 · 结束自动结算（2026-12-16 二期）
 *
 * 口径（与方案一致）：
 *   - 活动结束时自动按名次区间评奖并写入 photo_contest_award 快照，随后前台公示、给获奖者发通知
 *   - 触发：① 管理后台点「结束活动」→ 同步结算；② 设置了投票截止时间（vote_close_at）且到点，定时任务自动结算
 *   - 排名：合法作品（status = 1）按票数降序、id 升序；同票并列同名次（1,1,3…），同奖，不补位、不设隐藏 tie-break
 *   - 奖项（2026-12-16 固定方案，按名次区间发放，0 票作品不获奖）：
 *       第 1 名 800 元银准创意园消费代金券 / 第 2 名 500 元 / 第 3 名 300 元 /
 *       第 4—50 名 20 元 / 第 51—100 名 10 元（100 名之后无奖）
 *   - 幂等：已结算（settled_at 非空）不会重复结算；后台可 force 重算（换名额 / 下架违规作品后）
 *   - 通知：获奖者收到站内信（type=system, scene=contest，点开直达作品详情）。同一作品同一奖项不重复通知
 *   - 重新开启活动（后台把 status 改回 1）会清空获奖名单并重置 settled_at，到下次结束时重新评奖
 */
const pool = require('../config/pool')
const notificationService = require('./notificationService')

const CONTEST_ID = 1
const SCAN_INTERVAL_MS = 60 * 1000
const AWARD_TEXT = { 1: '第一名', 2: '第二名', 3: '第三名', 4: '第4—50名', 5: '第51—100名' }
const AWARD_PRIZE = {
  1: '800元银准创意园消费代金券',
  2: '500元银准创意园消费代金券',
  3: '300元银准创意园消费代金券',
  4: '20元银准创意园消费代金券',
  5: '10元银准创意园消费代金券'
}
// 名次区间（maxRank 为闭区间上界）：第 1 / 2 / 3 / 4—50 / 51—100 名
const AWARD_TIERS = [
  { level: 1, name: AWARD_TEXT[1], prize: AWARD_PRIZE[1], maxRank: 1 },
  { level: 2, name: AWARD_TEXT[2], prize: AWARD_PRIZE[2], maxRank: 2 },
  { level: 3, name: AWARD_TEXT[3], prize: AWARD_PRIZE[3], maxRank: 3 },
  { level: 4, name: AWARD_TEXT[4], prize: AWARD_PRIZE[4], maxRank: 50 },
  { level: 5, name: AWARD_TEXT[5], prize: AWARD_PRIZE[5], maxRank: 100 }
]
const DEFAULT_QUOTA = { first: 1, second: 1, third: 1 }

/**
 * 解析后台自定义奖项文案（photo_contest.award_scheme，JSON：[{level,name,prize}]）。
 * 名次区间（maxRank）固定不可改；名称 / 奖品文案可按 level 覆盖，缺省或非法的档位回退默认方案。
 * 返回值始终是完整的 5 档（含 maxRank），供前台展示、结算评奖、获奖公示共用同一口径。
 */
function resolveAwardTiers(raw) {
  let custom = raw
  if (typeof raw === 'string') {
    try { custom = JSON.parse(raw) } catch (e) { custom = null }
  }
  const byLevel = {}
  if (Array.isArray(custom)) {
    custom.forEach((item) => {
      const level = Number(item && item.level)
      if (!AWARD_TIERS.some((t) => t.level === level)) return
      const name = String((item && item.name) || '').trim()
      const prize = String((item && item.prize) || '').trim()
      if (!name && !prize) return
      byLevel[level] = { name, prize }
    })
  }
  return AWARD_TIERS.map((tier) => {
    const hit = byLevel[tier.level]
    return Object.assign({}, tier, {
      name: (hit && hit.name) || tier.name,
      prize: (hit && hit.prize) || tier.prize
    })
  })
}

let timer = null

function pad2(n) { return (n < 10 ? '0' : '') + n }

function toDateTimeText(value) {
  if (!value) return ''
  if (value instanceof Date) {
    return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate())
      + ' ' + pad2(value.getHours()) + ':' + pad2(value.getMinutes()) + ':' + pad2(value.getSeconds())
  }
  return String(value)
}

function parseQuota(raw) {
  let q = raw
  if (typeof raw === 'string') {
    try { q = JSON.parse(raw) } catch (e) { q = null }
  }
  if (!q || typeof q !== 'object') q = {}
  const num = (value, fallback) => {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
  }
  return {
    mode: q.mode === 'percent' ? 'percent' : 'fixed',
    first: num(q.first, DEFAULT_QUOTA.first),
    second: num(q.second, DEFAULT_QUOTA.second),
    third: num(q.third, DEFAULT_QUOTA.third)
  }
}

function quotaCounts(quota, total) {
  if (quota.mode === 'percent') {
    const pct = (v) => Math.floor(total * Math.min(Math.max(v, 0), 100) / 100)
    return { first: pct(quota.first), second: pct(quota.second), third: pct(quota.third) }
  }
  return { first: quota.first, second: quota.second, third: quota.third }
}

/**
 * 纯函数：按固定名次区间（1 / 2 / 3 / 4—50 / 51—100）计算获奖方案
 * @param {Array<{id:number, vote_count:number}>} entries 已按票数降序、id 升序排好的合法作品
 * @param {*} _rawQuota 兼容旧签名保留，已不再参与评奖（固定方案）
 * @param {*} rawScheme 后台可编辑的奖项文案（photo_contest.award_scheme），缺省用默认方案
 * @returns {Array<{entry:object, level:number, awardText:string, prize:string, rank:number, votes:number}>}
 */
function planAwards(entries, _rawQuota, rawScheme) {
  const list = Array.isArray(entries) ? entries : []
  const tiers = resolveAwardTiers(rawScheme)
  const plans = []
  let rank = 0
  let prevVotes = null
  list.forEach((entry, index) => {
    const votes = Number(entry.vote_count) || 0
    if (index === 0 || votes !== prevVotes) rank = index + 1
    prevVotes = votes
    if (votes <= 0) return
    const tier = tiers.find((t) => rank <= t.maxRank)
    if (!tier) return
    plans.push({
      entry,
      level: tier.level,
      awardText: tier.name,
      prize: tier.prize,
      rank,
      votes
    })
  })
  return plans
}

// 结算事件通知：仅站内信（获奖订阅消息已按需求移除，scene=contest 供消息页直达作品详情）
async function notifyWinner(item, contestTitle) {
  const userId = Number(item.entry.user_id)
  if (!userId) return
  const title = String(item.entry.title || '').trim() || '校园摄影作品'
  try {
    await notificationService.createNotification({
      userId,
      type: 'system',
      scene: 'contest',
      title: '恭喜！你的作品在校园摄影大赛中获奖',
      content: `你的作品《${title}》获得${item.awardText}：${item.prize}（${item.votes} 票），点击查看获奖公示与作品详情。`,
      relatedId: item.entry.id,
      postTitle: contestTitle || '校园摄影大赛'
    })
  } catch (e) {
    console.error('[contestSettle] 站内获奖通知失败:', e.message)
  }
}

/**
 * 结算一场比赛（默认唯一赛事 id=1）
 * @param {number} contestId
 * @param {{force?: boolean, trigger?: string}} options force=true 时即便已结算也重算
 */
async function settleContest(contestId, options) {
  const id = Number(contestId) || CONTEST_ID
  const force = !!(options && options.force)
  const trigger = (options && options.trigger) || 'manual'
  let conn
  try {
    conn = await pool.getConnection()
    await conn.beginTransaction()
    const [rows] = await conn.query('SELECT * FROM photo_contest WHERE id = ? FOR UPDATE', [id])
    if (!rows.length) {
      await conn.rollback()
      return { settled: false, reason: 'not_found' }
    }
    const contest = rows[0]
    if (contest.settled_at && !force) {
      await conn.commit()
      return { settled: false, alreadySettled: true, reason: 'already_settled' }
    }
    // 合法作品：已通过且未下架（status = 1）；下架（2）/ 已删除（0）不参与排名
    const [entries] = await conn.query(
      `SELECT id, participant_id, user_id, entry_no, title, vote_count
       FROM photo_contest_entry
       WHERE contest_id = ? AND status = 1
       ORDER BY vote_count DESC, id ASC`,
      [id]
    )
    const plans = planAwards(entries, contest.award_quota, contest.award_scheme)

    // 重算时保留「同一作品同一奖项已通知过」的标记，避免重复打扰
    const [prevAwards] = await conn.query(
      'SELECT entry_id, award_level, notified FROM photo_contest_award WHERE contest_id = ?',
      [id]
    )
    const prevMap = {}
    prevAwards.forEach((row) => {
      prevMap[Number(row.entry_id)] = { level: Number(row.award_level), notified: Number(row.notified) === 1 }
    })

    await conn.query('DELETE FROM photo_contest_award WHERE contest_id = ?', [id])
    const toNotify = []
    for (const plan of plans) {
      const prev = prevMap[Number(plan.entry.id)]
      const alreadyNotified = !!(prev && prev.notified && prev.level === plan.level)
      await conn.query(
        `INSERT INTO photo_contest_award (contest_id, entry_id, participant_id, user_id, award_level, rank_no, vote_count, notified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, plan.entry.id, plan.entry.participant_id, plan.entry.user_id, plan.level, plan.rank, plan.votes, alreadyNotified ? 1 : 0]
      )
      if (!alreadyNotified) toNotify.push(plan)
    }
    await conn.query('UPDATE photo_contest SET status = 0, settled_at = NOW() WHERE id = ?', [id])
    await conn.commit()

    // 事务外发通知：失败不影响获奖结果（catch 在各通知函数内部）
    for (const item of toNotify) {
      await notifyWinner(item, contest.title)
      try {
        await pool.query(
          'UPDATE photo_contest_award SET notified = 1 WHERE contest_id = ? AND entry_id = ?',
          [id, item.entry.id]
        )
      } catch (e) { /* 标记失败下次重算会补发，不阻断 */ }
    }
    console.log(`[contestSettle] 赛事 #${id} 结算完成（${trigger}${force ? '·重算' : ''}）：合法作品 ${entries.length} 件，获奖 ${plans.length} 件，新通知 ${toNotify.length} 人`)
    return { settled: true, awardsCount: plans.length, notified: toNotify.length, entries: entries.length }
  } catch (e) {
    if (conn) { try { await conn.rollback() } catch (_) {} }
    console.error('[contestSettle] 结算失败:', e.message)
    return { settled: false, reason: 'error', message: e.message }
  } finally {
    if (conn) conn.release()
  }
}

/**
 * 重新开启活动：清空获奖名单并重置结算标记（之后结束时重新评奖）
 */
async function reopenContest(contestId) {
  const id = Number(contestId) || CONTEST_ID
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.query('DELETE FROM photo_contest_award WHERE contest_id = ?', [id])
    await conn.query('UPDATE photo_contest SET status = 1, settled_at = NULL WHERE id = ?', [id])
    await conn.commit()
    return { reopened: true }
  } catch (e) {
    try { await conn.rollback() } catch (_) {}
    throw e
  } finally {
    conn.release()
  }
}

// 定时扫描：设置了投票截止时间且已到点的进行中赛事 → 自动结算
// 多期次（2026-12-17）：扫描所有进行中的期次（排除草稿与归档），逐期判断是否到点
async function scanOnce(now) {
  const ms = (now || new Date()).getTime()
  try {
    const [rows] = await pool.query(
      `SELECT id, vote_close_at FROM photo_contest
       WHERE status = 1 AND archived = 0 AND is_draft = 0 AND settled_at IS NULL AND vote_close_at IS NOT NULL`
    )
    for (const row of rows) {
      const closeAt = new Date(String(row.vote_close_at).replace(' ', 'T'))
      if (Number.isNaN(closeAt.getTime()) || ms < closeAt.getTime()) continue
      await settleContest(row.id, { trigger: 'auto_time' })
    }
  } catch (e) {
    console.error('[contestSettle] 定时扫描失败:', e.message)
  }
}

function start() {
  if (timer) return
  setTimeout(scanOnce, 30 * 1000)
  timer = setInterval(scanOnce, SCAN_INTERVAL_MS)
  console.log('[contestSettle] 已启动，每 60 秒扫描一次到点结束的摄影大赛')
}

function stop() {
  if (timer) { clearInterval(timer); timer = null }
}

module.exports = {
  settleContest,
  reopenContest,
  planAwards,
  resolveAwardTiers,
  parseQuota,
  quotaCounts,
  scanOnce,
  start,
  stop,
  AWARD_TEXT,
  AWARD_PRIZE,
  AWARD_TIERS,
  toDateTimeText
}
