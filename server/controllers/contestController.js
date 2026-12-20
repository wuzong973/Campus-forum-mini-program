/**
 * 校园摄影大赛（2026-12-16）
 *
 * 前台：校园活动页入口 → 摄影作品展示页（pkg-feature/pages/photo-contest/index）+ 投稿页 + 作品详情页
 * 后台：管理后台「校园摄影」菜单（概览之后）→ 作品列表/下架恢复审核/参赛信息/活动开关
 *
 * 业务口径（已确认）：
 *   - 所有登录用户都可参加，不要求学籍认证；每人每场只能参加一次，参加即按顺序分配一个参赛号（1、2、3…）
 *   - 每人最多上传 1 件作品（2026-12-16 调整；已上传作品可由本人删除，删除后释放名额可重新上传）
 *   - 图片经 /api/v1/user/upload/image 上传时已过微信图片内容安全检测，提交作品即公开（机审通过即通过）
 *   - 每张图独立计票：每天 10 票（daily_vote_limit）可任意分配（同一张图可重复投），当日 00:00 重置、不结转
 *   - 不能给自己的作品投票；已投出的票不可撤回
 *   - 后台「审核」= 事后巡检下架/恢复（下架后前台不可见、不可再投票；恢复后重新可见）
 *   - 前台与管理后台读同一套表、同一套状态口径（status 1 已通过 / 2 已下架 / 0 已删除）
 *
 * 数据库：server/sql/2026-12-16_photo_contest.sql（已并入 init.sql）
 */
const pool = require('../config/pool')
const { success, fail } = require('../middleware/auth')
const { clampPageSize, safeMessage } = require('../utils/helpers')
const { writeAdminAudit } = require('../utils/adminAudit')
const contestSettleService = require('../services/contestSettleService')
const wxacodeController = require('./wxacodeController')

const CONTEST_ID = 1
const DEFAULT_INTRO = '校园摄影大赛：拿起手机或相机，记录你眼中的校园。每个账号可参加一次、上传 1 件作品（可删除后重新上传），作品独立投票（每人每天 10 票，不能给自己的作品投票）。'
// 每人最多上传 1 件作品（固定口径，不随库中旧默认值放宽）
const MAX_ENTRIES_PER_USER = 1
// 每件作品可上传 3-6 张图片（至少 3 张、最多 6 张；第一张为封面，列表只展示封面，进详情看其余）
const ENTRY_IMAGES_MIN = 3
const ENTRY_IMAGES_MAX = 6
const HTTPS_URL = /^https:\/\/\S{1,500}$/i
// 本地磁盘存储模式：/uploads/xxx.jpg（客户端上传工具会自动拼上域名）
const LOCAL_UPLOAD_URL = /^\/uploads\/[A-Za-z0-9._-]{1,120}$/
const DISPLAY_NAME_MAX = 16
const TITLE_MAX = 20
const DESC_MAX = 200
const NOTE_MAX = 100
const ENTRY_STATUS = { APPROVED: 1, REMOVED: 2, DELETED: 0 }
const ENTRY_STATUS_TEXT = { 1: '已通过', 2: '已下架', 0: '已删除' }
// 参赛者联系方式（仅本人与管理后台可见）：真实姓名 / 学号 / 微信号或手机号 / 邮箱四项必填（微信号选填）后才允许提交作品、进入领奖联系名单
const PHONE_RE = /^1[3-9]\d{9}$/
// 微信号：6-20 位、字母开头，可含数字 / 下划线 / 减号（与编辑资料页 /user/info 同口径）
const WECHAT_RE = /^[A-Za-z][-_A-Za-z0-9]{5,19}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const STUDENT_NO_RE = /^[A-Za-z0-9_-]{4,24}$/
// 全部联系方式字段（含选填的微信号，join / saveContact 都读写）
const CONTACT_KEYS = ['realName', 'studentNo', 'phone', 'wechat', 'email']
// 必填字段（少任一项即视为联系方式未完善：不能提交作品、不进入领奖联系名单）
// 2026-12-17 调整：去掉学号，邮箱改为选填；真实姓名 + 微信号或手机号必填
const REQUIRED_CONTACT_KEYS = ['realName', 'phone']
const CONTACT_COLUMNS = { realName: 'real_name', studentNo: 'student_no', phone: 'phone', wechat: 'wechat', email: 'email' }

function readContact(body) {
  const src = body || {}
  return {
    realName: String(src.realName === undefined || src.realName === null ? '' : src.realName).trim(),
    studentNo: String(src.studentNo === undefined || src.studentNo === null ? '' : src.studentNo).trim(),
    phone: String(src.phone === undefined || src.phone === null ? '' : src.phone).trim(),
    wechat: String(src.wechat === undefined || src.wechat === null ? '' : src.wechat).trim(),
    email: String(src.email === undefined || src.email === null ? '' : src.email).trim()
  }
}

// requireAll=true 时真实姓名 / 微信号或手机号必填，邮箱选填；否则只校验已填写的字段（参加时联系方式可留待之后在「个人联系方式」卡补填）
function validateContact(contact, requireAll) {
  if (requireAll) {
    if (!contact.realName) return '请填写真实姓名'
    if (!contact.phone) return '请填写微信号或手机号'
  }
  if (contact.realName && (contact.realName.length < 2 || contact.realName.length > 32)) return '姓名需为 2-32 个字'
  if (contact.studentNo && !STUDENT_NO_RE.test(contact.studentNo)) return '学号格式不正确（4-24 位字母、数字或 - _）'
  // 该框允许填手机号或微信号（微信号需 6-20 位、字母开头）
  if (contact.phone && !PHONE_RE.test(contact.phone) && !WECHAT_RE.test(contact.phone)) return '微信号或手机号格式不正确（手机号 11 位，或微信号 6-20 位字母开头）'
  if (contact.wechat && !WECHAT_RE.test(contact.wechat)) return '微信号格式不正确（6-20 位，字母开头）'
  if (contact.email && (contact.email.length > 128 || !EMAIL_RE.test(contact.email))) return '邮箱格式不正确'
  return null
}

function hasContactFields(row) {
  return REQUIRED_CONTACT_KEYS.every((key) => {
    const col = CONTACT_COLUMNS[key]
    return !!String((row && row[col]) || '').trim()
  })
}

function mapContact(row) {
  const realName = String((row && row.real_name) || '').trim()
  const studentNo = String((row && row.student_no) || '').trim()
  const phone = String((row && row.phone) || '').trim()
  const wechat = String((row && row.wechat) || '').trim()
  const email = String((row && row.email) || '').trim()
  return {
    realName,
    studentNo,
    phone,
    wechat,
    email,
    // 已完善口径：真实姓名 + 微信号或手机号（学号已去掉、邮箱选填）
    complete: !!(realName && phone)
  }
}

function intId(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 0
}

function pad2(n) { return (n < 10 ? '0' : '') + n }

// mysql2 把 DATETIME 解析成 Date，res.json 转 ISO 会差 8 小时；统一回本地时间文本
function toDateTimeText(value) {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) {
    return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate())
      + ' ' + pad2(value.getHours()) + ':' + pad2(value.getMinutes()) + ':' + pad2(value.getSeconds())
  }
  return String(value)
}

function parseTime(value) {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? null : d
}

// 后台编辑赛程时间：接受 'YYYY-MM-DD' 或 'YYYY-MM-DD HH:mm(:ss)'，空值表示不限制（存 NULL）
function normalizeDateTimeInput(value) {
  if (value === null || value === undefined) return { ok: true, value: null }
  const raw = String(value).trim()
  if (!raw) return { ok: true, value: null }
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/)
  if (!m) return { ok: false, error: '格式应为 YYYY-MM-DD HH:mm' }
  const y = Number(m[1]); const mo = Number(m[2]); const da = Number(m[3])
  const hh = Number(m[4] || '00'); const mi = Number(m[5] || '00'); const ss = Number(m[6] || '00')
  if (hh > 23 || mi > 59 || ss > 59) return { ok: false, error: '时间超出范围（时 0-23，分/秒 0-59）' }
  const d = new Date(y, mo - 1, da, hh, mi, ss)
  if (Number.isNaN(d.getTime()) || d.getFullYear() !== y || d.getMonth() + 1 !== mo || d.getDate() !== da) {
    return { ok: false, error: '日期不存在，请检查年月日' }
  }
  return {
    ok: true,
    value: y + '-' + pad2(mo) + '-' + pad2(da) + ' ' + pad2(hh) + ':' + pad2(mi) + ':' + pad2(ss)
  }
}

