/**
 * 2026-11-23 三项调整的回归护栏（无需真机 / 无需数据库）
 *
 * 1) 评价页「我的评分」由四维评分改回一行 5 颗星（用户：评价组件过于复杂，要回图二那种）；
 * 2) 评论/评价/意见里都要正确展示作者头衔芯片；
 * 3) 意见反馈卡片要能看出「已解决」（顶部 tabs 只是筛选，不表达单卡状态）。
 *
 * 覆盖：
 *   A. 单星评分：模板无维度块、星级行无条件渲染、提交走 { score }、JS 无残留维度逻辑
 *   B. 头衔：levelConfig.authorLevelOfRow 行为（开关/佩戴/缺列）+ 三个列表接口都下发 + 三个页面都渲染
 *   C. 已解决：胶囊（未解决）+ 红章（已解决）互斥，样式在位，文案由 status 派生
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const readMini = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const readServer = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')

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

const reviewWxml = readMini('pkg-feature/pages/review/target.wxml')
const reviewWxss = readMini('pkg-feature/pages/review/target.wxss')
const reviewJs = readMini('pkg-feature/pages/review/target.js')
const feedbackWxml = readMini('pkg-feature/pages/feedback/index.wxml')
const feedbackWxss = readMini('pkg-feature/pages/feedback/index.wxss')
const feedbackJs = readMini('pkg-feature/pages/feedback/index.js')
const reviewController = readServer('controllers/reviewController.js')
const feedbackController = readServer('controllers/feedbackController.js')
const levelConfig = require('../utils/levelConfig')

// 取出「我的评分」卡片这一段，避免把页面其它地方的 star / level-chip 算进来
function rateCard(wxml) {
  const m = wxml.match(/<view wx:if="\{\{target\.rateable !== false\}\}" class="rate-card">[\s\S]*?\n      <\/view>/)
  return m ? m[0] : ''
}

// 剥注释后再做「不得出现」类断言：注释里提到旧字段名是正常文档，不应判红
function stripJsComments(src) {
  return String(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function main() {
  // ===== A. 单星评分 =====
  check(() => {
    const card = rateCard(reviewWxml)
    assert.ok(card, '找不到「我的评分」卡片，判据失效')
    assert.ok(/class="star-row"/.test(card), '星级行必须在评分卡里')
    assert.ok(/class="star \{\{myRating >= item \? 'star--on' : ''\}\}"/.test(card), '星级按 myRating 点亮')
    assert.ok(/bindtap="onStarTap"/.test(card), '点星即评（不再有单独的「提交评分」按钮）')
    assert.ok(/star-labels/.test(card), '保留 很差 / 一般 / 很棒 三档文案')
    assert.ok(/再次点击可以重新评分/.test(card), '提示文案固定为「再次点击可以重新评分」')
  }, 'A1 一行 5 星')

  check(() => {
    assert.ok(!/dimsSupported|dim-row|dim-label|dim-weight|dim-submit|dim-avg|onDimStarTap|onSubmitDims/.test(reviewWxml),
      '四维评分 UI 必须彻底退场（残留任何一个都会重新渲染出维度行）')
    assert.ok(!/dimsSupported|dimRows|dimAverages|myDims|dimsReady|dimSubmitting|onDimStarTap|onSubmitDims|buildDimRows/.test(stripJsComments(reviewJs)),
      '四维评分的 JS 逻辑与字段必须一并删除，避免死代码与误用')
    assert.ok(!/\.dim-row|\.dim-submit|\.dim-avg/.test(reviewWxss), '四维评分的样式也要删掉')
  }, 'A2 维度逻辑清零')

  check(() => {
    // 点星 → api.rateReviewTarget(id, score) → { score }；服务端按单一星级落库（dims = NULL）
    assert.ok(/api\.rateReviewTarget\(this\.data\.targetId, score\)/.test(reviewJs), '点星直接提交单一星级')
    assert.ok(/if \(score === this\.data\.myRating\)/.test(reviewJs), '重复点同一星要提示「可点击其他星重新评分」')
    const api = readMini('utils/api.js')
    assert.ok(/typeof payload === "object"\) \? \{ dims: payload \} : \{ score: payload \}/.test(api),
      'api 层仍要兼容两种入参（服务端 dims 接口保留给旧客户端）')
  }, 'A3 提交口径')

  // ===== B. 头衔 =====
  check(() => {
    // 行为：关闭「头衔显示」→ null；未佩戴 → worn:false；佩戴 → worn:true 且用佩戴的头衔
    const off = levelConfig.authorLevelOfRow({ author_exp: 999, author_title_visible: 0, author_display_title_level: null, author_display_title_color: null })
    assert.strictEqual(off, null, '关闭头衔显示时不得下发（否则访客仍能看到）')
    const missing = levelConfig.authorLevelOfRow({ nick_name: 'x' })
    assert.strictEqual(missing, null, '缺经验列时不得猜默认头衔')
    const normal = levelConfig.authorLevelOfRow({ author_exp: 120, author_title_visible: 1, author_display_title_level: null, author_display_title_color: null })
    assert.ok(normal && normal.title, '正常用户应得到头衔文字')
    assert.strictEqual(normal.worn, false, '未主动佩戴时 worn=false（与「作者」标签互斥规则配合）')
    assert.ok(Number.isInteger(normal.color), '必须带配色下标，否则渲染成 title-color-undefined')
    const wornLevel = levelConfig.TITLES[0].level
    const worn = levelConfig.authorLevelOfRow({ author_exp: 99999, author_title_visible: 1, author_display_title_level: wornLevel, author_display_title_color: 1 })
    assert.strictEqual(worn.worn, true, '主动佩戴时 worn=true')
    assert.strictEqual(worn.level, wornLevel, '佩戴后应使用佩戴的那个头衔等级')
  }, 'B1 authorLevelOfRow 行为')

  check(() => {
    assert.ok(/u\.cert_label, u\.allow_anonymous_pm,\s*\n\s*u\.exp AS author_exp, u\.title_visible AS author_title_visible/.test(reviewController),
      '评价评论列表 SQL 必须带经验/头衔列（注意与「发布评价」那条 SQL 分开断言，否则一条改坏另一条兜住）')
    assert.ok(/authorLevel: authorLevelOfRow\(row\)/.test(reviewController), '评价评论映射必须下发 authorLevel')
    assert.ok(/SELECT c\.\*, u\.nick_name, u\.avatar_url, u\.cert_label,\s*\n\s*u\.exp AS author_exp/.test(reviewController),
      '发布评价的响应也要带头衔（否则刚发的那条没有芯片）')
  }, 'B2 评价评论服务端')

  check(() => {
    assert.ok(/u\.exp AS author_exp, u\.title_visible AS author_title_visible/.test(feedbackController),
      '意见评论列表 SQL 必须带经验/头衔列')
    assert.ok(/authorLevel: authorLevelOfRow\(row\)/.test(feedbackController), '意见评论映射必须下发 authorLevel')
    assert.ok(/authorLevel,/.test(feedbackController), '发布意见评论的响应也要带头衔')
  }, 'B3 意见评论服务端')

  check(() => {
    // 2026-11-25c：芯片统一走 <title-chip> 组件（内部再按等级/自定义分支渲染），
    // 判据改为「组件 + level 入参 + 匿名/佩戴门控」
    const chipOf = (v) => new RegExp('<title-chip[^>]*level="\\{\\{' + v + '\\.authorLevel\\}\\}"[^>]*wx:if="\\{\\{' + v + '\\.authorLevel && !' + v + '\\.isAnonymous && ' + v + '\\.authorLevel\\.worn\\}\\}"', 'g')
    const hits = (reviewWxml.match(chipOf('(?:item|reply)')) || []).length
    assert.ok(hits >= 2, '评价区：顶层评价与回复都要渲染头衔芯片，实际命中 ' + hits)
    assert.ok(chipOf('comment').test(feedbackWxml), '意见评论区也要渲染头衔芯片')
  }, 'B4 客户端渲染头衔')

  check(() => {
    assert.ok(/authorLevel: comment\.authorLevel \|\| null/.test(feedbackJs), '意见评论 formatComment 必须透传 authorLevel（只挑字段会丢）')
    assert.ok(/isAnonymous: !!comment\.isAnonymous/.test(feedbackJs), '匿名标记也要透传，否则分身评论会错误显示芯片')
  }, 'B5 意见评论字段透传')

  // ===== C. 已解决状态 =====
  check(() => {
    assert.ok(/class="campus-tag status-tag \{\{feedback\.status\}\}" wx:if="\{\{feedback\.status !== 'resolved'\}\}">\{\{feedback\.statusText\}\}/.test(feedbackWxml),
      '未解决：底部胶囊显示 statusText')
    assert.ok(/class="resolved-stamp" wx:if="\{\{feedback\.status === 'resolved'\}\}"/.test(feedbackWxml),
      '已解决：卡片右侧红色印章')
  }, 'C1 卡片状态互斥')

  check(() => {
    assert.ok(/\.status-tag \{ background: #fff4db/.test(feedbackWxss), '状态胶囊配色要在位')
    assert.ok(/\.resolved-stamp \{ position: absolute/.test(feedbackWxss), '印章必须绝对定位（不参与文档流，卡片高度不变）')
    assert.ok(/\.resolved-stamp::before \{/.test(feedbackWxss), '印章墨点用伪元素撒点')
    assert.ok(/statusText: item\.status === 'resolved' \? '已解决'/.test(feedbackJs), 'statusText 由 status 派生')
  }, 'C2 状态样式与文案')

  return behavior()
}

async function behavior() {
  const POOL_PATH = require.resolve('../config/pool')
  const ROW = {
    id: 11, target_id: 5, user_id: 7, nick_name: '开服玩家', avatar_url: '/assets/avatar2/avatar_03.jpg',
    cert_label: '', allow_anonymous_pm: 1, content: '葱油饼很神！', images: null, like_count: 3,
    parent_id: 0, created_at: '2026-11-23 10:00:00', anonymous_identity: null,
    author_exp: 120, author_title_visible: 1, display_title_level: null, display_title_color: null,
    parent_nick_name: '',
  }
  const fakePool = {
    async query(sql) {
      const t = String(sql).replace(/\s+/g, ' ').trim()
      if (/SELECT COUNT\(\*\) total FROM review_comment/.test(t)) return [[{ total: 1 }]]
      if (/SELECT c\.id FROM review_comment c/.test(t)) return [[{ id: ROW.id }]]
      if (/FROM review_comment c LEFT JOIN sys_user u/.test(t)) return [[ROW]]
      return [[]]
    },
  }
  require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }
  const controller = require('../controllers/reviewController')

  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this } }
  await controller.comments({ params: { id: '5' }, query: {}, userId: 0 }, res)

  check(() => {
    assert.strictEqual(res.statusCode, 200, '评价评论接口应成功：' + JSON.stringify(res.body))
    const item = res.body.data.list[0]
    assert.ok(item.authorLevel && item.authorLevel.title, '评价评论必须下发头衔（这是「评论里看不到头衔」的根因）')
    assert.strictEqual(item.authorLevel.worn, false, '未佩戴时 worn=false')
    assert.ok(Number.isInteger(item.authorLevel.color), '配色下标要在位')
  }, 'B6 评价评论接口实际下发头衔')

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error('review simple rating / titles tests failed:', err.message)
  process.exit(1)
})
