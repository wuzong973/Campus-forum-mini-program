// ===== 头衔经验系统：唯一配置源 =====
// 等级表与经验规则都集中在这里，调整数值只改本文件，不用动任何业务逻辑。
// 约束：LEVELS 必须按 exp 升序排列（levelOf 用线性扫描，顺序错会算错等级）。

// 经验获取规则：action → { exp: 单次经验, dailyCap: 每日最多获得次数, once: 终身一次 }
// 「收到点赞/收到蹲贴」发放给帖子/评论的作者；作者自己操作自己的内容不发放（防自刷）。
const EXP_ACTIONS = {
  post_create: { exp: 10, dailyCap: 5, label: '发布帖子' },       // 发帖（每日前 5 帖有效）
  comment_create: { exp: 5, dailyCap: 6, label: '发表评论' },     // 发表评论（每日前 6 条有效）
  post_like: { exp: 2, dailyCap: 10, label: '点赞帖子' },         // 点赞帖子（点赞者本人获得，每日前 10 次）
  comment_like: { exp: 1, dailyCap: 10, label: '点赞评论' },      // 点赞评论（点赞者本人获得，每日前 10 次）
  post_liked: { exp: 2, dailyCap: 10, label: '帖子被点赞' },      // 帖子被点赞（作者获得）
  comment_liked: { exp: 1, dailyCap: 10, label: '评论被点赞' },   // 评论被点赞（作者获得）
  post_followed: { exp: 2, dailyCap: 5, label: '帖子被蹲贴' },    // 帖子被蹲贴（作者获得）
  daily_login: { exp: 2, dailyCap: 1, label: '每日登录' },        // 每日首次登录
  profile_complete: { exp: 20, once: true, label: '首次完善资料' } // 头像+昵称+校区齐全，终身一次
}

// 等级表（2026-11-11 对齐参考版式）：30 级，exp 为达到该等级所需的总经验（含下限不含上限）。
// 头衔只在奇数级授予（偶数级沿用上一个头衔），头衔颜色在偶数级解锁 —— 见 TITLES / TITLE_COLORS。
const LEVELS = [
  { level: 1, exp: 0 },
  { level: 2, exp: 50 },
  { level: 3, exp: 125 },
  { level: 4, exp: 225 },
  { level: 5, exp: 350 },
  { level: 6, exp: 500 },
  { level: 7, exp: 675 },
  { level: 8, exp: 875 },
  { level: 9, exp: 1100 },
  { level: 10, exp: 1350 },
  { level: 11, exp: 1625 },
  { level: 12, exp: 1925 },
  { level: 13, exp: 2250 },
  { level: 14, exp: 2600 },
  { level: 15, exp: 2975 },
  { level: 16, exp: 3375 },
  { level: 17, exp: 3800 },
  { level: 18, exp: 4250 },
  { level: 19, exp: 4725 },
  { level: 20, exp: 5225 },
  { level: 21, exp: 5750 },
  { level: 22, exp: 6300 },
  { level: 23, exp: 6875 },
  { level: 24, exp: 7475 },
  { level: 25, exp: 8100 },
  { level: 26, exp: 8750 },
  { level: 27, exp: 9425 },
  { level: 28, exp: 10125 },
  { level: 29, exp: 10850 },
  { level: 30, exp: 11600 }
]

// 自定义头衔的展示信息（进程内缓存）。延迟 require：本文件被大量纯函数测试直接加载，
// 顶层引 DB 依赖会让这些测试凭空多出一条连接池初始化路径。
let _customTitleCache = null
function customTitleOf(id) {
  if (!_customTitleCache) _customTitleCache = require('./customTitleCache')
  return _customTitleCache.get(id)
}

