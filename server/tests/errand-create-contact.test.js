/**
 * 建单「联系方式」校验回归（2026-11-25 用户报障，无需数据库）
 *
 * 现象：发布跑腿时公开描述、隐私信息都填了，点「支付发布」却弹「订单信息不完整」。
 * 根因：2026-11-18 端上把联系方式拆成「微信号 / 手机号」二选一，不再把微信号兜底塞进
 *      receiverPhone（两列分开存，历史脏数据由 migrations.backfillErrandWechatId 清洗），
 *      但服务端 create 仍强制 receiverPhone 非空 —— 只填微信号的订单 100% 被拒。
 *
 * 判据（行为层：桩掉 pool，直接跑 controller）：
 *   A. 只填微信号能建单，且 wechat_id 落库、receiver_phone 为空（分列存，不回退兜底）；
 *   B. 只填手机号仍能建单；
 *   C. 两者都不填 → 提示「请填写手机号或微信号」，不再用笼统的「订单信息不完整」；
 *   D. 校区 / 性别要求 / 联系人缺失仍然拒绝（校验没有被整体放水）；
 *   E. 端上发布页的必填口径与之一致（微信号或手机号，且分列提交）。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SERVER = path.join(__dirname, '..')
const ROOT = path.join(SERVER, '..')

// 桩掉连接池：create 只需要 pool.query 的 INSERT 返回值，绝不能连真库
const insertCalls = []
const poolPath = require.resolve(path.join(SERVER, 'config', 'pool.js'))
require.cache[poolPath] = {
  id: poolPath,
  filename: poolPath,
  loaded: true,
  exports: {
    query: async (sql, params) => {
      insertCalls.push({ sql, params })
      return [{ insertId: 321 }]
    },
    getConnection: async () => {
      throw new Error('本用例不应申请数据库连接')
    }
  }
}
const errand = require(path.join(SERVER, 'controllers', 'errandController.js'))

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

const BASE = {
  title: '3号门快递',
  type: '其他',
  campus: '广州校区',
  genderRequirement: '不限性别',
  receiverName: '待联系',
  receiverPhone: '',
  wechatId: '',
  pickupTimeType: '预约',
  remark: '3号门快递',
  privateInfo: '取件码：',
  baseAmount: 2,
  totalAmount: 2
}

// 以 HTTP 响应的形态调用 create，返回 { code, message, data }
function postCreate(overrides) {
  const body = Object.assign({}, BASE, overrides || {})
  return new Promise((resolve) => {
    const res = {
      status() { return res },
      json(payload) { resolve(payload) }
    }
    Promise.resolve(errand.create({ userId: 7, body }, res))
      .catch((e) => resolve({ code: 500, message: 'THROW ' + e.message, data: null }))
  })
}

// INSERT 的列顺序见 controller：19 = wechat_id，13 = receiver_phone
const COL_WECHAT_ID = 19
const COL_RECEIVER_PHONE = 13

async function main() {
  check(() => {
    // 源码层先钉死口径：完整性校验不能再单独要求 receiverPhone
    const src = fs.readFileSync(path.join(SERVER, 'controllers', 'errandController.js'), 'utf8')
    const createBody = src.slice(src.indexOf('exports.create'), src.indexOf('exports.accept'))
    assert.ok(
      !/!receiverName\s*\|\|\s*!receiverPhone/.test(createBody),
      '建单校验仍把 receiverPhone 当作必填'
    )
    assert.match(createBody, /if \(!receiverPhone && !wechatId\) return fail\(res, '请填写手机号或微信号'\)/)
  }, 'A0. 建单校验接受「微信号 / 手机号」二选一')

  const wechatOnly = await postCreate({ wechatId: 'wx_3haomen' })
  check(() => {
    assert.strictEqual(wechatOnly.code, 200, '只填微信号被拒：' + wechatOnly.message)
    assert.strictEqual(wechatOnly.data.id, 321)
    const last = insertCalls[insertCalls.length - 1]
    assert.strictEqual(last.params[COL_WECHAT_ID], 'wx_3haomen', '微信号未落 wechat_id')
    assert.strictEqual(last.params[COL_RECEIVER_PHONE], '', '只填微信号时 receiver_phone 应为空（不再兜底）')
  }, 'A. 只填微信号可以建单，wechat_id 落库')

  const phoneOnly = await postCreate({ receiverPhone: '13800138000' })
  check(() => {
    assert.strictEqual(phoneOnly.code, 200, '只填手机号被拒：' + phoneOnly.message)
    const last = insertCalls[insertCalls.length - 1]
    assert.strictEqual(last.params[COL_RECEIVER_PHONE], '13800138000')
    assert.strictEqual(last.params[COL_WECHAT_ID], '')
  }, 'B. 只填手机号仍可建单')

  const neither = await postCreate({})
  check(() => {
    assert.strictEqual(neither.code, 400)
    assert.strictEqual(neither.message, '请填写手机号或微信号', '两种联系方式都为空时应给出明确提示')
  }, 'C. 两者都不填提示明确')

  for (const [label, overrides] of [
    ['校区', { campus: '', wechatId: 'wx_3haomen' }],
    ['性别要求', { genderRequirement: '', wechatId: 'wx_3haomen' }],
    ['联系人', { receiverName: '', wechatId: 'wx_3haomen' }],
    ['金额', { baseAmount: 0, totalAmount: 0, wechatId: 'wx_3haomen' }]
  ]) {
    const res = await postCreate(overrides)
    check(() => {
      assert.strictEqual(res.code, 400)
      assert.strictEqual(res.message, '订单信息不完整', label + '缺失时不应落到其他提示')
    }, 'D. ' + label + '缺失仍被拒绝')
  }

  check(() => {
    const publishJs = fs.readFileSync(path.join(ROOT, 'pages', 'errand-publish', 'index.js'), 'utf8')
    assert.ok(publishJs.indexOf('请填写微信号或手机号') >= 0, '发布页应做二选一必填校验')
    assert.ok(publishJs.indexOf('wechatId: this.data.wechatId.trim()') >= 0, '发布页应单独提交 wechatId')
    assert.ok(/receiverPhone: receiverPhone\.trim\(\)/.test(publishJs), '发布页应单独提交 receiverPhone')
    assert.ok(
      publishJs.indexOf('payload.receiverPhone') >= 0 && publishJs.indexOf('payload.wechatId') >= 0,
      '表单指纹应同时包含两种联系方式（复用未支付订单时不会串号）'
    )
  }, 'E. 端上发布页校验与提交口径一致')

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
