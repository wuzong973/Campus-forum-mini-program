/**
 * 自定义头衔回归（2026-11-25c，无需真机/无需数据库）
 *
 * 功能：运营自建头衔（主名称前置 + 子名称后缀 + 渐变配色 + 三种芯片样式），
 * 发布后通过兑换码发放；佩戴后优先于等级头衔，全站芯片统一渲染。
 *
 * 覆盖：
 *   A. 权限：6 条管理端路由都挂 item.manage；用户端无任何 custom-titles 路由
 *   B. 校验：名称至少一个、配色格式、样式/角度白名单（行为测试：真调 controller）
 *   C. 状态机：草稿可删、已发布只能下架、发布前必须有名称
 *   D. 兑换分支：customTitleId 优先、下架头衔拒绝兑换、写持有关系
 *   E. 展示：authorLevelOfRow / levelFields 优先 custom；芯片组件与 9 处接线
 *   F. 缓存：写操作后必须 invalidate（否则发布后要等 30s 才生效）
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

// ===== A. 权限 =====
check(() => {
  const adminRoutes = read('routes/adminRoutes.js')
  const userRoutes = read('routes/userRoutes.js')
  const lines = adminRoutes.split('\n').filter((l) => l.indexOf('custom-titles') > -1)
  assert.strictEqual(lines.length, 6, '管理端应有 6 条 custom-titles 路由（列表/已发布/新建/更新/状态/删除）')
  lines.forEach((l) => {
    assert.ok(/requireAdmin\('item\.manage'\)/.test(l), '自定义头衔路由必须挂 item.manage：' + l.trim())
  })
  // 剥注释再断：注释里提到路径不算能力
  assert.ok(!/custom-titles/.test(userRoutes.replace(/\/\/[^\n]*/g, '')), '用户端不得有 custom-titles 路由（只能靠兑换码获得）')
}, 'A1. 自定义头衔只在管理端，用户端无 CRUD 入口')