// 头衔表：奇数级（1/3/…/29）各一枚，共 15 枚（名称对齐参考版式）
const TITLES = [
  { level: 1, title: '萌新小白' },
  { level: 3, title: '初来乍到' },
  { level: 5, title: '崭露头角' },
  { level: 7, title: '小有名气' },
  { level: 9, title: '活跃分子' },
  { level: 11, title: '社区新星' },
  { level: 13, title: '人气达人' },
  { level: 15, title: '校园红人' },
  { level: 17, title: '意见领袖' },
  { level: 19, title: '社区元老' },
  { level: 21, title: '校园名人' },
  { level: 23, title: '风云人物' },
  { level: 25, title: '传奇人物' },
  { level: 27, title: '校园之光' },
  { level: 29, title: '一代宗师' }
]

// 头衔颜色表：偶数级（2/4/…/30）各解锁一枚渐变色，共 15 枚；
// from/to 为渐变端色（客户端 utils/title-meta.js 镜像同表，改动需两端同步）
const TITLE_COLORS = [
  { level: 2, from: '#36b493', mid: '#588fab', to: '#7968ba' },
  { level: 4, from: '#63b2c9', mid: '#c17cce', to: '#f0a075' },
  { level: 6, from: '#8956e6', to: '#5070e7' },
  { level: 8, from: '#7d2c45', to: '#425a7e' },
  { level: 10, from: '#fd6105', to: '#ed146f' },
  { level: 12, from: '#cddd58', to: '#55b84b' },
  { level: 14, from: '#27282a', to: '#3e3f41' },
  { level: 16, from: '#ffa7ca', mid: '#f96e70', to: '#4cc6c4' },
  { level: 18, from: '#e545dc', mid: '#ba96eb', to: '#93e8f8' },
  { level: 20, from: '#fcb0bb', to: '#fcbda5' },
  { level: 22, from: '#dc4795', mid: '#e79953', to: '#f3e815' },
  { level: 24, from: '#af72f0', mid: '#cf8af2', to: '#f2b0ad' },
  { level: 26, from: '#fa79a6', to: '#f87aa7' },
  { level: 28, from: '#8084d5', mid: '#84a7e2', to: '#8edbe1' },
  { level: 30, from: '#f89b21', to: '#fdc90b' }
]

// 由总经验算当前等级（连续 1..30，返回 LEVELS 中的一项）
function levelOf(exp) {
  const total = Math.max(0, Number(exp) || 0)
  let current = LEVELS[0]
  for (const item of LEVELS) {
    if (total >= item.exp) current = item
    else break
  }
  return current
}

// 当前等级对应的头衔（奇数级授予：取 ≤ 当前等级的最高奇数级头衔）
function titleOfLevel(level) {
  let current = TITLES[0]
  for (const item of TITLES) {
    if (level >= item.level) current = item
    else break
  }
  return current.title
}

// 下一个待解锁头衔（下级奖励展示用）；满级后为 null
function nextTitleOfLevel(level) {
  for (const item of TITLES) {
    if (item.level > level) return item.title
  }
  return null
}

// 头衔颜色的默认档：跟随等级取「已解锁的最高一档」。
// 颜色只在偶数级解锁（2/4/…/30），奇数级最多用到上一个偶数级的颜色：
//   L1-2 → 1 号色，L3-4 → 1/2 号色……L9 → 4 号色（8 级解锁）、L10 → 5 号色。
// 旧实现用 ceil(level / 2)，L9 会取到 10 级才解锁的 5 号色（橙红）——
// 未解锁配色出现在「我的」页当前头衔芯片与帖子/评论徽标上。
function colorIndexForLevel(level) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  return Math.min(TITLE_COLORS.length, Math.max(1, Math.floor(lv / 2)))
}

// 头衔颜色是否已解锁（index 从 1 计）
function colorUnlocked(level, index) {
  const entry = TITLE_COLORS[index - 1]
  return !!entry && level >= entry.level
}

