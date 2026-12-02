// 自定义头衔的进程内缓存（2026-11-25c）
//
// 为什么需要缓存：头衔要出现在帖子/评论/主页等 8+ 处列表里，如果每处 SELECT 都去
// LEFT JOIN custom_title 带 9 列配色字段，SQL 会变得极长且容易漏列。这里改成
// 「列表只带 u.display_custom_title_id 一列」+「map 时从进程内 Map 取展示信息」。
//
// 一致性：写操作（新建/更新/发布/下架/删除）后调 invalidate() 立即失效；
// 另有 30s 定时刷新兜底（cluster 多实例之间最多 30s 不一致，头衔发布不是高频操作）。
// 未初始化时 get() 返回 null，调用方降级为等级头衔 —— 测试与冷启动都安全。
const pool = require('../config/pool')

const TTL = 30 * 1000
let cache = new Map()
let loadedAt = 0
let timer = null

// 预设渐变与客户端 utils/title-meta.js、服务端 levelConfig 的 TITLE_COLORS 同表；
// 这里只做「下标 → CSS 渐变串」的换算，表本身仍从 levelConfig 取，避免第三份副本。
function buildGradient(row, titleColors) {
  if (String(row.gradient_key) === 'custom') {
    const from = row.color_from || '#8b95a3'
    const to = row.color_to || from
    const mid = row.color_mid
    const angle = [0, 45, 90, 135].indexOf(Number(row.color_angle)) > -1 ? Number(row.color_angle) : 90
    return 'linear-gradient(' + angle + 'deg, ' + from + (mid ? ', ' + mid + ' 50%' : '') + ', ' + to + ')'
  }
  const index = parseInt(String(row.gradient_key || '').replace(/^g/, ''), 10)
  const entry = titleColors[(index || 0) - 1]
  if (!entry) return ''
  return entry.mid
    ? 'linear-gradient(90deg, ' + entry.from + ', ' + entry.mid + ' 50%, ' + entry.to + ')'
    : 'linear-gradient(90deg, ' + entry.from + ', ' + entry.to + ')'
}

function viewOf(row, titleColors) {
  const main = String(row.main_name || '').trim()
  const sub = String(row.sub_name || '').trim()
  return {
    id: Number(row.id),
    main,
    sub,
    // 完整名（兼容旧端与纯文本场景）：两段之间留一个空格，缺一段时不产生多余空格
    name: [main, sub].filter(Boolean).join(' '),
    style: [1, 2, 3].indexOf(Number(row.text_style)) > -1 ? Number(row.text_style) : 1,
    gradient: buildGradient(row, titleColors)
  }
}

async function refresh() {
  const { TITLE_COLORS } = require('./levelConfig')
  // 只缓存「已发布」的：草稿/下架的头衔即使有人持有也不该继续展示
  const [rows] = await pool.query(
    'SELECT id, main_name, sub_name, text_style, gradient_key, color_from, color_mid, color_to, color_angle FROM custom_title WHERE status = 1',
  )
  const next = new Map()
  rows.forEach((row) => next.set(Number(row.id), viewOf(row, TITLE_COLORS)))
  cache = next
  loadedAt = Date.now()
  return cache
}

async function ensure() {
  if (cache.size && Date.now() - loadedAt < TTL) return cache
  try {
    return await refresh()
  } catch (e) {
    // 刷新失败保留旧缓存（宁可用稍旧的数据，也不能让全站头衔消失）
    console.error('[customTitleCache] refresh failed:', e && e.code, e && e.message)
    return cache
  }
}

function get(id) {
  const key = Number(id)
  if (!key) return null
  return cache.get(key) || null
}

function invalidate() {
  loadedAt = 0
}

// app.js 启动时调用：先同步加载一次，再挂 30s 定时刷新（unref 避免拖住进程退出）
function startAutoRefresh() {
  ensure().catch(() => {})
  if (timer) return
  timer = setInterval(() => { ensure().catch(() => {}) }, TTL)
  if (timer.unref) timer.unref()
}

module.exports = { get, ensure, refresh, invalidate, startAutoRefresh, viewOf, buildGradient }