// ===== B. 校验（行为：真调 controller + 桩 pool）=====
const poolStub = {
  query: async () => [[], []],
  getConnection: async () => { throw new Error('not used') },
}
function stubModule(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stubModule('../config/pool', poolStub)
const customTitleController = require('../controllers/customTitleController')

function makeRes() {
  return {
    locals: {}, statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

async function createWith(body) {
  const res = makeRes()
  await customTitleController.createCustomTitle({ body, userId: 1, headers: {} }, res)
  return res
}

async function main() {
  // B1. 名称为空 → 400
  {
    const res = await createWith({ mainName: '', subName: '', gradientKey: 'g1' })
    assert.strictEqual(res.statusCode, 400, '两段名称都为空必须拒绝')
    assert.ok(/至少填一个/.test(res.body.message), '文案要说清「至少填一个」')
    console.log('PASS: B1. 名称全空被拒绝')
    testCount++
  }
  // B2. 配色 key 非法 → 400
  {
    const res = await createWith({ mainName: '校园', gradientKey: 'g99' })
    assert.strictEqual(res.statusCode, 400, '预设 key 越界必须拒绝')
    assert.ok(/配色/.test(res.body.message))
    console.log('PASS: B2. 配色方案越界被拒绝')
    testCount++
  }
  // B3. 自定义配色缺起始/结束色 → 400
  {
    const res = await createWith({ mainName: '校园', gradientKey: 'custom', colorFrom: '', colorTo: '#ffffff' })
    assert.strictEqual(res.statusCode, 400, '自定义配色必须有起止色')
    console.log('PASS: B3. 自定义配色缺色被拒绝')
    testCount++
  }
  // B4. 自定义配色格式错误 → 400
  {
    const res = await createWith({ mainName: '校园', gradientKey: 'custom', colorFrom: 'red', colorTo: '#ffffff' })
    assert.strictEqual(res.statusCode, 400, '非 #RRGGBB 必须拒绝')
    console.log('PASS: B4. 颜色格式错误被拒绝')
    testCount++
  }

  // ===== C. 状态机 =====
  // C1. 已发布的头衔不能删
  {
    poolStub.query = async (sql) => {
      if (/SELECT status, \(SELECT COUNT/.test(String(sql))) return [[{ status: 1, holderCount: 0 }], []]
      return [[], []]
    }
    const res = makeRes()
    await customTitleController.deleteCustomTitle({ params: { id: '5' }, userId: 1, headers: {} }, res)
    assert.strictEqual(res.statusCode, 400, '已发布的头衔只能下架')
    assert.ok(/只能下架/.test(res.body.message))
    console.log('PASS: C1. 已发布头衔不可删除')
    testCount++
  }
  // C2. 已有人持有不能删
  {
    poolStub.query = async (sql) => {
      if (/SELECT status, \(SELECT COUNT/.test(String(sql))) return [[{ status: 0, holderCount: 3 }], []]
      return [[], []]
    }
    const res = makeRes()
    await customTitleController.deleteCustomTitle({ params: { id: '6' }, userId: 1, headers: {} }, res)
    assert.strictEqual(res.statusCode, 400, '有持有人的头衔不能删')
    assert.ok(/已有用户持有/.test(res.body.message))
    console.log('PASS: C2. 有持有人的头衔不可删除')
    testCount++
  }
  // C3. 发布前校验名称
  {
    poolStub.query = async (sql) => {
      if (/SELECT main_name, sub_name FROM custom_title/.test(String(sql))) return [[{ main_name: '', sub_name: '' }], []]
      return [[{ affectedRows: 1 }], []]
    }
    const res = makeRes()
    await customTitleController.setCustomTitleStatus({ params: { id: '7' }, body: { status: 1 }, userId: 1, headers: {} }, res)
    assert.strictEqual(res.statusCode, 400, '空名头衔不许发布')
    assert.ok(/才能发布/.test(res.body.message))
    console.log('PASS: C3. 空名头衔不许发布')
    testCount++
  }
  // C4. 状态值非法
  {
    const res = makeRes()
    await customTitleController.setCustomTitleStatus({ params: { id: '7' }, body: { status: 9 }, userId: 1, headers: {} }, res)
    assert.strictEqual(res.statusCode, 400, '只允许发布(1)/下架(2)')
    console.log('PASS: C4. 状态值白名单')
    testCount++
  }

  // ===== D/E/F 静态接线 =====
  check(() => {
    const user = read('controllers/userController.js')
    const start = user.indexOf('exports.redeemTitleCode')
    const nextExport = user.indexOf('\nexports.', start + 10)
    const body = user.slice(start, nextExport > -1 ? nextExport : user.length)
    assert.ok(/const customId = Number\(row\.custom_title_id\) \|\| 0/.test(body), '核销必须识别 custom_title_id')
    assert.ok(/if \(customId\) \{[\s\S]{0,220}该头衔已下架/.test(body), '自定义头衔已下架时必须拒绝兑换')
    assert.ok(/INSERT INTO user_custom_title \(user_id, custom_title_id, source\)/.test(body), '必须写持有关系（唯一键幂等）')
    assert.ok(/extra_custom_titles = \?/.test(body), '必须追加到 extra_custom_titles')
    assert.ok(/display_custom_title_id = \?/.test(body), '未佩戴任何头衔时顺手佩戴自定义头衔')
  }, 'D1. 兑换支持自定义头衔分支')

  check(() => {
    const user = read('controllers/userController.js')
    assert.ok(/const custom = customTitleCache\.get\(customTitleId\)/.test(user), 'levelFields 优先返回自定义头衔')
    assert.ok(/customTitle: \{ id: custom\.id, main: custom\.main, sub: custom\.sub, style: custom\.style, gradient: custom\.gradient \}/.test(user),
      '下发 customTitle 渲染信息给端上')
    assert.ok(/displayCustomTitleId !== undefined/.test(user) && /该头衔尚未解锁/.test(user), 'updateInfo 支持佩戴自定义头衔并校验持有')
    const levelConfig = read('utils/levelConfig.js')
    assert.ok(/const custom = customTitleOf\(row\.author_custom_title_id\)/.test(levelConfig), 'authorLevelOfRow 优先自定义头衔')
  }, 'E1. 服务端展示与佩戴认自定义头衔')

  check(() => {
    const chipJs = readMini('components/title-chip/index.js')
    const chipWxml = readMini('components/title-chip/index.wxml')
    const chipJson = readMini('components/title-chip/index.json')
    assert.ok(/"component": true/.test(chipJson), '芯片必须是组件')
    assert.ok(/"styleIsolation": "apply-shared"/.test(chipJson), '要用全局 .title-color-N 必须 apply-shared')
    assert.ok(/level && level\.custom/.test(chipWxml), '自定义头衔分支')
    assert.ok(/level-chip title-color-\{\{level\.color\}\}/.test(chipWxml), '等级头衔保持原样式（不能改坏既有视觉）')
    // 9 处渲染点全部换成组件
    const pages = [
      'components/post-card/post-card.wxml',
      'pkg-post/pages/post-detail/index.wxml',
      // 帖子详情 + 作品详情评论区共用同一份评论模板（评论里的头衔芯片只维护这一处）
      'templates/comment-shared.wxml',
      'pkg-feature/pages/feedback/index.wxml',
      'pkg-feature/pages/review/target.wxml',
      'pages/index/index.wxml',
    ]
    let total = 0
    pages.forEach((rel) => {
      const src = readMini(rel)
      total += (src.match(/<title-chip/g) || []).length
      assert.ok(!/title-color-\{\{\w+\.authorLevel\.color\}\}/.test(src), rel + ' 仍残留旧芯片渲染（未换成 title-chip）')
    })
    assert.strictEqual(total, 9, '应有 9 处作者芯片换成 title-chip（当前 ' + total + '）')
    const userPage = readMini('pages/user/index.wxml')
    assert.ok(/<title-chip wx:if="\{\{wornCustomLevel\}\}"/.test(userPage), '「我的」页当前头衔也要支持自定义')
  }, 'E2. 芯片组件与全站 9 处接线')

  check(() => {
    const ctrl = read('controllers/customTitleController.js')
    const writes = ['createCustomTitle', 'updateCustomTitle', 'setCustomTitleStatus', 'deleteCustomTitle']
    writes.forEach((name) => {
      const start = ctrl.indexOf('exports.' + name)
      const nextExport = ctrl.indexOf('\nexports.', start + 10)
      const body = ctrl.slice(start, nextExport > -1 ? nextExport : ctrl.length)
      assert.ok(/customTitleCache\.invalidate\(\)/.test(body), name + ' 写操作后必须 invalidate 缓存（否则发布要等 30s 生效）')
    })
    assert.ok(/startAutoRefresh/.test(read('app.js')), 'app.js 启动时必须挂缓存刷新')
  }, 'F1. 缓存失效与启动加载')

  check(() => {
    const wxml = readMini('pkg-admin/admin/index.wxml')
    const js = readMini('pkg-admin/admin/index.js')
    const editWxml = readMini('pkg-admin/admin/title-edit/index.wxml')
    const editJs = readMini('pkg-admin/admin/title-edit/index.js')
    assert.ok(/bindtap="beginCustomTitleCreate"/.test(wxml), '物品 tab 要有「新建头衔」入口')
    assert.ok(/bindtap="beginCustomTitleEdit"/.test(wxml) && /bindtap="toggleCustomTitleStatus"/.test(wxml), '列表要有编辑与发布/下架')
    assert.ok(/title-edit\/index/.test(js), '编辑跳独立页')
    assert.ok(/主名称（前置/.test(editWxml) && /子名称（后缀/.test(editWxml), '编辑页要有两段名称')
    assert.ok(/pickPreset/.test(editWxml) && /useCustom/.test(editWxml), '配色支持预设 + 自定义')
    assert.ok(/preview-row light/.test(editWxml) && /preview-row dark/.test(editWxml), '预览必须白底/深底两套')
    assert.ok(/styleOptions/.test(editJs) && /textStyle/.test(editJs), '三种芯片样式可选')
    assert.ok(/gradientOf\(/.test(editJs), '编辑页预览用真实渐变')

    // 2026-11-25d：发布与生成兑换码合并成一步 ——
    // 编辑页「发布并生成兑换码」→ 保存发布 → 弹「生成兑换码」（头衔已固定）→ 生成后展示码
    assert.ok(/发布并生成兑换码/.test(editWxml), '发布按钮文案必须是「发布并生成兑换码」')
    assert.ok(/codeForm\.show/.test(editWxml) && /bindtap="submitCode"/.test(editWxml), '发布后要弹生成兑换码层')
    assert.ok(/admin\.createTitleCodes\(\{ customTitleId: id, uses,/.test(editJs), '生成时用当前头衔（不再选头衔）')
    assert.ok(/codeResult/.test(editWxml) && /bindtap="copyCode"/.test(editWxml), '生成后展示码并支持复制')
    // 独立的「生成兑换码」入口必须已移除（合并到发布流程）
    assert.ok(!/openTitleCodeForm|submitTitleCodes|titleCodeForm/.test(wxml), '物品 tab 不再有独立的生成入口与表单')
    assert.ok(!/openTitleCodeForm|submitTitleCodes|titleCodeForm/.test(js), '对应方法也要一并删掉（避免死代码）')
    assert.ok(!/生成兑换码<\/button>/.test(wxml), '虚拟物品区块的「生成兑换码」按钮已移除')
  }, 'F2. 管理端：头衔列表 + 编辑页 + 发布并生成兑换码')

  console.log(testCount + ' tests passed.')
  process.exit(0)
}

main().catch((err) => {
  console.error('FAILED:', err.message)
  process.exit(1)
})
