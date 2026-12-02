/**
 * 跑腿订单「期望时间 / 截止时间」字段测试（无需真机/无需数据库）
 *
 * 背景（2026-09-11 修复）：订单卡片此前把发单人在公开描述里用快捷标签插入的
 * 「期望完成时间：」当正文展示，加上卡片本身的期望时间行，出现两个重复标签。
 * 修复后（2026-09-11 ~ 2026-11-09）：
 *   - 卡片固定展示「期望时间：」（appointment_time，未填写 → 越快越好）与
 *     「截止时间：」（accept_deadline，未设置不显示）两个独立字段；
 *   - 期望完成时间在发布页为选填，服务端为空存 NULL；
 *   - 公开描述开头的历史「期望完成时间：」前缀在展示层清理。
 *
 * 演进（2026-11-10，用户要求）：
 *   - 期望完成时间独立字段全面下线：发布页删除独立输入框，改为公开描述卡片的
 *     快捷标签（点击把「期望完成时间：」插入正文，与送达地点同款交互）；
 *   - 订单详情 / 接单大厅卡片 / 我的订单卡片的「期望时间：」行全部删除；
 *   - 描述展示不再清理「期望完成时间：」前缀 —— 它现在是该信息的唯一载体；
 *   - 截止时间（accept_deadline）行保留不动；
 *   - 服务端 appointment_time 列与 create 兼容逻辑保留（老数据可读，新订单存 NULL）。
 *
 * 覆盖：
 *   A) 接单大厅 pages/errand（js + wxml 静态断言）
 *   B) 订单管理页 pages/errand-order（js + wxml 静态断言）
 *   C) 服务端 errandController：接单大厅列表 SELECT 必须下发 accept_deadline；
 *      create 允许期望完成时间为空（存 NULL），非空时正常入库（老接口兼容）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const MINI_PROGRAM_ROOT = path.join(__dirname, '..', '..')
let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

function read(rel) {
  return fs.readFileSync(path.join(MINI_PROGRAM_ROOT, rel), 'utf8')
}

// ===== A) 接单大厅 =====
check(() => {
  const js = read('pages/errand/index.js')
  // A1: 期望时间独立行已下线 —— 不再计算/下发 expectText，也不再清理描述前缀
  assert.ok(!/expectText/.test(js), '大厅 normalizeOrder 不应再有 expectText（期望时间行已删除）')
  assert.ok(!/cleanDescText/.test(js), '大厅不应再清理「期望完成时间：」前缀（它是该信息的唯一展示位）')
  assert.ok(/descText:\s*\n?\s*o\.remark \|\|/.test(js), '大厅卡片正文应原样取公开描述（无则回退标题）')
  // A2: wxml 期望时间行已删，截止时间行保留
  const wxml = read('pages/errand/index.wxml')
  assert.ok(wxml.indexOf('期望时间：') === -1, '大厅卡片不应再有期望时间行')
  assert.ok(wxml.indexOf('截止时间：') > -1, '大厅卡片的截止时间行必须保留')
}, 'A. 接单大厅：期望时间行下线、前缀不清理、截止时间保留')

// ===== B) 订单管理页 =====
check(() => {
  const js = read('pages/errand-order/index.js')
  assert.ok(!/expectText/.test(js), '订单管理页 normalizeOrder 不应再有 expectText（期望时间行已删除）')
  assert.ok(!/cleanDescText/.test(js), '订单管理页不应再清理「期望完成时间：」前缀')
  assert.ok(/descText:\s*o\.remark \|\|/.test(js), '订单管理卡片正文应原样取公开描述')
  const wxml = read('pages/errand-order/index.wxml')
  assert.ok(wxml.indexOf('期望时间：') === -1, '订单管理卡片不应再有期望时间行')
  assert.ok(wxml.indexOf('截止时间：') > -1, '订单管理卡片的截止时间行必须保留')
}, 'B. 订单管理页：期望时间行下线、前缀不清理、截止时间保留')

// ===== B2) 发布页 =====
check(() => {
  const js = read('pages/errand-publish/index.js')
  const wxml = read('pages/errand-publish/index.wxml')
  // 独立输入框下线：appointmentValue 输入与「期望完成时间」字段标题都不应残留
  assert.ok(!/appointmentValue/.test(js), '发布页不应再有 appointmentValue 独立输入（改为快捷标签）')
  assert.ok(wxml.indexOf('期望完成时间') !== -1, '发布页应保留「期望完成时间」快捷标签')
  assert.ok(!/expect-time-field/.test(wxml), '发布页不应再有期望完成时间独立字段块')
  // 快捷标签：期望完成时间与送达地点同排（data-field=remark）
  assert.ok(/data-tag="期望完成时间：" data-field="remark"|data-field="remark" data-tag="期望完成时间："/.test(wxml),
    '「期望完成时间」应为公开描述的快捷标签（插入正文）')
  // 公开描述不再传图：add-image/onChooseImage 只允许出现在隐私信息卡（onChoosePrivateImage）
  assert.ok(!/bindtap="onChooseImage"/.test(wxml), '公开描述不应再有图片上传入口')
  assert.ok(!/appointmentValue/.test(wxml), '发布页 wxml 不应残留 appointmentValue 输入')
  // 隐私信息上传与输入区同卡面：上传区在输入框上方，无独立灰色输入框
  assert.ok(/privacy-upload/.test(wxml) && /class="private-input"/.test(wxml), '隐私信息卡应有整合的上传区 + 透明输入区')
}, 'B2. 发布页：期望时间改快捷标签、公开描述无上传、隐私卡整合版式')

// ===== C) 服务端 =====
async function testServerController() {
  const POOL_PATH = require.resolve('../config/pool')
  const captured = []
  const fakePool = {
    async query(sql, params) {
      captured.push({ sql: String(sql), params: params || [] })
      if (/COUNT\(\*\)/.test(sql)) return [[{ total: 0 }]]
      if (/INSERT INTO errand_order/.test(sql)) return [[{ insertId: 9 }]]
      return [[]]
    },
  }
  require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }
  const errandController = require('../controllers/errandController')

  function makeRes() {
    return {
      locals: {}, statusCode: 200, body: null,
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body; return this },
    }
  }

  // C1: 接单大厅列表 SELECT 必须包含 e.accept_deadline（否则卡片无法展示截止时间）
  {
    captured.length = 0
    const res = makeRes()
    await errandController.list({ userId: 0, query: {} }, res)
    const listSql = captured.map((c) => c.sql).find((s) => s.indexOf('publisher_avatar') > -1) || ''
    check(() => {
      assert.ok(listSql.indexOf('e.accept_deadline') > -1, '大厅列表 SQL 应下发 accept_deadline，实际：' + listSql.slice(0, 200))
    }, '服务端：大厅列表下发 accept_deadline')
  }

  // C2: create 期望完成时间为空 → 存 NULL（发布页已不再收集该字段，新订单固定走这里）
  {
    captured.length = 0
    const res = makeRes()
    await errandController.create(
      { userId: 1, body: { type: '其他', campus: '佛山校区', genderRequirement: '不限性别', receiverName: '张三', receiverPhone: '13800000000', pickupTimeType: '预约', appointmentTime: '   ', reward: 5, remark: '谢谢' } },
      res,
    )
    const insert = captured.find((c) => c.sql.indexOf('INSERT INTO errand_order') > -1)
    check(() => {
      assert.ok(insert, '应执行创建订单 INSERT')
      assert.strictEqual(insert.params[10], null, '期望完成时间为空应存 NULL（第 11 个参数为 appointment_time）')
    }, '服务端：create 允许空期望时间')
  }

  // C3: create 期望完成时间非空 → 原样入库（老接口/老客户端兼容路径，保留）
  {
    captured.length = 0
    const res = makeRes()
    await errandController.create(
      { userId: 1, body: { type: '其他', campus: '佛山校区', genderRequirement: '不限性别', receiverName: '张三', receiverPhone: '13800000000', pickupTimeType: '预约', appointmentTime: '今天下午3点前', reward: 5, remark: '谢谢' } },
      res,
    )
    const insert = captured.find((c) => c.sql.indexOf('INSERT INTO errand_order') > -1)
    check(() => {
      assert.strictEqual(insert.params[10], '今天下午3点前', '非空期望时间应原样入库')
    }, '服务端：create 保留非空期望时间')
  }
}

async function main() {
  await testServerController()
  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error('Errand time fields tests failed:', err.message)
  if (err.stack) console.error(err.stack)
  process.exit(1)
})
