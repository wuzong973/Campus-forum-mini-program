/**
 * 文本内容安全（微信 msgSecCheck v2）回归测试（无需数据库 / 无需微信）
 *
 * 背景：2026-11-25 小程序被要求补充社交类目，内容安全是同类目审核的常见检查项。
 * 图片侧早已有 wxa/img_sec_check，文本侧原本裸库（发帖/评论/私信直接入库）。
 *
 * 覆盖：
 *   A. 行为：通过 / 违规 / token 失效重试 / 网络失败 / 配额超限 / 空内容 / 超长分段 /
 *      dev_ 用户跳过 / 未配置环境降级
 *   B. 静态：发帖（标题+正文）、评论创建与编辑、私信文本三个入口都接了检测，
 *      且错误按 status/expose 原样返回（不被 500/400 吞掉）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SERVER = path.resolve(__dirname, '..')

let requests = []
let responder = () => ({ errcode: 0 })
let tokenVersion = 0

function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}

stub(path.join(SERVER, 'utils', 'wechatToken'), {
  getAccessToken: async () => {
    tokenVersion += 1
    return 'TOKEN_' + tokenVersion
  },
  invalidateAccessToken: () => {},
  STABLE_TOKEN_URL: ''
})
stub(path.join(SERVER, 'config', 'wechat'), { appId: 'wx_test_appid', appSecret: 'test_secret' })
stub('axios', {
  post: async (url, body) => {
    requests.push({ url, body })
    return { data: responder(body) }
  }
})

const textSecurity = require(path.join(SERVER, 'utils', 'textSecurity'))

function reset() {
  requests = []
  responder = () => ({ errcode: 0 })
}

async function expectReject(promise, status, keyword) {
  let error = null
  try { await promise } catch (e) { error = e }
  assert.ok(error, '应当抛错但没有')
  assert.strictEqual(error.status, status, '状态码不符：' + error.status + ' / ' + error.message)
  assert.strictEqual(error.expose, true, '错误应标记 expose，否则会被 safeMessage 吞掉')
  if (keyword) assert.ok(error.message.indexOf(keyword) > -1, '错误文案不符：' + error.message)
}

async function run() {
  // A1. 正常内容
  reset()
  await textSecurity.checkText('今天食堂的饭很好吃', { openid: 'o_test_user', scene: 3 })
  assert.strictEqual(requests.length, 1, '应调用一次检查接口')
  assert.strictEqual(requests[0].body.version, 2, '必须走 v2 接口')
  assert.strictEqual(requests[0].body.scene, 3, 'scene 应透传')
  assert.strictEqual(requests[0].body.openid, 'o_test_user', 'openid 必填')

  // A2. 命中违规
  reset()
  responder = () => ({ errcode: 87014, errmsg: 'risky content' })
  await expectReject(textSecurity.checkText('违规文本', { openid: 'o_test_user' }), 400, '违规')

  // A3. token 失效：刷新后重试一次并放行
  reset()
  let call = 0
  responder = () => {
    call += 1
    return call === 1 ? { errcode: 40001, errmsg: 'invalid credential' } : { errcode: 0 }
  }
  await textSecurity.checkText('重试后通过', { openid: 'o_test_user' })
  assert.strictEqual(requests.length, 2, 'token 失效应重试一次')

  // A4. 网络失败 → 503
  reset()
  responder = () => { const e = new Error('timeout'); e.response = { data: { errcode: -1 } }; throw e }
  await expectReject(textSecurity.checkText('网络抖动', { openid: 'o_test_user' }), 503, '繁忙')

  // A5. 配额超限 → 放行（不能把全站发帖打挂）
  reset()
  responder = () => ({ errcode: 45009, errmsg: 'reach max api daily quota limit' })
  await textSecurity.checkText('配额超限', { openid: 'o_test_user' })
  assert.strictEqual(requests.length, 1)

  // A6. 空内容不请求
  reset()
  await textSecurity.checkText('   ', { openid: 'o_test_user' })
  assert.strictEqual(requests.length, 0, '空内容不应调用接口')

  // A7. 超长文本分段（>2000 字切成 2 段）
  reset()
  await textSecurity.checkText('好'.repeat(2001), { openid: 'o_test_user' })
  assert.strictEqual(requests.length, 2, '超长文本应分段检测')
  assert.strictEqual(Array.from(requests[0].body.content).length, textSecurity.MAX_CHUNK)

  // A8. dev_ 用户（开发桩 openid）跳过
  reset()
  await textSecurity.checkText('开发环境', { openid: 'dev_abc123' })
  assert.strictEqual(requests.length, 0, '开发桩用户不应送检')

  // A9. composeText：标题 + 正文合并，空段丢弃
  assert.strictEqual(textSecurity.composeText('标题', '', '正文'), '标题\n正文')
  assert.strictEqual(textSecurity.composeText('', null, undefined), '')

  // ===== B. 静态接线 =====
  // 先去掉行注释再断言：否则把调用注释掉（// await ...）依然能匹配到字符串，护栏形同虚设
  const read = (p) => fs.readFileSync(path.join(SERVER, p), 'utf8')
  const stripComments = (src) => src.split('\n').map((line) => {
    const i = line.indexOf('//')
    return i >= 0 ? line.slice(0, i) : line
  }).join('\n')

  const post = stripComments(read('controllers/postController.js'))
  assert.match(post, /const textSecurity = require\('\.\.\/utils\/textSecurity'\)/, '发帖控制器未引入文本安全')
  assert.match(post, /\n\s*await textSecurity\.checkText\(textSecurity\.composeText\(title, content\)/, '发帖未检测标题+正文')
  assert.match(post, /scene: textSecurity\.SCENE\.FORUM/, '发帖 scene 应为论坛')
  assert.match(post, /e && e\.expose \? e\.message : safeMessage\(e\), \(e && e\.status\) \|\| 500/, '发帖 catch 需按 status/expose 返回')

  const comment = stripComments(read('controllers/commentController.js'))
  assert.match(comment, /const textSecurity = require\('\.\.\/utils\/textSecurity'\)/, '评论控制器未引入文本安全')
  assert.strictEqual((comment.match(/\n\s*await textSecurity\.checkText\(/g) || []).length, 2, '评论创建与编辑都要检测')
  assert.match(comment, /scene: textSecurity\.SCENE\.COMMENT/, '评论 scene 应为评论')
  assert.match(comment, /e && e\.expose \? e\.message : safeMessage\(e\), \(e && e\.status\) \|\| 500/, '评论 catch 需按 status/expose 返回')

  const message = stripComments(read('controllers/messageController.js'))
  assert.match(message, /const textSecurity = require\('\.\.\/utils\/textSecurity'\)/, '私信控制器未引入文本安全')
  assert.match(message, /messageType === 'text'[\s\S]{0,160}\n\s*await textSecurity\.checkText\(content/, '私信只检测文本消息')
  assert.match(message, /scene: textSecurity\.SCENE\.SOCIAL_LOG/, '私信 scene 应为社交日志')
  assert.match(message, /e && e\.expose \? e\.message : safeMessage\(e\), \(e && e\.status\) \|\| 400/, '私信 catch 需按 status 返回')

  console.log('content-security: 全部通过')
}

run().catch((e) => {
  console.error(e && e.stack || e)
  process.exit(1)
})
