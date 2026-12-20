/**
 * 校园摄影大赛 · 二期护栏（2026-12-16 晚）
 *   A. 自动评奖结算：planAwards 纯逻辑（固定名次区间 1/2/3/4-50/51-100 / 同票并列 / 0 票不获奖 / 超 100 名无奖）
 *      + settleContest（桩连接池）：首次结算写快照+状态、已结算幂等、force 重算保留已通知标记
 *   B. 评论区（桩连接池走真实控制器）：活动结束后仍可评论（不关闭评论区）、跨作品回复被拒、发布成功回写评论数、
 *      点赞切换与计数重算、删除权限与顶层连带后代
 *   C. 静态接线：表/枚举/路由/订阅模板/举报类型/消息直达作品/前台与后台入口
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
// 评论 WXML 已抽到共享模板 templates/comment-shared.wxml，静态护栏读组合后的页面结构
const { composeWxml } = require('./_wxml-compose')

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}

// ======================= 桩 =======================
let connHandler = null
let poolHandler = null
const calls = []
function flat(sql) { return String(sql).replace(/\s+/g, ' ').trim() }
function record(sql, params) { calls.push({ sql: flat(sql), params: params || [] }) }

const fakePool = {
  async query(sql, params) {
    record(sql, params)
    return (poolHandler || connHandler)(flat(sql), params || [])
  },
  async getConnection() {
    return {
      async beginTransaction() { record('BEGIN') },
      async commit() { record('COMMIT') },
      async rollback() { record('ROLLBACK') },
      release() { record('RELEASE') },
      async query(sql, params) {
        record(sql, params)
        return connHandler(flat(sql), params || [])
      }
    }
  }
}
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', fakePool)
const notifyCalls = []
stub('../services/notificationService', {
  createNotification: async (payload) => { notifyCalls.push(payload); return {} },
  // 与真实服务同逻辑：有图时正文追加 [图片] 占位
  withMediaPlaceholder: (content, images) => {
    const list = Array.isArray(images) ? images : []
    if (!list.length) return content
    const hasVideo = list.some((url) => /\.(mp4|mov|m4v|avi|mkv|webm)(\?|$)/i.test(String(url)))
    return `${content}${content ? ' ' : ''}[${hasVideo ? '视频' : '图片'}]`
  }
})

const settleService = require('../services/contestSettleService')
const contestController = require('../controllers/contestController')
const commentController = require('../controllers/contestCommentController')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function router(routes) {
  return (sql) => {
    const flatSql = flat(sql)
    for (const key of Object.keys(routes)) {
      if (flatSql.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + flatSql.slice(0, 140))
  }
}
function useRoutes(routes) {
  // 评论控制器全走 pool.query；统一把同一张路由表挂到 conn / pool 上，避免两套桩互相缺路由
  const handler = router(routes)
  connHandler = handler
  poolHandler = handler
}
function contestRow(over) {
  return Object.assign({
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }, over || {})
}

// ======================= A. 自动评奖 =======================

check('A1. planAwards 固定奖项方案：第1名/第2名/第3名/第4—50名/第51—100名，同票并列同名次，0 票不获奖', () => {
  const entries = [
    { id: 1, vote_count: 10 }, { id: 2, vote_count: 8 }, { id: 3, vote_count: 8 },
    { id: 4, vote_count: 5 }, { id: 5, vote_count: 3 }, { id: 6, vote_count: 1 }, { id: 7, vote_count: 0 }
  ]
  const plans = settleService.planAwards(entries, null)
  assert.deepStrictEqual(plans.map((p) => [p.entry.id, p.awardText, p.prize, p.rank, p.votes]), [
    [1, '第一名', '800元银准创意园消费代金券', 1, 10],
    [2, '第二名', '500元银准创意园消费代金券', 2, 8],
    [3, '第二名', '500元银准创意园消费代金券', 2, 8],
    [4, '第4—50名', '20元银准创意园消费代金券', 4, 5],
    [5, '第4—50名', '20元银准创意园消费代金券', 5, 3],
    [6, '第4—50名', '20元银准创意园消费代金券', 6, 1]
  ])
})

check('A2. planAwards 同票并列同名次（1,1,3）：并列第一不补位，第 3 名归入第三名；旧配额参数不再影响固定方案', () => {
  const plans = settleService.planAwards([
    { id: 1, vote_count: 9 }, { id: 2, vote_count: 9 }, { id: 3, vote_count: 5 }
  ], null)
  assert.deepStrictEqual(plans.map((p) => [p.entry.id, p.rank, p.level, p.awardText]), [
    [1, 1, 1, '第一名'], [2, 1, 1, '第一名'], [3, 3, 3, '第三名']
  ])
  const plans2 = settleService.planAwards([
    { id: 1, vote_count: 9 }, { id: 2, vote_count: 9 }, { id: 3, vote_count: 5 }
  ], { first: 1, second: 0, third: 3 })
  assert.deepStrictEqual(plans2.map((p) => [p.entry.id, p.rank, p.level]), [[1, 1, 1], [2, 1, 1], [3, 3, 3]])
})

check('A3. planAwards 名次区间边界：第 4—50 名 20 元、第 51—100 名 10 元、第 101 名起无奖', () => {
  const entries = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, vote_count: 1000 - i }))
  const plans = settleService.planAwards(entries, null)
  assert.strictEqual(plans.length, 100, '只奖前 100 名')
  const levelOf = (rank) => {
    const p = plans.find((x) => x.rank === rank)
    return p ? [p.level, p.awardText, p.prize] : null
  }
  assert.deepStrictEqual(levelOf(1), [1, '第一名', '800元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(2), [2, '第二名', '500元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(3), [3, '第三名', '300元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(4), [4, '第4—50名', '20元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(50), [4, '第4—50名', '20元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(51), [5, '第51—100名', '10元银准创意园消费代金券'])
  assert.deepStrictEqual(levelOf(100), [5, '第51—100名', '10元银准创意园消费代金券'])
  assert.strictEqual(levelOf(101), null)
})

check('A4. planAwards 全 0 票 / 空列表兜底', () => {
  const none = settleService.planAwards([{ id: 1, vote_count: 0 }, { id: 2, vote_count: 0 }], null)
  assert.deepStrictEqual(none, [])
  assert.deepStrictEqual(settleService.planAwards([], null), [])
  assert.deepStrictEqual(settleService.planAwards([], 'not-json'), [])
})

async function testSettleFirst() {
  calls.length = 0; notifyCalls.length = 0
  const entries = [
    { id: 11, participant_id: 3, user_id: 7, entry_no: 1, title: '晨光', vote_count: 12 },
    { id: 12, participant_id: 4, user_id: 8, entry_no: 2, title: '晚霞', vote_count: 9 },
    { id: 13, participant_id: 5, user_id: 9, entry_no: 3, title: '操场', vote_count: 9 }
  ]
  connHandler = router({
    'FROM photo_contest WHERE id = ? FOR UPDATE': [[contestRow()], []],
    'FROM photo_contest_entry WHERE contest_id = ? AND status = 1': [entries, []],
    'SELECT entry_id, award_level, notified FROM photo_contest_award': [[], []],
    'DELETE FROM photo_contest_award': [{ affectedRows: 0 }, []],
    'INSERT INTO photo_contest_award': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest SET status = 0, settled_at = NOW()': [{ affectedRows: 1 }, []]
  })
  poolHandler = router({
    'UPDATE photo_contest_award SET notified = 1': [{ affectedRows: 1 }, []]
  })
  const result = await settleService.settleContest(1, { trigger: 'test' })
  assert.strictEqual(result.settled, true)
  assert.strictEqual(result.awardsCount, 3)
  assert.strictEqual(result.notified, 3)
  const inserts = calls.filter((c) => c.sql.indexOf('INSERT INTO photo_contest_award') >= 0)
  assert.strictEqual(inserts.length, 3)
  // 第一名(12票)、第二名(两个 9 票并列 rank2)
  assert.deepStrictEqual(inserts.map((c) => [c.params[1], c.params[4], c.params[5], c.params[6], c.params[7]]), [
    [11, 1, 1, 12, 0],
    [12, 2, 2, 9, 0],
    [13, 2, 2, 9, 0]
  ])
  assert.strictEqual(notifyCalls.length, 3)
  notifyCalls.forEach((n, i) => {
    assert.strictEqual(n.type, 'system')
    assert.strictEqual(n.scene, 'contest')
    assert.strictEqual(n.userId, entries[i].user_id)
    assert.ok(n.content.indexOf('《' + entries[i].title + '》') >= 0)
    assert.strictEqual(n.relatedId, entries[i].id)
    assert.ok(n.title.indexOf('获奖') >= 0)
  })
  const marked = calls.filter((c) => c.sql.indexOf('UPDATE photo_contest_award SET notified = 1') >= 0)
  assert.strictEqual(marked.length, 3)
  assert.ok(calls.some((c) => c.sql === 'COMMIT'))
}

async function testSettleIdempotent() {
  calls.length = 0
  connHandler = router({
    'FROM photo_contest WHERE id = ? FOR UPDATE': [[contestRow({ status: 0, settled_at: new Date() })], []]
  })
  poolHandler = null
  const result = await settleService.settleContest(1, { trigger: 'test' })
  assert.strictEqual(result.settled, false)
  assert.strictEqual(result.alreadySettled, true)
  assert.ok(!calls.some((c) => c.sql.indexOf('DELETE FROM photo_contest_award') >= 0), '已结算不得重写快照')
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO photo_contest_award') >= 0))
}

async function testSettleForce() {
  calls.length = 0; notifyCalls.length = 0
  // 重算前：作品 11 第一名(已通知)，12 第二名(已通知)；重算后票数变化：
  // 12 与 11 并列 20 票（同为 rank1 → 都是第一名，11 同奖保留已通知、12 升奖补发），13（9 票 rank3）新进第三名
  const entries = [
    { id: 12, participant_id: 4, user_id: 8, entry_no: 2, title: '晚霞', vote_count: 20 },
    { id: 11, participant_id: 3, user_id: 7, entry_no: 1, title: '晨光', vote_count: 20 },
    { id: 13, participant_id: 5, user_id: 9, entry_no: 3, title: '操场', vote_count: 9 }
  ]
  connHandler = router({
    'FROM photo_contest WHERE id = ? FOR UPDATE': [[contestRow({ status: 0, settled_at: new Date() })], []],
    'FROM photo_contest_entry WHERE contest_id = ? AND status = 1': [entries, []],
    'SELECT entry_id, award_level, notified FROM photo_contest_award': [[
      { entry_id: 11, award_level: 1, notified: 1 },
      { entry_id: 12, award_level: 2, notified: 1 }
    ], []],
    'DELETE FROM photo_contest_award': [{ affectedRows: 2 }, []],
    'INSERT INTO photo_contest_award': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest SET status = 0, settled_at = NOW()': [{ affectedRows: 1 }, []]
  })
  poolHandler = router({
    'UPDATE photo_contest_award SET notified = 1': [{ affectedRows: 1 }, []]
  })
  const result = await settleService.settleContest(1, { force: true, trigger: 'test' })
  assert.strictEqual(result.settled, true)
  assert.strictEqual(result.notified, 2, '仅新奖项/奖项变化者通知，同一作品同一奖项不重复通知')
  const inserts = calls.filter((c) => c.sql.indexOf('INSERT INTO photo_contest_award') >= 0)
  const notifiedFlags = {}
  inserts.forEach((c) => { notifiedFlags[c.params[1]] = c.params[7] })
  assert.strictEqual(notifiedFlags[11], 1, '作品 11 仍是第一名 → 保留已通知')
  assert.strictEqual(notifiedFlags[12], 0, '作品 12 第二名→第一名 → 重新通知')
  assert.strictEqual(notifiedFlags[13], 0, '作品 13 新获奖 → 通知')
  const notifiedIds = notifyCalls.map((n) => n.relatedId).sort()
  assert.deepStrictEqual(notifiedIds, [12, 13])
}

// ======================= B. 评论区 =======================

async function testCommentClosed() {
  // 2026-12-17：活动结束后评论区不再关闭，作品未下架仍可评论 / 回复
  calls.length = 0
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, title: '晨光', status: 1, contest_status: 0 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 60, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{ id: 60, entry_id: 5, user_id: 3, content: '活动结束也能评论', images: null, parent_id: 0, like_count: 0, created_at: '2026-12-17 21:00:00', nick_name: '小张', avatar_url: '' }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 5 }], []],
    'SELECT nick_name, avatar_url FROM sys_user WHERE id = ? LIMIT 1': [[{ nick_name: '小张', avatar_url: '' }], []]
  })
  connHandler = handler
  poolHandler = handler
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '活动结束也能评论' }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.comment.content, '活动结束也能评论')
  assert.strictEqual(res.body.data.commentCount, 5)
}

async function testCommentCrossEntry() {
  useRoutes({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, status: 1, contest_status: 1 }], []],
    'SELECT id, entry_id, user_id, status FROM photo_contest_comment WHERE id = ?': [[{ id: 31, entry_id: 6, status: 1 }], []]
  })
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '回复', parentId: 31 }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('不属于当前作品') >= 0)
}

async function testCommentCreate() {
  calls.length = 0
  // createComment 全走 pool.query（无事务）：同一张路由表同时供 conn / pool 使用
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, status: 1, contest_status: 1 }], []],
    'SELECT id, entry_id, user_id, status FROM photo_contest_comment WHERE id = ?': [[{ id: 31, entry_id: 5, status: 1 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 44, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{
      id: 44, entry_id: 5, user_id: 3, content: '好作品', parent_id: 31, like_count: 0, created_at: '2026-12-16 21:00:00',
      nick_name: '小张', avatar_url: '', parent_nick: '小李'
    }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 4 }], []]
  })
  connHandler = handler
  poolHandler = handler
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '  好作品  ', parentId: 31 }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.commentCount, 4)
  assert.strictEqual(res.body.data.comment.parentId, 31)
  assert.strictEqual(res.body.data.comment.replyToNick, '小李')
  assert.strictEqual(res.body.data.comment.isMine, true)
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_comment') >= 0)
  assert.deepStrictEqual(ins.params, [1, 5, 3, '好作品', null, null, 31])
  assert.deepStrictEqual(res.body.data.comment.images, [], '无配图时 images 为空数组')
  assert.strictEqual(res.body.data.comment.isAnonymous, false)
}

async function testCommentLikeToggle() {
  // 1) 已点赞 → 取消点赞：DELETE + 按明细重算 like_count
  calls.length = 0
  useRoutes({
    'SELECT id, entry_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 31, entry_id: 5 }], []],
    'SELECT id FROM photo_contest_comment_like WHERE comment_id = ? AND user_id = ?': [[{ id: 99 }], []],
    'DELETE FROM photo_contest_comment_like WHERE comment_id = ? AND user_id = ?': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_comment SET like_count = (SELECT COUNT(*) FROM photo_contest_comment_like WHERE comment_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT like_count FROM photo_contest_comment WHERE id = ?': [[{ like_count: 4 }], []]
  })
  let res = makeRes()
  await commentController.likeComment({ userId: 3, params: { id: '31' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.liked, false)
  assert.strictEqual(res.body.data.likeCount, 4)
  const recount = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_comment SET like_count') >= 0)
  assert.deepStrictEqual(recount.params, [31, 31], '计数重算 SQL 两个占位符都传评论 id')

  // 2) 未点赞 → 点赞：INSERT IGNORE 唯一键防重
  calls.length = 0
  useRoutes({
    'SELECT id, entry_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 31, entry_id: 5 }], []],
    'SELECT id FROM photo_contest_comment_like WHERE comment_id = ? AND user_id = ?': [[], []],
    'INSERT IGNORE INTO photo_contest_comment_like': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_comment SET like_count = (SELECT COUNT(*) FROM photo_contest_comment_like WHERE comment_id = ?) WHERE id = ?': [{ affectedRows: 1 }, []],
    'SELECT like_count FROM photo_contest_comment WHERE id = ?': [[{ like_count: 5 }], []]
  })
  res = makeRes()
  await commentController.likeComment({ userId: 3, params: { id: '31' } }, res)
  assert.strictEqual(res.body.data.liked, true)
  assert.strictEqual(res.body.data.likeCount, 5)
  assert.ok(!calls.some((c) => c.sql.indexOf('DELETE FROM photo_contest_comment_like') >= 0))
  const ins = calls.find((c) => c.sql.indexOf('INSERT IGNORE INTO photo_contest_comment_like') >= 0)
  assert.deepStrictEqual(ins.params, [31, 3])

  // 3) 评论已删除 → 404
  useRoutes({
    'SELECT id, entry_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[], []]
  })
  res = makeRes()
  await commentController.likeComment({ userId: 3, params: { id: '31' } }, res)
  assert.strictEqual(res.body.code, 404)
}

async function testCommentRemove() {
  // 非作者非管理员非作品作者 → 403（removeComment 全走 pool.query；作品作者判定会查作品归属）
  useRoutes({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 44, entry_id: 5, parent_id: 0, user_id: 3 }], []],
    'SELECT user_id FROM photo_contest_entry WHERE id = ?': [[{ user_id: 12 }], []]
  })
  let res = makeRes()
  await commentController.removeComment({ userId: 9, user: { role: 'user' }, params: { id: '44' } }, res)
  assert.strictEqual(res.body.code, 403)

  // 作者删除顶层评论（44）→ 连带回复 45 → 回复的回复 46 一并软删，评论数 -3
  calls.length = 0
  connHandler = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 44, entry_id: 5, parent_id: 0, user_id: 3 }], []]
  })
  poolHandler = (sql, params) => {
    if (sql.indexOf('SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1') >= 0) {
      return [[{ id: 44, entry_id: 5, parent_id: 0, user_id: 3 }], []]
    }
    if (sql.indexOf('SELECT id FROM photo_contest_comment WHERE parent_id IN (?) AND status = 1') >= 0) {
      if (Number(params[0]) === 44) return [[{ id: 45 }], []]
      if (Number(params[0]) === 45) return [[{ id: 46 }], []]
      return [[], []]
    }
    if (sql.indexOf('UPDATE photo_contest_comment SET status = 0 WHERE id IN (?,?,?) AND status = 1') >= 0) return [{ affectedRows: 3 }, []]
    if (sql.indexOf('UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?') >= 0) return [{ affectedRows: 1 }, []]
    throw new Error('unexpected ' + sql + ' ' + JSON.stringify(params))
  }
  res = makeRes()
  await commentController.removeComment({ userId: 3, user: { role: 'user' }, params: { id: '44' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.removed, 3)
  const dec = calls.find((c) => c.sql.indexOf('GREATEST(comment_count - ?') >= 0)
  assert.deepStrictEqual(dec.params, [3, 5])

  // 管理员（content.manage）可删他人评论；删除回复只删自身
  calls.length = 0
  connHandler = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 50, entry_id: 5, parent_id: 44, user_id: 6 }], []]
  })
  poolHandler = (sql) => {
    if (sql.indexOf('SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1') >= 0) {
      return [[{ id: 50, entry_id: 5, parent_id: 44, user_id: 6 }], []]
    }
    if (sql.indexOf('UPDATE photo_contest_comment SET status = 0 WHERE id IN (?) AND status = 1') >= 0) return [{ affectedRows: 1 }, []]
    if (sql.indexOf('UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?') >= 0) return [{ affectedRows: 1 }, []]
    throw new Error('unexpected ' + sql)
  }
  res = makeRes()
  await commentController.removeComment({ userId: 1, user: { role: 'content_admin' }, params: { id: '50' } }, res)
  assert.strictEqual(res.body.code, 200)
  assert.strictEqual(res.body.data.removed, 1)
  const dec2 = calls.find((c) => c.sql.indexOf('GREATEST(comment_count - ?') >= 0)
  assert.deepStrictEqual(dec2.params, [1, 5])

  // 作品作者（普通用户）可删自己作品评论区的他人评论：与帖子详情的「帖子作者」同权
  calls.length = 0
  const entryAuthorRoutes = router({
    'SELECT id, entry_id, parent_id, user_id FROM photo_contest_comment WHERE id = ? AND status = 1': [[{ id: 50, entry_id: 5, parent_id: 44, user_id: 6 }], []],
    'SELECT user_id FROM photo_contest_entry WHERE id = ?': [[{ user_id: 9 }], []],
    'UPDATE photo_contest_comment SET status = 0 WHERE id IN (?) AND status = 1': [{ affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = GREATEST(comment_count - ?, 0) WHERE id = ?': [{ affectedRows: 1 }, []]
  })
  connHandler = entryAuthorRoutes
  poolHandler = entryAuthorRoutes
  res = makeRes()
  await commentController.removeComment({ userId: 9, user: { role: 'user' }, params: { id: '50' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.removed, 1)
  assert.strictEqual(res.body.data.asEntryAuthor, true, '作品作者删他人评论应标记 asEntryAuthor')
}

async function testCommentList() {
  calls.length = 0
  useRoutes({
    'SELECT id, user_id FROM photo_contest_entry WHERE id = ? AND status = 1': [[{ id: 5, user_id: 9 }], []],
    'SELECT COUNT(*) AS total FROM photo_contest_comment WHERE entry_id = ? AND status = 1 AND parent_id = 0': [[{ total: 1 }], []],
    'SELECT c.id FROM photo_contest_comment c WHERE c.entry_id = ?': [[{ id: 2 }], []],
    'WHERE c.id IN (?)': [[{
      id: 2, entry_id: 5, user_id: 3, content: '顶层评论', parent_id: 0, like_count: 1, created_at: '2026-12-16 21:00:00',
      nick_name: '小张', avatar_url: '', parent_nick: null
    }], []],
    'AND c.parent_id <> 0 ORDER BY c.id ASC': [[
      { id: 3, entry_id: 5, user_id: 4, content: '回复顶层', parent_id: 2, like_count: 0, created_at: '2026-12-16 21:01:00', nick_name: '小李', avatar_url: '', parent_nick: '小张' },
      { id: 4, entry_id: 5, user_id: 5, content: '回复回复', parent_id: 3, like_count: 2, created_at: '2026-12-16 21:02:00', nick_name: '小王', avatar_url: '', parent_nick: '小李' }
    ], []],
    'SELECT comment_id FROM photo_contest_comment_like WHERE user_id = ? AND comment_id IN (?,?,?)': [[{ comment_id: 3 }], []],
    'SELECT COUNT(*) AS total FROM photo_contest_comment WHERE entry_id = ? AND status = 1': [[{ total: 3 }], []]
  })
  // 注意路由顺序：router 按对象键顺序匹配，顶层计数 SQL 含「AND parent_id = 0」，必须先于总数 SQL；
  // 上面把带 parent_id 的键放在前面，但「SELECT COUNT(*) ... status = 1」同样会命中带 parent_id 的键吗？
  // 不会：带 parent_id 的键包含「AND parent_id = 0」，不含该片段的查询才会落到总数键。
  const res = makeRes()
  await commentController.listComments({ userId: 3, params: { id: '5' }, query: { page: '1', pageSize: '10' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const data = res.body.data
  assert.strictEqual(data.total, 3)
  assert.strictEqual(data.hasMore, false)
  assert.strictEqual(data.list.length, 1)
  assert.strictEqual(data.list[0].id, 2)
  assert.strictEqual(data.list[0].liked, false)
  assert.strictEqual(data.list[0].isMine, true)
  assert.strictEqual(data.list[0].isAuthor, false)
  assert.deepStrictEqual(data.list[0].replies.map((r) => [r.id, r.parentId, r.replyToNick, r.liked]), [
    [3, 2, '小张', true],
    [4, 3, '小李', false]
  ])
}

// B7. 评论支持配图（首页评论抽屉同款）：可纯图片评论，images 入库 JSON
async function testCommentWithImages() {
  calls.length = 0
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, status: 1, contest_status: 1 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 45, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{
      id: 45, entry_id: 5, user_id: 3, content: '', images: JSON.stringify(['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg']),
      parent_id: 0, like_count: 0, created_at: '2026-12-16 22:10:00', nick_name: '小张', avatar_url: '', parent_nick: null
    }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 5 }], []]
  })
  connHandler = handler
  poolHandler = handler
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '', parentId: 0, images: ['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg'] }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data.comment.images, ['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg'])
  assert.strictEqual(res.body.data.comment.content, '')
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_comment') >= 0)
  assert.strictEqual(ins.params[4], JSON.stringify(['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg']))
}

// B8. 评论配图校验：非 https 地址被拒；空内容且无图片被拒
async function testCommentImagesValidation() {
  calls.length = 0
  handler = () => { throw new Error('校验失败不应进入数据库') }
  connHandler = handler
  poolHandler = handler
  let res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '看图', parentId: 0, images: ['http://cdn.example.com/a.jpg'] }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '图片地址无效，请重新上传')
  res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '   ', parentId: 0, images: [] }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '说点什么再发布吧')
}

// B9. 分身评论（复刻帖子详情评论面板的「分身」开关）：anonymous_identity 入库并覆盖昵称/头像
async function testAnonymousComment() {
  calls.length = 0
  const persona = { nickName: '小狐', avatarUrl: '/assets/avatar1/猫头鹰.jpg' }
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, status: 1, contest_status: 1 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 46, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{
      id: 46, entry_id: 5, user_id: 3, content: '分身发言', images: null, anonymous_identity: JSON.stringify(persona),
      parent_id: 0, like_count: 0, created_at: '2026-12-16 22:30:00', nick_name: '真实昵称', avatar_url: '/assets/avatar2/a.jpg', parent_nick: null
    }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 6 }], []]
  })
  connHandler = handler
  poolHandler = handler
  let res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '分身发言', parentId: 0, anonymousIdentity: persona }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_comment') >= 0)
  assert.strictEqual(ins.params[5], JSON.stringify(persona))
  assert.strictEqual(res.body.data.comment.isAnonymous, true)
  assert.strictEqual(res.body.data.comment.nickName, '小狐', '分身评论展示分身昵称，不暴露真实昵称')
  assert.strictEqual(res.body.data.comment.avatarUrl, '/assets/avatar1/猫头鹰.jpg')

  // 非法分身身份（外链头像 / 缺昵称）被拒
  connHandler = () => { throw new Error('分身身份非法不应查库') }
  poolHandler = connHandler
  res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: 'x', parentId: 0, anonymousIdentity: { nickName: '小狐', avatarUrl: 'https://evil.example.com/a.jpg' } }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '分身身份格式不正确')
}

// B10. 编辑评论：仅作者本人可改，内容非空且 ≤500
async function testUpdateComment() {
  calls.length = 0
  connHandler = router({
    'SELECT id, user_id, status FROM photo_contest_comment WHERE id = ? AND status = 1 LIMIT 1': [[{ id: 44, user_id: 3, status: 1 }], []],
    'UPDATE photo_contest_comment SET content = ? WHERE id = ?': [{ affectedRows: 1 }, []]
  })
  poolHandler = connHandler
  let res = makeRes()
  await commentController.updateComment({ userId: 3, body: { content: '  修改后的评论  ' }, params: { id: '44' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data, { id: 44, content: '修改后的评论' })
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_comment SET content') >= 0)
  assert.deepStrictEqual(upd.params, ['修改后的评论', 44])

  res = makeRes()
  await commentController.updateComment({ userId: 9, body: { content: '越权' }, params: { id: '44' } }, res)
  assert.strictEqual(res.body.code, 403)
  res = makeRes()
  await commentController.updateComment({ userId: 3, body: { content: '   ' }, params: { id: '44' } }, res)
  assert.strictEqual(res.body.code, 400)
}

// B11. 作品评论 / 回复通知：给作品作者发 comment、给被回复者发 reply（站内信 + 订阅消息走同一通知服务）
async function testCommentNotifications() {
  calls.length = 0; notifyCalls.length = 0
  const image = 'https://cdn.example.com/a.jpg'
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, title: '晨光', status: 1, contest_status: 1 }], []],
    'SELECT id, entry_id, user_id, status FROM photo_contest_comment WHERE id = ?': [[{ id: 31, entry_id: 5, user_id: 4, status: 1 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 47, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{ id: 47, entry_id: 5, user_id: 3, content: '回你', images: null, parent_id: 31, like_count: 0, created_at: '2026-12-16 22:40:00', nick_name: '小明', avatar_url: '', parent_nick: '小李' }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 7 }], []],
    'SELECT nick_name, avatar_url FROM sys_user WHERE id = ? LIMIT 1': [[{ nick_name: '小明', avatar_url: '/assets/icons/avatar.png' }], []]
  })
  connHandler = handler
  poolHandler = handler
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '回你', parentId: 31, images: [image] }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  await new Promise((r) => setImmediate(r))
  assert.strictEqual(notifyCalls.length, 2, '应同时给作品作者与被回复者各发一条通知')
  const owner = notifyCalls.find((n) => n.userId === 9)
  const reply = notifyCalls.find((n) => n.userId === 4)
  assert.ok(owner && reply)
  assert.deepStrictEqual([owner.type, owner.scene, owner.title, owner.content, owner.relatedId, owner.sourceCommentId, owner.actorUserId, owner.actorNick, owner.postTitle],
    ['comment', 'contest', '你的作品有新评论', '回你 [图片]', 5, 47, 3, '小明', '晨光'])
  assert.deepStrictEqual(owner.commentImages, [image])
  assert.deepStrictEqual([reply.type, reply.scene, reply.title, reply.content, reply.relatedId, reply.sourceCommentId, reply.actorUserId, reply.actorNick],
    ['reply', 'contest', '有人回复了你的评论', '回你 [图片]', 5, 47, 3, '小明'])
}

// B12. 回复作品作者本人的评论：只发 reply 一条（不能同时再发 comment，避免同事件两条通知）
async function testReplyToOwnerOnlyOne() {
  calls.length = 0; notifyCalls.length = 0
  const handler = router({
    'FROM photo_contest_entry e JOIN photo_contest c': [[{ id: 5, contest_id: 1, user_id: 9, title: '晨光', status: 1, contest_status: 1 }], []],
    'SELECT id, entry_id, user_id, status FROM photo_contest_comment WHERE id = ?': [[{ id: 31, entry_id: 5, user_id: 9, status: 1 }], []],
    'INSERT INTO photo_contest_comment (contest_id, entry_id, user_id, content, images, anonymous_identity, parent_id)': [{ insertId: 48, affectedRows: 1 }, []],
    'UPDATE photo_contest_entry SET comment_count = comment_count + 1': [{ affectedRows: 1 }, []],
    'SELECT c.*, u.nick_name, u.avatar_url': [[{ id: 48, entry_id: 5, user_id: 3, content: '谢谢', images: null, parent_id: 31, like_count: 0, created_at: '2026-12-16 22:41:00', nick_name: '小明', avatar_url: '', parent_nick: '参赛作者' }], []],
    'SELECT comment_count FROM photo_contest_entry WHERE id = ?': [[{ comment_count: 8 }], []],
    'SELECT nick_name, avatar_url FROM sys_user WHERE id = ? LIMIT 1': [[{ nick_name: '小明', avatar_url: '' }], []]
  })
  connHandler = handler
  poolHandler = handler
  const res = makeRes()
  await commentController.createComment({ userId: 3, body: { content: '谢谢', parentId: 31 }, params: { id: '5' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  await new Promise((r) => setImmediate(r))
  assert.strictEqual(notifyCalls.length, 1, '回复作品作者本人的评论时只发一条 reply，不能再发 comment')
  assert.deepStrictEqual([notifyCalls[0].userId, notifyCalls[0].type, notifyCalls[0].scene, notifyCalls[0].title],
    [9, 'reply', 'contest', '有人回复了你的评论'])
}

// ======================= C. 静态接线 =======================
const PHASE2_SQL = readServer('sql/2026-12-16_photo_contest_phase2.sql')
const INIT_SQL = readServer('sql/init.sql')
const MIGRATIONS = readServer('utils/migrations.js')

check('C1. 二期表 / 列 / 举报枚举在迁移 SQL、init.sql、runMigrations 三处齐备', () => {
  ;['photo_contest_comment', 'photo_contest_comment_like', 'photo_contest_award'].forEach((t) => {
    assert.ok(PHASE2_SQL.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`') >= 0, 'phase2 sql 缺 ' + t)
    assert.ok(INIT_SQL.indexOf('CREATE TABLE IF NOT EXISTS `' + t + '`') >= 0, 'init.sql 缺 ' + t)
    assert.ok(MIGRATIONS.indexOf('CREATE TABLE IF NOT EXISTS ' + t + ' (') >= 0, 'runMigrations 缺 ' + t)
  })
  assert.ok(INIT_SQL.indexOf("`target_type` enum('post','comment','user','contest_entry','contest_comment') NOT NULL") >= 0)
  assert.ok(MIGRATIONS.indexOf("ENUM('post','comment','user','contest_entry','contest_comment')") >= 0)
  assert.ok(MIGRATIONS.indexOf("ensureColumn('photo_contest', 'award_quota'") >= 0)
  assert.ok(MIGRATIONS.indexOf("ensureColumn('photo_contest_entry', 'comment_count'") >= 0)
  assert.ok(INIT_SQL.indexOf('`award_quota` json DEFAULT NULL') >= 0)
  assert.ok(INIT_SQL.indexOf('`comment_count` int(10) unsigned NOT NULL') >= 0)
})

check('C2. 路由：评论 4 个接口、获奖公示、管理端结算接口（content.manage）均已挂载', () => {
  const routes = read('server/routes/contestRoutes.js')
  ;[
    "router.get('/awards', optionalAuth, contestController.attachContest, contestController.awards)",
    "router.get('/entry/:id/comments', optionalAuth, contestCommentController.listComments)",
    "router.post('/entry/:id/comments', auth, commentLimiter, contentSecurity, contestCommentController.createComment)",
    "router.post('/comment/:id/like', auth, contestCommentController.likeComment)",
    "router.delete('/comment/:id', auth, contestCommentController.removeComment)"
  ].forEach((line) => assert.ok(routes.indexOf(line) >= 0, '缺路由 ' + line))
  const admin = read('server/routes/adminRoutes.js')
  assert.ok(admin.indexOf("router.post('/contest/settle', requireAdmin('content.manage'), contestController.attachContest, contestController.adminSettle)") >= 0)
  const ctrl = read('server/controllers/contestController.js')
  ;['exports.awards =', 'exports.adminSettle =', 'contestSettleService.settleContest', 'contestSettleService.reopenContest'].forEach((s) => {
    assert.ok(ctrl.indexOf(s) >= 0, '控制器缺 ' + s)
  })
})

check('C3. 自动结算：定时任务已启动；结算只发站内信（scene=contest，不再发获奖订阅消息），并写 notified 标记', () => {
  assert.ok(readServer('app.js').indexOf('require("./services/contestSettleService").start();') >= 0)
  const svc = readServer('services/contestSettleService.js')
  ;["scene: 'contest'", "type: 'system'", 'settled_at = NOW()', 'FOR UPDATE', 'award_quota', 'createNotification'].forEach((s) => {
    assert.ok(svc.indexOf(s) >= 0, '结算服务缺 ' + s)
  })
  assert.ok(svc.indexOf('subscribeService') < 0 && svc.indexOf('pushContestAward') < 0, '结算服务不应再引用获奖订阅消息')
  assert.ok(svc.indexOf('ORDER BY vote_count DESC, id ASC') >= 0)
  assert.ok(svc.indexOf('AND status = 1') >= 0, '只统计已通过且未下架的作品')
})

check('C4. 获奖订阅消息已按需求移除：前端 / 服务端 / env 示例 / 结算服务均无 contestAward 残留', () => {
  const fe = read('utils/subscribe.js')
  const be = readServer('services/subscribeService.js')
  const env = readServer('.env.example')
  const settle = readServer('services/contestSettleService.js')
  const labels = [['前端 utils/subscribe.js', fe], ['服务端 subscribeService', be], ['.env.example', env], ['结算服务', settle]]
  labels.forEach(([name, src]) => {
    ;['contestAward', 'CONTEST_AWARD', 'pushContestAward'].forEach((k) => {
      assert.ok(src.indexOf(k) < 0, name + ' 仍残留 ' + k)
    })
  })
  // 订阅模板清单回到 20 个具名模板（前端 / 服务端一致，不含获奖模板）
  const beTypes = be.match(/const TPL_TYPES = \[([\s\S]*?)\]/)[1].match(/'([A-Za-z]+)'/g).map((x) => x.replace(/'/g, ''))
  assert.strictEqual(beTypes.length, 20, '服务端订阅模板应为 20 个')
  const feBlock = fe.match(/const TEMPLATE_IDS = \{([\s\S]*?)\n\}/)[1]
  const feKeys = [...feBlock.matchAll(/^  ([A-Za-z]+):/gm)].map((m) => m[1])
  assert.strictEqual(feKeys.length, 20, '前端 TEMPLATE_IDS 应为 20 个')
  assert.deepStrictEqual(feKeys.slice().sort(), beTypes.slice().sort(), '前后端订阅模板清单必须一致')
})

check('C5. 举报类型扩展：服务端白名单 + 存在性校验 + 后台举报面板标签 + 前台举报入口', () => {
  const fb = readServer('controllers/feedbackController.js')
  assert.ok(fb.indexOf("'contest_entry', 'contest_comment'") >= 0)
  assert.ok(fb.indexOf("FROM photo_contest_entry WHERE id = ? AND status = 1") >= 0)
  assert.ok(fb.indexOf("FROM photo_contest_comment WHERE id = ? AND status = 1") >= 0)
  const api = read('utils/api.js')
  assert.ok(api.indexOf('reportContestEntry') >= 0 && api.indexOf('reportContestComment') >= 0)
  assert.ok(api.indexOf("'contest_entry'") >= 0 || api.indexOf('"contest_entry"') >= 0)
  assert.ok(api.indexOf("'contest_comment'") >= 0 || api.indexOf('"contest_comment"') >= 0)
  const detail = read('pkg-feature/pages/photo-contest/detail.js')
  assert.ok(detail.indexOf('onReportEntry') >= 0 && detail.indexOf('promptReport') >= 0 && detail.indexOf("举报评论") >= 0, '作品举报入口与评论长按举报入口都应存在')
  const adminWxml = read('pkg-admin/admin/index.wxml')
  assert.ok(adminWxml.indexOf("item.targetType === 'contest_entry' ? '摄影作品'") >= 0)
  assert.ok(adminWxml.indexOf("item.targetType === 'contest_comment' ? '摄影评论'") >= 0)
  const adminJs = read('pkg-admin/admin/index.js')
  assert.ok(adminJs.indexOf("contest_entry: '摄影参赛作品'") >= 0)
})

check('C6. 前台：作品页获奖公示 + 获奖徽标；详情页评论区使用 forum-ui 论坛同款类名；消息页直达获奖作品', () => {
  const galleryWxml = read('pkg-feature/pages/photo-contest/index.wxml')
  ;['获奖公示', 'pc-award-badge', 'pc-award-group', 'pc-award-level', 'group.name', 'win.voteCount'].forEach((s) => {
    assert.ok(galleryWxml.indexOf(s) >= 0, '作品页缺 ' + s)
  })
  const galleryJs = read('pkg-feature/pages/photo-contest/index.js')
  assert.ok(galleryJs.indexOf('loadAwards') >= 0 && galleryJs.indexOf('getContestAwards') >= 0)
  // 获奖公示独立卡片插在头图与状态条之间；活动结束（已结算 / 赛事已关闭）即加载
  const heroIdx = galleryWxml.indexOf('class="pc-hero anim-fade"')
  const awardsIdx = galleryWxml.indexOf('class="pc-awards')
  const meIdx = galleryWxml.indexOf('pc-me pc-me--joined')
  assert.ok(heroIdx >= 0 && awardsIdx > heroIdx && awardsIdx < meIdx, '获奖公示应插在头图与状态条之间')
  assert.ok(galleryJs.indexOf('contest.settled || Number(contest.status) !== 1') >= 0, '活动结束（已结算/赛事关闭）即加载获奖公示')
  // 获奖公示每件作品同时展示对应奖品（服务端 awards 出参 awardPrize → 前端 pc-award-gift）
  assert.ok(galleryWxml.indexOf('class="pc-award-gift" wx:if="{{win.awardPrize}}"') >= 0 && galleryWxml.indexOf('{{win.awardPrize}}') >= 0, '获奖公示作品行需展示对应奖品')
  assert.ok(read('pkg-feature/pages/photo-contest/index.wxss').indexOf('.pc-award-gift {') >= 0, 'index.wxss 缺 .pc-award-gift')
  assert.ok(readServer('controllers/contestController.js').indexOf('awardPrize: awardPrizeOf(row.award_level, contest.award_scheme)') >= 0, 'awards 接口需返回 awardPrize')
  const detailWxml = composeWxml('pkg-feature/pages/photo-contest/detail.wxml')
  ;['pd-award-banner', 'bottom-bar', 'comment-bar', 'bar-field', 'bar-pencil', 'bar-placeholder', 'bar-draft-tag',
    'bar-actions', 'bar-action', 'pa-thumb', 'pa-bookmark', 'pa-comment', 'onLikeEntry', 'onFavoriteEntry', 'onReportEntry',
    // 内联评论区（复刻 pkg-post/pages/post-detail/comment-item）
    'comments-section', 'comments-header', 'comments-tag', 'comments-tag-text', 'comments-tag-count', 'comment-sort', 'sort-option', '时间', '赞数↓',
    'comment-list', 'comment-item', 'comment-avatar', 'comment-content-wrap', 'comment-reply-trigger', 'comment-head', 'comment-meta',
    'comment-nick', 'author-comment-label', 'author-comment-main', 'author-comment-tag', 'comment-time', 'comment-more', 'comment-more-icon', 'more.png',
    'comment-body', 'comment-text-wrap', 'comment-reply-to', 'comment-text', 'comment-like', 'pa-thumb', 'like-count',
    'comment-image-list', 'comment-image', 'comment-actions', 'onEditComment', 'onDeleteComment', 'reply-list', 'reply-item', 'reply-avatar', 'reply-content',
    'reply-toggle', 'reply-toggle-line', 'empty-comments', 'empty-comments-art', 'comments-empty.png', '还没有评论，来说两句吧',
    'load-more', '上滑加载更多', '没有更多评论了',
    // 评论面板（图二：把手 + 已选图片预览 + 表情行 + 多行输入 + 相册/相机/表情/分身/字数/发送）
    'composer-mask', 'composer', 'composer-grip', 'composer-grip-bar', 'comment-preview-images', 'comment-preview-item', 'comment-preview-img', 'comment-preview-remove',
    'composer-emojis', 'composer-emoji', 'composer-input', '说点什么...', 'composer-hint', 'composer-tools',
    'composer-chip', 'composer-chip--album', 'composer-chip--camera', 'composer-chip--emoji', 'composer-chip-badge',
    'composer-anon', 'composer-anon-dot', '分身', 'composer-count', 'composer-send',
    'onCommentSort', 'onReplyComment', 'onLikeComment', 'onCommentMore', 'onEditComment', 'onDeleteComment', 'onPreviewCommentImage', 'onImageQrScan',
    'toggleCommentReplies', 'onCommentAvatarTap', 'openComposer', 'closeComposer', 'onComposerKeyboard', 'onComposerBlur', 'onComposerFocus',
    'toggleComposerEmoji', 'onEmojiTap', 'toggleCommentAnonymous', 'onChooseCommentMedia', 'onRemoveCommentMedia', 'onPreviewComposerMedia', 'onSendComment']
    .forEach((s) => assert.ok(detailWxml.indexOf(s) >= 0, '详情页缺帖子详情评论同款结构 ' + s))
  // 2026-12-16 晚（第三次）：评论面板目标为「帖子详情评论面板」（图二），上一版首页评论抽屉（图一）整体移除
  ;['comment-sheet-mask', 'comment-sheet', 'comment-sheet-title', 'comment-sheet-list', 'sheet-input-area', 'sheet-comment-input', '发言要友善', 'pd-composer']
    .forEach((s) => assert.ok(detailWxml.indexOf(s) < 0, '非目标（首页评论抽屉 / 旧自绘面板）应已移除: ' + s))
  const detailCss = read('pkg-feature/pages/photo-contest/detail.wxss').trimStart()
  assert.ok(detailCss.indexOf('@import "../../styles/forum-ui.wxss";') === 0)
  ;['.comments-section {', '.bar-actions {', '.bar-action {', '.active-follow {', '.pa-bookmark {', '.pa-bookmark.on {',
    '.comments-tag-hover {', '.sort-hover {', '.like-hover {', '.post-action-pressed {']
    .forEach((s) => assert.ok(detailCss.indexOf(s) >= 0, 'detail.wxss 缺帖子详情评论区同款样式 ' + s))
  // 评论区外框与帖子详情逐值同尺寸：帖子 .comments-section 距屏幕左右 14rpx（margin 16rpx 14rpx）、
  // padding 24rpx 22rpx、圆角 12rpx；作品详情 pd-page 有 24rpx 内边距，需 -10rpx 抵消才是同样大小
  const sectionCss = detailCss.slice(detailCss.indexOf('.comments-section {'), detailCss.indexOf('}', detailCss.indexOf('.comments-section {')) + 1)
  assert.ok(/margin:\s*22rpx -10rpx 0/.test(sectionCss), '评论区应左右 -10rpx 抵消 pd-page 内边距（与帖子详情同宽）')
  assert.ok(/padding:\s*24rpx 22rpx;/.test(sectionCss), '评论区 padding 应与帖子详情一致 24rpx 22rpx')
  assert.ok(/border-radius:\s*12rpx/.test(sectionCss), '评论区块圆角应同帖子详情 12rpx（不是 24rpx）')
  assert.ok(!/box-shadow/.test(sectionCss), '评论区块不应另加阴影（帖子详情无）')
  const listCss = detailCss.slice(detailCss.indexOf('.comment-list {'), detailCss.indexOf('}', detailCss.indexOf('.comment-list {')) + 1)
  assert.ok(/margin-top:\s*0/.test(listCss), '评论列表顶部不应额外留 18rpx（与帖子详情一致）')
  const detailJs = read('pkg-feature/pages/photo-contest/detail.js')
  ;['loadComments', 'loadMoreComments', 'onCommentSort', 'normalizeComment', 'buildCommentThreads', 'sortComments', 'patchCommentLike',
    'updateComment', 'toggleCommentReplies', 'onLikeComment', 'onPreviewCommentImage', 'onImageQrScan', 'onCommentAvatarTap', 'onCommentMore',
    'onEditComment', 'onDeleteComment', 'onReplyComment', 'openComposer', 'closeComposer', 'onComposerKeyboard', 'onComposerBlur', 'onComposerFocus',
    'toggleComposerEmoji', 'onCommentInput', 'toggleCommentAnonymous', 'getOrCreateCommentPersona', 'onSendComment', 'onEmojiTap',
    'onChooseCommentMedia', 'onRemoveCommentMedia', 'onPreviewComposerMedia', 'blurCommentInput', 'promptReport', 'onReportEntry',
    'onLikeEntry', 'onFavoriteEntry', 'noop']
    .forEach((m) => assert.ok(detailJs.indexOf(m + '(') >= 0, '详情页缺帖子详情同款方法 ' + m))
  assert.ok(detailJs.indexOf('anonymousIdentity') >= 0, '评论面板「分身」开关需走 utils/anonymousIdentity 生成分身')
  assert.ok(detailJs.indexOf('onReachBottom()') >= 0, '上滑加载更多由页面 onReachBottom 触发 loadMoreComments')
  const msgJs = read('pages/my-messages/index.js')
  assert.ok(msgJs.indexOf("item.type === 'system' && item.scene === 'contest'") >= 0)
  assert.ok(msgJs.indexOf("url: '/pkg-feature/pages/photo-contest/detail?id=' + target.contestEntryId") >= 0)
})

check('C7. 管理后台：获奖名单 / 重新结算 / 结算开关确实接线；作品行不再展示评论与评论管理入口', () => {
  const js = read('pkg-admin/admin/index.js')
  ;['resettleContest', 'reportDeleteContestComment'].forEach((m) => {
    assert.ok(js.indexOf(m + '(') >= 0 || js.indexOf(m + '(e)') >= 0, '后台缺方法 ' + m)
  })
  // 2026-12-17：作品行去掉「评论」「大图」与评论数展示，作品评论管理面板 / 方法 / 状态一并移除（举报面板删违规评论仍保留）
  ;['openContestComments', 'closeContestComments', 'contestCommentEntryId', 'contestCommentEntryNo', 'contestCommentsLoading'].forEach((m) => {
    assert.ok(js.indexOf(m) < 0, '后台不应再保留作品评论管理方法/状态：' + m)
  })
  const wxml = read('pkg-admin/admin/index.wxml')
  ;['bindtap="resettleContest"', 'bindtap="reportDeleteContestComment"', '获奖名单', '奖项设置', 'contest-award-tag', 'contestAwardScheme']
    .forEach((s) => assert.ok(wxml.indexOf(s) >= 0, '后台面板缺 ' + s))
  ;['openContestComments', 'closeContestComments', 'contestCommentEntryId', 'contestCommentEntryNo', 'contestCommentsLoading'].forEach((s) => {
    assert.ok(wxml.indexOf(s) < 0, '后台不应再出现作品评论管理面板 / 入口：' + s)
  })
  ;['800元银准创意园消费代金券', '500元银准创意园消费代金券', '300元银准创意园消费代金券', '20元银准创意园消费代金券', '10元银准创意园消费代金券'].forEach((prize) => {
    assert.ok(js.indexOf(prize) >= 0, '后台奖项方案缺 ' + prize)
  })
  const api = read('pkg-admin/utils/admin.js')
  ;['settleContest:', 'deleteContestComment:'].forEach((s) => assert.ok(api.indexOf(s) >= 0, '后台 api 缺 ' + s))
  assert.ok(api.indexOf('contestComments:') < 0, '后台 api 不应再保留作品评论读取封装 contestComments')
})

check('C8. 摄影大赛评论通知链路：订阅消息落地作品详情、消息页分流作品详情、发评触发评论通知授权', () => {
  const beSub = readServer('services/subscribeService.js')
  assert.ok(beSub.indexOf('const isContest = scene === \'contest\'') >= 0, 'pushCommentReply 需按 scene=contest 切作品详情落地页')
  assert.ok(beSub.indexOf('pkg-feature/pages/photo-contest/detail?id=${postId}') >= 0, '评论回复订阅消息落地页应为作品详情')
  assert.ok(beSub.indexOf('page: page || `${POST_PAGE}?id=${postId}') >= 0, 'commentNew 需支持调用方覆盖 landing page')
  assert.ok(beSub.indexOf('isContest ? \'你的校园摄影作品\'') >= 0)
  const beNotif = readServer('services/notificationService.js')
  assert.ok(beNotif.indexOf("notification.scene === 'contest'") >= 0, '通知服务需识别摄影大赛场景')
  assert.ok(beNotif.indexOf("channelText: isContest ? '校园摄影大赛' : '校园论坛'") >= 0)
  assert.ok(beNotif.indexOf('pkg-feature/pages/photo-contest/detail?id=${notification.relatedId}') >= 0)
  const msgJs = read('pages/my-messages/index.js')
  assert.ok(msgJs.indexOf('const isContestInteraction =') >= 0 && msgJs.indexOf("['comment', 'reply', 'follow', 'like']") >= 0)
  assert.ok(msgJs.indexOf("contestEntryId: (isContestAward || isContestInteraction) ? item.relatedId : ''") >= 0, '摄影互动通知需写入 contestEntryId 直达作品详情')
  assert.ok(msgJs.indexOf('&& !isContestInteraction ? item.relatedId') >= 0, '摄影互动通知不得被当成论坛 postId 跳到帖子详情')
  assert.ok(msgJs.indexOf("item.scene === 'contest' ? '评论了你的作品'") >= 0)
  const detailJs = read('pkg-feature/pages/photo-contest/detail.js')
  assert.ok(detailJs.indexOf("subscribe.requestTriggerByTap('postPublish')") >= 0, '发送作品评论时需申请评论通知订阅授权')
  const ctrl = readServer('controllers/contestCommentController.js')
  ;["type: 'comment'", "type: 'reply'", "scene: 'contest'", "title: '你的作品有新评论'", "title: '有人回复了你的评论'", 'createNotification', 'withMediaPlaceholder']
    .forEach((k) => assert.ok(ctrl.indexOf(k) >= 0, '作品评论通知控制逻辑缺 ' + k))
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A5. settleContest 首次结算：写获奖快照（并列名次）+ 状态 0 + 站内信/订阅通知', testSettleFirst)
  await checkAsync('A6. settleContest 已结算幂等：不 force 时直接返回、不改写快照', testSettleIdempotent)
  await checkAsync('A7. settleContest 重算：同作品同奖项保留已通知，奖项变化/新获奖者补发通知', testSettleForce)

  await checkAsync('B1. 评论：活动结束后仍可发表评论（评论区不关闭）', testCommentClosed)
  await checkAsync('B2. 评论：不能回复其他作品下的评论', testCommentCrossEntry)
  await checkAsync('B3. 评论：发布成功写入 parent_id 并回写作品评论数', testCommentCreate)
  await checkAsync('B4. 评论：点赞切换与 like_count 按明细重算', testCommentLikeToggle)
  await checkAsync('B5. 评论：删除权限（作者/管理员）+ 顶层连带后代 + 评论数扣减', testCommentRemove)
  await checkAsync('B6. 评论列表：按顶层分页并挂载全部后代，回复的回复归到顶层且带 replyToNick/liked', testCommentList)
  await checkAsync('B7. 评论配图：可纯图片评论，images 入库 JSON 并随评论返回', testCommentWithImages)
  await checkAsync('B8. 评论配图校验：非 https 被拒 / 空内容且无图被拒', testCommentImagesValidation)
  await checkAsync('B9. 分身评论：anonymous_identity 入库并覆盖昵称/头像，非法分身被拒', testAnonymousComment)
  await checkAsync('B10. 编辑评论：作者可改内容，越权 403、空内容 400', testUpdateComment)
  await checkAsync('B11. 评论/回复通知：作品作者收 comment、被回复者收 reply（站内信 + 订阅消息）', testCommentNotifications)
  await checkAsync('B12. 回复作者本人的评论：只发一条 reply 通知，不重复发 comment', testReplyToOwnerOnlyOne)

  console.log('\nphoto-contest-phase2: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