function todayText(now) {
  const d = now || new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// 赛程阶段判定：时间为 NULL 表示不限制；status = 0 表示活动已结束（既不能投稿也不能投票）
function phaseOf(contest, now) {
  const ms = (now || new Date()).getTime()
  const start = parseTime(contest.entry_open_at)
  const end = parseTime(contest.entry_close_at)
  const voteStart = parseTime(contest.vote_open_at)
  const voteEnd = parseTime(contest.vote_close_at)
  const active = Number(contest.status) === 1 && !Number(contest.archived) && !Number(contest.is_draft)
  return {
    active,
    entryOpen: active && (!start || ms >= start.getTime()) && (!end || ms <= end.getTime()),
    voteOpen: active && (!voteStart || ms >= voteStart.getTime()) && (!voteEnd || ms <= voteEnd.getTime())
  }
}

// 期次（多期摄影活动，2026-12-17）：请求未显式带 contestId 时由路由中间件 attachContest 解析默认期次；
// 单元测试直接调控制器（无中间件）时回退第 1 期，保持既有断言口径。
function contestIdFromReq(req) {
  const raw = req && (req.contestId || (req.query && req.query.contestId) || (req.body && req.body.contestId))
  return intId(raw) || CONTEST_ID
}

function mapContest(row, now) {
  const phase = phaseOf(row, now)
  return {
    id: row.id,
    title: row.title || '校园摄影大赛',
    subtitle: row.subtitle || '',
    intro: row.intro || '',
    // 活动封面图（后台可上传更换；空串 = 前台用内置默认封面）
    coverUrl: row.cover_url || '',
    status: Number(row.status) || 0,
    active: phase.active,
    // 草稿（仅后台可见）/ 归档（往期只读）
    isDraft: !!Number(row.is_draft),
    archived: !!Number(row.archived),
    entryOpen: phase.entryOpen,
    voteOpen: phase.voteOpen,
    entryOpenAt: toDateTimeText(row.entry_open_at),
    entryCloseAt: toDateTimeText(row.entry_close_at),
    voteOpenAt: toDateTimeText(row.vote_open_at),
    voteCloseAt: toDateTimeText(row.vote_close_at),
    dailyVoteLimit: Number(row.daily_vote_limit) || 10,
    maxEntriesPerUser: MAX_ENTRIES_PER_USER,
    // 每件作品图片数量限制（3-6 张），供前端展示与校验对齐
    minEntryImages: ENTRY_IMAGES_MIN,
    maxEntryImages: ENTRY_IMAGES_MAX,
    settled: !!row.settled_at,
    settledAt: toDateTimeText(row.settled_at),
    // 获奖名额配置（未配置时返回默认 1/2/3，后台可改，结束时按当时配置结算）
    awardQuota: contestSettleService.parseQuota(row.award_quota),
    // 奖项方案（后台可编辑名称 / 奖品文案，NULL 用默认方案）：
    // 前台活动页「点击文字查看奖品」、获奖公示、结算评奖共用同一口径
    awardScheme: contestSettleService.resolveAwardTiers(row.award_scheme)
      .map((t) => ({ level: t.level, name: t.name, prize: t.prize }))
  }
}

// 奖项名称 / 奖品文案：优先取本场自定义方案（award_scheme），缺省回退默认方案
function awardTextOf(level, rawScheme) {
  const tier = contestSettleService.resolveAwardTiers(rawScheme).find((t) => t.level === Number(level))
  return tier ? tier.name : ''
}

function awardPrizeOf(level, rawScheme) {
  const tier = contestSettleService.resolveAwardTiers(rawScheme).find((t) => t.level === Number(level))
  return tier ? tier.prize : ''
}

async function ensureContest(contestId) {
  const id = intId(contestId) || CONTEST_ID
  let [rows] = await pool.query('SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [id])
  if (!rows.length) {
    if (id !== CONTEST_ID) return null
    await pool.query('INSERT IGNORE INTO photo_contest (id, intro) VALUES (?, ?)', [CONTEST_ID, DEFAULT_INTRO])
    ;[rows] = await pool.query('SELECT * FROM photo_contest WHERE id = ? LIMIT 1', [id])
  }
  // 旧版默认简介（「上传最多 3 张作品」）自动升级为现行「1 件作品」口径，不必等迁移脚本
  if (rows.length && String(rows[0].intro || '').indexOf('上传最多 3 张作品') >= 0) {
    await pool.query('UPDATE photo_contest SET intro = ? WHERE id = ?', [DEFAULT_INTRO, rows[0].id])
    rows[0].intro = DEFAULT_INTRO
  }
  return rows[0] || null
}

// 默认期次：有进行中的取最新一期，只有已结束/归档取最新一期，再无则 1
async function defaultContestId() {
  try {
    const [rows] = await pool.query(
      'SELECT id FROM photo_contest WHERE is_draft = 0 ORDER BY (status = 1 AND archived = 0) DESC, id DESC LIMIT 1'
    )
    return rows.length ? Number(rows[0].id) || CONTEST_ID : CONTEST_ID
  } catch (e) {
    return CONTEST_ID
  }
}

// 公开活动：不存在或仍是草稿一律按不存在处理
async function publicContestOf(req, res) {
  const contest = await ensureContest(contestIdFromReq(req))
  if (!contest || Number(contest.is_draft) === 1) {
    fail(res, '活动不存在', 404)
    return null
  }
  return contest
}

// 路由中间件：把「当前默认期次」或请求显式指定的 contestId 落到 req.contestId
exports.attachContest = async (req, res, next) => {
  try {
    const raw = (req.query && req.query.contestId) || (req.body && req.body.contestId)
    req.contestId = intId(raw) || await defaultContestId()
  } catch (e) {
    req.contestId = intId((req.query && req.query.contestId) || (req.body && req.body.contestId)) || CONTEST_ID
  }
  next()
}

// 路由中间件：作品相关路由（/entry/:id/**）按作品自身所属期次定位，旧链接/海报扫码也能打开往期作品
exports.attachEntryContest = async (req, res, next) => {
  try {
    const explicit = intId((req.query && req.query.contestId) || (req.body && req.body.contestId))
    if (explicit) { req.contestId = explicit; return next() }
    const path = String(req.path || '')
    const m = path.match(/^\/entry\/(\d+)/)
    const entryId = m ? intId(m[1]) : 0
    if (entryId) {
      const [rows] = await pool.query('SELECT contest_id FROM photo_contest_entry WHERE id = ? LIMIT 1', [entryId])
      if (rows.length) { req.contestId = Number(rows[0].contest_id) || CONTEST_ID; return next() }
    }
    req.contestId = await defaultContestId()
  } catch (e) {
    req.contestId = CONTEST_ID
  }
  next()
}

// 今日剩余票数（展示用；真正扣减在投票事务里原子完成）——按期次隔离每日票额
async function remainingVotesOf(userId, contest) {
  const limit = Number(contest.daily_vote_limit) || 10
  const contestId = Number(contest.id) || CONTEST_ID
  const [rows] = await pool.query(
    'SELECT used FROM photo_contest_vote_daily WHERE contest_id = ? AND user_id = ? AND vote_date = ? LIMIT 1',
    [contestId, userId, todayText()]
  )
  const used = rows.length ? Number(rows[0].used) || 0 : 0
  return { usedToday: used, remainingToday: Math.max(limit - used, 0) }
}

// 作品图片列表：images JSON 列（3-6 张，第一张为封面）；旧数据/异常值回退单张 image_url
function parseEntryImages(rawImages, coverUrl) {
  let list = rawImages
  if (typeof list === 'string') {
    try { list = JSON.parse(list) } catch (e) { list = null }
  }
  let urls = Array.isArray(list) ? list.map((url) => String(url || '').trim()).filter((url) => isAllowedImageUrl(url)) : []
  if (!urls.length) {
    const single = String(coverUrl || '').trim()
    if (single) urls = [single]
  }
  return urls.slice(0, ENTRY_IMAGES_MAX)
}

function mapMyEntry(row, rawScheme) {
  return {
    id: row.id,
    entryNo: Number(row.entry_no) || 0,
    title: row.title || '',
    description: row.description || '',
    imageUrl: row.image_url || '',
    imageUrls: parseEntryImages(row.images, row.image_url),
    status: Number(row.status),
    statusText: ENTRY_STATUS_TEXT[Number(row.status)] || '未知',
    auditNote: row.audit_note || '',
    voteCount: Number(row.vote_count) || 0,
    // 实时排名（仅已发布 status=1 的作品有；票数高于本作品的有效作品数 + 1，同票并列）
    liveRank: Number(row.live_rank) || 0,
    likeCount: Number(row.like_count) || 0,
    favoriteCount: Number(row.favorite_count) || 0,
    liked: !!row.liked,
    favorited: !!row.favorited,
    commentCount: Number(row.comment_count) || 0,
    awardLevel: Number(row.award_level) || 0,
    awardText: awardTextOf(row.award_level, rawScheme),
    awardPrize: awardPrizeOf(row.award_level, rawScheme),
    createdAt: toDateTimeText(row.created_at)
  }
}

async function loadMe(userId, contest) {
  const { usedToday, remainingToday } = await remainingVotesOf(userId, contest)
  const [participants] = await pool.query(
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1',
    [contest.id, userId]
  )
  if (!participants.length) return { joined: false, usedToday, remainingToday }
  const p = participants[0]
  const [entries] = await pool.query(
    `SELECT e.*, a.award_level AS award_level
     FROM photo_contest_entry e
     LEFT JOIN photo_contest_award a ON a.contest_id = e.contest_id AND a.entry_id = e.id
     WHERE e.participant_id = ? AND e.status <> 0 ORDER BY e.created_at ASC, e.id ASC`,
    [p.id]
  )
  // 已用名额口径 = 当前有效作品（status <> 0）：本人删除后释放名额，可重新上传
  const [countRows] = await pool.query(
    'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ? AND status <> 0',
    [p.id]
  )
  const usedSlots = Number(countRows[0].total) || 0
  const max = MAX_ENTRIES_PER_USER
  // 自己已发布作品（status=1）的实时排名：票数高于本作品的有效作品数 + 1（同票并列，与列表/详情口径一致）
  // 未发布作品（无作品 / 已下架 / 已删除）不参与排名，liveRank=0 由前端不展示
  let myRank = 0
  for (const row of entries) {
    if (Number(row.status) !== 1) continue
    const [rankRows] = await pool.query(
      'SELECT COUNT(*) AS ahead FROM photo_contest_entry WHERE contest_id = ? AND status = 1 AND vote_count > ?',
      [contest.id, Number(row.vote_count) || 0]
    )
    row.live_rank = (Number(rankRows[0] && rankRows[0].ahead) || 0) + 1
    if (!myRank) myRank = row.live_rank
  }
  return {
    joined: true,
    participantId: p.id,
    entryNo: Number(p.entry_no),
    displayName: p.display_name || '',
    joinedAt: toDateTimeText(p.created_at),
    usedSlots,
    maxEntries: max,
    remainingSlots: Math.max(max - usedSlots, 0),
    // 我的已发布作品实时排名（0 = 暂无已发布作品）
    myRank,
    usedToday,
    remainingToday,
    contact: mapContact(p),
    entries: entries.map((row) => mapMyEntry(row, contest.award_scheme))
  }
}

// 当前登录用户给本页作品投出的票数（列表卡片「已投 X 票」角标；未登录 / 未投过为 0）
async function attachMyVotes(rows, viewerId) {
  const list = Array.isArray(rows) ? rows : []
  if (!viewerId || !list.length) return list.map((row) => Object.assign({}, row, { myVotes: 0 }))
  const ids = list.map((row) => Number(row.id))
  const placeholders = ids.map(() => '?').join(',')
  const [voteRows] = await pool.query(
    `SELECT entry_id, COALESCE(SUM(votes), 0) AS total FROM photo_contest_vote WHERE voter_id = ? AND entry_id IN (${placeholders}) GROUP BY entry_id`,
    [viewerId].concat(ids)
  )
  const map = {}
  ;(voteRows || []).forEach((row) => { map[Number(row.entry_id)] = Number(row.total) || 0 })
  return list.map((row) => Object.assign({}, row, { myVotes: map[Number(row.id)] || 0 }))
}

// 当前登录用户对这些作品的点赞 / 收藏状态（一次查出，缺省为 false）
async function attachViewerFlags(rows, viewerId) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return []
  const ids = list.map((row) => Number(row.id))
  const liked = new Set()
  const favorited = new Set()
  if (viewerId) {
    const placeholders = ids.map(() => '?').join(',')
    const params = [viewerId].concat(ids)
    const [[likeRows], [favRows]] = await Promise.all([
      pool.query(`SELECT entry_id FROM photo_contest_entry_like WHERE user_id = ? AND entry_id IN (${placeholders})`, params),
      pool.query(`SELECT entry_id FROM photo_contest_entry_favorite WHERE user_id = ? AND entry_id IN (${placeholders})`, params)
    ])
    ;(likeRows || []).forEach((row) => liked.add(Number(row.entry_id)))
    ;(favRows || []).forEach((row) => favorited.add(Number(row.entry_id)))
  }
  return list.map((row) => Object.assign({}, row, {
    liked: liked.has(Number(row.id)),
    favorited: favorited.has(Number(row.id))
  }))
}

function mapPublicEntry(row, viewerId, rawScheme) {
  const displayName = row.display_name || row.nick_name || '参赛选手'
  return {
    id: Number(row.id),
    entryNo: Number(row.entry_no) || 0,
    title: row.title || '',
    description: row.description || '',
    imageUrl: row.image_url || '',
    // 全部图片（3-6 张，第一张与 imageUrl 封面一致）；旧数据回退 [imageUrl]
    imageUrls: parseEntryImages(row.images, row.image_url),
    voteCount: Number(row.vote_count) || 0,
    // 实时名次（仅列表下发；票数高于本作品的有效作品数 + 1，同票并列）
    liveRank: Number(row.liveRank !== undefined ? row.liveRank : row.live_rank) || 0,
    // 当前登录用户给该作品投出的票数（未登录 / 未投过为 0）
    myVotes: Number(row.my_votes !== undefined ? row.my_votes : row.myVotes) || 0,
    commentCount: Number(row.comment_count) || 0,
    awardLevel: Number(row.award_level) || 0,
    awardText: awardTextOf(row.award_level, rawScheme),
    awardPrize: awardPrizeOf(row.award_level, rawScheme),
    rankNo: Number(row.rank_no) || 0,
    createdAt: toDateTimeText(row.created_at),
    isMine: !!viewerId && Number(row.user_id) === Number(viewerId),
    author: {
      userId: Number(row.user_id),
      nickName: displayName,
      displayName,
      avatarUrl: row.avatar_url || '',
      // 是否允许被分身私信：作品详情页点作者头像打开 avatar-sheet 时用于区分「分身私信 / 私信」
      allowAnonymousPm: row.allow_anonymous_pm === undefined || row.allow_anonymous_pm === null
        ? true
        : Number(row.allow_anonymous_pm) !== 0
    }
  }
}

function pickText(value, max, required) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  if (!text) return required ? { error: '请填写内容' } : { value: '' }
  if (text.length > max) return { error: `内容不能超过${max}个字` }
  return { value: text }
}

