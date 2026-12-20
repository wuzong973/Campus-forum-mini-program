/**
 * 校园摄影大赛 · 管理后台作品列表（2026-12-17）
 *
 * 需求：
 *   1) 管理后台「校园摄影 → 参赛作品」每件作品展示全部图片（3-6 张），不再只显示一张封面；
 *      封面 / 缩略图 / 「大图」均点进大图预览，可左右滑动看完整图集
 *   2) 下面的作品列表默认按票数排序（票数最高在前）
 *
 * A. 服务端行为：adminEntries 返回 imageUrls（images JSON 解析，旧数据回退单张 image_url）
 * B. 静态护栏：后台 WXML/JS/WXSS + 默认排序与排序标签顺序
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
function record(sql, params) { calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] }) }
function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub('../config/pool', {
  async query(sql, params) {
    record(sql, params)
    return handler(String(sql), params || [])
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
function matchRoute(routes) {
  return (sql) => {
    const flat = sql.replace(/\s+/g, ' ')
    for (const key of Object.keys(routes)) {
      if (flat.indexOf(key) >= 0) return routes[key]
    }
    throw new Error('未预期的 SQL: ' + flat.slice(0, 140))
  }
}
function contestRow() {
  return {
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 9, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, award_scheme: null, status: 1, settled_at: null
  }
}

// A1. adminEntries：多图作品返回完整 imageUrls（images JSON，第一张为封面）；旧数据 / 坏数据回退单张 image_url
async function testAdminEntriesImageUrls() {
  const urls = ['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg', 'https://cdn.example.com/3.jpg']
  const single = 'https://cdn.example.com/legacy.jpg'
  const base = {
    participant_id: 3, user_id: 8, description: '', status: 1, audit_note: '', audited_at: null,
    comment_count: 0, created_at: '2026-12-17 10:00:00', display_name: '小张', nick_name: '张同学',
    avatar_url: '', award_level: 0, rank_no: 0, report_count: 0
  }
  const replies = matchRoute({
    'FROM photo_contest WHERE id = ?': [[contestRow()], []],
    'SELECT COUNT(*) AS total': [[{ total: 3 }], []],
    'SELECT e.id, e.participant_id': [[
      Object.assign({}, base, { id: 5, entry_no: 5, title: '多图', image_url: urls[0], images: JSON.stringify(urls), vote_count: 30 }),
      Object.assign({}, base, { id: 6, entry_no: 6, title: '旧数据单图', image_url: single, images: null, vote_count: 2, avatar_url: '/assets/avatar2/1 (39).jpg' }),
      Object.assign({}, base, { id: 7, entry_no: 7, title: '坏 JSON', image_url: single, images: '{not-json', vote_count: 1 })
    ], []]
  })
  handler = (sql) => replies(sql)
  calls.length = 0
  const res = makeRes()
  await controller.adminEntries({ query: { page: '1', pageSize: '30', sort: 'hot' } }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const list = res.body.data.list
  assert.deepStrictEqual(list[0].imageUrls, urls, '多图作品应返回完整 imageUrls')
  assert.strictEqual(list[0].imageUrl, urls[0], '封面仍取 image_url（第一张）')
  assert.deepStrictEqual(list[1].imageUrls, [single], '无 images 列的旧数据回退单张封面')
  assert.deepStrictEqual(list[2].imageUrls, [single], 'images 非法 JSON 时回退单张封面')
  // 原作者头像：旧版 `/assets/avatar2/1 (39).jpg` 路径归一化为现行 avatar_39.jpg（否则真机渲染空白）
  assert.strictEqual(list[1].author.avatarUrl, '/assets/avatar2/avatar_39.jpg', '作者头像应过 normalizeLegacyAvatarUrl')
  assert.strictEqual(list[0].author.avatarUrl, '', '无头像时保持空串（前端走首字兜底）')
  // 排序：默认按票数（hot）降序 SQL
  const listSql = calls.filter((c) => c.sql.indexOf('SELECT e.id, e.participant_id') >= 0).pop()
  assert.ok(listSql.sql.indexOf('e.images') >= 0, 'adminEntries 查询需带 e.images 列')
  assert.ok(listSql.sql.indexOf('ORDER BY e.vote_count DESC, e.id DESC') >= 0, 'sort=hot 应按票数降序')
}

// ======================= 静态护栏 =======================
check('B1. 后台作品行展示全部图片：封面张数角标 + 其余缩略图 + 共 N 张提示', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  ;[
    'contest-entry-cover',
    'contest-entry-img',
    'contest-entry-img-num',
    '{{item.imageUrls.length}} 张',
    'contest-entry-gallery',
    'contest-entry-subimg',
    'wx:for="{{item.imageUrls}}"',
    'class="row-sub contest-entry-imgs-tip"',
    '共 {{item.imageUrls.length}} 张图片',
    'data-id="{{item.id}}" data-index="0" bindtap="previewContestImage"',
    'data-id="{{item.id}}" data-index="{{imgIndex}}" bindtap="previewContestImage"'
  ].forEach((s) => assert.ok(wxml.indexOf(s) >= 0, 'admin/index.wxml 缺 ' + s))
  // 缩略图只列封面之外的图片（imgIndex > 0），封面不会被重复渲染两遍
  const galleryStart = wxml.indexOf('contest-entry-gallery')
  const galleryBlock = wxml.slice(galleryStart, wxml.indexOf('contest-entry-imgs-tip', galleryStart))
  assert.ok(galleryBlock.indexOf('wx:if="{{imgIndex > 0}}"') >= 0, '缩略图区应跳过第 0 张（封面）')
  assert.ok(wxml.indexOf('data-url="{{item.imageUrl}}" bindtap="previewContestImage"') < 0, '旧单图 data-url 调用应已移除')
  const css = read('pkg-admin/admin/index.wxss')
  ;[
    '.contest-entry-cover {', '.contest-entry-img {', '.contest-entry-img-num {',
    '.contest-entry-gallery {', '.contest-entry-subimg {', '.contest-entry-imgs-tip {'
  ].forEach((s) => assert.ok(css.indexOf(s) >= 0, 'admin/index.wxss 缺 ' + s))
})

check('B2. 大图预览：按作品 id 取全部 imageUrls，data-index 定位当前图，可左右滑看完整图集', () => {
  const js = read('pkg-admin/admin/index.js')
  const start = js.indexOf('previewContestImage(e) {')
  assert.ok(start >= 0, '缺 previewContestImage')
  const body = js.slice(start, js.indexOf('// 作品审核：下架', start))
  ;[
    'Number(ds.id)',
    'contestEntries || []).find((row) => Number(row.id) === id)',
    'entry.imageUrls.slice()',
    'Number(ds.index) || 0',
    'wx.previewImage({ urls, current, showmenu: true })'
  ].forEach((s) => assert.ok(body.indexOf(s) >= 0, 'previewContestImage 缺 ' + s))
  // loadContest 回填 imageUrls（接口未带 / 空数组时用封面兜底）
  const mapStart = js.indexOf('const rows = ((res && res.list) || []).map((row) => {')
  assert.ok(mapStart >= 0, 'loadContest 作品映射应存在')
  const mapBlock = js.slice(mapStart, mapStart + 1800)
  assert.ok(mapBlock.indexOf('Array.isArray(row.imageUrls)') >= 0 && mapBlock.indexOf('imageUrls,') >= 0, 'loadContest 需回填 imageUrls')
})

check('B3. 作品列表默认按票数排序：contestSort 默认 hot，「票数最高」标签排在最前', () => {
  const js = read('pkg-admin/admin/index.js')
  assert.ok(js.indexOf("contestSort: 'hot'") >= 0, 'contestSort 默认应为 hot（票数最高）')
  assert.ok(js.indexOf("contestSort: 'latest'") < 0, '不应再把最新发布作为默认排序')
  const wxml = read('pkg-admin/admin/index.wxml')
  const hotAt = wxml.indexOf('data-sort="hot" bindtap="chooseContestSort">票数最高')
  const latestAt = wxml.indexOf('data-sort="latest" bindtap="chooseContestSort">最新发布')
  const reportedAt = wxml.indexOf('data-sort="reported" bindtap="chooseContestSort">举报最多')
  assert.ok(hotAt >= 0 && latestAt > hotAt && reportedAt > latestAt, '排序标签顺序应为 票数最高 → 最新发布 → 举报最多')
  assert.ok(wxml.indexOf("class=\"contest-status-btn {{contestSort === 'hot' ? 'active' : ''}}\" data-sort=\"hot\"") >= 0, '「票数最高」应为默认高亮')
  // 服务端映射含 imageUrls
  const ctrl = readServer('controllers/contestController.js')
  assert.ok(ctrl.indexOf('imageUrls: parseEntryImages(row.images, row.image_url)') >= 0, '服务端需返回 imageUrls')
  assert.ok(ctrl.indexOf('e.image_url, e.images,') >= 0, 'adminEntries SQL 需带 e.images')
})

check('B4. 右侧信息区排版：标题省略 + 徽标固定 / 原作者头像在参赛号右侧 + 用户编号靠右 / 票数胶囊 + 时间不拆行 / 操作只剩 下架·恢复', () => {
  const wxml = read('pkg-admin/admin/index.wxml')
  ;[
    'contest-entry-head', 'contest-entry-title', 'contest-entry-badges',
    'contest-entry-meta', 'contest-entry-avatar', 'contest-entry-avatar--fallback',
    'item.author.avatarUrl', 'contest-entry-no', 'contest-entry-author', 'contest-entry-uid',
    'contest-entry-stats', 'contest-entry-stat contest-entry-stat--vote', 'contest-entry-stat-num', 'contest-entry-stat-label',
    'contest-entry-time', 'contest-entry-desc', 'contest-entry-audit',
    'contest-entry-act', 'contest-entry-act--danger', 'contest-entry-act--restore'
  ].forEach((s) => assert.ok(wxml.indexOf(s) >= 0, 'admin/index.wxml 缺新排版标记 ' + s))
  // 原作者头像需在参赛号（序号）右侧、展示昵称左侧
  const metaStart = wxml.indexOf('contest-entry-meta')
  const metaBlock = wxml.slice(metaStart, wxml.indexOf('contest-entry-stats', metaStart))
  const noPos = metaBlock.indexOf('contest-entry-no')
  const avatarPos = metaBlock.indexOf('contest-entry-avatar')
  assert.ok(noPos >= 0 && avatarPos > noPos, '原作者头像应在参赛号（序号）右侧')
  assert.ok(metaBlock.indexOf('item.author.nickName') > metaBlock.indexOf('contest-entry-avatar'), '原作者头像应在昵称左侧')
  assert.ok(metaBlock.indexOf('contest-entry-uid') > metaBlock.indexOf('item.author.nickName'), '用户编号应在昵称之后靠右')
  assert.ok(metaBlock.indexOf("item.author.nickName ? item.author.nickName[0] : '影'") >= 0, '无头像时用昵称首字兜底')
  // 旧的单行「No.xxx · 昵称（用户 #x）」与整段兜底文本行已拆分
  assert.ok(wxml.indexOf('No.{{item.entryNoText}} · {{item.author.nickName}}') < 0, '作者行应已拆分为参赛号牌 + 昵称 + 用户编号')
  assert.ok(wxml.indexOf('· 发布于 {{item.createdAtText}}') < 0, '发布时间应独立成段靠右显示，不再拼在票数后')
  // 「被举报 N 次」仍保留（ops B5 口径），且仍在数据行内
  const statsStart = wxml.indexOf('contest-entry-stats')
  const statsBlock = wxml.slice(statsStart, wxml.indexOf('contest-entry-desc', statsStart))
  assert.ok(statsBlock.indexOf('被举报 {{item.reportCount}} 次') >= 0, '举报标签应位于数据行')
  // 作品行不再显示评论数 / 评论管理入口（面板与按钮一并移除）
  const rowStart = wxml.indexOf('wx:for="{{contestEntries}}"')
  const rowBlock = wxml.slice(rowStart, wxml.indexOf('</checkbox-group>', rowStart))
  ;['commentCount', 'commentCount || 0', 'contestCommentEntryId', 'openContestComments'].forEach((s) => {
    assert.ok(rowBlock.indexOf(s) < 0, '作品行不应再展示评论数 / 评论入口：' + s)
  })
  assert.ok(statsBlock.indexOf('>评论<') < 0, '数据行不应再出现评论胶囊')
  assert.ok(wxml.indexOf('contestCommentEntryId') < 0 && wxml.indexOf('openContestComments') < 0, '作品评论管理面板 / 入口应整体移除')
  // 操作只剩 下架/恢复 一枚胶囊（收进标题右侧徽标组，不再独占右侧空列）；不再有「评论」「大图」
  const headStart = wxml.indexOf('contest-entry-head')
  const headBlock = wxml.slice(headStart, wxml.indexOf('contest-entry-meta', headStart))
  assert.ok(headBlock.indexOf('bindtap="toggleContestEntry"') >= 0, '下架/恢复应位于标题右侧徽标组')
  assert.strictEqual((rowBlock.match(/class="contest-entry-act /g) || []).length, 1, '作品行应只有 1 个操作按钮（下架/恢复）')
  assert.ok(wxml.indexOf('contest-entry-actions') < 0, '右侧独立操作列已取消（改收进标题行，避免右侧留白）')
  ;['openContestComments', 'previewContestImage', 'contest-entry-act--link', '收起评论', '>大图<'].forEach((s) => {
    assert.ok(headBlock.indexOf(s) < 0, '标题操作区不应再有：' + s)
  })
  assert.ok(rowBlock.indexOf('bindtap="previewContestImage"') >= 0, '点封面 / 缩略图仍需能预览大图')

  const css = read('pkg-admin/admin/index.wxss')
  ;[
    '.contest-entry-head {', '.contest-entry-title {', '.contest-entry-badges {',
    '.contest-entry-meta {', '.contest-entry-avatar {', '.contest-entry-avatar--fallback {',
    '.contest-entry-no {', '.contest-entry-author {', '.contest-entry-uid {',
    '.contest-entry-stats {', '.contest-entry-stat {', '.contest-entry-stat-num {', '.contest-entry-stat-label {',
    '.contest-entry-stat--vote {', '.contest-entry-time {', '.contest-entry-desc {', '.contest-entry-audit {',
    '.contest-entry-act {', '.contest-entry-act--danger {', '.contest-entry-act--restore {'
  ].forEach((s) => assert.ok(css.indexOf(s) >= 0, 'admin/index.wxss 缺新排版样式 ' + s))
  ;['.contest-entry-actions {', '.contest-entry-act--link {', '.contest-comment-row {', '.contest-comment-main {', '.contest-comment-del {'].forEach((s) => {
    assert.ok(css.indexOf(s) < 0, 'admin/index.wxss 应清理已移除入口的样式：' + s)
  })
  const blockOf = (sel) => { const i = css.indexOf(sel); return i < 0 ? '' : css.slice(i, css.indexOf('}', i) + 1) }
  assert.ok(/border-radius:\s*50%/.test(blockOf('.contest-entry-avatar {')), '原作者头像需为圆形')
  assert.ok(/width:\s*44rpx/.test(blockOf('.contest-entry-avatar {')), '头像缩小到 44rpx，便于与序号同一行排布')
  assert.ok(/flex-wrap:\s*nowrap/.test(blockOf('.contest-entry-meta {')), '作者信息行不换行（避免用户编号掉到下一行产生右侧空白）')
  assert.ok(/margin-left:\s*auto/.test(blockOf('.contest-entry-uid {')), '用户编号靠右对齐，与时间右边缘对齐')
  assert.ok(/-webkit-line-clamp:\s*2/.test(blockOf('.contest-entry-title {')), '标题最多 2 行省略')
  assert.ok(/white-space:\s*nowrap/.test(blockOf('.contest-entry-time {')), '发布时间整段不拆行')
  assert.ok(/margin-left:\s*auto/.test(blockOf('.contest-entry-time {')), '发布时间靠右')
  assert.ok(/white-space:\s*nowrap/.test(blockOf('.contest-entry-badges .chat-apply-status {')), '状态徽标不换行')
  assert.ok(/#2e6bff/.test(blockOf('.contest-entry-stat--vote .contest-entry-stat-num {')), '票数胶囊主色强调')
  assert.ok(/height:\s*44rpx/.test(blockOf('.contest-entry-act {')) && /padding:\s*0 16rpx/.test(blockOf('.contest-entry-act {')), '操作按钮收进标题行作小胶囊')
  assert.ok(/background:\s*#eef4ff/.test(blockOf('.contest-entry-stat--vote {')), '票数胶囊浅蓝底')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. adminEntries：多图作品返回完整 imageUrls，旧数据回退单张封面，hot 按票数降序', testAdminEntriesImageUrls)
  console.log('\nphoto-contest-admin-images: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