// 展示视图：当前等级 + 升级进度 + 头衔（奇数级授予，偶数级沿用）。
// 满级时 percent=100、nextLevelExp=null。
function levelView(exp) {
  const total = Math.max(0, Number(exp) || 0)
  const current = levelOf(total)
  const next = LEVELS.find((item) => item.level === current.level + 1) || null
  const span = next ? next.exp - current.exp : 0
  const gained = next ? total - current.exp : 0
  return {
    level: current.level,
    title: titleOfLevel(current.level),
    exp: total,
    currentLevelExp: current.exp,
    nextLevelExp: next ? next.exp : null,
    nextLevelTitle: nextTitleOfLevel(current.level),
    // 距下一级还差多少经验（满级为 0）
    expToNext: next ? Math.max(0, next.exp - total) : 0,
    percent: next ? Math.min(100, Math.round((gained / span) * 100)) : 100
  }
}

// 校验配置自洽（启动时调用一次）：等级表必须 exp 严格递增且从 0 开始
function assertConfig() {
  if (!LEVELS.length || LEVELS[0].exp !== 0) throw new Error('levelConfig: LEVELS[0].exp 必须为 0')
  for (let i = 1; i < LEVELS.length; i++) {
    if (LEVELS[i].exp <= LEVELS[i - 1].exp) throw new Error('levelConfig: LEVELS 的 exp 必须严格递增')
  }
  if (TITLES.some((t) => t.level % 2 === 0)) throw new Error('levelConfig: 头衔必须挂在奇数级')
  if (TITLE_COLORS.some((c) => c.level % 2 !== 0)) throw new Error('levelConfig: 头衔颜色必须挂在偶数级')
  if (TITLES[TITLES.length - 1].level > LEVELS.length || TITLE_COLORS[TITLE_COLORS.length - 1].level > LEVELS.length) {
    throw new Error('levelConfig: 头衔/颜色等级超出等级表')
  }
  for (const [action, rule] of Object.entries(EXP_ACTIONS)) {
    if (!rule.exp || rule.exp <= 0) throw new Error('levelConfig: ' + action + ' 的 exp 必须为正数')
    if (!rule.once && !rule.dailyCap) throw new Error('levelConfig: ' + action + ' 缺少 dailyCap')
  }
}

// 兑换解锁的头衔集合（2026-11-25 兑换码体系）：sys_user.extra_title_levels 存逗号分隔的
// TITLES 等级（如 "15,19"）。解析时逐个校验表内存在性，脏值直接丢弃 —— 展示层拿到的
// 永远是合法等级。 wears/unlocks 判定统一走这里，别在调用点手写 split。
function extraLevelsOf(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw).trim()
  if (!text) return []
  const list = []
  text.split(',').forEach((part) => {
    const level = parseInt(part, 10)
    if (TITLES.some((item) => item.level === level) && !list.includes(level)) list.push(level)
  })
  return list
}

// 颜色下标（1 计）→ 渐变 background 值；越界返回空串（调用方回落等级默认色）。
// 与客户端 utils/title-meta.js 的同名函数逐字符一致 —— 两处改动必须同步，
// 否则「经验等级页的色块」和「帖子里的芯片」不是同一套渐变。
function gradientOf(index) {
  const entry = TITLE_COLORS[(parseInt(index, 10) || 0) - 1]
  if (!entry) return ''
  return entry.mid
    ? 'linear-gradient(90deg, ' + entry.from + ', ' + entry.mid + ' 50%, ' + entry.to + ')'
    : 'linear-gradient(90deg, ' + entry.from + ', ' + entry.to + ')'
}

