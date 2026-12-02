/**
 * 意见评论「分身」行为测试（假池，无需数据库）
 *
 * 背景：意见(必回)页的评论面板按用户截图补齐了「图片 / 相机 / 表情 / 分身」四个按钮。
 * 分身不是视觉开关 —— 它必须：
 *   1) 把分身昵称/头像快照写进 feedback_comment.anonymous_identity；
 *   2) 响应里用分身形象上屏，**绝不回传真实昵称/头像**（否则匿名形同虚设）；
 *   3) 同一意见内复用首次存档的身份（客户端再随机也不采纳），避免同一评论区每条头像昵称都不同；
 *   4) 头像必须落在素材池 /assets/avatar1/ 内，脏路径直接拒绝入库。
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
  queue: [],
  async query(sql, params) {
    fakePool.queries.push({ sql: String(sql), params: params || [] })
    return fakePool.queue.length ? fakePool.queue.shift() : [[]]
  }
}
require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }

const profile = require('../utils/defaultProfile')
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

// 素材池里挑一个不含空格/括号的干净路径（normalizeLegacyAvatarUrl 会改写带空格的旧名）
const CLEAN_AVATAR = profile.ANONYMOUS_AVATARS.find((url) => !/[ ()%]/.test(url))
const PERSONA = { nickName: '柠檬气泡水', avatarUrl: CLEAN_AVATAR }
const ARCHIVED = { nickName: '雾里看花', avatarUrl: CLEAN_AVATAR }
const OTHER = { nickName: '临时随机名', avatarUrl: CLEAN_AVATAR }

function insertQuery() {
  return fakePool.queries.find((q) => /INSERT INTO feedback_comment/.test(q.sql))
}

async function main() {
  check(() => {
    assert.ok(CLEAN_AVATAR && profile.isAnonymousAvatarUrl(CLEAN_AVATAR), '测试素材必须取自分身头像池')
  }, '素材前置条件')

  // ===== 1) 匿名发布：写分身列，响应不泄露真实身份 =====
  {
    fakePool.queries.length = 0
    fakePool.queue = [
      [[{ id: 1, user_id: 1, reply_user_id: null }]],              // 意见（作者=自己，避免触发通知）
      [[]],                                                          // 该用户此前无分身存档
      [{ insertId: 7 }],                                            // INSERT
      [[{ nick_name: '真实昵称', avatar_url: 'https://cdn.example.com/real.jpg' }]] // sys_user
    ]
    const res = makeRes()
    await controller.addComment({
      params: { id: '1' },
      body: { content: '这条用分身发', anonymousIdentity: PERSONA },
      userId: 1
    }, res)
    check(() => {
      assert.strictEqual(res.body.code, 200, '匿名评论应发布成功')
      const insert = insertQuery()
      assert.ok(insert, '应执行评论 INSERT')
      assert.ok(/anonymous_identity/.test(insert.sql), 'INSERT 必须包含 anonymous_identity 列')
      assert.deepStrictEqual(JSON.parse(insert.params[6]), PERSONA, '分身身份应原样落库')
      assert.strictEqual(res.body.data.nickName, PERSONA.nickName, '响应用分身昵称上屏')
      assert.strictEqual(res.body.data.avatarUrl, PERSONA.avatarUrl, '响应用分身头像上屏')
      assert.strictEqual(res.body.data.isAnonymous, true, '响应要标记匿名')
      assert.ok(!JSON.stringify(res.body.data).includes('真实昵称'), '响应不得泄露真实昵称')
      assert.ok(!JSON.stringify(res.body.data).includes('real.jpg'), '响应不得泄露真实头像')
    }, '匿名发布写分身列且不泄露真实身份')
  }

  // ===== 2) 同一意见内复用存档身份：客户端再随机也不采纳 =====
  {
    fakePool.queries.length = 0
    fakePool.queue = [
      [[{ id: 1, user_id: 1, reply_user_id: null }]],
      [[{ anonymous_identity: JSON.stringify(ARCHIVED) }]],          // 已有存档
      [{ insertId: 8 }],
      [[{ nick_name: '真实昵称', avatar_url: '' }]]
    ]
    const res = makeRes()
    await controller.addComment({
      params: { id: '1' },
      body: { content: '第二条', anonymousIdentity: OTHER },
      userId: 1
    }, res)
    check(() => {
      assert.strictEqual(res.body.code, 200)
      const insert = insertQuery()
      assert.deepStrictEqual(JSON.parse(insert.params[6]), ARCHIVED, '必须复用首次存档的分身身份')
      assert.strictEqual(res.body.data.nickName, ARCHIVED.nickName, '响应用存档身份纠偏')
      const archiveQuery = fakePool.queries.find((q) => /SELECT anonymous_identity FROM feedback_comment/.test(q.sql))
      assert.ok(archiveQuery, '应查询该意见下的分身存档')
      assert.deepStrictEqual(archiveQuery.params, [1, 1], '存档查询按 意见 id + 用户 id 定位')
    }, '同一意见内复用存档分身身份')
  }

  // ===== 3) 不开分身：列写 NULL，用真实昵称 =====
  {
    fakePool.queries.length = 0
    fakePool.queue = [
      [[{ id: 1, user_id: 1, reply_user_id: null }]],
      [{ insertId: 9 }],
      [[{ nick_name: '真实昵称', avatar_url: 'https://cdn.example.com/real.jpg' }]]
    ]
    const res = makeRes()
    await controller.addComment({
      params: { id: '1' },
      body: { content: '普通评论' },
      userId: 1
    }, res)
    check(() => {
      assert.strictEqual(res.body.code, 200)
      const insert = insertQuery()
      assert.strictEqual(insert.params[6], null, '未开分身时 anonymous_identity 必须为 NULL')
      assert.strictEqual(res.body.data.nickName, '真实昵称', '未开分身时用真实昵称')
      assert.strictEqual(res.body.data.isAnonymous, false)
    }, '未开分身时按真实身份发布')
  }

  // ===== 4) 脏头像（不在素材池）直接拒绝，且不写库 =====
  {
    fakePool.queries.length = 0
    fakePool.queue = []
    const res = makeRes()
    await controller.addComment({
      params: { id: '1' },
      body: { content: '伪造身份', anonymousIdentity: { nickName: '假分身', avatarUrl: 'https://evil.example.com/a.jpg' } },
      userId: 1
    }, res)
    check(() => {
      assert.notStrictEqual(res.body.code, 200, '非法分身头像必须被拒绝')
      assert.ok(!insertQuery(), '被拒绝时不得写库')
    }, '分身头像必须落在素材池内')
  }

  // ===== 5) 只发图不写字：允许（与论坛评论一致） =====
  {
    fakePool.queries.length = 0
    fakePool.queue = [
      [[{ id: 1, user_id: 1, reply_user_id: null }]],
      [{ insertId: 10 }],
      [[{ nick_name: '真实昵称', avatar_url: '' }]]
    ]
    const res = makeRes()
    await controller.addComment({
      params: { id: '1' },
      body: { content: '', images: ['https://cdn.example.com/a.jpg'] },
      userId: 1
    }, res)
    check(() => {
      assert.strictEqual(res.body.code, 200, '只发图也应允许')
      assert.deepStrictEqual(res.body.data.images, ['https://cdn.example.com/a.jpg'], '图片要回传')
    }, '只发图不写字可发布')
  }

  // ===== 6) 空内容 + 无图：拒绝 =====
  {
    fakePool.queries.length = 0
    fakePool.queue = []
    const res = makeRes()
    await controller.addComment({ params: { id: '1' }, body: { content: '   ' }, userId: 1 }, res)
    check(() => {
      assert.notStrictEqual(res.body.code, 200, '空评论必须被拒绝')
      assert.ok(!insertQuery(), '被拒绝时不得写库')
    }, '空评论不写库')
  }

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
