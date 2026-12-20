/**
 * 头衔经验系统回归（无需真机/无需数据库）
 *
 * 覆盖：
 *   A. levelConfig 纯函数：等级表自洽、levelOf 边界、levelView 进度与满级
 *   B. expService：每日上限走 exp_daily 计数表；防自刷守卫
 *   C. 发放接线：发帖/评论/收到点赞/被蹲贴/每日登录/完善资料 六个动作全部在位
 *   D. 读路径：帖子/评论/用户资料下发等级；匿名帖不下发
 *   E. 前端展示：卡片徽标 / 详情与首页评论区徽标 / 主页进度条 / 我的页徽标
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const cheerio = require('cheerio')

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

const config = require('../utils/levelConfig')
// 评论 WXML 已抽到共享模板 templates/comment-shared.wxml
const { composeWxml } = require('./_wxml-compose')

// ===== A. levelConfig 纯函数 =====
check(() => {
  config.assertConfig() // 不抛错 = 等级表严格递增且从 0 开始、动作规则完整
  const levels = config.LEVELS
  assert.ok(levels.length >= 5, '至少 5 个等级，否则头衔系统没有成长感')
  assert.strictEqual(levels[0].exp, 0, 'Lv1 经验门槛必须为 0')
}, 'A1. 等级表自洽：assertConfig 通过且 Lv1 从 0 开始')

check(() => {
  const levels = config.LEVELS
  assert.strictEqual(config.levelOf(0).level, 1, '0 经验 = Lv1')
  // 表驱动边界断言（30 级体系，相邻阈值随等级增长，不能用固定偏移量）
  for (let i = 0; i < levels.length; i++) {
    const cur = levels[i]
    const prev = levels[i - 1]
    if (prev) assert.strictEqual(config.levelOf(cur.exp - 1).level, prev.level, '下一级门槛 -1 仍是当前级（Lv' + cur.level + '）')
    assert.strictEqual(config.levelOf(cur.exp).level, cur.level, '达到门槛即升级（含下限，Lv' + cur.level + '）')
  }
  const lvMax = levels[levels.length - 1]
  assert.strictEqual(config.levelOf(lvMax.exp + 99999).level, lvMax.level, '超出满级封顶')
  assert.strictEqual(config.levelOf(-5).level, 1, '负数经验防御为 Lv1')
  assert.strictEqual(config.levelOf(undefined).level, 1, 'undefined 防御为 Lv1')
}, 'A2. levelOf 边界：含下限不含上限、满级封顶、脏值防御（表驱动）')

check(() => {
  const levels = config.LEVELS
  const v1 = config.levelView(0)
  assert.strictEqual(v1.percent, 0, '刚注册进度 0%')
  assert.strictEqual(v1.expToNext, levels[1].exp - 0, '距下一级 = 差值')
  const mid = config.levelView((levels[2].exp + levels[3].exp) / 2)
  assert.ok(mid.percent > 0 && mid.percent < 100, '中间档进度在 (0,100) 开区间')
  const max = config.levelView(levels[levels.length - 1].exp + 1)
  assert.strictEqual(max.percent, 100, '满级进度 100%')
  assert.strictEqual(max.nextLevelExp, null, '满级无下一级门槛')
  assert.strictEqual(max.expToNext, 0, '满级距下一级为 0')
}, 'A3. levelView：进度百分比与满级视图')

check(() => {
  for (const [action, rule] of Object.entries(config.EXP_ACTIONS)) {
    assert.ok(rule.exp > 0, action + ' 单次经验必须为正')
    assert.ok(rule.once || rule.dailyCap > 0, action + ' 必须有 dailyCap（once 动作除外）')
    if (rule.once) assert.ok(!rule.dailyCap, action + ' once 动作不需要 dailyCap')
  }
  const required = ['post_create', 'comment_create', 'post_liked', 'comment_liked', 'post_followed', 'daily_login', 'profile_complete']
  required.forEach((action) => assert.ok(config.EXP_ACTIONS[action], '缺少动作规则：' + action))
}, 'A4. 经验规则：六个动作齐全、单次为正、上限在位')

// ===== B. expService =====
check(() => {
  const svc = read('services/expService.js')
  assert.ok(/INSERT INTO exp_daily[\s\S]*?ON DUPLICATE KEY UPDATE count = count \+ 1/.test(svc),
    '每日计数必须 upsert exp_daily（PRIMARY KEY 防并发重复）')
  // once 动作没有 dailyCap，上限统一收口到 cap（once=1 / 其余=dailyCap）
  assert.ok(/Number\(counter\.count\) > cap/.test(svc), '超限必须不发')
  assert.ok(/ONCE_DAY/.test(svc), 'once 类动作固定日实现终身一次')
  assert.ok(/levelUp|leveledUp/.test(svc) && /wsServer\.sendToUser/.test(svc), '升级时下发 WS 提醒')
  assert.ok(/catch \(e\)/.test(svc), '经验异常必须吞掉（不能影响发帖/点赞主流程）')
}, 'B1. expService：计数表 upsert、超限不发、升级提醒、异常吞掉')

check(() => {
  const svc = require('../services/expService')
  assert.strictEqual(svc.isSelfAction(1, 1), true, '自己操作自己 = 自刷')
  assert.strictEqual(svc.isSelfAction(1, 2), false, '不同用户正常')
  assert.strictEqual(svc.isSelfAction(1, 0), true, '作者缺失视为自身（保守不发）')
}, 'B2. isSelfAction 防自刷守卫')

// ===== C. 发放接线 =====
check(() => {
  const post = read('controllers/postController.js')
  assert.ok(/awardExp\(req\.userId, ['"]post_create['"]\)/.test(post), '发帖 +经验接线')
  assert.ok(/awardExp\([^)]*['"]post_liked['"]\)/.test(post), '帖子被点赞接线')
  assert.ok(/awardExp\([^)]*['"]post_followed['"]\)/.test(post), '帖子被蹲贴接线')
  // 收到点赞/蹲贴只发给「非作者本人」的操作 —— 防自刷
  assert.ok(/user_id\) !== Number\(req\.userId\)[\s\S]{0,120}post_liked/.test(post.replace(/\n/g, ' ')) ||
    /post_liked[\s\S]{0,200}isSelfAction/.test(post),
    '帖子点赞经验必须有防自刷判定')
  assert.ok(/isSelfAction\(req\.userId, followPost\.user_id\)/.test(post), '蹲贴经验必须有防自刷判定')
}, 'C1. postController：发帖/被点赞/被蹲贴三个动作接线且防自刷')

check(() => {
  const comment = read('controllers/commentController.js')
  assert.ok(/awardExp\(req\.userId, ['"]comment_create['"]\)/.test(comment), '发评论 +经验接线')
  assert.ok(/awardExp\([^)]*['"]comment_liked['"]\)/.test(comment), '评论被点赞接线')
  assert.ok(/user_id\) !== Number\(req\.userId\)[\s\S]{0,120}comment_liked/.test(comment.replace(/\n/g, ' ')),
    '评论点赞经验必须在「非自赞」分支内')
}, 'C2. commentController：发评论/评论被点赞接线且防自刷')

check(() => {
  const user = read('controllers/userController.js')
  assert.ok(/awardExp\([^)]*['"]daily_login['"]\)/.test(user), '每日登录 +经验接线')
  assert.ok(/awardExp\([^)]*['"]profile_complete['"]\)/.test(user), '完善资料 +经验接线')
  assert.ok(/function profileCompleted\(row\)/.test(user) && /row\.avatar_url && row\.campus && row\.nick_name/.test(user), '完善资料判定必须校验头像/昵称/校区齐全')
  assert.ok(/isDefaultName\(row\.nick_name\)/.test(user), '默认昵称不算完善（否则新用户全靠默认值白拿经验）')
  assert.ok(/profileFieldsTouched && !profileCompleted\(beforeProfile\)/.test(user), '只有从「资料不完整」变完整才发经验（头衔切换不发）')
}, 'C3. userController：每日登录/完善资料接线')

check(() => {
  const user = read('controllers/userController.js')
  const routes = read('routes/userRoutes.js')
  const ping = readMini('utils/daily-active.js')
  const app = readMini('app.js')
  assert.ok(/exports\.dailyActive/.test(user), 'dailyActive 控制器存在')
  assert.ok(/awardExp\(req\.userId,\s*["']daily_login["']\)/.test(user), '打卡必须走 awardExp（不得直接 UPDATE exp）')
  assert.ok(/router\.post\('\/daily-active', auth, userController\.dailyActive\)/.test(routes), 'POST /user/daily-active 注册且需登录')
  assert.ok(/wx\.getStorageSync\(STORAGE_KEY\) === day/.test(ping), '本地按自然日节流')
  assert.ok(/!app\.globalData\.token/.test(ping), '未登录不打卡')
  assert.ok(/\/user\/daily-active/.test(ping) && /silent: true/.test(ping), '打卡请求静默，失败不打扰用户')
  assert.ok(/catch\(\(\) => \{\s*wx\.setStorageSync\(STORAGE_KEY, ''\)/.test(ping), '打卡失败要清标记，下次回前台重试')
  assert.ok(/require\('\.\/utils\/daily-active'\)/.test(app), 'app.js 引入打卡模块')
  const onShow = app.slice(app.indexOf('onShow()'))
  assert.ok(/dailyActive\.ping\(\)/.test(app.slice(0, app.indexOf('onShow()'))), '冷启动（onLaunch 已登录分支）打卡')
  assert.ok(/dailyActive\.ping\(\)/.test(onShow), '回前台（onShow 已登录分支）打卡')
}, 'C4. 每日登录打卡链路：接口 + 前端节流 + 启动/回前台接线')

// ===== D. 读路径 =====
check(() => {
  const post = read('controllers/postController.js')
  const count = (post.match(/u\.exp AS author_exp/g) || []).length
  assert.ok(count >= 8, '所有返回帖子的 SELECT 都要带 author_exp（当前 ' + count + ' 处，需 ≥8）')
  // 2026-11-08 头衔显示开关：SELECT 需带 author_title_visible，mapPost 按开关门控
  const titleVisibleCount = (post.match(/u\.title_visible AS author_title_visible/g) || []).length
  assert.ok(titleVisibleCount >= count, '带 author_exp 的 SELECT 必须同时带 author_title_visible（当前 ' + titleVisibleCount + '/' + count + '）')
  // 2026-11-10 头衔设置：SELECT 同步带佩戴头衔列
  const displayCount = (post.match(/u\.display_title_level AS author_display_title_level/g) || []).length
  assert.ok(displayCount >= count, '带 author_exp 的 SELECT 必须同时带 author_display_title_level（当前 ' + displayCount + '/' + count + '）')
  // 2026-11-25c：mapPost 统一走 levelConfig.authorLevelOfRow —— 它内部处理
  // 头衔显示开关、佩戴优先（等级/兑换/自定义）、配色归一化，避免四条链路各写一份
  assert.ok(/authorLevel: authorLevelOfRow\(r\)/.test(post),
    'mapPost 派生 authorLevel 且按头衔显示开关门控（分身帖同样下发；佩戴头衔优先）')
}, 'D1. postController：帖子读取出口全量下发作者等级（按头衔显示开关门控）')

check(() => {
  const comment = read('controllers/commentController.js')
  assert.ok(/u\.exp AS author_exp/.test(comment), '评论列表 SELECT 带作者经验')
  assert.ok(/u\.title_visible AS author_title_visible/.test(comment), '评论 SELECT 带头衔显示开关')
  assert.ok(/view\.author_level = authorLevelOfRow\(row\)/.test(comment), 'presentComment 派生 author_level 且按头衔显示开关门控（分身评论同样下发）')
  const user = read('controllers/userController.js')
  assert.ok(/u\.exp AS author_exp/.test(user), '主页帖子列表 SELECT 带作者经验')
  assert.ok(/authorLevel: authorLevelOfRow\(item\)/.test(user), 'mapProfilePost 派生 authorLevel 且按头衔显示开关门控（不受匿名影响）')
}, 'D2. 评论/主页帖子：下发作者等级（按头衔显示开关门控）')

check(() => {
  const user = read('controllers/userController.js')
  // 2026-11-10 头衔设置：levelFields 接收佩戴头衔（displayTitleLevel），头衔取佩戴值
  // 2026-11-25：补第三参 extra_title_levels（兑换解锁集合），行为不变
  assert.ok(/\.\.\.levelFields\(user\.exp, user\.display_title_level, user\.extra_title_levels, user\.display_custom_title_id\)/.test(user), '登录响应带头衔字段（按佩戴头衔，含自定义）')
  assert.ok(/\.\.\.levelFields\(u\.exp, u\.display_title_level, u\.extra_title_levels, u\.display_custom_title_id\)/.test(user), 'getInfo 带头衔字段（本人视角恒完整，含自定义）')
  const fields = user.match(/function levelFields[\s\S]*?\n}/)
  assert.ok(fields && /levelTitle/.test(fields[0]) && /expToNext/.test(fields[0]) && /expPercent/.test(fields[0]),
    'levelFields 平铺字段：level/levelTitle/expToNext/expPercent')
  // 主页隐私口径：经验数值/进度仅本人可见，访客只拿 level/levelTitle
  assert.ok(/Number\(currentUserId\) === profileId\s*\?\s*levelFields\(u\.exp, u\.display_title_level, u\.extra_title_levels\)/.test(user),
    'getProfile 必须区分本人/访客：访客视角不下发经验数值')
  assert.ok(/levelTitle: worn\.title/.test(user),
    '访客视角仅下发等级与头衔名（佩戴头衔优先）')
}, 'D3. 用户资料/登录：登录与 getInfo 完整下发；主页详情仅本人可见')

check(() => {
  // 头衔显示开关（2026-11-08）：设置入口 + 访客门控 + 本人恒可见
  const user = read('controllers/userController.js')
  assert.ok(/title_visible = \?/.test(user), 'updateInfo 支持保存头衔显示开关（title_visible）')
  const gates = (user.match(/titleVisible: Number\(u\.title_visible\) === 0 \? 0 : 1/g) || []).length
  assert.ok(gates >= 2, 'getInfo 与 getProfile 都要下发开关状态（当前 ' + gates + ' 处，需 ≥2）')
  assert.ok(/Number\(u\.title_visible\) === 0\s*\?\s*\{\}\s*:\s*\(\(\) => \{ const worn = displayView\(u\.exp, u\.display_title_level, u\.extra_title_levels\); return \{ level: worn\.level, levelTitle: worn\.title \} \}\)\(\)/.test(user),
    '主页访客在开关关闭时不下发等级头衔（本人分支不受影响；佩戴头衔优先）')
  const migrations = read('utils/migrations.js')
  assert.ok(/ensureColumn\('sys_user', 'title_visible'/.test(migrations), '存量库补 title_visible 列')
  const auth = readMini('utils/auth.js')
  assert.ok(/titleVisible/.test(auth), '前端 saveUser 缓存开关状态')
}, 'D6. 头衔显示开关：设置入口 + 访客门控 + 迁移在位')

check(() => {
  // 2026-11-10 用户要求：点赞经验不再按目标去重 —— 重复点赞正常计次发经验（受每日上限兜底），
  // 达到上限时 expAward=null，客户端回落弹「点赞成功」
  const svc = read('services/expService.js')
  assert.ok(!/awardExpOncePerTarget/.test(svc.replace(/\n\/\/[^\n]*awardExpOncePerTarget[^\n]*/g, '\n')), 'expService 不得再提供按目标去重发放函数')
  const post = read('controllers/postController.js')
  assert.ok(/await awardExp\(req\.userId, 'post_like'\)/.test(post), '帖子点赞走 awardExp 正常发放')
  assert.ok(!/awardExpOncePerTarget/.test(post.replace(/\/\/[^\n]*/g, '')), '帖子点赞不得再去重')
  assert.ok(/expAward: likeExpAward\.awarded \? likeExpAward : null/.test(post), '达到上限时 expAward=null（前端回落点赞成功）')
  const comment = read('controllers/commentController.js')
  assert.ok(/await awardExp\(req\.userId, 'comment_like'\)/.test(comment), '评论点赞走 awardExp 正常发放')
  assert.ok(!/awardExpOncePerTarget/.test(comment.replace(/\/\/[^\n]*/g, '')), '评论点赞不得再去重')
}, 'D7. 点赞经验正常发放：重复点赞可再得经验，上限后返回 null')

