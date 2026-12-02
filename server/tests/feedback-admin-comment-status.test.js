/**
 * 意见「已回复」状态：管理员在**评论区**回复也要算已回复（假池，无需数据库）
 *
 * 背景（2026-11-23 用户实测）：管理员用「回复」按钮回复会把 status 置为 replied，
 * 但用评论面板回复只写 feedback_comment、不动 user_feedback.status，
 * 卡片一直显示「待回复」——用户看到自己刚回复完还是「未回复」。
 *
 * 规则：
 *   1) 有 content.manage 权限的人发评论 → status 升为 replied（除非已解决/已关闭）；
 *   2) 普通用户评论 → 不动状态；
 *   3) 状态只升不降（已解决/已关闭 保持原状）。
 */
const assert = require('assert')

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

const POOL_PATH = require.resolve('../config/pool')
const fakePool = {
  queries: [],
  async query(sql) {
    const text = String(sql).replace(/\s+/g, ' ').trim()
    fakePool.queries.push(text)
    if (/SELECT id, user_id, reply_user_id FROM user_feedback/.test(text)) {
      return [[{ id: 5, user_id: 999, reply_user_id: null }]]
    }
    if (/INSERT INTO feedback_comment/.test(text)) return [{ insertId: 9 }]
    if (/SELECT nick_name, avatar_url/.test(text)) return [[{ nick_name: 'A.Twelve' }]]
    return [[]]
  }
}
require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }

const controller = require('../controllers/feedbackController')

function makeRes() {
  return {
    locals: {},
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}

const STATUS_SQL = /UPDATE user_feedback SET status = IF\(status IN \('resolved', 'closed'\), status, 'replied'\) WHERE id = \?/

async function commentAs(role) {
  fakePool.queries.length = 0
  const req = {
    params: { id: '5' },
    body: { content: '没问题，下个版本会完善', images: [], replyTo: 0, replyToNick: '' },
    userId: 66,
    user: role ? { id: 66, role } : undefined
  }
  const res = makeRes()
  await controller.addComment(req, res)
  return { res, queries: fakePool.queries.slice() }
}

let adminQueries = []

async function main() {
  const admin1 = await commentAs('super_admin')
  adminQueries = admin1.queries
  check(() => {
    assert.strictEqual(admin1.res.statusCode, 200, '评论应发布成功：' + JSON.stringify(admin1.res.body))
    assert.ok(admin1.queries.some((q) => STATUS_SQL.test(q)),
      'super_admin 评论后必须把意见状态升为 replied（否则卡片一直显示「待回复」）')
  }, '管理员（super_admin）评论 → 已回复')

  const res2 = await commentAs('content_admin')
  check(() => {
    assert.ok(fakePool.queries.some((q) => STATUS_SQL.test(q)),
      'content_admin 同样有 content.manage，评论后也要升为 replied')
  }, '管理员（content_admin）评论 → 已回复')

  await commentAs('user')
  check(() => {
    assert.ok(!fakePool.queries.some((q) => /UPDATE user_feedback SET status/.test(q)),
      '普通用户评论不得改动意见状态（否则任何人都能把「待回复」刷成「已回复」）')
  }, '普通用户评论 → 不动状态')

  await commentAs(null)
  check(() => {
    assert.ok(!fakePool.queries.some((q) => /UPDATE user_feedback SET status/.test(q)),
      '缺 req.user（旧调用方/测试桩）时不得误判为管理员')
  }, '无身份信息 → 不动状态')

  check(() => {
    // 只升不降：SQL 必须是 IF(... resolved/closed 保持原状)
    const sql = adminQueries.find((q) => STATUS_SQL.test(q)) || ''
    assert.ok(/IF\(status IN \('resolved', 'closed'\), status, 'replied'\)/.test(sql),
      '状态更新必须只升不降（已解决/已关闭 不能被降回 replied）')
    assert.ok(!/status = 'replied' WHERE/.test(sql), '不能无条件覆盖 status')
  }, '状态只升不降')

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error('feedback admin comment status tests failed:', err.message)
  process.exit(1)
})
