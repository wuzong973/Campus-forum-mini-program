/**
 * 头衔兑换码回归（无需真机/无需数据库）
 *
 * 两条硬约束：
 *   1) 随机码只能由管理员生成 —— 用户侧不能有任何生成入口；
 *   2) 兑换码的口径是「次数」不是「个数」：一个码带 max_uses 次额度，可被多个不同用户
 *      各兑换一次，每兑一次扣 1 次，用完即失效；同一用户对同一个码只能兑一次。
 *
 * 第 2 条是 2026-11-25b 的语义变更（原先「生成 10 个 = 10 个一次性码」）。
 * 次数逻辑光看代码看不出对错（尤其 MySQL 的 UPDATE 赋值从左到右求值），
 * 所以除了静态接线，还用桩连接池**真的调用** redeemTitleCode 跑一遍。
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

// ===== A. 生成入口只在管理端 =====
check(() => {
  const adminRoutes = read('routes/adminRoutes.js')
  const userRoutes = read('routes/userRoutes.js')

  // 三条管理端路由都必须带 requireAdmin('item.manage')：缺一个就是越权生成/查看/作废
  const adminLines = adminRoutes.split('\n').filter((line) => line.indexOf('title-codes') > -1)
  assert.strictEqual(adminLines.length, 3, '管理端应恰好有 3 条 title-codes 路由（列表/生成/作废）')
  adminLines.forEach((line) => {
    assert.ok(/requireAdmin\('item\.manage'\)/.test(line), '兑换码管理路由必须挂 requireAdmin(item.manage)：' + line.trim())
  })
  assert.ok(adminLines.some((l) => /router\.post\('\/title-codes'.*createTitleRedeemCodes/.test(l)), '生成走 POST /admin/title-codes')
  assert.ok(adminLines.some((l) => /listTitleRedeemCodes/.test(l)), '列表走 GET /admin/title-codes')
  assert.ok(adminLines.some((l) => /disableTitleRedeemCode/.test(l)), '作废走 POST /admin/title-codes/:id/disable')

  // 用户端只能核销：绝不能出现任何 title-codes 生成路由
  // （先剥注释再断 —— 注释里提到 /admin/title-codes 是说明，不是能力）
  const userRoutesCode = userRoutes.replace(/\/\/[^\n]*/g, '')
  assert.ok(!/title-codes/.test(userRoutesCode), '用户端路由不得出现 title-codes（否则普通用户可生成）')
  assert.ok(/router\.post\('\/title-redeem',\s*auth,\s*userController\.redeemTitleCode\)/.test(userRoutes),
    '用户端只有 POST /user/title-redeem（登录 + 输入核销）')
}, 'A1. 随机码生成只开在管理端，用户端只有核销路由')

check(() => {
  const admin = read('controllers/adminController.js')
  const user = read('controllers/userController.js')
  assert.ok(/crypto\.randomInt/.test(admin) && /TITLE_CODE_ALPHABET/.test(admin), '随机码由 adminController 用 crypto.randomInt 生成')
  assert.ok(!/crypto\.randomInt|TITLE_CODE_ALPHABET|INSERT INTO title_redeem_code/.test(user),
    'userController 不得含任何生成/落码实现（否则等于给用户开了生成能力）')
  assert.ok(/ER_DUP_ENTRY/.test(admin), '生成撞唯一键必须重随，不能直接 500')
  assert.ok(/TITLES\.find\(\(item\) => item\.level === level\)/.test(admin), '生成前必须校验头衔在等级表内')

  const start = admin.indexOf('exports.createTitleRedeemCodes')
  const nextExport = admin.indexOf('\nexports.', start + 10)
  const body = admin.slice(start, nextExport > -1 ? nextExport : admin.length)
  // 次数语义：入参是 uses（可兑换次数），INSERT 必须带上 max_uses / used_count
  assert.ok(/body\.uses !== undefined \? body\.uses : body\.count/.test(body),
    '入参读 uses（旧字段 count 按次数兼容，不能变回「生成个数」）')
  assert.ok(/INSERT INTO title_redeem_code \(code, title_level, custom_title_id, max_uses, used_count, batch_no, remark, created_by\)/.test(body),
    '生成时写入 max_uses / used_count / custom_title_id')
  assert.ok(/codes: \[code\]/.test(body), '只生成 1 个码（codes 数组保留给旧管理端渲染，恒 1 个元素）')
  assert.ok(/getConnection\(\)/.test(body) && /beginTransaction\(\)/.test(body) && /conn\.commit\(\)/.test(body),
    '生成必须走事务')
}, 'A2. 生成实现只落在管理端（一码多次，事务）')

