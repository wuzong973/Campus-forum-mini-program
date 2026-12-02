// ===== 头衔元数据（客户端镜像，与 server/utils/levelConfig.js 同表，改动需两端同步）=====
// 头衔挂奇数级（1/3/…/29），头衔颜色在偶数级（2/4/…/30）解锁；经验等级页据此渲染两个板块，
// 帖子/评论芯片的 color（1..15）由服务端 authorLevel.color 下发。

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

// 颜色下标（1 计）→ 渐变 background 值；越界返回空串（调用方回落等级默认色）
function gradientOf(index) {
  const entry = TITLE_COLORS[(parseInt(index, 10) || 0) - 1]
  if (!entry) return ''
  // 横向渐变：参考图里的色块是左右过渡，带中段色的用三档（如 粉→红→青）
  return entry.mid
    ? 'linear-gradient(90deg, ' + entry.from + ', ' + entry.mid + ' 50%, ' + entry.to + ')'
    : 'linear-gradient(90deg, ' + entry.from + ', ' + entry.to + ')'
}

// 默认颜色档 = 已解锁的最高一档（颜色偶数级解锁，L9 只能用 8 级的 4 号色）。
// 旧实现 ceil(level/2) 会让 9 级拿到 10 级的 5 号色（橙红）=「未解锁却显示红色」。
// 必须与服务端 colorIndexForLevel 同口径。
function defaultColorIndex(level) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  return Math.min(TITLE_COLORS.length, Math.max(1, Math.floor(lv / 2)))
}

// 当前等级跟随的头衔（最高 ≤ level 的奇数级）。别拿等级当下标：TITLES 只挂奇数级，
// TITLES[level-1] 会跳到 2L-1 级（L9 → 下标 8 = 17 级「意见领袖」）。
function titleOfLevel(level) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  let current = TITLES[0]
  for (const item of TITLES) {
    if (lv >= item.level) current = item
    else break
  }
  return current
}

// 兑换解锁的头衔集合（2026-11-25 兑换码）：服务端 extraTitleLevels 下发数组，
// 本地缓存可能是逗号分隔字符串 —— 两种形态都吃，非法值丢弃。
// 与服务端 levelConfig.extraLevelsOf 同口径（只认 TITLES 表内等级）。
function extraLevelsOf(raw) {
  const list = []
  const push = (value) => {
    const level = parseInt(value, 10)
    if (TITLES.some((t) => t.level === level) && list.indexOf(level) < 0) list.push(level)
  }
  if (Array.isArray(raw)) raw.forEach(push)
  else String(raw === undefined || raw === null ? '' : raw).split(',').forEach(push)
  return list
}

// 佩戴值归一化（同服务端 wornTitleLevelOf / wornColorIndexOf）：未解锁/表外/脏值 → null
// 解锁口径 = 等级达到 **或** 兑换码解锁（extraLevels）。这样「已解锁 + 已佩戴」只需判断一次。
function wornTitleLevel(level, raw, extraLevels) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  const wanted = parseInt(raw, 10) || 0
  const item = TITLES.find((t) => t.level === wanted)
  if (!item) return null
  if (lv >= item.level) return wanted
  return extraLevelsOf(extraLevels).indexOf(wanted) > -1 ? wanted : null
}

function wornColorIndex(level, raw) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  const wanted = parseInt(raw, 10) || 0
  const entry = TITLE_COLORS[wanted - 1]
  return entry && lv >= entry.level ? wanted : null
}

// 展示用头衔：已佩戴且已解锁优先，否则跟随当前等级；worn 决定是否用「已佩戴」样式
function displayTitle(level, rawWorn, extraLevels) {
  const lv = Math.max(1, parseInt(level, 10) || 1)
  const worn = wornTitleLevel(lv, rawWorn, extraLevels)
  if (worn) {
    const item = TITLES.find((t) => t.level === worn)
    return { level: worn, title: item.title, worn: true }
  }
  return { level: lv, title: titleOfLevel(lv).title, worn: false }
}

// 展示用颜色：已佩戴且已解锁优先，否则取默认档 —— 结果永远是已解锁配色
function displayColorIndex(level, rawColor) {
  const worn = wornColorIndex(level, rawColor)
  return worn || defaultColorIndex(level)
}

// 本地缓存 → 评论乐观上屏用的作者头衔（含颜色）：缺 color 会渲染成 title-color-undefined。
// worn 与服务端同口径（levelTitle 本身取佩戴值，displayTitleLevel 判断是否真的佩戴）
function localAuthorLevel(userInfo) {
  if (!userInfo) return null
  // 限定头衔优先（与服务端 authorLevelOfRow 同口径）：服务端 levelFields 已把 levelTitle
  // 回成自定义头衔名，并下发 customTitle 对象（含渐变）。本地乐观上屏必须带上 custom，
  // 否则会退化成等级头衔的纯色芯片 —— 表现就是「别人看是渐变、自己刚发的那条是橙色」。
  const custom = userInfo.customTitle
  if (custom && custom.name) {
    return {
      level: userInfo.level || null,
      title: custom.name,
      worn: true,
      color: null,
      custom: {
        main: custom.main || '',
        sub: custom.sub || '',
        style: Number(custom.style) || 2,
        gradient: custom.gradient || ''
      }
    }
  }
  if (!userInfo.levelTitle) return null
  const worn = wornTitleLevel(userInfo.level, userInfo.displayTitleLevel, userInfo.extraTitleLevels)
  return {
    level: worn || userInfo.level,
    title: userInfo.levelTitle,
    worn: !!worn,
    color: displayColorIndex(userInfo.level, userInfo.displayTitleColor)
  }
}

module.exports = {
  TITLES,
  TITLE_COLORS,
  gradientOf,
  defaultColorIndex,
  titleOfLevel,
  extraLevelsOf,
  wornTitleLevel,
  wornColorIndex,
  displayTitle,
  displayColorIndex,
  localAuthorLevel
}
