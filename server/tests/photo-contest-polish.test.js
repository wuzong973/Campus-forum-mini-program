/**
 * 校园摄影大赛 · 第二轮体验完善（2026-12-17）
 *
 * 一、拉票海报：作品图改为正方形（1:1）并左右贴合卡片边缘
 * 二、活动页：简介末尾「点击文字查看奖品」渐变下划线，点击展开奖品（紧凑小卡片）
 * 三、投票成功动效：弹出「投票成功，作者人气 +X」（活动页 / 作品详情 / 首页摄影分类）
 * 四、管理后台：校园摄影「活动信息与截止时间」编辑（文字 / 时间 / 每日票数）+ 服务端校验
 * 五、图四修复：参赛状态条三列不再被挤成竖排（.pc-me 纵向列布局 + .pc-me-items 行布局）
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
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', {
  async query(sql, params) {
    calls.push({ sql: flat(sql), params: params || [] })
    return handler(flat(sql), params || [])
  }
})
stub('../utils/adminAudit', { writeAdminAudit: async () => {} })
const controller = require('../controllers/contestController')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}
function contestRow(over) {
  return Object.assign({
    id: 1, title: '校园摄影大赛', subtitle: '用镜头记录校园', intro: '活动简介',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }, over || {})
}

// A1. 公开概览返回 awardScheme（前台「点击文字查看奖品」展开数据源，与结算口径同源）
async function testOverviewAwardScheme() {
  handler = (sql) => {
    if (sql.indexOf('FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    if (sql.indexOf('FROM photo_contest_participant') >= 0) return [[{ total: 3 }], []]
    if (sql.indexOf('FROM photo_contest_entry') >= 0) return [[{ total: 4, votes: 9 }], []]
    if (sql.indexOf('FROM photo_contest_vote') >= 0) return [[{ total: 9 }], []]
    if (sql.indexOf('FROM photo_contest_vote_daily') >= 0) return [[], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  const res = makeRes()
  await controller.overview({ userId: 0 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const scheme = res.body.data.contest.awardScheme
  assert.ok(Array.isArray(scheme) && scheme.length === 5, '应返回 5 档固定奖项方案')
  assert.strictEqual(scheme[0].name, '第一名')
  assert.ok(scheme[0].prize && scheme[0].prize.indexOf('券') >= 0, '每档应带奖品文案')
  assert.ok(scheme.every((t) => t.level >= 1 && t.name && t.prize), '每档需 level/name/prize')
}

// A2. 后台编辑活动时间与文字：合法输入正确落库
async function testAdminUpdateContestTime() {
  let updatedRow = contestRow()
  handler = (sql, params) => {
    if (sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0) {
      const fields = params[0]
      const map = {
        entry_open_at: 'entry_open_at', entry_close_at: 'entry_close_at',
        vote_open_at: 'vote_open_at', vote_close_at: 'vote_close_at',
        title: 'title', subtitle: 'subtitle', intro: 'intro', daily_vote_limit: 'daily_vote_limit',
        cover_url: 'cover_url'
      }
      Object.keys(fields).forEach((k) => { if (map[k]) updatedRow[map[k]] = fields[k] })
      return [{ affectedRows: 1 }, []]
    }
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[Object.assign({}, updatedRow)], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  calls.length = 0
  const res = makeRes()
  await controller.adminUpdateContest({
    userId: 1,
    body: {
      coverUrl: 'https://cdn.example.com/contest-cover.jpg',
      title: '2026 校园摄影大赛',
      subtitle: '记录你眼中的校园',
      intro: '完整活动说明',
      entryOpenAt: '2026-12-01 00:00:00',
      entryCloseAt: '2026-12-20 23:59:59',
      voteOpenAt: '2026-12-05 00:00:00',
      voteCloseAt: '2026-12-25 23:59:59',
      dailyVoteLimit: 8
    }
  }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.ok(upd, '应执行 UPDATE photo_contest')
  assert.strictEqual(upd.params[0].title, '2026 校园摄影大赛')
  assert.strictEqual(upd.params[0].subtitle, '记录你眼中的校园')
  assert.strictEqual(upd.params[0].intro, '完整活动说明')
  assert.strictEqual(upd.params[0].entry_open_at, '2026-12-01 00:00:00')
  assert.strictEqual(upd.params[0].entry_close_at, '2026-12-20 23:59:59')
  assert.strictEqual(upd.params[0].vote_open_at, '2026-12-05 00:00:00')
  assert.strictEqual(upd.params[0].vote_close_at, '2026-12-25 23:59:59')
  assert.strictEqual(upd.params[0].daily_vote_limit, 8)
  assert.strictEqual(upd.params[0].cover_url, 'https://cdn.example.com/contest-cover.jpg')
  assert.strictEqual(res.body.data.contest.coverUrl, 'https://cdn.example.com/contest-cover.jpg')
  assert.strictEqual(res.body.data.contest.entryCloseAt, '2026-12-20 23:59:59')
  assert.strictEqual(res.body.data.contest.dailyVoteLimit, 8)
  assert.strictEqual(res.body.data.contest.awardScheme.length, 5)
}

// A3. 后台编辑校验：日期格式 / 开始晚于截止 / 票数越界 全部 400
async function testAdminUpdateContestValidation() {
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    throw new Error('校验失败场景不应执行写库: ' + sql.slice(0, 80))
  }
  const cases = [
    [{ entryCloseAt: '2026/12/20' }, '日期格式非法'],
    [{ entryCloseAt: '2026-02-30 23:59:59' }, '不存在的日期'],
    [{ entryOpenAt: '2026-12-21 00:00:00', entryCloseAt: '2026-12-20 23:59:59' }, '投稿开始晚于截止'],
    [{ voteOpenAt: '2026-12-26 00:00:00', voteCloseAt: '2026-12-25 23:59:59' }, '投票开始晚于截止'],
    [{ dailyVoteLimit: 0 }, '每日票数 0'],
    [{ dailyVoteLimit: 101 }, '每日票数 101'],
    [{ dailyVoteLimit: 1.5 }, '每日票数非整数'],
    [{ coverUrl: 'http://cdn.example.com/cover.jpg' }, '封面仅接受 https 或站内上传路径'],
    [{ coverUrl: 'javascript:alert(1)' }, '封面非法地址'],
    [{ coverUrl: 'https://cdn.example.com/' + 'a'.repeat(500) }, '封面地址过长']
  ]
  for (const [body, label] of cases) {
    const res = makeRes()
    await controller.adminUpdateContest({ userId: 1, body }, res)
    assert.strictEqual(res.body.code, 400, label + ' 应返回 400，实际 ' + JSON.stringify(res.body))
  }
}

// A4. 清空日期 = 不限制（落库 NULL），且与已有时间不冲突
async function testAdminUpdateContestClearTime() {
  let updatedRow = contestRow({ entry_close_at: '2026-12-20 23:59:59' })
  handler = (sql, params) => {
    if (sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0) {
      if (params[0].entry_close_at === null) updatedRow.entry_close_at = null
      return [{ affectedRows: 1 }, []]
    }
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[Object.assign({}, updatedRow)], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  calls.length = 0
  const res = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { entryCloseAt: null } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd.params[0].entry_close_at, null)
  assert.ok(res.body.data.contest.entryCloseAt === null || res.body.data.contest.entryCloseAt === '', '清空后前端按「不限」兜底')
}

// A5. 后台编辑活动封面：自定义封面落库 / 站内上传路径 / 清空恢复默认 / 公开概览带出 coverUrl
async function testAdminUpdateContestCover() {
  const coverUrl = 'https://cdn.example.com/cover.jpg'
  let updatedRow = contestRow()
  handler = (sql, params) => {
    if (sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0) {
      if (params[0].cover_url !== undefined) updatedRow.cover_url = params[0].cover_url
      return [{ affectedRows: 1 }, []]
    }
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[Object.assign({}, updatedRow)], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  calls.length = 0
  let res = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { coverUrl: '  ' + coverUrl + '  ' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  let upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd.params[0].cover_url, coverUrl, '封面地址应去空白后落库')
  assert.strictEqual(res.body.data.contest.coverUrl, coverUrl)

  // 站内上传相对路径也接受
  updatedRow = contestRow()
  calls.length = 0
  res = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { coverUrl: '/uploads/contest-cover.jpg' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd.params[0].cover_url, '/uploads/contest-cover.jpg')

  // 空串 = 恢复内置默认封面
  updatedRow = contestRow({ cover_url: coverUrl })
  calls.length = 0
  res = makeRes()
  await controller.adminUpdateContest({ userId: 1, body: { coverUrl: '' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest SET ? WHERE id = ?') >= 0)
  assert.strictEqual(upd.params[0].cover_url, '')
  assert.strictEqual(res.body.data.contest.coverUrl, '')

  // 公开概览带出 coverUrl（前台活动列表卡片数据源）
  handler = (sql) => {
    if (sql.indexOf('FROM photo_contest WHERE id = ?') >= 0) return [[contestRow({ cover_url: coverUrl })], []]
    if (sql.indexOf('FROM photo_contest_participant') >= 0) return [[{ total: 1 }], []]
    if (sql.indexOf('FROM photo_contest_entry') >= 0) return [[{ total: 1, votes: 2 }], []]
    if (sql.indexOf('FROM photo_contest_vote') >= 0) return [[{ total: 2 }], []]
    if (sql.indexOf('FROM photo_contest_vote_daily') >= 0) return [[], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 120))
  }
  res = makeRes()
  await controller.overview({ userId: 0 }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  assert.strictEqual(res.body.data.contest.coverUrl, coverUrl)
}

// ======================= 静态护栏 =======================
check('B1. 海报作品图：正方形并左右贴合卡片边缘（imgW=imgH=cardW、顶部圆角、cover 居中裁剪）', () => {
  const poster = read('pkg-feature/pages/photo-contest/poster.js').replace(/\r\n/g, '\n')
  ;['const imgW = cardW', 'const imgH = cardW', 'this.topRoundRect(c, imgX, y, imgW, imgH, 18)',
    'const side = Math.min(sw, sh)', 'c.drawImage(assets.coverImg, sx, sy, side, side, imgX, y, imgW, imgH)',
    'topRoundRect(ctx, x, y, w, h, r)'].forEach((s) => {
    assert.ok(poster.indexOf(s) >= 0, 'poster.js 缺 ' + s)
  })
  // 旧版按原图比例铺图（不稳定正方形）的逻辑已移除
  assert.ok(poster.indexOf('imgDrawW') < 0, '不应再保留按比例计算的 imgDrawW')
  assert.ok(poster.indexOf('coverRatio') < 0, '不应再保留 coverRatio 比例计算')
  assert.ok(poster.indexOf('maxImgH') < 0, '不应再保留 maxImgH 高度封顶')
  // 卡片高度与缺口位置都基于正方形 imgH，且不再含顶部 pad
  assert.ok(poster.indexOf('const cardH = imgH + 14 + 24 + 20 + 16 + statsH + 12 + 14 + qrSize + 12 + 16 + 20 + 36 + pad') >= 0, 'cardH 应按 imgH 计算且无顶部内边距')
  assert.ok(poster.indexOf('const notchY = cardY + imgH + 14 + 24 + 36 + statsH + 12') >= 0, 'notchY 应与新布局同步')
  assert.ok(poster.indexOf('let y = cardY\n') >= 0, '图片顶部应与卡片顶部齐平')
  // 图片圆角裁剪后恢复，序号角标在图片之后绘制
  assert.ok(poster.indexOf('const imgX = cardX') >= 0)
})

check('B2. 活动页简介末尾「点击文字查看奖品」：渐变字 + 下划线，点击展开紧凑奖品卡片', () => {
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  ;['catchtap="togglePrizes"', '点击文字查看奖品', '点击文字收起奖品', 'pc-hero-prize-link',
    'pc-hero-prize-line', 'pc-hero-prizes', 'contest.awardScheme', 'pc-hero-prize-row'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'index.wxml 缺 ' + s)
  })
  // 链接必须位于简介容器内部（文字最后）
  const introStart = wxml.indexOf('<view class="pc-hero-intro"')
  const introEnd = wxml.indexOf('</view>', wxml.indexOf('pc-hero-prizes', introStart))
  assert.ok(introStart >= 0 && wxml.indexOf('pc-hero-prize-link', introStart) > introStart, '奖品链接应在简介区域内')
  assert.ok(wxml.indexOf('pc-hero-prizes', introStart) > wxml.indexOf('pc-hero-prize-link', introStart), '奖品卡片应在链接之后展开')

  const js = read('pkg-feature/pages/photo-contest/index.js')
  ;['prizesOpen: false', 'togglePrizes()', 'prizesOpen: !this.data.prizesOpen'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'index.js 缺 ' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  ;['.pc-hero-prize-link {', '.pc-hero-prize-link-text {', '.pc-hero-prize-line {', '.pc-hero-prize-link--hover {',
    '.pc-hero-prizes {', '.pc-hero-prizes-head {', '.pc-hero-prize-row {', '.pc-hero-prize-name {', '.pc-hero-prize-gift {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'index.wxss 缺 ' + s))
  const linkBlock = css.slice(css.indexOf('.pc-hero-prize-link-text {'), css.indexOf('.pc-hero-prize-link--hover {'))
  assert.ok(linkBlock.indexOf('linear-gradient') >= 0, '奖品链接文字需渐变')
  assert.ok(linkBlock.indexOf('-webkit-background-clip: text') >= 0, '渐变文字需 background-clip: text')
  const lineBlock = css.slice(css.indexOf('.pc-hero-prize-line {'), css.indexOf('.pc-hero-prize-link--hover {'))
  assert.ok(lineBlock.indexOf('linear-gradient') >= 0, '下划线需渐变')
  const hoverBlock = css.slice(css.indexOf('.pc-hero-prize-link--hover {'), css.indexOf('.pc-hero-prize-link--hover {') + 160)
  assert.ok(/scale\(0\.96\)/.test(hoverBlock), '链接按压需 scale(0.96)')
  // 奖品卡片缩小：宽度 < 100%，内边距紧凑
  const prizesBlock = css.slice(css.indexOf('.pc-hero-prizes {'), css.indexOf('.pc-hero-prizes {') + 260)
  assert.ok(/width:\s*94%/.test(prizesBlock), '奖品卡片宽度应缩小到 94%')
  assert.ok(/border-radius:\s*18rpx/.test(prizesBlock), '奖品卡片圆角更紧凑')
  // 服务端返回 awardScheme
  const ctrl = readServer('controllers/contestController.js')
  assert.ok(ctrl.indexOf('awardScheme:') >= 0 && ctrl.indexOf('contestSettleService.AWARD_TIERS') >= 0, 'mapContest 需返回 awardScheme')
})

check('B3. 投票成功动效：活动页 / 作品详情 / 首页摄影分类弹出「投票成功，作者人气 +X」', () => {
  const appCss = read('app.wxss')
  ;['.vote-pop {', '.vote-pop-burst {', '.vote-pop-ring {', '.vote-pop-core {', '.vote-pop-title {', '.vote-pop-sub {',
    '.vote-pop-remain {', '@keyframes vote-pop-in', '@keyframes vote-pop-ring', '@keyframes vote-pop-heart']
    .forEach((s) => assert.ok(appCss.indexOf(s) >= 0, 'app.wxss 缺 ' + s))

  ;[
    ['pkg-feature/pages/photo-contest/index.wxml', 'pkg-feature/pages/photo-contest/index.js'],
    ['pkg-feature/pages/photo-contest/detail.wxml', 'pkg-feature/pages/photo-contest/detail.js'],
    ['pages/index/index.wxml', 'pages/index/index.js']
  ].forEach(([wxmlPath, jsPath]) => {
    const wxml = read(wxmlPath)
    ;['vote-pop', 'vote-pop-ring', 'vote-pop-core', '投票成功', '作者人气 +', '今日还剩'].forEach((s) => {
      assert.ok(wxml.indexOf(s) >= 0, wxmlPath + ' 缺 ' + s)
    })
  })

  const idx = read('pkg-feature/pages/photo-contest/index.js')
  ;['votePopVisible: false', 'showVotePop(votes, remaining)', 'wx.vibrateShort', 'this.showVotePop(votes, res && res.remainingToday)',
    'votePopRemain', 'clearVotePop()'].forEach((s) => {
    assert.ok(idx.indexOf(s) >= 0, 'photo-contest/index.js 缺 ' + s)
  })
  const det = read('pkg-feature/pages/photo-contest/detail.js')
  ;['showVotePop(votes, remaining)', 'wx.vibrateShort', 'this.showVotePop(votes, remaining)', 'votePopVotes'].forEach((s) => {
    assert.ok(det.indexOf(s) >= 0, 'photo-contest/detail.js 缺 ' + s)
  })
  const home = read('pages/index/index.js')
  ;['photoVotePopVisible: false', 'photoVotePopVisible = true', 'photoVotePopRemain', '_photoPopTimer'].forEach((s) => {
    assert.ok(home.indexOf(s) >= 0, 'pages/index/index.js 缺 ' + s)
  })
  // 原先投票成功用 toast 提示，改为动效弹层（两边都不再重复 toast）
  const voteFn = idx.slice(idx.indexOf('doVote(id, votes) {'))
  assert.ok(voteFn.slice(0, 2600).indexOf('wx.showToast') < 0 || voteFn.slice(0, 1200).indexOf("wx.showToast({ title: tip") < 0, '投票成功不应再叠加 toast')
})

check('B4. 管理后台：校园摄影「活动信息与截止时间」编辑（文字 / 起止日期 / 每日票数）', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  ;['contest-edit-card', '活动信息与截止时间', 'bindtap="openContestEdit"', 'bindtap="closeContestEdit"',
    'bindinput="onContestEditInput"', 'bindchange="onContestEditDate"', 'catchtap="clearContestEditDate"',
    'bindtap="saveContestEdit"', 'mode="date"', 'contestEdit.entryOpenDate', 'contestEdit.entryCloseDate',
    'contestEdit.voteOpenDate', 'contestEdit.voteCloseDate', 'contestEdit.dailyVoteLimit', 'contestEdit.title',
    'contestEdit.subtitle', 'contestEdit.intro',
    // 活动封面图编辑：预览 + 上传/更换 + 恢复默认（admin 分包不引用 pkg-feature 私有资源，无图时显示默认封面占位）
    '活动封面图', 'contestEdit.coverUrl', 'bindtap="chooseContestCover"', 'bindtap="clearContestCover"',
    'ce-cover-preview', 'ce-cover-preview--default', '上传封面', '更换封面', '恢复默认'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'admin wxml 缺 ' + s)
  })
  assert.ok(wxml.indexOf('/pkg-feature/assets/photo-contest-cover.jpg') < 0, 'admin 分包不应跨分包引用 pkg-feature 私有封面图')
  const js = read('pkg-admin/admin/index.js')
  ;['contestEditOpen: false', 'buildContestEdit(contest)', 'openContestEdit()', 'closeContestEdit()',
    'onContestEditInput(e)', 'onContestEditDate(e)', 'clearContestEditDate(e)', 'async saveContestEdit()',
    'chooseContestCover()', 'clearContestCover()', 'contestCoverUploading: false',
    "coverUrl: c.coverUrl || ''", 'wechat.uploadImages([file.tempFilePath])',
    "this.setData({ contestCoverUploading: false, 'contestEdit.coverUrl': url })",
    "coverUrl: String(f.coverUrl || '').trim()",
    "buildTime(f.entryOpenDate, '00:00:00')", "buildTime(f.entryCloseDate, '23:59:59')",
    "buildTime(f.voteOpenDate, '00:00:00')", "buildTime(f.voteCloseDate, '23:59:59')",
    'await admin.updateContest(payload)'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'admin js 缺 ' + s)
  })
  // 前端校验：必填 / 票数范围 / 起止先后
  assert.ok(js.indexOf('请填写活动标题') >= 0)
  assert.ok(js.indexOf('每人每天票数需为 1-100 的整数') >= 0)
  assert.ok(js.indexOf('投稿截止日期不能早于开始日期') >= 0)
  assert.ok(js.indexOf('投票截止日期不能早于开始日期') >= 0)
  const css = read('pkg-admin/admin/index.wxss')
  ;['.contest-edit-card {', '.ce-field {', '.ce-label {', '.ce-input {', '.ce-textarea {', '.ce-picker {', '.ce-clear {', '.ce-actions {', '.ce-btn {', '.ce-btn--primary {',
    '.ce-cover-row {', '.ce-cover-preview {', '.ce-cover-preview--default {', '.ce-cover-side {', '.ce-cover-tip {', '.ce-cover-btns {', '.ce-cover-btn {', '.ce-cover-btn--ghost {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'admin wxss 缺 ' + s))
  // 服务端：时间规范化与校验 + 封面图字段
  const ctrl = readServer('controllers/contestController.js')
  ;['function normalizeDateTimeInput(value)', '投稿开始时间', '投稿截止时间', '投票开始时间', '投票截止时间',
    '投稿截止时间需晚于投稿开始时间', '投票截止时间需晚于投票开始时间', '每人每天票数需为 1-100 的整数',
    "coverUrl: row.cover_url || ''", 'patch.cover_url = coverUrl', '封面图地址无效，请重新上传', '封面图地址不能超过512个字符'
  ].forEach((s) => assert.ok(ctrl.indexOf(s) >= 0, 'contestController 缺 ' + s))
  // 数据库：cover_url 列（init.sql + 2026 迁移 SQL + runMigrations 自动补列）
  assert.ok(readServer('sql/init.sql').indexOf('`cover_url` varchar(512)') >= 0, 'init.sql 缺 photo_contest.cover_url')
  assert.ok(readServer('sql/2026-12-16_photo_contest.sql').indexOf('`cover_url` varchar(512)') >= 0, '迁移 SQL 缺 photo_contest.cover_url')
  assert.ok(readServer('utils/migrations.js').indexOf("ensureColumn('photo_contest', 'cover_url'") >= 0, 'runMigrations 缺 cover_url 补列')
  // 前台活动列表卡片：优先自定义封面，留空回退内置默认封面
  const actWxml = read('pkg-feature/pages/activity/index.wxml')
  const actJs = read('pkg-feature/pages/activity/index.js')
  assert.ok(actWxml.indexOf("src=\"{{item.contestCover || '/pkg-feature/assets/photo-contest-cover.jpg'}}\"") >= 0, '活动卡片封面应支持自定义并回退默认图')
  assert.ok(actJs.indexOf("contestCover: c.coverUrl || ''") >= 0, '活动卡片需读取 overview.coverUrl')
})

check('B5. 图四修复：赛事状态条改为纵向列 + 内部三列行布局，不再竖排挤压', () => {
  const wxml = read('pkg-feature/pages/photo-contest/index.wxml')
  const joinedStart = wxml.indexOf('pc-me--joined')
  const block = wxml.slice(joinedStart, wxml.indexOf('pc-me-progress-row', joinedStart))
  assert.ok(joinedStart >= 0, '缺 pc-me--joined 状态条')
  assert.ok(block.indexOf('pc-me-items') >= 0, '状态数据需包裹在 pc-me-items 行容器内')
  assert.strictEqual((block.match(/class="pc-me-item[ "]/g) || []).length, 4, '状态条应为四列数据（参赛号 / 作品排名 / 已传作品 / 今日剩余票）')
  assert.ok(block.indexOf('作品排名') >= 0 && block.indexOf('me.myRank') >= 0, '状态条中间需展示自己已发布作品的实时排名')
  assert.ok(wxml.indexOf('pc-me-progress-row', joinedStart) > wxml.indexOf('pc-me-items', joinedStart), '进度行在四列数据之后独立成行')

  const css = read('pkg-feature/pages/photo-contest/index.wxss')
  const meBlock = css.slice(css.indexOf('.pc-me {'), css.indexOf('.pc-me--joined {'))
  assert.ok(/flex-direction:\s*column/.test(meBlock), '.pc-me 改为纵向列布局')
  assert.ok(meBlock.indexOf('flex-wrap') < 0, '.pc-me 不应再使用 flex-wrap（旧版 WebView 会挤成竖排）')
  const itemsBlock = css.slice(css.indexOf('.pc-me-items {'), css.indexOf('.pc-me-item {'))
  assert.ok(/display:\s*flex/.test(itemsBlock), '.pc-me-items 需为横向 flex 行')
  assert.ok(/align-items:\s*flex-start/.test(itemsBlock), '.pc-me-items 需顶端对齐')
  assert.ok(/width:\s*100%/.test(itemsBlock), '.pc-me-items 宽度需占满')
  const rowBlock = css.slice(css.indexOf('.pc-me-progress-row {'), css.indexOf('.pc-me-progress {'))
  assert.ok(rowBlock.indexOf('flex: 0 0 100%') < 0 && rowBlock.indexOf('flex-basis') < 0, '进度行不应再依赖 flex-basis 换行')
  assert.ok(/width:\s*100%/.test(rowBlock), '进度行宽度需占满')
  assert.ok(/white-space:\s*nowrap/.test(css.slice(css.indexOf('\n.pc-me-value {'), css.indexOf('\n.pc-me-value {') + 260)), '数值不换行')
  assert.ok(/white-space:\s*nowrap/.test(css.slice(css.indexOf('\n.pc-me-label {'), css.indexOf('\n.pc-me-label {') + 200)), '标签不换行')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 公开概览返回 awardScheme（5 档奖品，与结算同源）', testOverviewAwardScheme)
  await checkAsync('A2. 后台编辑活动文字 / 时间 / 每日票数：正确落库', testAdminUpdateContestTime)
  await checkAsync('A3. 后台编辑校验：格式 / 日期 / 起止先后 / 票数越界 全部 400', testAdminUpdateContestValidation)
  await checkAsync('A4. 清空截止日期 = 不限制（NULL）', testAdminUpdateContestClearTime)
  await checkAsync('A5. 后台编辑活动封面：自定义/站内路径落库、清空恢复默认、概览带出 coverUrl', testAdminUpdateContestCover)
  console.log('\nphoto-contest-polish: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
