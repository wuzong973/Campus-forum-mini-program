/**
 * 校园摄影大赛 · 个人联系方式（2026-12-16 三期）
 * 需求：投稿页蓝色参赛卡右侧不再展示「已用名额 / 今日剩余票数」；下方新增个人联系方式表单：
 *       真实姓名 / 学号 / 微信号或手机号 / 微信号（选填）/ 邮箱（各自独立输入框；仅本人与管理后台可见；完善后才能提交作品）
 *
 * 覆盖：
 *   A. 行为（桩连接池走真实 controller）：saveContact 校验与保存、join 携带/非法联系方式、
 *      submitEntry 未完善联系方式被拒 / 完善后正常提交
 *   B. 静态：participant 列迁移、路由、API 封装、投稿页表单与布局、管理后台参赛信息展示联系方式
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const SERVER = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const readServer = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log('PASS:', name) } catch (e) { console.error('FAILED:', name); throw e }
}

// ======================= 桩 =======================
let handler = null
const calls = []
function flat(sql) { return String(sql).replace(/\s+/g, ' ').trim() }
const fakePool = {
  async query(sql, params) {
    calls.push({ sql: flat(sql), params: params || [] })
    return handler(flat(sql), params || [])
  },
  async getConnection() {
    const self = this
    return {
      async beginTransaction() { calls.push({ sql: 'BEGIN', params: [] }) },
      async commit() { calls.push({ sql: 'COMMIT', params: [] }) },
      async rollback() { calls.push({ sql: 'ROLLBACK', params: [] }) },
      release() {},
      query(sql, params) { return self.query(sql, params) }
    }
  }
}
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', fakePool)
stub('../services/contestSettleService', {
  parseQuota: () => ({ mode: 'fixed', first: 1, second: 2, third: 3 }),
  AWARD_TEXT: { 1: '第一名', 2: '第二名', 3: '第三名', 4: '第4—50名', 5: '第51—100名' },
  AWARD_PRIZE: { 1: '800元银准创意园消费代金券', 2: '500元银准创意园消费代金券', 3: '300元银准创意园消费代金券', 4: '20元银准创意园消费代金券', 5: '10元银准创意园消费代金券' },
  resolveAwardTiers: () => [
    { level: 1, name: '第一名', prize: '800元银准创意园消费代金券', maxRank: 1 },
    { level: 2, name: '第二名', prize: '500元银准创意园消费代金券', maxRank: 2 },
    { level: 3, name: '第三名', prize: '300元银准创意园消费代金券', maxRank: 3 },
    { level: 4, name: '第4—50名', prize: '20元银准创意园消费代金券', maxRank: 50 },
    { level: 5, name: '第51—100名', prize: '10元银准创意园消费代金券', maxRank: 100 }
  ]
})
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })

const controller = require('../controllers/contestController')

function makeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function router(routes) {
  return (sql) => {
    for (const key of Object.keys(routes)) {
      if (sql.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + sql.slice(0, 140))
  }
}
const FULL_CONTACT = { realName: '张三', studentNo: '20230001', phone: '13800138000', wechat: 'zhangsan_2023', email: 'zhang@example.com' }

// ======================= A. 行为 =======================

async function testSaveInvalid() {
  // 缺项 / 格式错误都在写库前被拒
  handler = () => { throw new Error('校验未通过不应访问数据库') }
  // 2026-12-17：学号已去掉、邮箱改选填；只校验真实姓名 + 微信号或手机号必填，邮箱填了才校验格式
  const cases = [
    [{}, '请填写真实姓名'],
    [{ realName: '张三' }, '请填写微信号或手机号'],
    [{ realName: '张三', phone: '12345' }, '微信号或手机号格式不正确'],
    [{ realName: '张三', phone: '13800138000', email: 'not-mail' }, '邮箱格式不正确'],
    [{ realName: '张三', phone: '13800138000', wechat: '12345' }, '微信号格式不正确']
  ]
  for (const [body, msg] of cases) {
    const res = makeRes()
    await controller.saveContact({ userId: 9, body }, res)
    assert.strictEqual(res.body.code, 400)
    assert.ok(res.body.message.indexOf(msg) === 0, msg + ' -> ' + res.body.message)
  }
}

// 「微信号或手机号」一框两用：填合法微信号也通过；微信号一栏选填
async function testSaveWechatInPhoneBox() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[{ id: 88 }], []],
    'UPDATE photo_contest_participant SET real_name = ?, student_no = ?, phone = ?, wechat = ?, email = ?, contact_updated_at = NOW()': [{ affectedRows: 1 }, []]
  })
  const res = makeRes()
  await controller.saveContact({
    userId: 9,
    body: { realName: '张三', phone: 'zhangsan_2023' }
  }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.contact.phone, 'zhangsan_2023')
  assert.strictEqual(res.body.data.contact.wechat, '')
  // 学号已去掉、邮箱选填：只填真实姓名 + 微信号或手机号即为「已完善」
  assert.strictEqual(res.body.data.contact.email, '')
  assert.strictEqual(res.body.data.contact.complete, true)
}

async function testSaveNotJoined() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[], []]
  })
  const res = makeRes()
  await controller.saveContact({ userId: 9, body: FULL_CONTACT }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('请先参加活动') >= 0)
  assert.ok(!calls.some((c) => c.sql.indexOf('UPDATE photo_contest_participant') >= 0))
}

async function testSaveSuccess() {
  calls.length = 0
  handler = router({
    'SELECT id FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[{ id: 88 }], []],
    'UPDATE photo_contest_participant SET real_name = ?, student_no = ?, phone = ?, wechat = ?, email = ?, contact_updated_at = NOW()': [{ affectedRows: 1 }, []]
  })
  const res = makeRes()
  await controller.saveContact({ userId: 9, body: { realName: '  张三  ', phone: '13800138000' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.deepStrictEqual(res.body.data.contact, { realName: '张三', studentNo: '', phone: '13800138000', wechat: '', email: '', complete: true })
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_participant SET real_name') >= 0)
  assert.deepStrictEqual(upd.params, ['张三', '', '13800138000', '', '', 88])
}

async function testJoinWithContact() {
  calls.length = 0
  handler = router({
    'SELECT * FROM photo_contest WHERE id = ? LIMIT 1': [[{ id: 1, title: '校园摄影大赛', status: 1, entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null, next_entry_no: 2, daily_vote_limit: 10, max_entries_per_user: 1, award_quota: null, settled_at: null }], []],
    'SELECT next_entry_no FROM photo_contest WHERE id = ? FOR UPDATE': [[{ next_entry_no: 2 }], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1': [[], []],
    'INSERT INTO photo_contest_participant': [{ insertId: 5, affectedRows: 1 }, []],
    'UPDATE photo_contest SET next_entry_no = ?': [{ affectedRows: 1 }, []]
  })
  const res = makeRes()
  await controller.join({ userId: 7, body: Object.assign({ displayName: '小明' }, FULL_CONTACT) }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.participant.entryNo, 2)
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_participant') >= 0)
  assert.ok(ins.sql.indexOf('real_name, student_no, phone, wechat, email') >= 0, 'join 必须把联系方式一并入库')
  assert.ok(/NOW\(\)/.test(ins.sql), '填写了联系方式时记录 contact_updated_at')
  assert.deepStrictEqual(ins.params, [1, 7, '小明', 2, '张三', '20230001', '13800138000', 'zhangsan_2023', 'zhang@example.com'])
  // 公开接口不返回联系方式：join 出参只有 participantId / entryNo / displayName
  assert.deepStrictEqual(Object.keys(res.body.data.participant).sort(), ['displayName', 'entryNo', 'participantId'])
}

async function testJoinInvalidContact() {
  calls.length = 0
  // 赛事存在且开放投稿；格式错误应在任何写入/参赛号分配之前被拒
  handler = router({
    'SELECT * FROM photo_contest WHERE id = ? LIMIT 1': [[{ id: 1, title: '校园摄影大赛', status: 1, entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null, next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1, award_quota: null, settled_at: null }], []]
  })
  const res = makeRes()
  await controller.join({ userId: 7, body: { displayName: '小明', realName: '张三', studentNo: '20230001', phone: '13800138000', email: 'bad' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.strictEqual(res.body.message, '邮箱格式不正确')
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO photo_contest_participant') >= 0))
}

async function testSubmitNeedsContact() {
  calls.length = 0
  const contest = { id: 1, title: '校园摄影大赛', status: 1, entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null, next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1, award_quota: null, settled_at: null }
  handler = router({
    'SELECT * FROM photo_contest WHERE id = ? LIMIT 1': [[contest], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1 FOR UPDATE': [[{ id: 3, user_id: 5, entry_no: 1, real_name: '', student_no: '', phone: '', email: '' }], []]
  })
  const res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '晨光', description: '', imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'] } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('请先完善个人联系方式') >= 0, res.body.message)
  assert.ok(!calls.some((c) => c.sql.indexOf('INSERT INTO photo_contest_entry') >= 0), '联系方式未完善不得写入作品')
  assert.ok(calls.some((c) => c.sql === 'ROLLBACK'))
}

async function testSubmitWithContact() {
  calls.length = 0
  const contest = { id: 1, title: '校园摄影大赛', status: 1, entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null, next_entry_no: 1, daily_vote_limit: 10, max_entries_per_user: 1, award_quota: null, settled_at: null }
  handler = router({
    'SELECT * FROM photo_contest WHERE id = ? LIMIT 1': [[contest], []],
    'SELECT * FROM photo_contest_participant WHERE contest_id = ? AND user_id = ? LIMIT 1 FOR UPDATE': [[{ id: 3, user_id: 5, entry_no: 1, real_name: '张三', student_no: '20230001', phone: '13800138000', email: 'zhang@example.com' }], []],
    'SELECT COUNT(*) AS total FROM photo_contest_entry WHERE participant_id = ?': [[{ total: 0 }], []],
    'INSERT INTO photo_contest_entry': [{ insertId: 66, affectedRows: 1 }, []],
    'SELECT * FROM photo_contest_entry WHERE id = ? LIMIT 1': [[{
      id: 66, contest_id: 1, participant_id: 3, user_id: 5, entry_no: 1, title: '晨光', description: '', image_url: 'https://cdn.example.com/a.jpg',
      status: 1, audit_note: '', vote_count: 0, comment_count: 0, created_at: '2026-12-16 21:30:00'
    }], []]
  })
  const res = makeRes()
  await controller.submitEntry({ userId: 5, body: { title: '晨光', description: '', imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'] } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.entry.title, '晨光')
  const ins = calls.find((c) => c.sql.indexOf('INSERT INTO photo_contest_entry') >= 0)
  // images JSON 列存完整图片列表（3-6 张；第一张为封面）
  assert.deepStrictEqual(ins.params, [1, 3, 5, 1, '晨光', '', 'https://cdn.example.com/a.jpg', JSON.stringify(['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg']), 1])
}

// ======================= B. 静态 =======================

const INIT = readServer('sql/init.sql')
const MIG = readServer('utils/migrations.js')
const CTRL = readServer('controllers/contestController.js')

check('B1. participant 表新增联系方式列（init.sql + runMigrations 幂等 ensureColumn）', () => {
  ;['real_name', 'student_no', 'phone', 'wechat', 'email', 'contact_updated_at'].forEach((col) => {
    assert.ok(INIT.indexOf('`' + col + '`') >= 0, 'init.sql 缺列 ' + col)
    assert.ok(MIG.indexOf("ensureColumn('photo_contest_participant', '" + col + "'") >= 0, 'runMigrations 缺 ensureColumn ' + col)
  })
  assert.ok(INIT.indexOf("`phone` varchar(20) NOT NULL DEFAULT '' COMMENT '微信号或手机号（仅本人与管理员可见）'") >= 0)
  assert.ok(INIT.indexOf("`wechat` varchar(32) NOT NULL DEFAULT '' COMMENT '微信号（选填，仅本人与管理员可见）'") >= 0)
})

check('B2. 路由与 API 封装：PUT /contest/contact 需登录；前端 saveContestContact 已导出', () => {
  const routes = read('server/routes/contestRoutes.js')
  assert.ok(routes.indexOf("router.put('/contact', auth, contestController.attachContest, contestController.saveContact)") >= 0)
  assert.ok(CTRL.indexOf('exports.saveContact = async') >= 0)
  const api = read('utils/api.js')
  assert.ok(api.indexOf('function saveContestContact(contact, contestId)') >= 0)
  assert.ok(api.indexOf('request.put("/contest/contact"') >= 0)
  assert.ok(api.indexOf('  saveContestContact,') >= 0)
  assert.ok(api.indexOf('realName: c.realName') >= 0 && api.indexOf('phone: c.phone') >= 0 && api.indexOf('email: c.email') >= 0)
  const saveBlock = api.slice(api.indexOf('function saveContestContact'), api.indexOf('function submitContestEntry'))
  assert.ok(saveBlock.indexOf('studentNo') < 0, 'saveContestContact 不再提交学号')
  assert.ok(saveBlock.indexOf('email: c.email') >= 0, '邮箱仍随保存提交（选填）')
})

check('B3. 投稿页两步走：领号页只填昵称；已参加页填真实姓名/微信号或手机号（必填）+ 邮箱（选填），无学号', () => {
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  assert.ok(wxml.indexOf('ps-no-side') < 0, '旧右侧名额/票数块应已移除')
  assert.ok(wxml.indexOf('已用名额') < 0 && wxml.indexOf('今日剩余票') < 0, '不应再出现已用名额/今日剩余票文案')
  // 参加（领号）区块不再出现联系方式表单：只保留展示昵称 + 同意规则
  const joinStart = wxml.indexOf('me && !me.joined')
  const joinedStart = wxml.indexOf('me && me.joined')
  const joinBlock = wxml.slice(joinStart, joinedStart)
  ;['data-key="realName"', 'data-key="studentNo"', 'data-key="phone"', 'data-key="email"', '个人联系方式'].forEach((s) => {
    assert.ok(joinBlock.indexOf(s) < 0, '领号页不应再要求联系方式：' + s)
  })
  assert.ok(joinBlock.indexOf('先领取参赛号，投稿前再补全联系方式即可') >= 0, '领号页应提示先领号、投稿前再补联系方式')
  assert.ok(joinBlock.indexOf('领取参赛号') >= 0)
  // 已参加区块：真实姓名 / 微信号或手机号 / 邮箱（选填）三个输入框；学号已去掉
  ;['realName', 'phone', 'email'].forEach((key) => {
    const count = wxml.split('data-key="' + key + '"').length - 1
    assert.strictEqual(count, 1, key + ' 只在已参加联系方式卡出现一次（实际 ' + count + '）')
  })
  assert.ok(wxml.indexOf('data-key="studentNo"') < 0, '学号输入框应已去掉')
  assert.ok(wxml.indexOf('学号') < 0, '投稿页不应再出现「学号」文案')
  ;['个人联系方式', '真实姓名', '微信号或手机号', '邮箱', '（选填）', 'bindtap="saveContact"', 'bindinput="onContactInput"'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, '投稿页缺 ' + s)
  })
  assert.ok(wxml.indexOf('<text class="ps-label">手机号') < 0, '旧「手机号」标签应已改为「微信号或手机号」')
  assert.ok(wxml.indexOf('data-key="wechat"') < 0, '微信号输入框应已删除')
  const contactTags = (wxml.match(/<input[^>]*data-key="[^"]*"[^>]*>/g) || [])
  assert.strictEqual(contactTags.length, 3, '应有 3 个联系方式输入框（真实姓名 / 微信号或手机号 / 邮箱），实际 ' + contactTags.length)
  contactTags.forEach((tag) => {
    assert.ok(tag.indexOf('placeholder-class="ps-placeholder"') >= 0, '联系方式输入框应使用灰色占位样式 ps-placeholder: ' + tag.slice(0, 120))
    assert.ok(tag.indexOf('placeholder="') >= 0, '联系方式输入框应带输入示例 placeholder: ' + tag.slice(0, 120))
    assert.ok(tag.indexOf('type="number"') < 0, '联系方式输入框不能限制为纯数字（微信号含字母）: ' + tag.slice(0, 110))
  })
  const allContactTags = contactTags.join('\n')
  ;['如：张三', '13800138000', 'wx_abc123', 'name@example.com'].forEach((example) => {
    assert.ok(allContactTags.indexOf(example) >= 0, '联系方式输入示例缺：' + example)
  })
  // 邮箱为选填：标签带「（选填）」且不带必填星号；必填星号只剩展示昵称 + 真实姓名 + 微信号或手机号 = 3
  assert.ok(wxml.indexOf('邮箱<text class="ps-label-optional">（选填）</text>') >= 0, '邮箱应标注为选填')
  const reqCount = wxml.split('class="ps-req"').length - 1
  assert.strictEqual(reqCount, 3, '必填星号数量应为 3（展示昵称 + 真实姓名 + 微信号或手机号），实际 ' + reqCount)
  assert.strictEqual(wxml.split('真实姓名、微信号或手机号为必填，邮箱选填').length - 1, 1, '已参加页联系方式卡应说明必填/选填口径')
  assert.ok(wxml.indexOf('以下四项均为必填') < 0, '旧的「四项必填」文案应已移除')
  const css = read('pkg-feature/pages/photo-contest/submit.wxss') + '\n' + read('app.wxss')
  ;['ps-contact-tip', 'ps-warn', 'ps-req', 'ps-placeholder', 'ps-entry-actions', 'ps-entry-act', 'ps-entry-act--hover', 'ps-entry-award', 'ps-image-grid', 'ps-image-item', 'ps-image-cover-tag', 'ps-image-remove', 'ps-image-add'].forEach((c) => {
    assert.ok(css.indexOf('.' + c) >= 0, 'submit.wxss 缺 .' + c)
  })
})

check('B4. 投稿页脚本：领号不校验联系方式；保存联系方式与提交作品才校验；我的作品可查看/编辑/生成海报', () => {
  const js = read('pkg-feature/pages/photo-contest/submit.js')
  ;['contactErrorOf', 'onContactInput', 'saveContact', 'saveContestContact', 'contactComplete'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'submit.js 缺 ' + s)
  })
  // onJoin 只校验昵称 / 规则，不再校验联系方式，也不把 contact 传给 joinContest（服务端允许先领号后补填）
  const joinBlock = js.slice(js.indexOf('onJoin()'), js.indexOf('// ===== 选图'))
  assert.ok(joinBlock.indexOf('contactErrorOf(this.data.contact)') < 0, '领号不应再校验联系方式')
  assert.ok(joinBlock.indexOf('api.joinContest(name, null, this.data.contestId)') >= 0, '领号只传展示昵称（附带当前期次）')
  assert.ok(joinBlock.indexOf('api.joinContest(name, {') < 0, '领号不应一并提交联系方式对象')
  // onSubmit 中 contactComplete 守卫早于图片上传/提交接口，并滚动定位到联系方式卡
  const submitBlock = js.slice(js.indexOf('onSubmit()'), js.indexOf('// ===== 我的作品'))
  assert.ok(submitBlock.indexOf('!this.data.contactComplete') >= 0 && submitBlock.indexOf('!this.data.contactComplete') < submitBlock.indexOf('wechat.uploadImages'))
  assert.ok(submitBlock.indexOf('请先填写并保存个人联系方式') >= 0)
  assert.ok(submitBlock.indexOf("wx.pageScrollTo({ selector: '#contactCard'") >= 0, '未填联系方式时应滚动引导到联系方式卡')
  // 「微信号或手机号」一框两用：校验同时认手机号与微信号格式
  assert.ok(js.indexOf('WECHAT_RE') >= 0, 'submit.js 缺微信号格式校验 WECHAT_RE')
  assert.ok(js.indexOf('PHONE_RE.test(phone) && !WECHAT_RE.test(phone)') >= 0, '微信号或手机号框应同时接受手机号与微信号')
  assert.ok(js.indexOf('contact.wechat') < 0, 'submit.js 不应再引用 contact.wechat')
  // 我的作品：查看详情 / 编辑 / 生成海报入口
  ;['onViewEntry(e)', 'onEditEntry(e)', 'onPosterEntry(e)', "detail?id=' + id", "edit?id=' + id", "poster?id=' + id"].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'submit.js 缺 ' + s)
  })
  const wxml = read('pkg-feature/pages/photo-contest/submit.wxml')
  ;['bindtap="onViewEntry"', 'bindtap="onEditEntry"', 'bindtap="onPosterEntry"', '查看详情', '编辑', '生成海报'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'submit.wxml 缺 ' + s)
  })
})

check('B5. 管理后台「参赛信息」展示并返回联系方式（管理员可见）；公开接口不泄露', () => {
  assert.ok(CTRL.indexOf('p.real_name, p.student_no, p.phone, p.wechat, p.email') >= 0, 'adminParticipants 查询缺联系方式列')
  assert.ok(CTRL.indexOf('realName: row.real_name') >= 0 && CTRL.indexOf('phone: row.phone') >= 0 && CTRL.indexOf('wechat: row.wechat') >= 0 && CTRL.indexOf('email: row.email') >= 0)
  const adminWxml = read('pkg-admin/admin/index.wxml')
  ;['item.realName', 'item.phone', 'item.email'].forEach((s) => {
    assert.ok(adminWxml.indexOf(s) >= 0, '管理后台参赛信息缺 ' + s)
  })
  assert.ok(adminWxml.indexOf('item.studentNo') < 0, '管理后台不再展示已下线的学号')
  // 投稿页已删除独立的「微信号（选填）」输入框，后台也不再展示该列（注意排除既有维修单的 item.wechatId）
  assert.ok(adminWxml.indexOf('微信号 {{item.wechat') < 0, '管理后台不应再展示已下线的微信号列')
  // mapPublicEntry（公开列表/详情）不得带出联系方式
  const pubStart = CTRL.indexOf('function mapPublicEntry(')
  const pubEnd = CTRL.indexOf('function pickText(')
  const pubBlock = CTRL.slice(pubStart, pubEnd)
  ;['phone', 'email', 'realName', 'studentNo', 'wechat'].forEach((s) => {
    assert.ok(pubBlock.indexOf(s) < 0, '公开作品映射不应包含 ' + s)
  })
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. saveContact：缺项/格式错误被拒且不查库', testSaveInvalid)
  await checkAsync('A2. saveContact：未参加活动时提示先领取参赛号', testSaveNotJoined)
  await checkAsync('A3. saveContact：四项合法时保存并回传 complete=true', testSaveSuccess)
  await checkAsync('A3b. saveContact：「微信号或手机号」可填微信号；微信号一栏选填', testSaveWechatInPhoneBox)
  await checkAsync('A4. join：携带联系方式一并入库并只回传参赛号信息', testJoinWithContact)
  await checkAsync('A5. join：联系方式格式错误被拒', testJoinInvalidContact)
  await checkAsync('A6. submitEntry：联系方式未完善时拒绝提交作品', testSubmitNeedsContact)
  await checkAsync('A7. submitEntry：联系方式完善后正常提交作品', testSubmitWithContact)

  console.log('\nphoto-contest-contact: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