// 佩戴值归一化（读路径统一入口）：
// 只有「表内存在 + 当前等级已解锁（或兑换解锁）」的佩戴值才算生效，其余一律视为未佩戴（null）。
// 必须归一化再下发 —— 库里的历史脏值/等级表调整后的残留值若原样透出，端上会把它当成
// 「已佩戴」渲染：曾出现 9 级用户「当前头衔：意见领袖」（17 级才解锁）与未解锁配色。
// extraLevels：兑换码解锁的头衔等级集合（sys_user.extra_title_levels），与等级解锁同权。
function wornTitleLevelOf(exp, displayTitleLevel, extraLevels) {
  const wanted = parseInt(displayTitleLevel, 10) || 0
  const picked = TITLES.find((item) => item.level === wanted)
  if (!picked) return null
  if (levelView(exp).level >= picked.level) return picked.level
  return extraLevelsOf(extraLevels).indexOf(picked.level) > -1 ? picked.level : null
}

function wornColorIndexOf(exp, displayTitleColor) {
  const wanted = parseInt(displayTitleColor, 10) || 0
  const entry = TITLE_COLORS[wanted - 1]
  if (!entry) return null
  return levelView(exp).level >= entry.level ? wanted : null
}

// 佩戴头衔：用户可在「已解锁」（等级达到或兑换解锁）的头衔里自选展示（display_title_level，奇数级），
// 未设置（NULL）时跟随当前等级。越权选择按当前等级兜底。
// 返回 worn 标记：true = 用户主动佩戴（展示头衔、不展示「作者」标签）；false = 默认（作者标签）。
function displayView(exp, displayTitleLevel, extraLevels) {
  const view = levelView(exp);
  const wornLevel = wornTitleLevelOf(exp, displayTitleLevel, extraLevels);
  const picked = wornLevel ? TITLES.find((item) => item.level === wornLevel) : null;
  if (picked) {
    return { level: picked.level, title: picked.title, worn: true };
  }
  return { level: view.level, title: view.title, worn: false };
}

// 佩戴头衔颜色：display_title_color（1..15，对应 TITLE_COLORS 下标）。
// 未设置或未解锁时按等级取默认档；返回最终生效的颜色下标（客户端按同表渲染渐变）。
function displayColorIndex(exp, displayTitleColor) {
  const worn = wornColorIndexOf(exp, displayTitleColor);
  if (worn) return worn;
  return colorIndexForLevel(levelView(exp).level);
}

// 帖子 / 评论作者的头衔芯片数据（各列表接口统一口径，避免三处各写一份）：
//   · 「头衔显示」开关关闭 → null（端上不渲染芯片，本人视角不受影响）
//   · 佩戴了「自定义头衔」（2026-11-25c）→ 优先返回它，并带 custom 渲染信息
//   · 缺经验列（旧接口未 SELECT）→ null，不猜默认值
//   · worn = 主动佩戴（与「作者」标签互斥）；color = 生效渐变色下标
function authorLevelOfRow(row) {
  if (!row) return null
  if (Number(row.author_title_visible) === 0) return null
  // 自定义头衔优先于等级头衔：它只能靠兑换码获得，佩戴即代表用户主动选择
  const custom = customTitleOf(row.author_custom_title_id)
  if (custom) {
    return {
      // level 仍下发（部分端上位置用它显示 Lv 徽标），但头衔文案与配色走 custom
      level: (row.author_exp === undefined || row.author_exp === null) ? null : levelView(row.author_exp).level,
      title: custom.name,
      worn: true,
      color: null,
      custom: { main: custom.main, sub: custom.sub, style: custom.style, gradient: custom.gradient }
    }
  }
  if (row.author_exp === undefined || row.author_exp === null) return null
  const worn = displayView(row.author_exp, row.author_display_title_level, row.author_extra_title_levels)
  return { level: worn.level, title: worn.title, worn: worn.worn, color: displayColorIndex(row.author_exp, row.author_display_title_color) }
}

module.exports = { EXP_ACTIONS, LEVELS, TITLES, TITLE_COLORS, levelOf, levelView, displayView, displayColorIndex, authorLevelOfRow, colorIndexForLevel, colorUnlocked, wornTitleLevelOf, wornColorIndexOf, extraLevelsOf, gradientOf, assertConfig }