check(() => {
  // 头衔设置（2026-11-10）：在已解锁头衔中佩戴展示；NULL = 跟随当前等级
  // 2026-11-11 扩展：头衔颜色（display_title_color）佩戴 + authorLevel 携带 worn/color
  const cfg = read('utils/levelConfig.js')
  assert.ok(/function displayView\(/.test(cfg) && /displayView/.test(cfg.match(/module\.exports[^\n]*/)[0]), 'levelConfig 提供 displayView 佩戴视图')
  assert.ok(/function displayColorIndex\(/.test(cfg) && /TITLE_COLORS/.test(cfg) && /displayColorIndex/.test(cfg.match(/module\.exports[^\n]*/)[0]), 'levelConfig 提供 displayColorIndex 颜色视图')
  assert.ok(/const TITLES = \[/.test(cfg) && /const TITLE_COLORS = \[/.test(cfg), '头衔表（奇数级）与颜色表（偶数级）在位')
  const migrations = read('utils/migrations.js')
  assert.ok(/ensureColumn\('sys_user', 'display_title_level'/.test(migrations), '迁移建 sys_user.display_title_level')
  assert.ok(/ensureColumn\('sys_user', 'display_title_color'/.test(migrations), '迁移建 sys_user.display_title_color')
  assert.ok(/display_title_level/.test(read('sql/init.sql')) && /display_title_color/.test(read('sql/init.sql')), 'init.sql 两列在位')
  const user = read('controllers/userController.js')
  assert.ok(/display_title_level = NULL/.test(user) && /该头衔尚未解锁/.test(user), 'updateInfo 支持佩戴/清除头衔并校验等级')
  assert.ok(/display_title_color = NULL/.test(user) && /该头衔颜色尚未解锁/.test(user), 'updateInfo 支持佩戴/清除颜色并校验解锁')
  assert.ok(/levelFields\(exp, displayTitleLevel, extraLevels, customTitleId\)/.test(user), 'levelFields 按佩戴头衔下发 levelTitle（含自定义头衔）')
  assert.ok(/authorLevel[\s\S]{0,300}authorLevelOfRow\(item\)/.test(user), '主页帖子作者徽标取佩戴头衔（含自定义）')
  assert.ok(/authorLevelOfRow\(item\)/.test(user), '主页徽标走统一实现')
  const post = read('controllers/postController.js')
  assert.ok(/authorLevel: authorLevelOfRow\(r\)/.test(post), '帖子作者徽标走统一实现（含自定义头衔）')
  assert.ok(/authorLevelOfRow/.test(read('controllers/postController.js')), 'postController 引入 authorLevelOfRow')
  const comment = read('controllers/commentController.js')
  assert.ok(/view\.author_level = authorLevelOfRow\(row\)/.test(comment), '评论作者徽标走统一实现（含自定义头衔）')
  // worn/color 的组装已收敛到 levelConfig.authorLevelOfRow（四条链路共用一份）
  const levelCfg = read('utils/levelConfig.js')
  assert.ok(/return \{ level: worn\.level, title: worn\.title, worn: worn\.worn, color: displayColorIndex\(row\.author_exp, row\.author_display_title_color\) \}/.test(levelCfg),
    '统一实现携带 worn/color')
  // 经验等级页（图二版式）
  const pageJs = readMini('pkg-user/pages/exp-level/index.js')
  const pageWxml = readMini('pkg-user/pages/exp-level/index.wxml')
  assert.ok(/头衔颜色/.test(pageWxml) && /titleMeta\.TITLES/.test(pageJs) && /titleMeta\.TITLE_COLORS/.test(pageJs), '经验等级页含头衔+头衔颜色板块（镜像同表）')
  assert.ok(/displayTitleLevel: value/.test(pageJs) && /displayTitleColor: value/.test(pageJs), '经验等级页佩戴/取消走 PUT /user/info')
}, 'D8. 头衔设置：佩戴头衔+颜色全站生效（帖子/评论/主页/经验等级页）')

check(() => {
  const sql = read('sql/init.sql')
  assert.ok(/`exp` int\(11\) NOT NULL DEFAULT '0'/.test(sql), 'sys_user.exp 建列')
  assert.ok(/CREATE TABLE IF NOT EXISTS `exp_daily`/.test(sql), 'exp_daily 建表')
  const migrations = read('utils/migrations.js')
  assert.ok(/ensureColumn\('sys_user', 'exp'/.test(migrations), '存量库补 exp 列')
  assert.ok(/CREATE TABLE IF NOT EXISTS exp_daily/.test(migrations), '存量库补 exp_daily 表')
}, 'D4. 数据库：init.sql 与迁移都在位')

check(() => {
  const user = read('controllers/userController.js')
  const routes = read('routes/userRoutes.js')
  assert.ok(/exports\.getExpDetail/.test(user), 'getExpDetail 控制器存在')
  assert.ok(/router\.get\('\/exp-detail', auth, userController\.getExpDetail\)/.test(routes), 'GET /user/exp-detail 注册且需登录（仅本人）')
  assert.ok(/Object\.keys\(EXP_ACTIONS\)\.map/.test(user), '规则列表按 EXP_ACTIONS 声明顺序输出（配置加动作自动跟随）')
  assert.ok(/todayCount\[action\]/.test(user) && /onceDone\[action\]/.test(user), '今日计数 + once 完成态都参与')
  assert.ok(/percent: cap \? Math\.min\(100, Math\.round\(\(used \/ cap\) \* 100\)\) : 0/.test(user), '每行进度百分比在服务端算好')
  const config = read('utils/levelConfig.js')
  assert.ok(/label: '发布帖子'/.test(config) && /label: '首次完善资料'/.test(config), '动作中文标签在配置中')
}, 'D5. getExpDetail：本人接口 + 今日明细 + 标签/百分比')

// ===== E. 前端展示 =====
check(() => {
  const card = readMini('components/post-card/post-card.wxml')
  assert.ok(/post-level-chip/.test(card), '帖子卡片必须有等级徽标')
  // 2026-11-08 用户要求（再次反转）：分身帖只显示「作者 AN」，不显示等级徽标 ——
  // 等级由真实账号经验派生，展示在分身帖上会泄露分身背后的真实账号
  assert.ok(/authorLevel && !/.test(card), '等级徽标必须按匿名隐藏（分身帖只显示 AN 角标）')
  // 2026-11-11：作者标签与头衔互斥 —— 佩戴头衔（worn）只显示头衔，默认只显示作者标签
  // 2026-11-23：官方号分支插在「作者」之前（官方徽标优先），故这里允许 wx:if / wx:elif ——
  // 判据锁的是「条件表达式」，不是指令名（改指令不改行为，不应报红）
  assert.ok(/class="post-anonymous-label"\s+wx:(?:if|elif)="\{\{!post\.authorLevel \|\| post\.isAnonymous \|\| !post\.authorLevel\.worn\}\}"/.test(card),
    '未佩戴时显示「作者」标签（默认）')
  // 2026-11-25c：芯片渲染收敛到 title-chip 组件（等级头衔与自定义头衔同一入口）
  assert.ok(/<title-chip extra-class="post-level-chip"/.test(card), '佩戴后只显示头衔芯片（title-chip）')
  assert.ok(/level="\{\{post\.authorLevel\}\}" wx:if="\{\{post\.authorLevel && !post\.isAnonymous && post\.authorLevel\.worn\}\}/.test(card),
    '芯片按匿名与佩戴态门控')
  const chipWxml = readMini('components/title-chip/index.wxml')
  assert.ok(/level-chip title-color-\{\{level\.color\}\}/.test(chipWxml), '等级头衔仍按 authorLevel.color 渲染 title-color')
  // 头衔只显示文字，不带 Lv. 等级前缀
  assert.ok(!/Lv\.\{\{/.test(card), '徽标只显示头衔文字，不再带 Lv. 前缀')
  assert.ok(/post-anonymous-tag/.test(card), '分身 AN 角标仍在（等级与匿名互不影响）')
  const cardWxss = readMini('components/post-card/post-card.wxss')
  assert.ok(/@import\s+"\.\.\/\.\.\/styles\/title-colors\.wxss"/.test(cardWxss), '卡片徽标用共享头衔色层（组件需自行 @import）')
}, 'E1. post-card：等级徽标（分身隐藏、作者标签互斥、title-color 配色）')

check(() => {
  const detail = composeWxml('pkg-post/pages/post-detail/index.wxml')
  const indexWxml = readMini('pages/index/index.wxml')
  // 2026-11-25c：渲染收敛到 title-chip，判据改为「组件 + level 入参」，
  // 仍锁住「匿名隐藏 + 仅佩戴时显示」这两个行为（组件内部再按 authorLevel.color / custom 分支渲染）
  const chipOf = (src, varName) => new RegExp('<title-chip[^>]*level="\\{\\{' + varName + '\\.authorLevel\\}\\}"[^>]*wx:if="\\{\\{' + varName + '\\.authorLevel && !' + varName + '\\.isAnonymous && ' + varName + '\\.authorLevel\\.worn\\}\\}"', 'g')
  assert.ok((detail.match(chipOf(detail, 'post')) || []).length >= 1, '详情页作者行头衔芯片（佩戴时）')
  assert.ok((detail.match(chipOf(detail, 'item')) || []).length >= 1, '顶层评论头衔芯片')
  assert.ok((detail.match(chipOf(detail, 'reply')) || []).length >= 1, '回复头衔芯片')
  assert.ok((indexWxml.match(chipOf(indexWxml, 'item')) || []).length >= 1, '首页评论面板顶层头衔芯片')
  assert.ok((indexWxml.match(chipOf(indexWxml, 'reply')) || []).length >= 1, '首页评论面板回复头衔芯片')
  // 2026-11-23：官方号徽标插在「作者」之前，故允许 wx:if / wx:elif（判据锁条件表达式，不锁指令名）
  assert.ok((detail.match(/author-comment-label"\s+wx:(?:if|elif)="\{\{item\.isAuthor\}\}/g) || []).length >= 1, '顶层评论「作者」标签只看 isAuthor（佩戴头衔也同显）')
  assert.ok((indexWxml.match(/author-comment-label"\s+wx:(?:if|elif)="\{\{(item|reply)\.isAuthor\}\}/g) || []).length >= 2, '首页评论面板「作者」标签只看 isAuthor')
  assert.ok(!/isAuthor \|\| (item|reply)\.authorLevel\.worn/.test(detail + indexWxml), '评论芯片不再按佩戴/作者身份互斥')
  // 2026-11-08：详情页与首页评论面板的徽标同样按匿名隐藏（分身评论/分身帖作者行都不显示头衔）
  const hiddenCount = ((detail + indexWxml).match(/authorLevel && !/g) || []).length
  assert.ok(hiddenCount >= 5, '详情页作者行/顶层评论/回复与首页评论面板顶层+回复的徽标都要按匿名隐藏')
  assert.ok(!/Lv\.\{\{/.test(detail + indexWxml), '徽标只显示头衔文字，不再带 Lv. 等级前缀')
}, 'E2. 详情/首页评论区：头衔芯片（分身隐藏、作者自评同显、无 Lv 前缀）')

check(() => {
  const detailJs = readMini('pkg-post/pages/post-detail/index.js')
  assert.ok(/authorLevel: comment\.author_level \|\| comment\.authorLevel/.test(detailJs), '详情页 normalizeComment 透传 author_level')
  assert.ok((detailJs.match(/author_level: localLevel/g) || []).length >= 2, '乐观上屏带头衔（分身评论同样带，两处：提交态与最终态）')
  const indexJs = readMini('pages/index/index.js')
  assert.ok(/authorLevel: c\.author_level \|\| c\.authorLevel/.test(indexJs), '首页 mapCommentItem 透传 author_level')
}, 'E3. 评论数据流：服务端字段透传 + 乐观上屏兜底')

check(() => {
  const profile = readMini('pages/profile/index.wxml')
  // 2026-11-08 用户要求：个人主页的头衔经验明细面板移除，明细收敛到「我的」页经验卡；
  // 主页只保留名字旁的紧凑 Lv 胶囊
  assert.ok(!/exp-panel/.test(profile), '个人主页不应再有经验面板（已按要求移除）')
  assert.ok(!/toggleExpDetail|loadExpDetail|expDetailOpen/.test(profile), '面板相关节点/绑定不应残留')
  assert.ok(/name-level-chip[^>]*>Lv\.\{\{profile\.level\}\}/.test(profile), '主页名字旁 Lv 胶囊仍在')
  assert.ok(/profile\.titleVisible !== 0/.test(profile), '主页胶囊仍按头衔显示开关门控')
  const profileJs = readMini('pages/profile/index.js')
  assert.ok(!/loadExpDetail|\/user\/exp-detail/.test(profileJs), '主页 js 不应再拉经验明细（避免死代码回流）')
  const userPage = readMini('pages/user/index.wxml')
  assert.ok(/exp-card/.test(userPage), '经验明细由「我的」页经验卡承接')
  assert.ok(/name-level-chip[^>]*>Lv\.\{\{userInfo\.level\}\}/.test(userPage), '「我的」页昵称旁 Lv 胶囊')
  const auth = readMini('utils/auth.js')
  assert.ok(/levelTitle: user\.levelTitle \|\| current\.levelTitle/.test(auth), 'saveUser 缓存等级（旧值兜底）')
}, 'E4. 主页：经验面板已移除（明细在「我的」页）、Lv 胶囊与门控在位')

check(() => {
  const api = readMini('utils/api.js')
  assert.ok(/authorLevel: r\.authorLevel \|\| null/.test(api), '前端 mapPost 必须透传 authorLevel（固定字段映射会丢列）')
  const appWxss = readMini('app.wxss')
  assert.ok(/@import\s+"styles\/title-colors\.wxss"/.test(appWxss) && /\.title-color-15/.test(readMini('styles/title-colors.wxss')),
    '全局头衔颜色样式（页面级评论区共用，15 色渐变走共享层）')
}, 'E5. 数据透传与全局样式')


check(() => {
  // 2026-11-11：个人中心新增「头衔设置」三行入口（参考图二），点行跳经验等级页并定位板块
  // 2026-11-11b：三行入口自系统设置迁入个人中心（profile-edit），系统设置不再保留
  const accWxml = readMini('pkg-user/pages/profile-edit/index.wxml')
  const accJs = readMini('pkg-user/pages/profile-edit/index.js')
  assert.ok(/头衔设置/.test(accWxml), '个人中心有「头衔设置」分组')
  ;['我的头衔', '头衔颜色', '兑换头衔'].forEach((label) => {
    assert.ok(new RegExp(label).test(accWxml), '缺入口：' + label)
  })
  assert.ok(!/头衔设置/.test(readMini('pkg-user/pages/account-settings/index.wxml')), '系统设置不再保留头衔设置卡')
  // 2026-11-25：兑换头衔改为共享弹窗（兑换码体系），不再跳经验等级页；
  // 「我的头衔」「头衔颜色」两行仍走 goTitlePage + section
  assert.ok(/goTitlePage/.test(accWxml) && /data-section="titles"/.test(accWxml) && /data-section="colors"/.test(accWxml),
    '「我的头衔」「头衔颜色」走 goTitlePage 并带 section')
  assert.ok(/section=/.test(accJs) && /exp-level/.test(accJs), 'goTitlePage 跳经验等级页并带 section')
  assert.ok(/bindtap="openRedeem"/.test(accWxml), '「兑换头衔」行改为弹窗入口（不再跳页）')
  assert.ok(/selectComponent\('#titleRedeem'\)/.test(accJs), '兑换头衔弹窗走共享组件')
  assert.ok(/title-redeem/.test(readMini('pkg-user/pages/profile-edit/index.json')), '个人中心注册兑换头衔组件')
  assert.ok(/titleSettings/.test(accJs) && /gradientOf\(/.test(accJs), '右侧头衔颜色预览取真实渐变')
  assert.ok(/exp-detail/.test(accJs), '进入个人中心时用 exp-detail 校正佩戴状态')
}, 'D9. 个人中心：头衔设置三行入口 + 跳转定位')

check(() => {
  const $ = cheerio.load(readMini('pkg-user/pages/profile-edit/index.wxml'), { xmlMode: true })
  const titleCard = $('.card').filter((_, element) => $(element).find('.card-title').first().text() === '头衔设置').first()
  assert.strictEqual(titleCard.length, 1, '「头衔设置」卡片必须唯一')
  assert.strictEqual(titleCard.find('switch[bindchange="onTitleVisibleChange"]').length, 1,
    '头衔显示开关必须并入「头衔设置」卡片')
  const rows = titleCard.children('.title-vis-cell, .action-row')
  assert.strictEqual(rows.first().hasClass('title-vis-cell'), true, '头衔显示开关必须是「头衔设置」第一行')
  assert.strictEqual(rows.eq(1).is('[data-section="titles"]'), true, '「我的头衔」应紧随开关之后')
  assert.strictEqual($('.card').filter((_, element) => $(element).find('.card-title').first().text() === '头衔显示').length, 0,
    '独立的「头衔显示」卡片应删除')
}, 'D9b. 个人中心：头衔显示开关并入设置卡第一行')

check(() => {
  // 2026-11-11：经验等级页按参考图四一比一复刻（四列颜色芯片、满色未解锁、板块可定位）
  const wxml = readMini('pkg-user/pages/exp-level/index.wxml')
  const wxss = readMini('pkg-user/pages/exp-level/index.wxss')
  const js = readMini('pkg-user/pages/exp-level/index.js')
  assert.ok(/id="titles"/.test(wxml) && /id="colors"/.test(wxml), '两个板块都要有 id 供定位')
  assert.ok(/scrollToSection/.test(js) && /pageScrollTo/.test(js), '按 section 参数滚动到板块')
  assert.ok(/width: 150rpx/.test(wxss), '头衔颜色芯片固定宽，保证一行 4 个')
  assert.ok(!/opacity: \.45/.test(wxss), '未解锁不再整体降透明度（图四里是满色渐变）')
  const wornBlock = wxss.split('.title-chip.worn::after')[1] || ''
  assert.ok(/position: absolute/.test(wornBlock.split('}')[0] || ''), '佩戴勾用绝对定位，不占宽度以免挤掉第 4 列')
  // 2026-11-18：佩戴头衔颜色也要打勾（用户要求与头衔芯片一致），且同样的绝对定位约束
  const colorWornBlock = (wxss.split('.color-chip.worn::after')[1] || '').split('}')[0] || ''
  assert.ok(/position: absolute/.test(colorWornBlock), '颜色芯片佩戴勾也必须是绝对定位（不占宽，保证一行 4 个）')
  assert.ok(/content: '✓'/.test(colorWornBlock), '颜色芯片佩戴态要渲染勾')
  assert.ok(/\.color-chip \{[^}]*position: relative/.test(wxss), '颜色芯片需 position:relative 才能挂角标')
}, 'D10. 经验等级页：图四复刻（定位锚点 + 四列芯片 + 满色未解锁）')


check(() => {
  // 2026-11-11：头衔配色四处同表（客户端表 / 服务端表 / app.wxss / post-card.wxss）。
  // 只改一处就会出现「帖子里的芯片」和「经验等级页色块」不是同一套渐变，所以逐项比对。
  const client = require(path.join(MINI_ROOT, 'utils', 'title-meta.js'))
  const server = require('../utils/levelConfig')
  assert.strictEqual(client.TITLE_COLORS.length, 15, '客户端颜色表 15 条')
  assert.strictEqual(server.TITLE_COLORS.length, 15, '服务端颜色表 15 条')
  client.TITLE_COLORS.forEach((c, i) => {
    const s = server.TITLE_COLORS[i]
    assert.strictEqual(c.level, s.level, '第 ' + (i + 1) + ' 色解锁等级一致')
    assert.strictEqual(c.from, s.from, '第 ' + (i + 1) + ' 色起始色一致')
    assert.strictEqual(c.to, s.to, '第 ' + (i + 1) + ' 色结束色一致')
    assert.strictEqual(c.mid || '', s.mid || '', '第 ' + (i + 1) + ' 色中段色一致')
  })
  const cssGrad = (c) => c.mid
    ? 'linear-gradient(90deg, ' + c.from + ', ' + c.mid + ' 50%, ' + c.to + ')'
    : 'linear-gradient(90deg, ' + c.from + ', ' + c.to + ')'
  // 2026-11-18：15 条渐变收敛到共享层 styles/title-colors.wxss（页面由 app.wxss @import，
  // 自定义组件样式隔离需自己 @import）—— 仍只有一份定义，避免两处副本各自漂移
  const shared = readMini('styles/title-colors.wxss')
  client.TITLE_COLORS.forEach((c, i) => {
    const rule = '.title-color-' + (i + 1) + ' { background: ' + cssGrad(c) + '; }'
    assert.ok(shared.indexOf(rule) > -1, 'title-colors.wxss 的 title-color-' + (i + 1) + ' 必须与颜色表一致')
  })
  assert.ok(/@import\s+"styles\/title-colors\.wxss"/.test(readMini('app.wxss')), 'app.wxss 必须引入共享配色层')
  assert.ok(/@import\s+"\.\.\/\.\.\/styles\/title-colors\.wxss"/.test(readMini('components/post-card/post-card.wxss')),
    'post-card 组件必须引入共享配色层（组件样式隔离，拿不到 app.wxss）')
  ;['app.wxss', 'components/post-card/post-card.wxss'].forEach((rel) => {
    assert.ok(!/\.title-color-\d+\s*\{/.test(readMini(rel)), rel + ' 不得再重抄一份配色（只留 @import）')
  })
}, 'E6. 头衔配色同表（客户端表/服务端表/共享 WXSS 单一定义）')

console.log(testCount + ' tests passed.')
process.exit(0)
