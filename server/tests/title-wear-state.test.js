/**
 * 头衔/头衔颜色「佩戴态」回归（2026-11-18 用户反馈修复）
 *
 * 现场问题（图一/图二/图三）：
 *   1. 9 级用户「当前头衔」显示 17 级「意见领袖」（未解锁）；
 *   2. 未佩戴任何头衔时仍显示一个已佩戴样式的头衔芯片；
 *   3. 颜色恢复默认后仍挂着旧色 / 未解锁的红色（10 级才解锁的 5 号色）。
 *
 * 根因：
 *   a) 「我的」页用 TITLES[level - 1] 兜底 —— 头衔只挂奇数级，下标 8 对应 17 级；
 *   b) 佩戴值直接 Number() 后使用，未解锁/脏值被当成已佩戴；
 *   c) defaultColorIndex / colorIndexForLevel 用 ceil(level / 2)，9 级取到 10 级才解锁的配色；
 *   d) saveUser 不缓存佩戴态、refreshUserInfo 不同步颜色 → 缓存里的旧佩戴值无法清除。
 *
 * 覆盖：两端解析口径一致（L1..30）、脏佩戴值归一化、展示层静态护栏。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MINI_ROOT = path.join(ROOT, '..')

let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
    console.log('PASS:', message)
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }
function readMini(rel) { return fs.readFileSync(path.join(MINI_ROOT, rel), 'utf8') }

const cfg = require('../utils/levelConfig')
const meta = require(path.join(MINI_ROOT, 'utils', 'title-meta.js'))
const expOf = (level) => cfg.LEVELS[level - 1].exp

// ===== A. 默认颜色档：已解锁的最高一档，且两端同口径 =====
check(() => {
  for (let level = 1; level <= 30; level++) {
    const server = cfg.colorIndexForLevel(level)
    const client = meta.defaultColorIndex(level)
    assert.strictEqual(client, server, 'L' + level + ' 默认颜色档两端必须一致')
    // L1 没有任何颜色解锁，1 号色是「默认允许」的底色；L2 起必须落在已解锁区间
    if (level >= 2) {
      assert.ok(cfg.colorUnlocked(level, server), 'L' + level + ' 默认颜色必须是已解锁配色（实际 ' + server + '）')
      assert.strictEqual(meta.wornColorIndex(level, client), client, 'L' + level + ' 客户端默认颜色必须已解锁')
    }
  }
  // 用户现场：9 级只能用到 8 级解锁的 4 号色，旧实现给 5 号色（橙红 = 用户说的「红色」）
  assert.strictEqual(cfg.colorIndexForLevel(9), 4, 'L9 默认颜色应为 4 号（8 级解锁）')
  assert.strictEqual(meta.defaultColorIndex(9), 4, '客户端 L9 默认颜色应为 4 号')
  assert.ok(!cfg.colorUnlocked(9, 5), '5 号色 10 级才解锁（回归锚点：9 级不得用它）')
}, 'A1. 默认颜色档：跟随「已解锁的最高档」，L9 不得取到 5 号色')

// ===== B. 脏佩戴值归一化：未解锁一律视为未佩戴 =====
check(() => {
  const exp = expOf(9)
  // 头衔：库里残留 17 级「意见领袖」
  const serverView = cfg.displayView(exp, 17)
  const clientView = meta.displayTitle(9, 17)
  assert.strictEqual(serverView.worn, false, '服务端：未解锁头衔不得标记为已佩戴')
  assert.strictEqual(serverView.title, '活跃分子', '服务端：回落当前等级头衔（活跃分子）')
  assert.strictEqual(clientView.worn, false, '客户端：未解锁头衔不得标记为已佩戴')
  assert.strictEqual(clientView.title, '活跃分子', '客户端：回落当前等级头衔')
  assert.strictEqual(cfg.wornTitleLevelOf(exp, 17), null, '读路径归一化：未解锁头衔 → null')
  assert.strictEqual(meta.wornTitleLevel(9, 17), null, '客户端归一化：未解锁头衔 → null')

  // 颜色：库里残留 10 号色（18 级解锁）
  assert.strictEqual(cfg.displayColorIndex(exp, 10), 4, '服务端：未解锁颜色回落到已解锁的默认档')
  assert.strictEqual(meta.displayColorIndex(9, 10), 4, '客户端：未解锁颜色回落到已解锁的默认档')
  assert.strictEqual(cfg.wornColorIndexOf(exp, 10), null, '读路径归一化：未解锁颜色 → null')
  assert.strictEqual(meta.wornColorIndex(9, 10), null, '客户端归一化：未解锁颜色 → null')
}, 'B1. 脏佩戴值（未解锁头衔/颜色）不得透出为「已佩戴」')

// ===== C. 合法佩戴态照常生效，两端完全同口径 =====
check(() => {
  for (let level = 1; level <= 30; level++) {
    const exp = expOf(level)
    // 未佩戴：两端都回落到当前等级头衔 + 默认色
    const sNone = cfg.displayView(exp, null)
    const cNone = meta.displayTitle(level, null)
    assert.strictEqual(cNone.title, sNone.title, 'L' + level + ' 未佩戴时头衔两端一致')
    assert.strictEqual(cNone.level, sNone.level, 'L' + level + ' 未佩戴时 level 口径两端一致')
    assert.strictEqual(cNone.worn, false, 'L' + level + ' 未佩戴时 worn=false')

    // 遍历所有头衔：只有 ≤ 当前等级的才允许标记已佩戴
    cfg.TITLES.forEach((t) => {
      const s = cfg.displayView(exp, t.level)
      const c = meta.displayTitle(level, t.level)
      const unlocked = level >= t.level
      assert.strictEqual(s.worn, unlocked, 'L' + level + ' 服务端佩戴 ' + t.level + ' 级头衔的 worn 判定错误')
      assert.strictEqual(c.worn, unlocked, 'L' + level + ' 客户端佩戴 ' + t.level + ' 级头衔的 worn 判定错误')
      if (unlocked) {
        assert.strictEqual(s.title, t.title, 'L' + level + ' 佩戴头衔生效')
        assert.strictEqual(c.title, t.title, 'L' + level + ' 客户端佩戴头衔生效')
      }
    })

    // 遍历所有颜色：生效值必须已解锁（L1 例外：只有默认底色）
    for (let index = 1; index <= cfg.TITLE_COLORS.length; index++) {
      const effective = cfg.displayColorIndex(exp, index)
      const clientEffective = meta.displayColorIndex(level, index)
      assert.strictEqual(clientEffective, effective, 'L' + level + ' 颜色 ' + index + ' 两端生效值一致')
      if (level >= cfg.TITLE_COLORS[index - 1].level) {
        assert.strictEqual(effective, index, 'L' + level + ' 已解锁颜色应原样生效')
      } else if (!(level === 1 && index === 1)) {
        // L1 没有任何颜色解锁，1 号色是「默认允许」的底色（新用户芯片的基准配色）
        assert.ok(effective !== index, 'L' + level + ' 未解锁颜色不得生效')
      }
      if (level >= 2) assert.ok(cfg.colorUnlocked(level, effective), 'L' + level + ' 生效颜色必须已解锁')
    }
  }
}, 'C1. 合法佩戴态生效；任何等级/佩戴组合都不会展示未解锁项（L1-30 全量）')

// ===== D. 展示层静态护栏（防止旧写法回流） =====
check(() => {
  const userJs = readMini('pages/user/index.js')
  assert.ok(!/TITLES\[\s*Math\.max\(0,\s*currentLevel - 1\)\s*\]/.test(userJs),
    '禁止再用等级当下标取头衔（TITLES 只挂奇数级，L9 会取到 17 级）')
  assert.ok(/const worn = titleMeta\.displayTitle\(currentLevel, ui\.displayTitleLevel, ui\.extraTitleLevels\)/.test(userJs),
    '「我的」页当前头衔走 titleMeta.displayTitle（含解锁校验；2026-11-25 起含兑换解锁集合）')
  assert.ok(/worn\.worn \? worn\.title : ''/.test(userJs), '未佩戴时当前头衔留空（由 wxml 展示占位）')
  assert.ok(/wornColorIdx: titleMeta\.displayColorIndex\(currentLevel, ui\.displayTitleColor\)/.test(userJs),
    '「我的」页芯片颜色走 displayColorIndex（未解锁色自动回落）')
  assert.ok(/displayTitleColor: profile\.displayTitleColor !== undefined \? profile\.displayTitleColor : current\.displayTitleColor/.test(userJs),
    '刷新用户资料时同步佩戴颜色（否则「恢复默认颜色」后旧色一直挂着）')
  const userWxml = readMini('pages/user/index.wxml')
  // 2026-11-25c：前面多了「自定义头衔」分支，等级头衔分支降级为 wx:elif —— 判据锁条件表达式不锁指令名
  assert.ok(/wx:(?:if|elif)="\{\{wornTitle\}\}"/.test(userWxml) && /未佩戴/.test(userWxml),
    '未佩戴时展示「未佩戴」占位，不再冒充已佩戴头衔')
  assert.ok(/\.level-chip-none/.test(readMini('pages/user/index.wxss')), '未佩戴占位有独立中性样式')
}, 'D1. 「我的」页：当前头衔只展示已解锁 + 已佩戴，未佩戴显示占位')

check(() => {
  const auth = readMini('utils/auth.js')
  assert.ok(/displayTitleLevel: pickWear\(user\.displayTitleLevel, current\.displayTitleLevel\)/.test(auth),
    'saveUser 必须缓存佩戴头衔（显式 null 也要落库）')
  assert.ok(/displayTitleColor: pickWear\(user\.displayTitleColor, current\.displayTitleColor\)/.test(auth),
    'saveUser 必须缓存佩戴颜色')
  assert.ok(/const pickWear = \(next, prev\) => \(next !== undefined \? next : \(sameUser && prev !== undefined \? prev : null\)\)/.test(auth),
    'pickWear：undefined 才兜旧值，null 必须采纳（清空佩戴）；换账号丢弃旧值')
}, 'D2. 登录缓存：佩戴态随 saveUser 落库，清空佩戴后不会被旧值兜回来')

check(() => {
  const pageJs = readMini('pkg-user/pages/exp-level/index.js')
  // 2026-11-27：佩戴限定头衔时等级头衔要让位（互斥），所以取值包了一层三目；
  // 断言只要求「归一化入口仍在」，不允许直接用 d.displayTitleLevel 绕过 titleMeta
  assert.ok(/const wornTitleLevel = (d\.displayCustomTitleId \? null : )?titleMeta\.wornTitleLevel\(d\.level, d\.displayTitleLevel, extras\)/.test(pageJs),
    '经验等级页加载时归一化佩戴头衔（含兑换解锁集合）')
  assert.ok(/const wornColorIndex = titleMeta\.wornColorIndex\(d\.level, d\.displayTitleColor\)/.test(pageJs),
    '经验等级页加载时归一化佩戴颜色')
  assert.ok(/const titleLevel = titleMeta\.wornTitleLevel\(level, wornTitleLevel, extras\)/.test(pageJs) &&
    /const colorIndex = titleMeta\.wornColorIndex\(level, wornColorIndex\)/.test(pageJs),
    '落库后回写缓存前再归一化一次（未解锁值不进缓存）')
  const editJs = readMini('pkg-user/pages/profile-edit/index.js')
  assert.ok(/titleMeta\.displayTitle\(level, titleLevel, extras\)/.test(editJs), '个人中心回显走 displayTitle（含解锁校验）')
  assert.ok(/titleMeta\.displayColorIndex\(level, colorIndex\)/.test(editJs), '个人中心颜色预览走 displayColorIndex')
  assert.ok(!/colorIndex \|\| titleMeta\.defaultColorIndex/.test(editJs), '颜色预览不得直接信任佩戴值')
}, 'D3. 经验等级页/个人中心：读写两侧都归一化佩戴值')

check(() => {
  const user = read('controllers/userController.js')
  assert.ok(/displayTitleLevel: wornTitleLevelOf\(user\.exp, user\.display_title_level, user\.extra_title_levels\)/.test(user), '登录响应归一化佩戴头衔（含兑换解锁）')
  assert.ok(/displayTitleColor: wornColorIndexOf\(user\.exp, user\.display_title_color\)/.test(user), '登录响应归一化佩戴颜色')
  assert.ok(/displayTitleLevel: wornTitleLevelOf\(u\.exp, u\.display_title_level, u\.extra_title_levels\)/.test(user), 'getInfo / exp-detail 归一化佩戴头衔（含兑换解锁）')
  assert.ok(/displayTitleColor: wornColorIndexOf\(u\.exp, u\.display_title_color\)/.test(user), 'getInfo / exp-detail 归一化佩戴颜色')
  assert.ok(!/displayTitleLevel: u\.display_title_level \|\| null/.test(user) && !/displayTitleLevel: user\.display_title_level \|\| null/.test(user),
    '禁止再把库里的原始佩戴值直接下发（未解锁值会被端上当成已佩戴）')
  // 2026-11-25c：佩戴自定义头衔时 levelTitle 回它的完整名，否则回等级头衔
  assert.ok(/levelTitle: customWorn \? customWorn\.name : displayView\(u\.exp, u\.display_title_level, u\.extra_title_levels\)\.title/.test(user), 'exp-detail 带回当前展示头衔（自定义优先，其次佩戴/等级）')
}, 'D4. 服务端读路径：登录/资料/经验明细统一归一化佩戴值')

check(() => {
  const cfgSrc = read('utils/levelConfig.js')
  assert.ok(/Math\.floor\(lv \/ 2\)/.test(cfgSrc), 'colorIndexForLevel 必须用 floor（偶数级解锁口径）')
  const exportLine = (cfgSrc.match(/module\.exports[^\n]*/) || [''])[0]
  assert.ok(/wornTitleLevelOf/.test(exportLine) && /wornColorIndexOf/.test(exportLine), '归一化函数已导出')
  const metaSrc = readMini('utils/title-meta.js')
  assert.ok(/Math\.floor\(lv \/ 2\)/.test(metaSrc), '客户端 defaultColorIndex 必须用 floor')
  ;['displayTitle', 'displayColorIndex', 'wornTitleLevel', 'wornColorIndex', 'titleOfLevel'].forEach((fn) => {
    assert.ok(new RegExp(fn).test(metaSrc), '客户端 title-meta 缺少 ' + fn)
  })
}, 'D5. 配置层：floor 口径 + 归一化函数导出（两端同名同义）')

check(() => {
  // 乐观上屏的评论芯片必须带 color，否则渲染成 title-color-undefined（白字无底色）
  const detail = readMini('pkg-post/pages/post-detail/index.js')
  const index = readMini('pages/index/index.js')
  const meta = readMini('utils/title-meta.js')
  assert.ok(/color: displayColorIndex\(userInfo\.level, userInfo\.displayTitleColor\)/.test(meta),
    'localAuthorLevel 必须带归一化配色')
  assert.ok(/titleMeta\.localAuthorLevel\(userInfo\)/.test(detail), '详情页乐观评论走 localAuthorLevel')
  assert.ok(/titleMeta\.localAuthorLevel\(sheetUser\)/.test(index), '首页评论面板乐观评论走 localAuthorLevel')
}, 'D6. 乐观上屏评论：芯片颜色取自归一化后的配色')

console.log(testCount + ' tests passed.')
process.exit(0)
