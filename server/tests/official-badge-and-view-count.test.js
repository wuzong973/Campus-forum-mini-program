/**
 * 2026-11-23 三项 UI 调整的回归护栏（无需真机 / 无需数据库）
 *
 * 1) 首页分类栏「校园交易」改绿色字体；
 * 2) 帖子卡片删除浏览量展示；官方号（认证标签=「官方」）发帖/评论只显示「官方」徽标，
 *    不再显示「作者」，原有头衔芯片照旧；
 * 3) （另一文件）一周CP 聊天页键盘避让。
 *
 * 覆盖：
 *   A. 分类配色：只有「校园交易」挂 is-trade，选中态有更深的绿
 *   B. 浏览量：卡片与详情页的元信息行都不再渲染 viewText
 *   C. 官方徽标：卡片 / 详情页头部 / 详情页评论区 / 首页评论面板（顶层 + 回复）
 *   D. 服务端：评论列表下发 cert_label、匿名评论置空、创建响应回传 certLabel
 *   E. 客户端：certLabel 透传 + 匿名清空 + 官方自评立即可见
 *   F. 行为：presentComment 对官方号下发 cert_label、对分身评论清空
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const readMini = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const readServer = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
// 评论 WXML 已抽到共享模板 templates/comment-shared.wxml
const { composeWxml } = require('./_wxml-compose')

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

const indexWxml = readMini('pages/index/index.wxml')
const indexWxss = readMini('pages/index/index.wxss')
const indexJs = readMini('pages/index/index.js')
const cardWxml = readMini('components/post-card/post-card.wxml')
const cardWxss = readMini('components/post-card/post-card.wxss')
const detailWxml = composeWxml('pkg-post/pages/post-detail/index.wxml')
const detailWxss = readMini('pkg-post/pages/post-detail/index.wxss')
const detailJs = readMini('pkg-post/pages/post-detail/index.js')
const commentController = readServer('controllers/commentController.js')

function main() {
  // ===== A. 首页分类「校园交易」绿色 =====
  check(() => {
    assert.ok(/class="category-item pressable \{\{item === '校园交易' \? 'is-trade' : ''\}\} \{\{item === '校园摄影' \? 'is-photo' : ''\}\} \{\{item === '树洞消息' \? 'is-treehole' : ''\}\} \{\{activeCategory === index \? 'active' : ''\}\}"/.test(indexWxml),
      '「校园交易」挂 is-trade、「校园摄影」挂 is-photo、「树洞消息」挂 is-treehole（均按分类名判断，不按下标硬编码）')
    assert.ok(!/is-trade/.test(indexJs), 'is-trade 是纯样式类，不应写进 JS（避免与分类改名逻辑耦合）')
    assert.ok(!/is-treehole/.test(indexJs), 'is-treehole 是纯样式类，不应写进 JS（避免与分类改名逻辑耦合）')
  }, 'A1 分类项挂 is-trade')

  check(() => {
    assert.ok(/\.category-item\.is-treehole \{[^}]*color: #2e6bff/.test(indexWxss),
      '「树洞消息」常态为蓝色（与树洞图标主色同色系）')
    assert.ok(/\.category-item\.is-treehole\.active \{[^}]*color: #1d4ed8/.test(indexWxss),
      '「树洞消息」选中态需要更深的蓝：否则选中后与常态同色，看不出当前分类')
  }, 'A1b 树洞消息蓝色与选中态')

  check(() => {
    assert.ok(/\.category-item\.is-trade \{[^}]*color: #2e9e5b/.test(indexWxss),
      '「校园交易」常态为绿色（与交易卡「出售」徽标同色 #2e9e5b）')
    assert.ok(/\.category-item\.is-trade\.active \{[^}]*color: #1f7a46/.test(indexWxss),
      '选中态需要更深的绿：否则选中后与常态同色，看不出当前分类')
    assert.ok(/\.category-item\.active \{[^}]*color: #1f3148/.test(indexWxss),
      '其余分类的选中态不能被改坏（仍是深蓝 #1f3148）')
  }, 'A2 绿色与选中态')

  // ===== B. 删除浏览量 =====
  check(() => {
    assert.ok(!/viewText/.test(cardWxml), '帖子卡片不得再渲染浏览量（元信息行只留 分类 · 时间）')
    assert.ok(/meta-category/.test(cardWxml) && /timeText/.test(cardWxml), '分类与时间必须保留')
    // 元信息行最后一个点也要一起去掉，否则会留下孤零零的「·」
    const meta = (cardWxml.match(/<view class="post-meta">[\s\S]*?<\/view>/) || [''])[0]
    assert.ok((meta.match(/meta-dot/g) || []).length === 1, '删除浏览量后元信息行只剩 1 个分隔点，实际：' + meta)
  }, 'B1 卡片去掉浏览量')

  check(() => {
    assert.ok(!/viewText/.test(detailWxml), '详情页元信息行同样不渲染浏览量（与卡片同口径）')
    const meta = (detailWxml.match(/<view class="post-meta">[\s\S]*?<\/view>/) || [''])[0]
    assert.ok((meta.match(/meta-dot/g) || []).length === 1, '详情页元信息行只剩 1 个分隔点，实际：' + meta)
  }, 'B2 详情页去掉浏览量')

  // ===== C. 官方徽标 =====
  check(() => {
    assert.ok(/class="post-anonymous-label is-official" wx:if="\{\{certLabel === '官方' && !post\.isAnonymous\}\}"/.test(cardWxml),
      '卡片：认证标签为「官方」时显示官方徽标（匿名帖不显示，避免指认身份）')
    assert.ok(/class="post-anonymous-label"\s+wx:elif="\{\{!post\.authorLevel \|\| post\.isAnonymous \|\| !post\.authorLevel\.worn\}\}"/.test(cardWxml),
      '卡片：「作者」标签必须退成 wx:elif —— 官方号发帖时不得同时出现「官方」和「作者」')
    assert.ok(/class="post-cert-label" wx:if="\{\{certLabel && !post\.isAnonymous && certLabel !== '官方'\}\}"/.test(cardWxml),
      '卡片：官方标签不能再被 post-cert-label 重复渲染一次')
    assert.ok(/\.post-anonymous-label\.is-official \{[^}]*background: #1a1c20/.test(cardWxss),
      '官方徽标用黑底（对齐群聊「官方」徽标）')
    assert.ok(/\.post-anonymous-label \{[^}]*background: #f34e72/.test(cardWxss),
      '「作者」徽标的粉底不能被改坏')
  }, 'C1 卡片官方徽标')

  check(() => {
    assert.ok(/class="post-anonymous-label is-official" wx:if="\{\{post\.certLabel === '官方' && !post\.isAnonymous\}\}"/.test(detailWxml),
      '详情页头部：官方号同样只显示「官方」')
    assert.ok(/class="post-anonymous-label"\s+wx:elif="\{\{!post\.authorLevel/.test(detailWxml),
      '详情页头部：「作者」标签退成 wx:elif')
    assert.ok(/class="post-cert-label" wx:if="\{\{post\.certLabel && !post\.isAnonymous && post\.certLabel !== '官方'\}\}"/.test(detailWxml),
      '详情页头部：官方标签不重复渲染')
    assert.ok(/\.post-anonymous-label\.is-official \{[^}]*background: #1a1c20/.test(detailWxss), '详情页官方徽标黑底')
  }, 'C2 详情页头部官方徽标')

  check(() => {
    const hits = detailWxml.match(/class="author-comment-label is-official" wx:if="\{\{(item|reply)\.certLabel === '官方' && !\1\.isAnonymous\}\}"/g) || []
    assert.ok(hits.length >= 2, '详情页评论区：顶层评论与回复都要有官方徽标，实际命中 ' + hits.length)
    assert.ok(/class="author-comment-label" wx:elif="\{\{item\.isAuthor\}\}"/.test(detailWxml),
      '详情页顶层评论：「作者」标签退成 wx:elif（官方优先，二者互斥）')
    assert.ok(/class="author-comment-label" wx:elif="\{\{reply\.isAuthor\}\}"/.test(detailWxml),
      '详情页回复：「作者」标签退成 wx:elif')
    assert.ok(/\.author-comment-label\.is-official \{[^}]*background: #1a1c20/.test(detailWxss), '评论官方徽标黑底')
  }, 'C3 详情页评论区官方徽标')

  check(() => {
    const hits = indexWxml.match(/class="author-comment-label is-official" wx:if="\{\{(item|reply)\.certLabel === '官方' && !\1\.isAnonymous\}\}"/g) || []
    assert.ok(hits.length >= 2, '首页评论面板：顶层评论与回复都要有官方徽标，实际命中 ' + hits.length)
    assert.ok(/\.comment-sheet \.author-comment-label\.is-official \{[^}]*background: #1a1c20/.test(indexWxss),
      '首页评论面板的官方徽标同样黑底（与详情页同口径）')
  }, 'C4 首页评论面板官方徽标')

  check(() => {
    // 热榜卡片是第三处「作者」标识（与卡片/详情页视觉一致），官方号同样只显示「官方」
    assert.ok(/class="hot-rank-post-label is-official" wx:if="\{\{item\.certLabel === '官方' && !item\.isAnonymous\}\}"/.test(indexWxml),
      '首页热榜：官方号只显示「官方」')
    assert.ok(/class="hot-rank-post-label"\s+wx:elif="\{\{item\.certLabel !== '官方' \|\| item\.isAnonymous\}\}"/.test(indexWxml),
      '首页热榜：「作者」标签退成 wx:elif，且匿名时仍走作者+AN 分支')
    assert.ok(/\.hot-rank-post-label\.is-official \{[^}]*background: #1a1c20/.test(indexWxss), '热榜官方徽标黑底')
  }, 'C6 热榜官方徽标')

  check(() => {
    // 头衔芯片必须保持原样：官方身份不参与「头衔 vs 作者」的互斥规则
    // 2026-11-25c：芯片收敛到 <title-chip> 组件，门控条件仍在调用处（官方分支不参与）
    assert.ok(/<title-chip extra-class="post-level-chip"[^>]*level="\{\{post\.authorLevel\}\}"[^>]*wx:if="\{\{post\.authorLevel && !post\.isAnonymous && post\.authorLevel\.worn\}\}"/.test(cardWxml),
      '卡片头衔芯片条件不得被官方分支影响')
    assert.ok(/<title-chip[^>]*level="\{\{item\.authorLevel\}\}"[^>]*wx:if="\{\{item\.authorLevel && !item\.isAnonymous && item\.authorLevel\.worn\}\}"/.test(detailWxml),
      '评论头衔芯片条件不得被官方分支影响')
  }, 'C5 原有头衔不受影响')

  // ===== D. 服务端 =====
  check(() => {
    assert.ok(/SELECT c\.\*, u\.nick_name, u\.avatar_url, u\.cert_label,/.test(commentController),
      '评论列表 SQL 必须带 u.cert_label，否则前端拿不到认证标签')
    assert.ok(/cert_label: anonymousIdentity \? '' : \(row\.cert_label \|\| ''\)/.test(commentController),
      '分身评论必须在服务端把 cert_label 清空（匿名身份不得带出真实用户的「官方」）')
    assert.ok(/certLabel: actorCertLabel/.test(commentController),
      '创建评论的响应要回传 certLabel，否则官方号自评要等刷新才出现徽标')
    assert.ok(/SELECT id, nick_name, avatar_url, cert_label FROM sys_user/.test(commentController),
      '创建评论时查评论者资料要带上 cert_label')
  }, 'D1 服务端字段')

  // ===== E. 客户端数据流 =====
  check(() => {
    assert.ok(/certLabel: isAnonymous \? "" : \(comment\.cert_label \|\| comment\.certLabel \|\| ""\)/.test(detailJs),
      '详情页 normalizeComment 要透传 cert_label，且匿名评论清空')
    assert.ok(/cert_label: \(created && created\.certLabel\) \|\| ""/.test(detailJs),
      '详情页最终态评论要用创建响应的 certLabel')
    assert.ok(/certLabel: isAnonymous \? '' : \(c\.cert_label \|\| c\.certLabel \|\| ''\)/.test(indexJs),
      '首页 mapCommentItem 要透传 cert_label，且匿名评论清空')
    // 首页评论面板的乐观上屏：创建响应必须被合并进来，否则官方号自评没有徽标，
    // 而且会一直用 Date.now() 假 id（点赞/编辑要等刷新才生效）
    assert.ok(/Object\.assign\(\{[\s\S]{0,400}\}, res \|\| \{\}\)/.test(indexJs),
      '首页评论面板必须把创建响应合并进乐观上屏对象（id / certLabel / 匿名身份都以服务端为准）')
    assert.ok(!/res && res\.data \? res\.data/.test(indexJs),
      'request.post 已直接返回 data 本体，res.data 恒为 undefined —— 不得再用它做分支')
  }, 'E1 客户端透传')

  // ===== F. 行为：presentComment 经 exports.list =====
  return behavior()
}

async function behavior() {
  const fakePool = {
    rows: [],
    async query(sql, params) {
      const text = String(sql).replace(/\s+/g, ' ').trim()
      if (/SELECT COUNT\(\*\) as total FROM forum_comment/.test(text)) return [[{ total: fakePool.rows.length }]]
      if (/FROM forum_comment c LEFT JOIN sys_user u/.test(text)) return [fakePool.rows]
      return [[]]
    },
  }
  const POOL_PATH = require.resolve('../config/pool')
  require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }
  const controller = require('../controllers/commentController')

  const makeRes = () => ({
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  })

  const base = {
    id: 1, post_id: 9, user_id: 50, content: '官方通知', images: null, parent_id: 0,
    like_count: 0, created_at: '2026-11-23 10:00:00', nick_name: '广轻观察',
    avatar_url: '/assets/avatar2/avatar_02.jpg', allow_anonymous_pm: 1,
    author_exp: 100, author_title_visible: 1, display_title_level: null, display_title_color: null,
  }

  fakePool.rows = [Object.assign({}, base, { cert_label: '官方', anonymous_identity: null })]
  let res = makeRes()
  await controller.list({ query: { postId: '9' }, userId: 1 }, res)
  check(() => {
    assert.strictEqual(res.statusCode, 200, '接口应成功：' + JSON.stringify(res.body))
    assert.strictEqual(res.body.data.list[0].cert_label, '官方',
      '官方号的评论必须下发 cert_label=官方，前端据此渲染黑色徽标')
  }, 'F1 官方号评论下发认证标签')

  fakePool.rows = [Object.assign({}, base, {
    id: 2, user_id: 51, nick_name: '不该出现的真名',
    anonymous_identity: JSON.stringify({ nickName: '熊猫', avatarUrl: '/assets/avatar1/熊猫.jpg' }),
    cert_label: '官方',
  })]
  res = makeRes()
  await controller.list({ query: { postId: '9' }, userId: 1 }, res)
  check(() => {
    const item = res.body.data.list[0]
    assert.strictEqual(item.cert_label, '', '分身评论的认证标签必须清空 —— 否则匿名者被直接指认出来')
    assert.strictEqual(item.nick_name, '熊猫', '分身昵称照旧')
  }, 'F2 分身评论不带认证标签')

  console.log(testCount + ' tests passed.')
}

main().catch((err) => {
  console.error('official badge / view count tests failed:', err.message)
  process.exit(1)
})