function isAllowedImageUrl(value) {
  const url = String(value || '').trim()
  if (!url || url.length > 512) return false
  return HTTPS_URL.test(url) || LOCAL_UPLOAD_URL.test(url)
}

// ======================= 用户端接口 =======================

// GET /api/v1/contest/overview —— 赛事信息 + 统计 + 我的参赛状态
exports.overview = async (req, res) => {
  try {
    const now = new Date()
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const [statRows] = await pool.query(
      `SELECT
        (SELECT COUNT(*) FROM photo_contest_participant WHERE contest_id = ?) AS participants,
        (SELECT COUNT(*) FROM photo_contest_entry WHERE contest_id = ? AND status = 1) AS entries,
        (SELECT COALESCE(SUM(vote_count), 0) FROM photo_contest_entry WHERE contest_id = ? AND status = 1) AS votes`,
      [contest.id, contest.id, contest.id]
    )
    const stats = statRows[0] || {}
    const me = req.userId ? await loadMe(req.userId, contest) : null
    success(res, {
      contest: mapContest(contest, now),
      stats: {
        participants: Number(stats.participants) || 0,
        entries: Number(stats.entries) || 0,
        votes: Number(stats.votes) || 0
      },
      me
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/join —— 参加活动并领取参赛号（每个用户只能参加一次，重复调用返回原号码）
exports.join = async (req, res) => {
  const now = new Date()
  let contest
  try { contest = await publicContestOf(req, res) } catch (e) { return fail(res, safeMessage(e), 500) }
  if (!contest) return
  if (phaseOf(contest, now).entryOpen !== true) return fail(res, '当前不在投稿时间内，无法参加', 400)

  let displayName = String((req.body && req.body.displayName) || '').trim()
  if (displayName.length > DISPLAY_NAME_MAX) return fail(res, `昵称不能超过${DISPLAY_NAME_MAX}个字`, 400)
  // 个人联系方式：参加时可一并提交（也可之后再补填）；只校验已填写的字段格式
  const contact = readContact(req.body || {})
  const contactError = validateContact(contact, false)
  if (contactError) return fail(res, contactError, 400)
  const hasAnyContact = CONTACT_KEYS.some((key) => !!contact[key])

  let conn
  try {
    if (!displayName) {
      const [users] = await pool.query('SELECT nick_name FROM sys_user WHERE id = ? LIMIT 1', [req.userId])
      displayName = String((users[0] && users[0].nick_name) || '').trim().slice(0, DISPLAY_NAME_MAX)
    }
    if (!displayName) displayName = '参赛选手'

    conn = await pool.getConnection()
    await conn.beginTransaction()
    // 锁住赛事行：并发参加时参赛号串行分配、不重号
    const [contests] = await conn.query('SELECT next_entry_no FROM photo_contest WHERE id = ? FOR UPDATE', [contest.id])
    if (!contests.length) throw Object.assign(new Error('赛事不存在'), { expose: true })
    const [existing] = await conn.query(
      'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1',
      [contest.id, req.userId]
    )
    if (existing.length) {
      const p = existing[0]
      if (hasAnyContact) {
        // 只补齐缺失字段，不覆盖已保存的联系方式（修改走 PUT /contest/contact）
        await conn.query(
          `UPDATE photo_contest_participant SET
             real_name = IF(real_name = '', ?, real_name),
             student_no = IF(student_no = '', ?, student_no),
             phone = IF(phone = '', ?, phone),
             wechat = IF(wechat = '', ?, wechat),
             email = IF(email = '', ?, email),
             contact_updated_at = NOW()
           WHERE id = ?`,
          [contact.realName, contact.studentNo, contact.phone, contact.wechat, contact.email, p.id]
        )
      }
      await conn.commit()
      return success(res, {
        participant: { participantId: p.id, entryNo: Number(p.entry_no), displayName: p.display_name || '' },
        rejoined: true
      })
    }
    const nextNo = Number(contests[0].next_entry_no) || 1
    const [inserted] = await conn.query(
      `INSERT INTO photo_contest_participant
        (contest_id, user_id, display_name, entry_no, real_name, student_no, phone, wechat, email, contact_updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${hasAnyContact ? 'NOW()' : 'NULL'})`,
      [contest.id, req.userId, displayName, nextNo, contact.realName, contact.studentNo, contact.phone, contact.wechat, contact.email]
    )
    await conn.query('UPDATE photo_contest SET next_entry_no = ? WHERE id = ?', [nextNo + 1, contest.id])
    await conn.commit()
    success(res, {
      participant: { participantId: inserted.insertId, entryNo: nextNo, displayName },
      rejoined: false
    })
  } catch (e) {
    if (conn) { try { await conn.rollback() } catch (_) {} }
    // 唯一键兜底：并发下同一用户重复参加，直接返回已分配的结果
    if (e && e.code === 'ER_DUP_ENTRY') {
      try {
        const [rows] = await pool.query(
          'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1',
          [contest.id, req.userId]
        )
        if (rows.length) {
          const p = rows[0]
          return success(res, {
            participant: { participantId: p.id, entryNo: Number(p.entry_no), displayName: p.display_name || '' },
            rejoined: true
          })
        }
      } catch (_) {}
    }
    fail(res, e && e.expose ? e.message : safeMessage(e), 500)
  } finally {
    if (conn) conn.release()
  }
}

// 作品点赞 / 收藏切换（底部栏与首页帖子同款：赞、收藏、评论；与投票相互独立，不计入获奖票数）
async function toggleEntryMark(req, res, options) {
  const entryId = intId(req.params.id)
  if (!entryId) return fail(res, 'Invalid entry id', 400)
  const { table, countCol, activeKey, countKey } = options
  try {
    const [entries] = await pool.query(
      'SELECT id FROM photo_contest_entry WHERE id = ? AND status = 1 LIMIT 1',
      [entryId]
    )
    if (!entries.length) return fail(res, '作品不存在或已下架', 404)
    const [existing] = await pool.query(
      `SELECT id FROM ${table} WHERE entry_id = ? AND user_id = ? LIMIT 1`,
      [entryId, req.userId]
    )
    let active
    if (existing.length) {
      await pool.query(`DELETE FROM ${table} WHERE entry_id = ? AND user_id = ?`, [entryId, req.userId])
      active = false
    } else {
      // 唯一键 + INSERT IGNORE 挡并发重复点赞 / 收藏
      await pool.query(`INSERT IGNORE INTO ${table} (entry_id, user_id) VALUES (?, ?)`, [entryId, req.userId])
      active = true
    }
    // 计数值按明细表重算，避免并发下 +/-1 漂移
    await pool.query(
      `UPDATE photo_contest_entry SET ${countCol} = (SELECT COUNT(*) FROM ${table} WHERE entry_id = ?) WHERE id = ?`,
      [entryId, entryId]
    )
    const [countRows] = await pool.query(
      `SELECT ${countCol} AS total FROM photo_contest_entry WHERE id = ? LIMIT 1`,
      [entryId]
    )
    const payload = {}
    payload[activeKey] = active
    payload[countKey] = Number(countRows[0] && countRows[0].total) || 0
    success(res, payload)
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/entry/:id/like —— 点赞 / 取消点赞作品
exports.likeEntry = async (req, res) => {
  return toggleEntryMark(req, res, {
    table: 'photo_contest_entry_like', countCol: 'like_count', activeKey: 'liked', countKey: 'likeCount'
  })
}

// POST /api/v1/contest/entry/:id/favorite —— 收藏 / 取消收藏作品
exports.favoriteEntry = async (req, res) => {
  return toggleEntryMark(req, res, {
    table: 'photo_contest_entry_favorite', countCol: 'favorite_count', activeKey: 'favorited', countKey: 'favoriteCount'
  })
}

// PUT /api/v1/contest/contact —— 保存 / 修改个人联系方式（真实姓名、微信号或手机号必填，邮箱选填；仅本人与管理员可见）
exports.saveContact = async (req, res) => {
  const contact = readContact(req.body || {})
  const error = validateContact(contact, true)
  if (error) return fail(res, error, 400)
  try {
    const [rows] = await pool.query(
      'SELECT id FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1',
      [contestIdFromReq(req), req.userId]
    )
    if (!rows.length) return fail(res, '请先参加活动领取参赛号', 400)
    await pool.query(
      `UPDATE photo_contest_participant
       SET real_name = ?, student_no = ?, phone = ?, wechat = ?, email = ?, contact_updated_at = NOW()
       WHERE id = ?`,
      [contact.realName, contact.studentNo, contact.phone, contact.wechat, contact.email, rows[0].id]
    )
    success(res, { contact: Object.assign({}, contact, { complete: true }) })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/entry —— 提交作品（每人最多 1 件，机审已通过的图片直接公开）
exports.submitEntry = async (req, res) => {
  const body = req.body || {}
  const title = pickText(body.title, TITLE_MAX, true)
  if (title.error) return fail(res, title.error === '请填写内容' ? '请填写作品标题' : title.error, 400)
  const description = pickText(body.description, DESC_MAX, false)
  if (description.error) return fail(res, description.error, 400)
  // 图片列表：优先 body.imageUrls（3-6 张，第一张为封面）；兼容旧端只传 imageUrl
  const rawImages = Array.isArray(body.imageUrls)
    ? body.imageUrls
    : (Array.isArray(body.images) ? body.images : [])
  let imageUrls = rawImages.map((url) => String(url === undefined || url === null ? '' : url).trim()).filter((url) => !!url)
  if (!imageUrls.length) {
    const single = String(body.imageUrl || '').trim()
    if (single) imageUrls = [single]
  }
  if (imageUrls.length < ENTRY_IMAGES_MIN) return fail(res, `请至少上传${ENTRY_IMAGES_MIN}张作品图片`, 400)
  if (imageUrls.length > ENTRY_IMAGES_MAX) return fail(res, `最多上传${ENTRY_IMAGES_MAX}张作品图片`, 400)
  if (imageUrls.some((url) => !isAllowedImageUrl(url))) return fail(res, '图片地址无效，请重新上传', 400)
  const imageUrl = imageUrls[0]

  const now = new Date()
  let contest
  try { contest = await publicContestOf(req, res) } catch (e) { return fail(res, safeMessage(e), 500) }
  if (!contest) return
  if (phaseOf(contest, now).entryOpen !== true) return fail(res, '当前不在投稿时间内', 400)

  let conn
  try {
    conn = await pool.getConnection()
    await conn.beginTransaction()
    // 锁参赛者行：并发提交不会突破每人 1 件上限
    const [participants] = await conn.query(
      'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
      [contest.id, req.userId]
    )
    if (!participants.length) {
      await conn.rollback()
      return fail(res, '请先参加活动领取参赛号', 400)
    }
    const p = participants[0]
    if (!hasContactFields(p)) {
      await conn.rollback()
      return fail(res, '请先完善个人联系方式（真实姓名、微信号或手机号）后再提交作品', 400)
    }
    const [countRows] = await conn.query(
      'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ? AND status <> 0',
      [p.id]
    )
    const used = Number(countRows[0].total) || 0
    const max = MAX_ENTRIES_PER_USER
    if (used >= max) {
      await conn.rollback()
      return fail(res, `每人只能上传${max}件作品，你已上传，可删除原作品后重新上传`, 400)
    }
    const [inserted] = await conn.query(
      `INSERT INTO photo_contest_entry (contest_id, participant_id, user_id, entry_no, title, description, image_url, images, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [contest.id, p.id, req.userId, p.entry_no, title.value, description.value, imageUrl, JSON.stringify(imageUrls), ENTRY_STATUS.APPROVED]
    )
    await conn.commit()
    const [rows] = await pool.query('SELECT * FROM photo_contest_entry WHERE id = ? LIMIT 1', [inserted.insertId])
    const entry = rows.length ? mapMyEntry(rows[0], contest.award_scheme) : null
    success(res, { entry, usedSlots: used + 1, remainingSlots: Math.max(max - used - 1, 0) })
  } catch (e) {
    if (conn) { try { await conn.rollback() } catch (_) {} }
    fail(res, safeMessage(e), 500)
  } finally {
    if (conn) conn.release()
  }
}

// GET /api/v1/contest/entries —— 公开作品列表（只返回已通过且未下架的作品；最新/最热）
exports.listEntries = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1)
  const pageSize = clampPageSize(req.query.pageSize || 10, 20)
  const offset = (page - 1) * pageSize
  const sort = req.query.sort === 'hot' ? 'hot' : 'latest'
  // 搜索：匹配作品序号（支持 1 / 001 / No.1 / #1 / No.001）或作品标题（模糊）
  const keyword = String(req.query.keyword === undefined || req.query.keyword === null ? '' : req.query.keyword).trim().slice(0, 32)
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const orderBy = sort === 'hot' ? 'e.vote_count DESC, e.id DESC' : 'e.created_at DESC, e.id DESC'
    const params = [contest.id]
    let keywordSql = ''
    if (keyword) {
      const numMatch = keyword.match(/^(?:no\.?\s*|#)?0*(\d{1,6})$/i)
      const entryNo = numMatch ? Number(numMatch[1]) : 0
      if (entryNo > 0) {
        keywordSql = ' AND (e.title LIKE ? OR e.entry_no = ?)'
        params.push('%' + keyword + '%', entryNo)
      } else {
        keywordSql = ' AND e.title LIKE ?'
        params.push('%' + keyword + '%')
      }
    }
    const baseFrom = `FROM photo_contest_entry e
      JOIN photo_contest_participant p ON p.id = e.participant_id
      LEFT JOIN sys_user u ON u.id = e.user_id
      LEFT JOIN photo_contest_award a ON a.contest_id = e.contest_id AND a.entry_id = e.id
      WHERE e.contest_id = ? AND e.status = 1${keywordSql}`
    const [[countRows], [rows]] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS total ${baseFrom}`, params),
      pool.query(
        `SELECT e.id, e.user_id, e.entry_no, e.title, e.description, e.image_url, e.images, e.vote_count, e.like_count, e.favorite_count, e.comment_count, e.created_at,
                p.display_name, u.nick_name, u.avatar_url, a.award_level, a.rank_no,
                (SELECT COUNT(*) FROM photo_contest_entry e2 WHERE e2.contest_id = e.contest_id AND e2.status = 1 AND e2.vote_count > e.vote_count) AS ahead_count
         ${baseFrom} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        params.concat([pageSize, offset])
      )
    ])
    const total = Number(countRows[0].total) || 0
    const flagged = await attachViewerFlags(rows, req.userId)
    const withVotes = await attachMyVotes(flagged, req.userId)
    const list = withVotes.map((row) => mapPublicEntry(Object.assign({}, row, {
      // 实时名次：票数高于本作品的有效作品数 + 1（同票并列），列表卡片前三名标识用
      liveRank: row.ahead_count === undefined || row.ahead_count === null ? 0 : Number(row.ahead_count) + 1
    }), req.userId, contest.award_scheme))
    success(res, {
      list,
      total,
      page,
      pageSize,
      hasMore: offset + rows.length < total,
      sort,
      keyword,
      contest: mapContest(contest)
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/contest/entry/:id —— 作品详情（含我的投票数、今日剩余票数）
exports.entryDetail = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid entry id', 400)
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const [rows] = await pool.query(
      `SELECT e.id, e.user_id, e.entry_no, e.title, e.description, e.image_url, e.images, e.vote_count, e.like_count, e.favorite_count, e.comment_count, e.created_at,
              p.display_name, u.nick_name, u.avatar_url, u.allow_anonymous_pm, a.award_level, a.rank_no
       FROM photo_contest_entry e
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       LEFT JOIN photo_contest_award a ON a.contest_id = e.contest_id AND a.entry_id = e.id
       WHERE e.id = ? AND e.contest_id = ? AND e.status = 1 LIMIT 1`,
      [id, contest.id]
    )
    if (!rows.length) return fail(res, '作品不存在或已下架', 404)
    const flagged = await attachViewerFlags(rows, req.userId)
    let myVotes = 0
    let remainingToday = null
    if (req.userId) {
      const [voteRows] = await pool.query(
        'SELECT COALESCE(SUM(votes), 0) AS total FROM photo_contest_vote WHERE voter_id = ? AND entry_id = ?',
        [req.userId, id]
      )
      myVotes = Number(voteRows[0] && voteRows[0].total) || 0
      remainingToday = (await remainingVotesOf(req.userId, contest)).remainingToday
    }
    // 实时名次（仅用于海报等前台展示）：票数高于本作品的有效作品数 + 1，同票并列，与结算口径一致
    const [rankRows] = await pool.query(
      'SELECT COUNT(*) AS ahead FROM photo_contest_entry WHERE contest_id = ? AND status = 1 AND vote_count > ?',
      [contest.id, Number(rows[0].vote_count) || 0]
    )
    const liveRank = (Number(rankRows[0] && rankRows[0].ahead) || 0) + 1
    const entry = mapPublicEntry(Object.assign({}, flagged[0], { myVotes }), req.userId, contest.award_scheme)
    success(res, {
      entry,
      contest: mapContest(contest),
      myVotes,
      remainingToday,
      liveRank
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/contest/entry/:id/vote —— 给作品投票（body.votes 默认 1，可一次投多票；受每日额度约束）
exports.vote = async (req, res) => {
  const entryId = intId(req.params.id)
  if (!entryId) return fail(res, 'Invalid entry id', 400)
  const rawVotes = Number((req.body && req.body.votes) === undefined ? 1 : req.body.votes)
  if (!Number.isInteger(rawVotes) || rawVotes < 1) return fail(res, '投票数不正确', 400)
  if (rawVotes > 10) return fail(res, '单次投票最多10票', 400)

  const now = new Date()
  const voteDate = todayText(now)
  let conn
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    if (phaseOf(contest, now).voteOpen !== true) return fail(res, '当前不在投票时间内', 400)
    const limit = Number(contest.daily_vote_limit) || 10
    if (rawVotes > limit) return fail(res, `单次投票最多${limit}票`, 400)

    conn = await pool.getConnection()
    await conn.beginTransaction()
    const [entries] = await conn.query(
      'SELECT id, user_id, status, vote_count FROM photo_contest_entry WHERE id = ? AND contest_id = ? FOR UPDATE',
      [entryId, contest.id]
    )
    if (!entries.length || Number(entries[0].status) !== ENTRY_STATUS.APPROVED) {
      await conn.rollback()
      return fail(res, '作品不存在或已下架', 404)
    }
    if (Number(entries[0].user_id) === Number(req.userId)) {
      await conn.rollback()
      return fail(res, '不能给自己的作品投票', 400)
    }
    // 原子扣每日额度：used + votes <= limit 才更新，并发投票不会超额
    await conn.query(
      'INSERT IGNORE INTO photo_contest_vote_daily (contest_id, user_id, vote_date, used) VALUES (?, ?, ?, 0)',
      [contest.id, req.userId, voteDate]
    )
    const [quota] = await conn.query(
      'UPDATE photo_contest_vote_daily SET used = used + ? WHERE contest_id = ? AND user_id = ? AND vote_date = ? AND used + ? <= ?',
      [rawVotes, contest.id, req.userId, voteDate, rawVotes, limit]
    )
    if (!quota.affectedRows) {
      await conn.rollback()
      const left = (await remainingVotesOf(req.userId, contest)).remainingToday
      return fail(res, left > 0 ? `今日剩余 ${left} 票，不够本次投票` : `今日 ${limit} 票已用完，明天再来`, 400)
    }
    const ip = String(req.ip || '').slice(0, 64)
    await conn.query(
      'INSERT INTO photo_contest_vote (contest_id, entry_id, voter_id, votes, vote_date, ip) VALUES (?, ?, ?, ?, ?, ?)',
      [contest.id, entryId, req.userId, rawVotes, voteDate, ip]
    )
    await conn.query(
      'UPDATE photo_contest_entry SET vote_count = vote_count + ? WHERE id = ? AND status = 1',
      [rawVotes, entryId]
    )
    const [dailyRows] = await conn.query(
      'SELECT used FROM photo_contest_vote_daily WHERE contest_id = ? AND user_id = ? AND vote_date = ? LIMIT 1',
      [contest.id, req.userId, voteDate]
    )
    await conn.commit()
    const usedToday = Number(dailyRows[0] && dailyRows[0].used) || 0
    success(res, {
      entryId,
      votes: rawVotes,
      voteCount: Number(entries[0].vote_count) + rawVotes,
      usedToday,
      remainingToday: Math.max(limit - usedToday, 0)
    })
  } catch (e) {
    if (conn) { try { await conn.rollback() } catch (_) {} }
    fail(res, safeMessage(e), 500)
  } finally {
    if (conn) conn.release()
  }
}

// GET /api/v1/contest/awards —— 获奖公示（按名次区间奖项分组；只返回仍公开的获奖作品）
exports.awards = async (req, res) => {
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const [rows] = await pool.query(
      `SELECT a.entry_id, a.award_level, a.rank_no, a.vote_count,
              e.entry_no, e.title, e.image_url, e.user_id, p.display_name, u.nick_name, u.avatar_url
       FROM photo_contest_award a
       JOIN photo_contest_entry e ON e.id = a.entry_id
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       WHERE a.contest_id = ? AND e.status = 1
       ORDER BY a.award_level ASC, a.rank_no ASC, a.entry_id ASC`,
      [contest.id]
    )
    const tiers = contestSettleService.resolveAwardTiers(contest.award_scheme)
    const groups = tiers.map((tier) => ({ level: tier.level, name: tier.name, prize: tier.prize, items: [] }))
    rows.forEach((row) => {
      const group = groups.find((g) => g.level === Number(row.award_level))
      if (!group) return
      const nickName = row.display_name || row.nick_name || '参赛选手'
      group.items.push({
        entryId: Number(row.entry_id),
        entryNo: Number(row.entry_no) || 0,
        title: row.title || '',
        imageUrl: row.image_url || '',
        voteCount: Number(row.vote_count) || 0,
        rankNo: Number(row.rank_no) || 0,
        awardLevel: Number(row.award_level) || 0,
        awardText: awardTextOf(row.award_level, contest.award_scheme),
        awardPrize: awardPrizeOf(row.award_level, contest.award_scheme),
        author: {
          userId: Number(row.user_id),
          nickName,
          avatarUrl: row.avatar_url || ''
        }
      })
    })
    success(res, {
      contest: mapContest(contest),
      groups: groups.filter((g) => g.items.length),
      total: rows.length
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/contest/my —— 我的参赛信息与作品（含审核状态、驳回/下架原因）
exports.my = async (req, res) => {
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const me = await loadMe(req.userId, contest)
    success(res, { contest: mapContest(contest), me })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/contest/my/votes —— 我的投票记录（投过的作品 + 我投出的票数）
// 已下架 / 已删除的作品保留占位（不暴露图片与标题），票数仍计入已投出票数（当日额度不退回）
exports.myVotes = async (req, res) => {
  try {
    const contest = await publicContestOf(req, res)
    if (!contest) return
    const [rows] = await pool.query(
      `SELECT e.id, e.user_id, e.entry_no, e.title, e.description, e.image_url, e.vote_count, e.like_count, e.favorite_count, e.comment_count, e.created_at, e.status,
              p.display_name, u.nick_name, u.avatar_url, a.award_level, a.rank_no,
              mv.my_votes, mv.voted_at
       FROM (
         SELECT entry_id, SUM(votes) AS my_votes, MAX(created_at) AS voted_at
         FROM photo_contest_vote
         WHERE voter_id = ? AND contest_id = ?
         GROUP BY entry_id
       ) mv
       JOIN photo_contest_entry e ON e.id = mv.entry_id
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       LEFT JOIN photo_contest_award a ON a.contest_id = e.contest_id AND a.entry_id = e.id
       WHERE e.contest_id = ?
       ORDER BY mv.voted_at DESC, e.id DESC`,
      [req.userId, contest.id, contest.id]
    )
    const list = rows.map((row) => {
      const myVotes = Number(row.my_votes) || 0
      if (Number(row.status) !== 1) {
        // 非在架作品：只返回占位，不暴露图片 / 标题（下架原因可能涉及违规内容）
        return {
          id: Number(row.id),
          status: Number(row.status) || 0,
          offline: true,
          offlineText: Number(row.status) === 2 ? '该作品已下架' : '该作品已被作者删除',
          entryNo: 0,
          title: '',
          description: '',
          imageUrl: '',
          voteCount: 0,
          likeCount: 0,
          favoriteCount: 0,
          commentCount: 0,
          awardLevel: 0,
          awardText: '',
          awardPrize: '',
          rankNo: 0,
          createdAt: null,
          isMine: false,
          author: { userId: 0, nickName: '', displayName: '', avatarUrl: '' },
          myVotes,
          votedAt: toDateTimeText(row.voted_at)
        }
      }
      return Object.assign(mapPublicEntry(row, req.userId, contest.award_scheme), {
        myVotes,
        votedAt: toDateTimeText(row.voted_at)
      })
    })
    const totalVotes = list.reduce((sum, item) => sum + (Number(item.myVotes) || 0), 0)
    success(res, { list, total: list.length, totalVotes })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// DELETE /api/v1/contest/entry/:id —— 作者删除自己的作品（软删；删除后释放名额，可重新上传）
// PUT /api/v1/contest/entry/:id —— 作者编辑自己的作品（仅标题、说明；作品图片不可更改）
exports.updateEntry = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid entry id', 400)
  const body = req.body || {}
  const title = pickText(body.title, TITLE_MAX, true)
  if (title.error) return fail(res, title.error === '请填写内容' ? '请填写作品标题' : title.error, 400)
  const description = pickText(body.description, DESC_MAX, false)
  if (description.error) return fail(res, description.error, 400)
  try {
    const now = new Date()
    const contest = await publicContestOf(req, res)
    if (!contest) return
    if (phaseOf(contest, now).entryOpen !== true) return fail(res, '当前不在投稿时间内，无法编辑作品', 400)
    const [rows] = await pool.query(
      'SELECT id, status FROM photo_contest_entry WHERE id = ? AND user_id = ? AND contest_id = ? LIMIT 1',
      [id, req.userId, contest.id]
    )
    if (!rows.length) return fail(res, '作品不存在', 404)
    if (Number(rows[0].status) !== ENTRY_STATUS.APPROVED) return fail(res, '作品当前状态不可编辑', 400)
    // 只更新标题与说明，image_url 不参与更新（图片锁定不可更改）
    await pool.query(
      'UPDATE photo_contest_entry SET title = ?, description = ? WHERE id = ? AND user_id = ?',
      [title.value, description.value, id, req.userId]
    )
    const [updated] = await pool.query('SELECT * FROM photo_contest_entry WHERE id = ? LIMIT 1', [id])
    success(res, { entry: updated.length ? mapMyEntry(updated[0], contest.award_scheme) : null })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

exports.removeEntry = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid entry id', 400)
  try {
    const now = new Date()
    const contest = await publicContestOf(req, res)
    if (!contest) return
    if (phaseOf(contest, now).entryOpen !== true) return fail(res, '当前不在投稿时间内，无法删除作品', 400)
    const [rows] = await pool.query(
      'SELECT id, status FROM photo_contest_entry WHERE id = ? AND user_id = ? AND contest_id = ? LIMIT 1',
      [id, req.userId, contest.id]
    )
    if (!rows.length) return fail(res, '作品不存在', 404)
    if (Number(rows[0].status) === ENTRY_STATUS.DELETED) return fail(res, '作品已删除', 400)
    // 已通过 / 已下架的作品均允许作者本人删除（软删后释放名额）
    const [result] = await pool.query(
      'UPDATE photo_contest_entry SET status = 0 WHERE id = ? AND user_id = ? AND status <> 0',
      [id, req.userId]
    )
    if (!result.affectedRows) return fail(res, '作品状态已变化，请刷新后重试', 400)
    success(res, { id })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// ======================= 管理端接口（adminRoutes + requireAdmin('content.manage')） =======================

async function audit(req, action, targetId, detail) {
  try {
    await writeAdminAudit(req, action, 'photo_contest_entry', targetId, detail)
  } catch (e) {
    console.error('[admin-audit]', e.message)
  }
}

// GET /api/v1/admin/contest/overview —— 赛事概况（统计数字与前台同表同口径）
exports.adminOverview = async (req, res) => {
  try {
    const now = new Date()
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    const [rows] = await pool.query(
      `SELECT
        (SELECT COUNT(*) FROM photo_contest_participant WHERE contest_id = ?) AS participants,
        (SELECT COUNT(*) FROM photo_contest_entry WHERE contest_id = ? AND status = 1) AS approvedEntries,
        (SELECT COUNT(*) FROM photo_contest_entry WHERE contest_id = ? AND status = 2) AS removedEntries,
        (SELECT COALESCE(SUM(vote_count), 0) FROM photo_contest_entry WHERE contest_id = ? AND status = 1) AS votes,
        (SELECT COALESCE(SUM(votes), 0) FROM photo_contest_vote WHERE contest_id = ? AND vote_date = ?) AS todayVotes`,
      [contest.id, contest.id, contest.id, contest.id, contest.id, todayText(now)]
    )
    const s = rows[0] || {}
    const [awardRows] = await pool.query(
      `SELECT a.entry_id, a.award_level, a.rank_no, a.vote_count, e.entry_no, e.title,
              p.display_name, u.nick_name
       FROM photo_contest_award a
       JOIN photo_contest_entry e ON e.id = a.entry_id
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       WHERE a.contest_id = ? ORDER BY a.award_level ASC, a.rank_no ASC LIMIT 200`,
      [contest.id]
    )
    success(res, {
      contest: mapContest(contest, now),
      stats: {
        participants: Number(s.participants) || 0,
        approvedEntries: Number(s.approvedEntries) || 0,
        removedEntries: Number(s.removedEntries) || 0,
        votes: Number(s.votes) || 0,
        todayVotes: Number(s.todayVotes) || 0
      },
      awards: awardRows.map((row) => ({
        entryId: Number(row.entry_id),
        awardLevel: Number(row.award_level) || 0,
        awardText: awardTextOf(row.award_level, contest.award_scheme),
        awardPrize: awardPrizeOf(row.award_level, contest.award_scheme),
        rankNo: Number(row.rank_no) || 0,
        voteCount: Number(row.vote_count) || 0,
        entryNo: Number(row.entry_no) || 0,
        title: row.title || '',
        authorName: row.display_name || row.nick_name || '参赛选手'
      }))
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/admin/contest/entries —— 作品列表（含已下架，分页 + 关键词 + 状态筛选）
exports.adminEntries = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1)
  const pageSize = clampPageSize(req.query.pageSize || 30, 50)
  const offset = (page - 1) * pageSize
  const keyword = String(req.query.keyword || '').trim().slice(0, 32)
  const status = ['approved', 'removed'].indexOf(req.query.status) >= 0 ? req.query.status : 'all'
  // 排序：latest 最新发布（默认）/ hot 票数最高 / reported 待处理举报最多优先
  const sort = ['latest', 'hot', 'reported'].indexOf(req.query.sort) >= 0 ? req.query.sort : 'latest'
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    let where = 'WHERE e.contest_id = ? AND e.status IN (1, 2)'
    const params = [contest.id]
    if (status === 'approved') where += ' AND e.status = 1'
    if (status === 'removed') where += ' AND e.status = 2'
    if (keyword) {
      where += ' AND (e.title LIKE ? OR p.display_name LIKE ? OR u.nick_name LIKE ? OR e.entry_no = ?)'
      const q = '%' + keyword + '%'
      params.push(q, q, q, /^\d{1,6}$/.test(keyword) ? Number(keyword) : 0)
    }
    const fromSql = `FROM photo_contest_entry e
      JOIN photo_contest_participant p ON p.id = e.participant_id
      LEFT JOIN sys_user u ON u.id = e.user_id
      LEFT JOIN photo_contest_award a ON a.contest_id = e.contest_id AND a.entry_id = e.id
      LEFT JOIN (
        SELECT target_id, COUNT(*) AS report_count
        FROM content_report
        WHERE target_type = 'contest_entry' AND status IN ('pending', 'processing')
        GROUP BY target_id
      ) rp ON rp.target_id = e.id
      ${where}`
    const orderBy = sort === 'hot'
      ? 'e.vote_count DESC, e.id DESC'
      : (sort === 'reported'
        ? 'COALESCE(rp.report_count, 0) DESC, e.created_at DESC, e.id DESC'
        : 'e.created_at DESC, e.id DESC')
    const [[countRows], [rows]] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS total ${fromSql}`, params),
      pool.query(
        `SELECT e.id, e.participant_id, e.user_id, e.entry_no, e.title, e.description, e.image_url, e.images,
                e.status, e.audit_note, e.audited_at, e.vote_count, e.comment_count, e.created_at,
                p.display_name, u.nick_name, u.avatar_url, a.award_level, a.rank_no,
                COALESCE(rp.report_count, 0) AS report_count
         ${fromSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        params.concat([pageSize, offset])
      )
    ])
    const total = Number(countRows[0].total) || 0
    const list = rows.map((row) => ({
      id: Number(row.id),
      participantId: Number(row.participant_id),
      userId: Number(row.user_id),
      entryNo: Number(row.entry_no) || 0,
      title: row.title || '',
      description: row.description || '',
      imageUrl: row.image_url || '',
      // 多图作品（3-6 张，第一张为封面）：后台列表展示全部图片；旧数据无 images 时回退单张 image_url
      imageUrls: parseEntryImages(row.images, row.image_url),
      status: Number(row.status),
      statusText: ENTRY_STATUS_TEXT[Number(row.status)] || '未知',
      auditNote: row.audit_note || '',
      auditedAt: toDateTimeText(row.audited_at),
      voteCount: Number(row.vote_count) || 0,
      commentCount: Number(row.comment_count) || 0,
      reportCount: Number(row.report_count) || 0,
      awardLevel: Number(row.award_level) || 0,
      awardText: awardTextOf(row.award_level, contest.award_scheme),
      awardPrize: awardPrizeOf(row.award_level, contest.award_scheme),
      rankNo: Number(row.rank_no) || 0,
      createdAt: toDateTimeText(row.created_at),
      author: {
        userId: Number(row.user_id),
        displayName: row.display_name || row.nick_name || '参赛选手',
        nickName: row.nick_name || '',
        avatarUrl: normalizeAuthorAvatar(row.avatar_url)
      }
    }))
    success(res, { list, total, page, pageSize, hasMore: offset + rows.length < total, status, sort })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// 作者头像地址归一化：旧版 `/assets/avatar2/1 (39).jpg` 路径在真机渲染失败，转成现行 avatar_39.jpg
function normalizeAuthorAvatar(url) {
  try { return require('../utils/defaultProfile').normalizeLegacyAvatarUrl(url) || '' } catch (e) { return String(url || '') }
}

// POST /api/v1/admin/contest/entries/:id/audit —— 作品审核：下架 / 恢复（body.action = remove | restore）
exports.adminAuditEntry = async (req, res) => {
  const id = intId(req.params.id)
  if (!id) return fail(res, 'Invalid entry id', 400)
  const action = String((req.body && req.body.action) || '')
  if (['remove', 'restore'].indexOf(action) < 0) return fail(res, '审核操作不正确', 400)
  const note = String((req.body && req.body.note) || '').trim()
  if (note.length > NOTE_MAX) return fail(res, `审核备注不能超过${NOTE_MAX}个字`, 400)
  try {
    // 多期次：单条审核按作品自身归属期次定位（举报处理等未带 contestId 的场景也能命中往期作品）
    const [entryRows] = await pool.query('SELECT contest_id FROM photo_contest_entry WHERE id = ? LIMIT 1', [id])
    if (!entryRows.length) return fail(res, '作品不存在或状态已变化，请刷新后重试', 409)
    const contest = await ensureContest(entryRows[0].contest_id)
    if (!contest) return fail(res, '期次不存在', 404)
    const fromStatus = action === 'remove' ? ENTRY_STATUS.APPROVED : ENTRY_STATUS.REMOVED
    const toStatus = action === 'remove' ? ENTRY_STATUS.REMOVED : ENTRY_STATUS.APPROVED
    const [result] = await pool.query(
      `UPDATE photo_contest_entry
       SET status = ?, audit_note = ?, audited_by = ?, audited_at = NOW()
       WHERE id = ? AND contest_id = ? AND status = ?`,
      [toStatus, note, req.userId, id, contest.id, fromStatus]
    )
    if (!result.affectedRows) return fail(res, '作品不存在或状态已变化，请刷新后重试', 409)
    await audit(req, `contest.entry.${action}`, id, {
      action, note, fromStatus, toStatus
    })
    success(res, { id, status: toStatus, statusText: ENTRY_STATUS_TEXT[toStatus], auditNote: note })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/entries/batch-audit —— 批量下架 / 恢复作品（body.ids / body.action / body.note）
exports.adminBatchAuditEntries = async (req, res) => {
  const body = req.body || {}
  const action = String(body.action || '')
  if (['remove', 'restore'].indexOf(action) < 0) return fail(res, '审核操作不正确', 400)
  const rawIds = Array.isArray(body.ids) ? body.ids : []
  const ids = Array.from(new Set(rawIds.map((v) => intId(v)).filter((n) => n > 0)))
  if (!ids.length) return fail(res, '请先选择作品', 400)
  if (ids.length > 100) return fail(res, '一次最多批量处理 100 件作品', 400)
  const note = String(body.note || '').trim()
  if (note.length > NOTE_MAX) return fail(res, `审核备注不能超过${NOTE_MAX}个字`, 400)
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    const fromStatus = action === 'remove' ? ENTRY_STATUS.APPROVED : ENTRY_STATUS.REMOVED
    const toStatus = action === 'remove' ? ENTRY_STATUS.REMOVED : ENTRY_STATUS.APPROVED
    const placeholders = ids.map(() => '?').join(',')
    const [result] = await pool.query(
      `UPDATE photo_contest_entry
       SET status = ?, audit_note = ?, audited_by = ?, audited_at = NOW()
       WHERE id IN (${placeholders}) AND contest_id = ? AND status = ?`,
      [toStatus, note, req.userId].concat(ids, [contest.id, fromStatus])
    )
    const updated = Number(result && result.affectedRows) || 0
    try {
      await writeAdminAudit(req, `contest.entry.batch_${action}`, 'photo_contest_entry', 0, {
        action, ids, updated, fromStatus, toStatus
      })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, { updated, skipped: ids.length - updated, status: toStatus, statusText: ENTRY_STATUS_TEXT[toStatus] })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/admin/contest/participants —— 参赛信息列表（参赛号 / 展示昵称 / 账号 / 作品数 / 获票数）
exports.adminParticipants = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1)
  const pageSize = clampPageSize(req.query.pageSize || 30, 50)
  const offset = (page - 1) * pageSize
  const keyword = String(req.query.keyword || '').trim().slice(0, 32)
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    let where = 'WHERE p.contest_id = ?'
    const params = [contest.id]
    if (keyword) {
      where += ' AND (p.display_name LIKE ? OR u.nick_name LIKE ? OR p.entry_no = ?)'
      const q = '%' + keyword + '%'
      params.push(q, q, /^\d{1,6}$/.test(keyword) ? Number(keyword) : 0)
    }
    const fromSql = `FROM photo_contest_participant p LEFT JOIN sys_user u ON u.id = p.user_id ${where}`
    const [[countRows], [rows]] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS total ${fromSql}`, params),
      pool.query(
        `SELECT p.id, p.user_id, p.display_name, p.entry_no, p.created_at,
                p.real_name, p.student_no, p.phone, p.wechat, p.email, p.contact_updated_at,
                u.nick_name, u.avatar_url,
                (SELECT COUNT(*) FROM photo_contest_entry e WHERE e.participant_id = p.id AND e.status IN (1, 2)) AS entry_count,
                (SELECT COALESCE(SUM(e.vote_count), 0) FROM photo_contest_entry e WHERE e.participant_id = p.id AND e.status = 1) AS vote_count
         ${fromSql} ORDER BY p.entry_no ASC LIMIT ? OFFSET ?`,
        params.concat([pageSize, offset])
      )
    ])
    const total = Number(countRows[0].total) || 0
    const list = rows.map((row) => ({
      id: Number(row.id),
      userId: Number(row.user_id),
      entryNo: Number(row.entry_no) || 0,
      displayName: row.display_name || row.nick_name || '参赛选手',
      nickName: row.nick_name || '',
      avatarUrl: row.avatar_url || '',
      entryCount: Number(row.entry_count) || 0,
      voteCount: Number(row.vote_count) || 0,
      // 联系方式（管理后台「参赛信息」查看，用于获奖联系；前台任何公开接口都不返回）
      realName: row.real_name || '',
      studentNo: row.student_no || '',
      phone: row.phone || '',
      wechat: row.wechat || '',
      email: row.email || '',
      contactUpdatedAt: toDateTimeText(row.contact_updated_at),
      createdAt: toDateTimeText(row.created_at)
    }))
    success(res, { list, total, page, pageSize, hasMore: offset + rows.length < total })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// PUT /api/v1/admin/contest/participants/:id —— 编辑参赛者信息（展示昵称 + 联系方式；仅管理后台可见）
exports.adminUpdateParticipant = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid participant id', 400)
  const body = req.body || {}
  try {
    const [rows] = await pool.query('SELECT * FROM photo_contest_participant WHERE id = ? LIMIT 1', [id])
    if (!rows.length) return fail(res, '参赛者不存在', 404)
    const participant = rows[0]
    const contest = await ensureContest(participant.contest_id)
    if (!contest) return fail(res, '期次不存在', 404)
    if (Number(contest.archived) === 1) return fail(res, '已归档的期次只读，不可修改参赛信息', 400)
    const displayName = pickText(body.displayName, DISPLAY_NAME_MAX, true)
    if (displayName.error) return fail(res, displayName.error === '请填写内容' ? '请填写展示昵称' : '展示昵称不能超过' + DISPLAY_NAME_MAX + '个字', 400)
    const contact = {
      realName: String(body.realName === undefined || body.realName === null ? '' : body.realName).trim(),
      phone: String(body.phone === undefined || body.phone === null ? '' : body.phone).trim(),
      email: String(body.email === undefined || body.email === null ? '' : body.email).trim()
    }
    const contactError = validateContact({ realName: contact.realName, studentNo: '', phone: contact.phone, wechat: '', email: contact.email }, false)
    if (contactError) return fail(res, contactError, 400)
    await pool.query(
      `UPDATE photo_contest_participant
       SET display_name = ?, real_name = ?, phone = ?, email = ?, contact_updated_at = NOW()
       WHERE id = ? AND contest_id = ?`,
      [displayName.value, contact.realName, contact.phone, contact.email, id, contest.id]
    )
    try {
      await writeAdminAudit(req, 'contest.participant.update', 'photo_contest_participant', id, {
        contestId: contest.id, fields: ['displayName', 'realName', 'phone', 'email']
      })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, { id, updated: true })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// DELETE /api/v1/admin/contest/participants/:id —— 删除参赛者信息（无作品记录才可删；删除后回收该期参赛号计数）
exports.adminDeleteParticipant = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid participant id', 400)
  let conn
  try {
    conn = await pool.getConnection()
    await conn.beginTransaction()
    const [rows] = await conn.query('SELECT * FROM photo_contest_participant WHERE id = ? FOR UPDATE', [id])
    if (!rows.length) {
      await conn.rollback()
      return fail(res, '参赛者不存在', 404)
    }
    const participant = rows[0]
    const contest = await ensureContest(participant.contest_id)
    if (!contest) {
      await conn.rollback()
      return fail(res, '期次不存在', 404)
    }
    if (Number(contest.archived) === 1) {
      await conn.rollback()
      return fail(res, '已归档的期次只读，不可删除参赛信息', 400)
    }
    const [[entryCnt]] = await conn.query('SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?', [id])
    if (Number(entryCnt && entryCnt.total) > 0) {
      await conn.rollback()
      return fail(res, '该参赛者已提交过作品，不可删除参赛信息；请先在「参赛作品」中处理其作品', 400)
    }
    await conn.query('DELETE FROM photo_contest_participant WHERE id = ?', [id])
    // 回收参赛号：按剩余参赛者最大参赛号重新计算 next_entry_no（避免删除末尾参赛者后号码跳号）
    const [[maxRow]] = await conn.query('SELECT COALESCE(MAX(entry_no), 0) AS max_no FROM photo_contest_participant WHERE contest_id = ?', [contest.id])
    const nextEntryNo = (Number(maxRow && maxRow.max_no) || 0) + 1
    await conn.query('UPDATE photo_contest SET next_entry_no = ? WHERE id = ?', [nextEntryNo, contest.id])
    await conn.commit()
    try {
      await writeAdminAudit(req, 'contest.participant.delete', 'photo_contest_participant', id, {
        contestId: contest.id, entryNo: Number(participant.entry_no) || 0
      })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, { id, deleted: true, nextEntryNo })
  } catch (e) {
    if (conn) { try { await conn.rollback() } catch (_) {} }
    fail(res, safeMessage(e), 500)
  } finally {
    if (conn) conn.release()
  }
}

// GET /api/v1/admin/contest/awards/export —— 获奖名单导出数据（含领奖联系方式，仅管理员可见）
exports.adminAwardExport = async (req, res) => {
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    const [rows] = await pool.query(
      `SELECT a.entry_id, a.award_level, a.rank_no, a.vote_count, e.entry_no, e.title,
              p.display_name, p.real_name, p.student_no, p.phone, p.wechat, p.email, u.nick_name
       FROM photo_contest_award a
       JOIN photo_contest_entry e ON e.id = a.entry_id
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       WHERE a.contest_id = ?
       ORDER BY a.award_level ASC, a.rank_no ASC, a.entry_id ASC`,
      [contest.id]
    )
    const list = rows.map((row) => ({
      entryId: Number(row.entry_id),
      awardLevel: Number(row.award_level) || 0,
      awardText: awardTextOf(row.award_level, contest.award_scheme),
      awardPrize: awardPrizeOf(row.award_level, contest.award_scheme),
      rankNo: Number(row.rank_no) || 0,
      voteCount: Number(row.vote_count) || 0,
      entryNo: Number(row.entry_no) || 0,
      title: row.title || '',
      authorName: row.display_name || row.nick_name || '参赛选手',
      realName: row.real_name || '',
      studentNo: row.student_no || '',
      phone: row.phone || '',
      wechat: row.wechat || '',
      email: row.email || ''
    }))
    success(res, { contest: mapContest(contest), list, total: list.length })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/admin/contest/award-poster —— 获奖公示海报数据（各奖项分组 + 活动页小程序码）
exports.adminAwardPoster = async (req, res) => {
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    const [awardRows] = await pool.query(
      `SELECT a.entry_id, a.award_level, a.rank_no, a.vote_count,
              e.entry_no, e.title, p.display_name, u.nick_name
       FROM photo_contest_award a
       JOIN photo_contest_entry e ON e.id = a.entry_id
       JOIN photo_contest_participant p ON p.id = e.participant_id
       LEFT JOIN sys_user u ON u.id = e.user_id
       WHERE a.contest_id = ?
       ORDER BY a.award_level ASC, a.rank_no ASC, a.entry_id ASC`,
      [contest.id]
    )
    const tiers = contestSettleService.resolveAwardTiers(contest.award_scheme)
    const groups = tiers.map((tier) => ({ level: tier.level, name: tier.name, prize: tier.prize, items: [] }))
    awardRows.forEach((row) => {
      const group = groups.find((g) => g.level === Number(row.award_level))
      if (!group) return
      group.items.push({
        entryId: Number(row.entry_id),
        entryNo: Number(row.entry_no) || 0,
        title: row.title || '',
        authorName: row.display_name || row.nick_name || '参赛选手',
        voteCount: Number(row.vote_count) || 0,
        rankNo: Number(row.rank_no) || 0
      })
    })
    let qrDataUrl = ''
    try {
      if (typeof wxacodeController.contestAwardWxacode === 'function') {
        qrDataUrl = await wxacodeController.contestAwardWxacode(contest.id)
      }
    } catch (e) { console.error('[contest-award-poster] 小程序码生成失败:', e.message) }
    success(res, {
      contest: mapContest(contest),
      groups: groups.filter((g) => g.items.length),
      totalAwards: awardRows.length,
      qrDataUrl
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/settle —— 立即结算 / 重新结算（force = 已结算后重算；结束时自动结算失败也可手动兜底）
exports.adminSettle = async (req, res) => {
  try {
    const contest = await ensureContest(contestIdFromReq(req))
    if (!contest) return fail(res, '期次不存在', 404)
    const force = !!(req.body && req.body.force)
    const result = await contestSettleService.settleContest(contest.id, { force, trigger: 'admin' })
    if (!result || !result.settled) return fail(res, result && result.alreadySettled ? '活动已结算，如需重算请点「重新结算」' : '结算失败，请稍后重试', 400)
    try {
      await writeAdminAudit(req, 'contest.settle', 'photo_contest', contest.id, { force, awardsCount: result.awardsCount, notified: result.notified })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, result)
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// PUT /api/v1/admin/contest —— 更新赛事配置（活动开关 status / 标题 / 说明）
exports.adminUpdateContest = async (req, res) => {
  const body = req.body || {}
  // 目标期次：优先路径参数 /:id，其次 body.contestId，最后中间件解析的默认期次（兼容旧调用）
  const targetId = intId(req.params && req.params.id) || intId(body.contestId) || contestIdFromReq(req)
  const patch = {}
  if (body.status !== undefined) {
    const status = Number(body.status)
    if (status !== 0 && status !== 1) return fail(res, '活动状态不正确', 400)
    patch.status = status
  }
  if (body.title !== undefined) {
    const title = pickText(body.title, 64, true)
    if (title.error) return fail(res, title.error, 400)
    patch.title = title.value
  }
  if (body.subtitle !== undefined) {
    const subtitle = pickText(body.subtitle, 120, false)
    if (subtitle.error) return fail(res, subtitle.error, 400)
    patch.subtitle = subtitle.value
  }
  if (body.intro !== undefined) {
    const intro = pickText(body.intro, 2000, false)
    if (intro.error) return fail(res, intro.error, 400)
    patch.intro = intro.value
  }
  // 活动封面图：https 外链或站内 /uploads/ 路径；留空 = 使用内置默认封面
  if (body.coverUrl !== undefined) {
    const coverUrl = String(body.coverUrl === null ? '' : body.coverUrl).trim()
    if (coverUrl.length > 512) return fail(res, '封面图地址不能超过512个字符', 400)
    if (coverUrl && !HTTPS_URL.test(coverUrl) && !LOCAL_UPLOAD_URL.test(coverUrl)) {
      return fail(res, '封面图地址无效，请重新上传', 400)
    }
    patch.cover_url = coverUrl
  }
  // 赛程时间（投稿 / 投票的开始与截止）：空值 = 不限制；统一存 'YYYY-MM-DD HH:mm:ss'
  const timeFields = [
    ['entryOpenAt', 'entry_open_at', '投稿开始时间'],
    ['entryCloseAt', 'entry_close_at', '投稿截止时间'],
    ['voteOpenAt', 'vote_open_at', '投票开始时间'],
    ['voteCloseAt', 'vote_close_at', '投票截止时间']
  ]
  for (const [key, column, label] of timeFields) {
    if (body[key] === undefined) continue
    const parsed = normalizeDateTimeInput(body[key])
    if (!parsed.ok) return fail(res, label + parsed.error, 400)
    patch[column] = parsed.value
  }
  if (body.dailyVoteLimit !== undefined) {
    const limit = Number(body.dailyVoteLimit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail(res, '每人每天票数需为 1-100 的整数', 400)
    patch.daily_vote_limit = limit
  }
  if (body.awardQuota !== undefined) {
    const q = body.awardQuota
    if (!q || typeof q !== 'object') return fail(res, '获奖名额配置格式不正确', 400)
    const mode = q.mode === 'percent' ? 'percent' : 'fixed'
    const nums = {}
    for (const key of ['first', 'second', 'third']) {
      const n = Number(q[key])
      if (!Number.isInteger(n) || n < 0 || (mode === 'percent' && n > 100) || n > 999) {
        return fail(res, '获奖名额必须为非负整数' + (mode === 'percent' ? '（百分比 0-100）' : ''), 400)
      }
      nums[key] = n
    }
    patch.award_quota = JSON.stringify({ mode, first: nums.first, second: nums.second, third: nums.third })
  }
  // 奖项设置（名称 + 奖品文案）：固定 5 档名次区间不可增删，按 level 保存自定义文案；
  // NULL / 空数组 = 恢复默认方案。保存后同步前台活动页奖品展示、获奖公示与结算评奖
  if (body.awardScheme !== undefined) {
    if (body.awardScheme === null || (Array.isArray(body.awardScheme) && !body.awardScheme.length)) {
      patch.award_scheme = null
    } else {
      const raw = body.awardScheme
      if (!Array.isArray(raw)) return fail(res, '奖项设置格式不正确', 400)
      const defaults = contestSettleService.AWARD_TIERS
      if (raw.length !== defaults.length) return fail(res, `奖项设置需包含完整的 ${defaults.length} 档奖项`, 400)
      const normalized = []
      for (let i = 0; i < defaults.length; i++) {
        const item = raw[i] || {}
        const level = Number(item.level === undefined ? defaults[i].level : item.level)
        if (level !== defaults[i].level) return fail(res, '奖项设置顺序不正确，请刷新后重试', 400)
        const name = pickText(item.name, 20, true)
        if (name.error) return fail(res, `第${i + 1}档奖项名称需填写且不超过20个字`, 400)
        const prize = pickText(item.prize, 60, true)
        if (prize.error) return fail(res, `第${i + 1}档奖品内容需填写且不超过60个字`, 400)
        normalized.push({ level, name: name.value, prize: prize.value })
      }
      patch.award_scheme = JSON.stringify(normalized)
    }
  }
  if (!Object.keys(patch).length) return fail(res, '没有需要更新的内容', 400)
  try {
    const contest = await ensureContest(targetId)
    if (!contest) return fail(res, '期次不存在', 404)
    if (Number(contest.archived) === 1) return fail(res, '已归档的期次只读，不可修改', 400)
    // 时间先后校验：开始时间不能晚于截止时间（NULL = 不限制）
    const mergedTime = (col) => (patch[col] !== undefined ? patch[col] : contest[col])
    const entryStart = parseTime(mergedTime('entry_open_at'))
    const entryEnd = parseTime(mergedTime('entry_close_at'))
    if (entryStart && entryEnd && entryStart.getTime() > entryEnd.getTime()) {
      return fail(res, '投稿截止时间需晚于投稿开始时间', 400)
    }
    const voteStart = parseTime(mergedTime('vote_open_at'))
    const voteEnd = parseTime(mergedTime('vote_close_at'))
    if (voteStart && voteEnd && voteStart.getTime() > voteEnd.getTime()) {
      return fail(res, '投票截止时间需晚于投票开始时间', 400)
    }
    const status = patch.status
    const fields = Object.assign({}, patch)
    delete fields.status
    if (Object.keys(fields).length) await pool.query('UPDATE photo_contest SET ? WHERE id = ?', [fields, contest.id])
    let settleResult = null
    if (status === 0) {
      // 结束活动：先关闸（立即无新投稿 / 新投票），再自动结算评奖；已结算过则保持原结果
      await pool.query('UPDATE photo_contest SET status = 0 WHERE id = ?', [contest.id])
      settleResult = await contestSettleService.settleContest(contest.id, { force: false, trigger: 'admin_status' })
    } else if (status === 1) {
      // 重新开启：清空已公布的获奖名单并允许重新投稿 / 投票，下次结束时重新评奖
      await contestSettleService.reopenContest(contest.id)
    }
    try {
      await writeAdminAudit(req, 'contest.update', 'photo_contest', contest.id, {
        fields: Object.keys(patch),
        status: status === undefined ? undefined : status,
        settled: settleResult ? !!settleResult.settled : undefined,
        awardsCount: settleResult ? settleResult.awardsCount : undefined
      })
    } catch (e) { console.error('[admin-audit]', e.message) }
    const updated = await ensureContest(contest.id)
    success(res, { contest: mapContest(updated), settleResult })
  } catch (e) { fail(res, safeMessage(e), 500) }
}


// ======================= 多期次（2026-12-17） =======================

// 期次展示映射：editionNo 按期次创建顺序从 1 递增；当前进行中的期次是默认展示期
function mapEdition(row, editionNo) {
  const archived = !!Number(row.archived)
  const isDraft = !!Number(row.is_draft)
  const active = Number(row.status) === 1 && !archived && !isDraft
  const settled = !!row.settled_at
  let statusText = '已结束'
  if (isDraft) statusText = '草稿（未发布）'
  else if (archived) statusText = '已归档'
  else if (active) statusText = '进行中'
  else if (settled) statusText = '已结束 · 已公示'
  return {
    id: Number(row.id),
    editionNo,
    title: row.title || '校园摄影大赛',
    subtitle: row.subtitle || '',
    status: Number(row.status) || 0,
    active,
    archived,
    isDraft,
    settled,
    settledAt: toDateTimeText(row.settled_at),
    createdAt: toDateTimeText(row.created_at),
    statusText
  }
}

// GET /api/v1/contest/editions —— 公开期次列表（不含草稿）：当前期 + 往期回顾
exports.editions = async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM photo_contest WHERE is_draft = 0 ORDER BY id ASC'
    )
    // 当前登录用户参加过哪些期（供「我的参与」tab 逐期显示摄影卡片）
    const joinedMap = {}
    if (req.userId) {
      try {
        const [parts] = await pool.query(
          'SELECT contest_id FROM photo_contest_participant WHERE user_id = ?',
          [req.userId]
        )
        ;(parts || []).forEach((row) => { joinedMap[Number(row.contest_id)] = true })
      } catch (e) { /* 参与查询失败不影响公开期次列表 */ }
    }
    const now = new Date()
    const asc = rows.map((row, idx) => {
      const editionNo = idx + 1
      // 合并赛事阶段字段（封面 / 投稿投票开关 / 时间 / 票数上限 / 奖项）与期次字段，供活动列表每期独立卡片直接使用
      return Object.assign({}, mapContest(row, now), mapEdition(row, editionNo), {
        editionNo,
        joined: !!joinedMap[Number(row.id)]
      })
    })
    const desc = asc.slice().reverse()
    const active = desc.find((item) => item.active) || null
    const current = active || desc[0] || null
    success(res, {
      currentId: current ? current.id : CONTEST_ID,
      list: desc
    })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// GET /api/v1/admin/contest/list —— 后台期次管理列表（含草稿与往期归档 + 各期统计）
exports.adminListContests = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT c.*,
        (SELECT COUNT(*) FROM photo_contest_participant p WHERE p.contest_id = c.id) AS stat_participants,
        (SELECT COUNT(*) FROM photo_contest_entry e WHERE e.contest_id = c.id AND e.status = 1) AS stat_approved,
        (SELECT COUNT(*) FROM photo_contest_entry e WHERE e.contest_id = c.id AND e.status = 2) AS stat_removed,
        (SELECT COUNT(*) FROM photo_contest_entry e WHERE e.contest_id = c.id) AS stat_entry_total,
        (SELECT COALESCE(SUM(e.vote_count), 0) FROM photo_contest_entry e WHERE e.contest_id = c.id AND e.status = 1) AS stat_votes
       FROM photo_contest c ORDER BY c.id ASC`
    )
    const asc = rows.map((row, idx) => Object.assign(mapEdition(row, idx + 1), {
      participants: Number(row.stat_participants) || 0,
      approvedEntries: Number(row.stat_approved) || 0,
      removedEntries: Number(row.stat_removed) || 0,
      entryTotal: Number(row.stat_entry_total) || 0,
      votes: Number(row.stat_votes) || 0
    }))
    // 可删除：非进行中，且没有任何参赛 / 作品（含已删除）/ 票数；并且不能删光已发布的期次（保留至少一期非草稿）
    const publishedCount = asc.filter((item) => !item.isDraft).length
    asc.forEach((item) => {
      const empty = item.participants === 0 && item.entryTotal === 0 && item.votes === 0
      const keepOne = item.isDraft ? asc.length > 1 : publishedCount > 1
      item.canDelete = !item.active && empty && keepOne
    })
    const desc = asc.slice().reverse()
    const active = desc.find((item) => item.active) || null
    const current = active || desc.find((item) => !item.isDraft) || desc[0] || null
    success(res, { currentId: current ? current.id : CONTEST_ID, list: desc })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/create —— 以某期（默认当前期）为模板复制创建新一期草稿
exports.adminCreateContest = async (req, res) => {
  const body = req.body || {}
  const copyFromId = intId(body.copyFromId || body.contestId) || CONTEST_ID
  try {
    const source = await ensureContest(copyFromId)
    if (!source) return fail(res, '源期次不存在', 404)
    const rawTitle = String(body.title === undefined || body.title === null ? '' : body.title).trim()
    const defaultTitle = ((source.title || '校园摄影大赛') + '（新一期）').slice(0, 64)
    const title = pickText(rawTitle || defaultTitle, 64, true)
    if (title.error) return fail(res, title.error, 400)
    const jsonText = (v) => (v === undefined || v === null || v === '' ? null : (typeof v === 'string' ? v : JSON.stringify(v)))
    const [result] = await pool.query(
      `INSERT INTO photo_contest
        (title, subtitle, intro, cover_url, entry_open_at, entry_close_at, vote_open_at, vote_close_at,
         next_entry_no, daily_vote_limit, max_entries_per_user, status, is_draft, archived, settled_at, award_quota, award_scheme)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, 1, ?, ?, 0, 1, 0, NULL, ?, ?)`,
      [
        title.value, source.subtitle || '', source.intro || '', source.cover_url || '',
        Number(source.daily_vote_limit) || 10, Number(source.max_entries_per_user) || 1,
        jsonText(source.award_quota), jsonText(source.award_scheme)
      ]
    )
    const created = await ensureContest(result.insertId)
    try {
      await writeAdminAudit(req, 'contest.create', 'photo_contest', result.insertId, { copyFromId, title: title.value })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, { contest: mapContest(created), copyFromId })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/:id/publish —— 发布草稿 / 重新开启某期（全局同一时间只允许一期进行中）
exports.adminPublishContest = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid contest id', 400)
  try {
    const contest = await ensureContest(id)
    if (!contest) return fail(res, '期次不存在', 404)
    if (Number(contest.archived) === 1) return fail(res, '已归档的期次不可再次发布，请复制新建一期', 400)
    const [activeRows] = await pool.query(
      'SELECT id, title FROM photo_contest WHERE id <> ? AND status = 1 AND is_draft = 0 AND archived = 0 LIMIT 1',
      [id]
    )
    if (activeRows.length) {
      return fail(res, '当前有进行中的期次「' + (activeRows[0].title || '校园摄影大赛') + '」，请先结束它再发布新一期', 400)
    }
    if (Number(contest.is_draft) === 1) {
      await pool.query('UPDATE photo_contest SET is_draft = 0, status = 1, archived = 0, settled_at = NULL, next_entry_no = 1 WHERE id = ?', [id])
    } else {
      await contestSettleService.reopenContest(id)
      await pool.query('UPDATE photo_contest SET archived = 0 WHERE id = ?', [id])
    }
    try {
      await writeAdminAudit(req, 'contest.publish', 'photo_contest', id, { wasDraft: Number(contest.is_draft) === 1 })
    } catch (e) { console.error('[admin-audit]', e.message) }
    const updated = await ensureContest(id)
    success(res, { contest: mapContest(updated) })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/:id/archive —— 归档往期（只读；仅已结束期次可归档）
exports.adminArchiveContest = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid contest id', 400)
  try {
    const contest = await ensureContest(id)
    if (!contest) return fail(res, '期次不存在', 404)
    if (Number(contest.is_draft) === 1) return fail(res, '草稿期次无需归档', 400)
    if (Number(contest.status) === 1) return fail(res, '请先结束当前期次再归档', 400)
    await pool.query('UPDATE photo_contest SET archived = 1 WHERE id = ?', [id])
    try {
      await writeAdminAudit(req, 'contest.archive', 'photo_contest', id, {})
    } catch (e) { console.error('[admin-audit]', e.message) }
    const updated = await ensureContest(id)
    success(res, { contest: mapContest(updated) })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// POST /api/v1/admin/contest/:id/unarchive —— 取消归档：恢复可编辑（保持原已结束状态，不自动重新开启）
exports.adminUnarchiveContest = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid contest id', 400)
  try {
    const contest = await ensureContest(id)
    if (!contest) return fail(res, '期次不存在', 404)
    if (Number(contest.archived) !== 1) return fail(res, '该期次未归档，无需取消归档', 400)
    await pool.query('UPDATE photo_contest SET archived = 0 WHERE id = ?', [id])
    try {
      await writeAdminAudit(req, 'contest.unarchive', 'photo_contest', id, { title: contest.title || '' })
    } catch (e) { console.error('[admin-audit]', e.message) }
    const updated = await ensureContest(id)
    success(res, { contest: mapContest(updated) })
  } catch (e) { fail(res, safeMessage(e), 500) }
}

// DELETE /api/v1/admin/contest/:id —— 删除期次（仅草稿或没有任何参赛 / 作品 / 票数 / 获奖的空白期次；至少保留一期）
exports.adminDeleteContest = async (req, res) => {
  const id = intId(req.params && req.params.id)
  if (!id) return fail(res, 'Invalid contest id', 400)
  try {
    const contest = await ensureContest(id)
    if (!contest) return fail(res, '期次不存在', 404)
    const active = Number(contest.status) === 1 && !Number(contest.is_draft) && !Number(contest.archived)
    if (active) return fail(res, '进行中的期次不可删除，请先结束当前活动', 400)
    const [[cntRows]] = await pool.query(
      `SELECT
        (SELECT COUNT(*) FROM photo_contest_participant WHERE contest_id = ?) AS participants,
        (SELECT COUNT(*) FROM photo_contest_entry WHERE contest_id = ?) AS entries,
        (SELECT COUNT(*) FROM photo_contest_vote WHERE contest_id = ?) AS votes,
        (SELECT COUNT(*) FROM photo_contest_award WHERE contest_id = ?) AS awards,
        (SELECT COUNT(*) FROM photo_contest WHERE id <> ?) AS others,
        (SELECT COUNT(*) FROM photo_contest WHERE id <> ? AND is_draft = 0) AS other_published`,
      [id, id, id, id, id, id]
    )
    const c = cntRows || {}
    if (!Number(c.others)) return fail(res, '至少保留一期摄影活动，不能删除最后一期', 400)
    if (Number(contest.is_draft) !== 1 && !Number(c.other_published)) {
      return fail(res, '至少保留一期已发布（含已结束）的期次，不能删除唯一已发布的期次', 400)
    }
    if ((Number(c.participants) || 0) + (Number(c.entries) || 0) + (Number(c.votes) || 0) + (Number(c.awards) || 0) > 0) {
      return fail(res, '该期已有参赛、作品、票数或获奖记录，不可删除；可改为归档保留回顾', 400)
    }
    // 空白期次可能残留每日票额 / 点赞 / 收藏等（正常为 0，一并清理避免孤儿数据）
    await pool.query('DELETE FROM photo_contest_vote_daily WHERE contest_id = ?', [id])
    await pool.query('DELETE FROM photo_contest_entry_like WHERE entry_id IN (SELECT id FROM photo_contest_entry WHERE contest_id = ?)', [id])
    await pool.query('DELETE FROM photo_contest_entry_favorite WHERE entry_id IN (SELECT id FROM photo_contest_entry WHERE contest_id = ?)', [id])
    await pool.query('DELETE FROM photo_contest WHERE id = ?', [id])
    try {
      await writeAdminAudit(req, 'contest.delete', 'photo_contest', id, {
        title: contest.title || '', wasDraft: Number(contest.is_draft) === 1, archived: Number(contest.archived) === 1
      })
    } catch (e) { console.error('[admin-audit]', e.message) }
    success(res, { id, deleted: true })
  } catch (e) { fail(res, safeMessage(e), 500) }
}