// ===== B. 核销：次数扣减 / 防重 / 用尽 =====
check(() => {
  const user = read('controllers/userController.js')
  const start = user.indexOf('exports.redeemTitleCode')
  assert.ok(start > -1, '必须存在 redeemTitleCode')
  // 按函数边界截取（不是固定长度）：固定长度会在函数变长后把断言落进下一个函数里 → 假绿灯
  const nextExport = user.indexOf('\nexports.', start + 10)
  const body = user.slice(start, nextExport > -1 ? nextExport : user.length)

  assert.ok(/getConnection\(\)/.test(body) && /beginTransaction\(\)/.test(body) && /conn\.commit\(\)/.test(body),
    '扣次 + 记明细 + 解锁必须同一事务提交')
  assert.ok(/catch \(e\) \{\s*try \{ await conn\.rollback\(\); \}/.test(body), '异常必须回滚（否则次数扣了头衔没拿到）')
  // 必须锚定到「兑换码」那条 SELECT：函数里 sys_user 的 SELECT 也带 FOR UPDATE
  assert.ok(/FROM title_redeem_code WHERE code = \? FOR UPDATE/.test(body), '读兑换码行必须 FOR UPDATE，并发核销串行化')
  assert.ok(/SELECT id, title_level, custom_title_id, status, max_uses, used_count FROM title_redeem_code/.test(body),
    '核销必须读出 max_uses / used_count / custom_title_id（次数扣减与自定义头衔分支都靠它）')

  // 用尽判定
  assert.ok(/usedCount >= maxUses/.test(body) && /该兑换码次数已用完/.test(body), '次数用尽必须拦截')
  // 同一用户防重：靠 usage 表唯一键，不能只靠「先查后插」
  assert.ok(/INSERT INTO title_redeem_usage \(code_id, user_id, title_level\)/.test(body), '必须落核销明细')
  assert.ok(/e\.code === "ER_DUP_ENTRY"[\s\S]{0,160}你已经兑换过这个码了/.test(body),
    '同一用户重复兑换必须由唯一键拦截并给出明确文案')

  // 扣减：条件更新保证并发不超发
  assert.ok(/UPDATE title_redeem_code SET used_count = used_count \+ 1[^`]*WHERE id = \? AND used_count < max_uses AND status = 0/.test(body),
    '扣次必须是 used_count + 1 的条件更新（used_count < max_uses）')
  // 用尽置 1 必须单独一条：塞进上面 SET 会因 MySQL 从左到右求值而提前判满
  assert.ok(/UPDATE title_redeem_code SET status = 1 WHERE id = \? AND used_count >= max_uses AND status = 0/.test(body),
    '用尽后置 status=1 必须是独立语句（避免 UPDATE 赋值顺序把最后一次额度算掉）')
  assert.ok(/const remaining = Math\.max\(maxUses - usedCount - 1, 0\)/.test(body), '响应必须回传剩余次数')
  assert.ok(/console\.error\(['"]\[title-redeem\]/.test(body), '权益类写路径失败必须落原始错误码')
}, 'B1. 核销按次数扣减、同用户防重、用尽拦截')

// ===== C. 迁移 =====
check(() => {
  const migrations = read('utils/migrations.js')
  assert.ok(/CREATE TABLE IF NOT EXISTS title_redeem_code/.test(migrations), '必须有 title_redeem_code 建表')
  const table = migrations.slice(migrations.indexOf('CREATE TABLE IF NOT EXISTS title_redeem_code'))
  ;['code VARCHAR(32) NOT NULL', 'title_level INT NOT NULL', 'max_uses INT NOT NULL', 'used_count INT NOT NULL',
    'status TINYINT', 'used_by', 'used_at', 'batch_no', 'created_by']
    .forEach((col) => assert.ok(table.indexOf(col) > -1, 'title_redeem_code 缺列：' + col))
  assert.ok(/UNIQUE KEY uk_title_redeem_code \(code\)/.test(table), 'code 必须唯一')
  // 存量库补列 + 旧语义回填
  assert.ok(/ensureColumn\('title_redeem_code', 'max_uses'/.test(migrations), '存量表补 max_uses')
  assert.ok(/ensureColumn\('title_redeem_code', 'used_count'/.test(migrations), '存量表补 used_count')
  assert.ok(/UPDATE title_redeem_code SET used_count = 1 WHERE status = 1 AND used_count = 0/.test(migrations),
    '旧语义 status=1 必须回填 used_count=1（否则显示成剩余 1/1 次）')
  assert.ok(/CREATE TABLE IF NOT EXISTS title_redeem_usage/.test(migrations), '必须有核销明细表')
  const usage = migrations.slice(migrations.indexOf('CREATE TABLE IF NOT EXISTS title_redeem_usage'))
  assert.ok(/UNIQUE KEY uk_title_redeem_usage \(code_id, user_id\)/.test(usage), '同一用户对同一码只能兑一次（唯一键兜底并发）')
  assert.ok(/ensureColumn\('sys_user', 'extra_title_levels'/.test(migrations), 'sys_user 必须有 extra_title_levels 列')
}, 'C1. 迁移：次数列 + 核销明细表 + 旧数据回填')

// ===== D. 展示链路接线 =====
check(() => {
  const files = ['controllers/postController.js', 'controllers/commentController.js', 'controllers/userController.js', 'controllers/feedbackController.js', 'controllers/reviewController.js']
  files.forEach((rel) => {
    const src = read(rel)
    const lines = src.split('\n')
    lines.forEach((line, i) => {
      if (line.indexOf('author_display_title_level') < 0) return
      if (line.indexOf('SELECT') < 0 && line.indexOf('u.display_title_level AS') < 0 && line.indexOf('display_title_level AS') < 0) return
      assert.ok(line.indexOf('author_extra_title_levels') > -1,
        rel + ':' + (i + 1) + ' 的 author 查询漏了 author_extra_title_levels（兑换头衔会不显示）')
    })
  })
}, 'D1. 所有 author 头衔查询都带上兑换解锁列')

check(() => {
  const post = read('controllers/postController.js')
  const comment = read('controllers/commentController.js')
  const user = read('controllers/userController.js')
  const levelConfig = read('utils/levelConfig.js')
  // 2026-11-25c：四条链路（帖子/评论/主页/评价意见）统一走 levelConfig.authorLevelOfRow，
  // 它内部把兑换解锁集合与自定义头衔都算进去 —— 不再各写一份 displayView 调用
  assert.ok(/authorLevel: authorLevelOfRow\(r\)/.test(post), 'mapPost 走统一实现')
  assert.ok(/view\.author_level = authorLevelOfRow\(row\)/.test(comment), '评论走统一实现')
  assert.ok(/authorLevel: authorLevelOfRow\(item\)/.test(user), '主页帖子走统一实现')
  assert.ok(/const custom = customTitleOf\(row\.author_custom_title_id\)/.test(levelConfig),
    'authorLevelOfRow 优先返回佩戴中的自定义头衔')
  assert.ok(/displayView\(row\.author_exp, row\.author_display_title_level, row\.author_extra_title_levels\)/.test(levelConfig),
    '统一实现里把兑换解锁集合透传给 displayView')
  assert.ok(/unlockedByRedeem/.test(user) && /wanted > currentLevel && !unlockedByRedeem/.test(user),
    'updateInfo 佩戴校验必须认兑换解锁')
}, 'D2. 展示/佩戴两侧都认兑换解锁集合')

// ===== E. 端上 =====
check(() => {
  const comp = readMini('components/title-redeem/index.js')
  const compWxml = readMini('components/title-redeem/index.wxml')
  const compJson = readMini('components/title-redeem/index.json')
  assert.ok(/"component": true/.test(compJson), '兑换弹窗必须是自定义组件（两页共用一份实现）')
  assert.ok(/request\.post\('\/user\/title-redeem'/.test(comp), '组件只调用户端核销接口，不得调管理端生成接口')
  assert.ok(!/\/admin\//.test(comp.replace(/\/\/[^\n]*/g, '')), '组件不得触达 /admin（普通用户无权限）')
  assert.ok(/triggerEvent\('success'/.test(comp), '兑换成功必须通知页面刷新')
  assert.ok(/adjust-position="\{\{false\}\}"/.test(compWxml), '输入框必须 adjust-position=false')
  assert.ok(/bindkeyboardheightchange="onKeyboardHeight"/.test(compWxml), '必须监听键盘高度做弹窗避让')
  assert.ok(/padding-bottom: \{\{kbHeight\}\}px/.test(compWxml), '键盘高度必须真的用上')
}, 'E1. 兑换弹窗组件：只走核销接口 + 键盘避让')

check(() => {
  const expWxml = readMini('pkg-user/pages/exp-level/index.wxml')
  const expJs = readMini('pkg-user/pages/exp-level/index.js')
  const expJson = readMini('pkg-user/pages/exp-level/index.json')
  const accWxml = readMini('pkg-user/pages/profile-edit/index.wxml')
  const accJs = readMini('pkg-user/pages/profile-edit/index.js')
  const accJson = readMini('pkg-user/pages/profile-edit/index.json')

  assert.ok(/id="titles"[\s\S]{0,400}bindtap="openRedeem"/.test(expWxml), '经验等级页：兑换入口必须在头衔板块标题行')
  assert.ok(/title-redeem/.test(expJson) && /title-redeem/.test(accJson), '两页都要注册 title-redeem 组件')
  assert.ok(/selectComponent\('#titleRedeem'\)/.test(expJs) && /selectComponent\('#titleRedeem'\)/.test(accJs),
    '两页都用 selectComponent 打开同一个弹窗')
  assert.ok(/bind:success="onRedeemSuccess"/.test(expWxml) && /bind:success="onRedeemSuccess"/.test(accWxml),
    '两页都要接 success 事件刷新')
  assert.ok(/unlocked: level >= t\.level \|\| extras\.indexOf\(t\.level\) > -1/.test(expJs),
    '经验等级页 unlocked 判定必须认兑换解锁')
  assert.ok(/lockedTitleCount/.test(expJs) && /lockedTitleCount > 0/.test(expWxml),
    '未解锁分组按实际数量显示')
}, 'E2. 两处入口 + 已解锁判定认兑换')

check(() => {
  const meta = readMini('utils/title-meta.js')
  assert.ok(/function extraLevelsOf\(raw\)/.test(meta), 'title-meta 必须提供 extraLevelsOf')
  assert.ok(/return extraLevelsOf\(extraLevels\)\.indexOf\(wanted\) > -1 \? wanted : null/.test(meta),
    'wornTitleLevel 必须认兑换解锁')
  assert.ok(/function displayTitle\(level, rawWorn, extraLevels\)/.test(meta), 'displayTitle 必须接收兑换集合')
  assert.ok(/wornTitleLevel\(userInfo\.level, userInfo\.displayTitleLevel, userInfo\.extraTitleLevels\)/.test(meta),
    'localAuthorLevel（乐观上屏）也要认兑换')
  const userPage = readMini('pages/user/index.js')
  assert.ok(/titleMeta\.displayTitle\(currentLevel, ui\.displayTitleLevel, ui\.extraTitleLevels\)/.test(userPage),
    '「我的」页当前头衔要认兑换')
}, 'E3. 客户端佩戴归一化认兑换解锁')

// ===== F. 管理后台：次数文案 =====
check(() => {
  const api = readMini('pkg-admin/utils/admin.js')
  assert.ok(/titleCodes: \(data\) => get\('\/title-codes', data\)/.test(api), '管理端封装列表接口')
  assert.ok(/createTitleCodes: \(data\) => post\('\/title-codes', data\)/.test(api), '管理端封装生成接口')
  assert.ok(/disableTitleCode: \(id\) => post\('\/title-codes\/' \+ id \+ '\/disable'\)/.test(api), '管理端封装作废接口')

  const wxml = readMini('pkg-admin/admin/index.wxml')
  const js = readMini('pkg-admin/admin/index.js')
  // 2026-11-25d：生成入口合并到「头衔编辑 → 发布并生成兑换码」，物品 tab 只保留列表
  const itemsIdx = wxml.indexOf("activeTab === 'items'")
  const codeIdx = wxml.indexOf('头衔兑换码')
  assert.ok(itemsIdx > -1 && codeIdx > itemsIdx, '兑换码列表仍在物品 tab 内')
  assert.ok(/bindtap="disableTitleCode"/.test(wxml) && /bindtap="copyTitleCode"/.test(wxml), '列表要有复制与作废')
  assert.ok(/admin\.titleCodes\(/.test(js), '列表走管理端接口')
  assert.ok(!/openTitleCodeForm/.test(wxml + js), '独立的生成入口必须已移除（已合并到发布流程）')

  // 次数口径：字段叫 uses、展示叫「可兑换次数」、列表显示剩余次数
  // 2026-11-25d：生成入口合并到「头衔编辑 → 发布并生成兑换码」，次数输入移到编辑页
  const editJs = readMini('pkg-admin/admin/title-edit/index.js')
  const editWxml = readMini('pkg-admin/admin/title-edit/index.wxml')
  assert.ok(/onCodeUsesInput/.test(editJs) && /codeForm\.uses/.test(editWxml), '编辑页的生成层必须用 uses（次数），不能回到 count（个数）')
  assert.ok(/admin\.createTitleCodes\(\{ customTitleId: id, uses,/.test(editJs), '生成时按次数提交当前头衔')
  assert.ok(/remainText/.test(js) && /'剩余 ' \+ remaining \+ '\/' \+ maxUses \+ ' 次'/.test(js),
    '列表必须展示「剩余 X/Y 次」')
  assert.ok(/可兑换次数/.test(editWxml), '表单文案必须是「可兑换次数」')
  assert.ok(!/titleCodeForm\.count|onTitleCodeCountInput/.test(wxml + editWxml), '不得残留「生成数量」的 count 字段')
  assert.ok(/item\.remainText/.test(wxml), '列表行渲染 remainText')
}, 'F1. 管理后台：一码多次的文案与剩余次数展示')

// ===== G. 行为：次数扣减 / 用尽 / 防重（真的调用核销函数）=====
const poolStub = {
  getConnection: async () => { throw new Error('test did not set a connection') },
}

function stubModule(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}

stubModule('../config/pool', poolStub)
const userController = require('../controllers/userController')

function makeRes() {
  return {
    locals: {}, statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

// 桩连接：按 SQL 形态返回，state 描述这次核销面对的数据
function makeConn(state) {
  const calls = []
  return {
    calls,
    async beginTransaction() { calls.push('begin') },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
    async query(sql, params) {
      const text = String(sql).replace(/\s+/g, ' ').trim()
      calls.push(text)
      if (/SELECT id, title_level, custom_title_id, status, max_uses, used_count FROM title_redeem_code/.test(text)) {
        return [[state.code], []]
      }
      if (/INSERT INTO title_redeem_usage/.test(text)) {
        if (state.alreadyRedeemed) {
          const err = new Error('Duplicate entry')
          err.code = 'ER_DUP_ENTRY'
          throw err
        }
        return [{ affectedRows: 1 }, []]
      }
      if (/UPDATE title_redeem_code SET used_count = used_count \+ 1/.test(text)) {
        return [{ affectedRows: state.claimFails ? 0 : 1 }, []]
      }
      if (/UPDATE title_redeem_code SET status = 1/.test(text)) {
        return [{ affectedRows: 1 }, []]
      }
      if (/SELECT extra_title_levels, display_title_level, extra_custom_titles, display_custom_title_id FROM sys_user/.test(text)) {
        return [[{
          extra_title_levels: state.extraLevels || '',
          display_title_level: state.wornLevel || null,
          extra_custom_titles: state.extraCustomTitles || '',
          display_custom_title_id: state.wornCustomId || null,
        }], []]
      }
      if (/INSERT INTO user_custom_title/.test(text)) {
        return [{ affectedRows: 1 }, []]
      }
      if (/UPDATE sys_user/.test(text)) {
        return [{ affectedRows: 1 }, []]
      }
      return [{}, []]
    },
  }
}

async function redeem(state) {
  const conn = makeConn(state)
  poolStub.getConnection = async () => conn
  const res = makeRes()
  await userController.redeemTitleCode({ body: { code: state.inputCode || 'PYT-TEST-TEST' }, userId: 7 }, res)
  return { res, conn }
}

async function main() {
  // G1. 正常扣一次：10 次额度、已用 1 次 → 成功且剩余 8
  {
    const { res, conn } = await redeem({
      code: { id: 1, title_level: 15, status: 0, max_uses: 10, used_count: 1 },
    })
    assert.strictEqual(res.statusCode, 200, '次数未满应兑换成功：' + JSON.stringify(res.body))
    assert.strictEqual(res.body.data.remaining, 8, '剩余次数应为 10-1-1=8')
    assert.strictEqual(res.body.data.maxUses, 10, '响应应回传总次数')
    assert.ok(conn.calls.indexOf('commit') > -1 && conn.calls.indexOf('rollback') === -1, '成功路径必须 commit、不 rollback')
    assert.ok(/INSERT INTO title_redeem_usage/.test(conn.calls.join(' | ')), '必须落核销明细（同一用户防重的依据）')
    console.log('PASS: G1. 次数未满：扣 1 次并回传剩余次数')
    testCount++
  }

  // G2. 次数已用完：10/10 → 400，且不写明细、不扣次
  {
    const { res, conn } = await redeem({
      code: { id: 2, title_level: 15, status: 0, max_uses: 10, used_count: 10 },
    })
    assert.strictEqual(res.statusCode, 400, '次数用完必须拒绝')
    assert.ok(/次数已用完/.test(res.body.message), '文案必须说明是「次数」用完，而不是「已被使用」')
    assert.ok(conn.calls.indexOf('rollback') > -1, '拒绝路径必须 rollback')
    assert.ok(!/INSERT INTO title_redeem_usage/.test(conn.calls.join(' | ')), '次数已满时不得写核销明细')
    console.log('PASS: G2. 次数用完：拦截且不写明细')
    testCount++
  }

  // G3. 同一用户重复兑换：唯一键冲突 → 400「已经兑换过」
  {
    const { res, conn } = await redeem({
      code: { id: 3, title_level: 15, status: 0, max_uses: 10, used_count: 2 },
      alreadyRedeemed: true,
    })
    assert.strictEqual(res.statusCode, 400, '重复兑换必须拒绝')
    assert.ok(/已经兑换过/.test(res.body.message), '文案必须说明「已经兑换过这个码了」')
    assert.ok(conn.calls.indexOf('rollback') > -1, '重复兑换必须回滚（次数不能白扣）')
    assert.ok(!/UPDATE title_redeem_code SET used_count/.test(conn.calls.join(' | ')), '撞唯一键时不应再扣次数')
    console.log('PASS: G3. 同一用户重复兑换：唯一键拦截并回滚')
    testCount++
  }

  // G4. 并发下条件更新未命中：affectedRows=0 → 400，不写用户解锁
  {
    const { res, conn } = await redeem({
      code: { id: 4, title_level: 15, status: 0, max_uses: 10, used_count: 9 },
      claimFails: true,
    })
    assert.strictEqual(res.statusCode, 400, '条件更新未命中必须失败')
    assert.ok(/次数已用完/.test(res.body.message), '并发抢完时的文案也是次数用完')
    assert.ok(!/UPDATE sys_user/.test(conn.calls.join(' | ')), '扣次失败不得再写用户解锁集合')
    console.log('PASS: G4. 并发抢完：条件更新未命中即失败')
    testCount++
  }

  // G5. 已作废：400，且不进入扣次
  {
    const { res, conn } = await redeem({
      code: { id: 5, title_level: 15, status: 2, max_uses: 10, used_count: 3 },
    })
    assert.strictEqual(res.statusCode, 400, '已作废必须拒绝')
    assert.ok(/已作废/.test(res.body.message), '文案必须是「已作废」')
    assert.ok(!/UPDATE title_redeem_code SET used_count/.test(conn.calls.join(' | ')), '已作废不得扣次')
    console.log('PASS: G5. 已作废：拦截且不扣次')
    testCount++
  }

  // G6. 兑换码不存在：404
  {
    const { res } = await redeem({ code: null })
    assert.strictEqual(res.statusCode, 404, '不存在的码应返回 404')
    console.log('PASS: G6. 兑换码不存在：404')
    testCount++
  }

  console.log(testCount + ' tests passed.')
  process.exit(0)
}

main().catch((err) => {
  console.error('FAILED:', err.message)
  process.exit(1)
})
