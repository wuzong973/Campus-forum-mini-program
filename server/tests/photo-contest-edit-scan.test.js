/**
 * 校园摄影大赛 · 第三轮完善（2026-12-17）
 *
 * 一、作者编辑作品：详情页「···」新增「编辑」；仅可改标题、说明，图片不可更改（前端编辑页 + 服务端 PUT /contest/entry/:id）
 * 二、扫码直达作品详情：小程序码 page 直接带 ?id=<entryId>；旧码落到活动首页时自动转跳作品详情
 * 三、海报页排版：一屏完整展示（等比缩放预览 + 底部操作按钮固定可见 + 点击放大预览）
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
    id: 1, title: '校园摄影大赛', subtitle: '', intro: '',
    entry_open_at: null, entry_close_at: null, vote_open_at: null, vote_close_at: null,
    next_entry_no: 2, daily_vote_limit: 10, max_entries_per_user: 1,
    award_quota: null, status: 1, settled_at: null
  }, over || {})
}
function entryRow(over) {
  return Object.assign({
    id: 21, contest_id: 1, user_id: 9, entry_no: 1, title: '旧标题', description: '旧说明',
    image_url: 'https://cdn.example.com/old.jpg', status: 1, vote_count: 3,
    like_count: 1, favorite_count: 0, created_at: '2026-12-16 10:00:00'
  }, over || {})
}

// A1. 作者编辑作品：仅更新标题 / 说明（image_url 不参与 SQL），返回更新后的作品
async function testUpdateEntrySuccess() {
  let current = entryRow()
  handler = (sql, params) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    if (sql.indexOf('SELECT id, status FROM photo_contest_entry WHERE id = ? AND user_id = ? AND contest_id = ?') >= 0) {
      return [current.user_id === params[1] ? [{ id: current.id, status: current.status }] : [], []]
    }
    if (sql.indexOf('UPDATE photo_contest_entry SET title = ?, description = ? WHERE id = ? AND user_id = ?') >= 0) {
      current = Object.assign({}, current, { title: params[0], description: params[1] })
      return [{ affectedRows: 1 }, []]
    }
    if (sql.indexOf('SELECT * FROM photo_contest_entry WHERE id = ?') >= 0) return [[Object.assign({}, current)], []]
    throw new Error('未预期 SQL: ' + sql.slice(0, 140))
  }
  calls.length = 0
  const res = makeRes()
  await controller.updateEntry({
    userId: 9, params: { id: '21' }, body: { title: '  新标题  ', description: '  新说明  ' }
  }, res)
  assert.strictEqual(res.body.code, 200, JSON.stringify(res.body))
  const upd = calls.find((c) => c.sql.indexOf('UPDATE photo_contest_entry SET title = ?, description = ?') >= 0)
  assert.ok(upd, '应执行标题 / 说明更新')
  assert.deepStrictEqual(upd.params, ['新标题', '新说明', 21, 9])
  assert.ok(upd.sql.indexOf('image_url') < 0, '图片地址不可被修改（SQL 不应包含 image_url）')
  assert.strictEqual(res.body.data.entry.title, '新标题')
  assert.strictEqual(res.body.data.entry.description, '新说明')
  assert.strictEqual(res.body.data.entry.imageUrl, 'https://cdn.example.com/old.jpg')
}

// A2. 非作者编辑 → 404；已下架作品不可编辑 → 400
async function testUpdateEntryPermissions() {
  // 非作者
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    if (sql.indexOf('SELECT id, status FROM photo_contest_entry WHERE id = ? AND user_id = ? AND contest_id = ?') >= 0) return [[], []]
    throw new Error('非作者不应执行写库: ' + sql.slice(0, 100))
  }
  let res = makeRes()
  await controller.updateEntry({ userId: 10, params: { id: '21' }, body: { title: '改别人的' } }, res)
  assert.strictEqual(res.body.code, 404)

  // 已下架（status=2）
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) return [[contestRow()], []]
    if (sql.indexOf('SELECT id, status FROM photo_contest_entry WHERE id = ? AND user_id = ? AND contest_id = ?') >= 0) {
      return [[{ id: 21, status: 2 }], []]
    }
    throw new Error('已下架作品不应执行写库: ' + sql.slice(0, 100))
  }
  res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: '21' }, body: { title: '改下架作品' } }, res)
  assert.strictEqual(res.body.code, 400)
}

// A3. 非投稿时间不可编辑；标题必填 / 超长、说明超长全部 400
async function testUpdateEntryValidation() {
  handler = (sql) => {
    if (sql.indexOf('SELECT * FROM photo_contest WHERE id = ?') >= 0) {
      return [[contestRow({ entry_close_at: '2020-01-01 00:00:00' })], []]
    }
    throw new Error('校验失败不应继续查询: ' + sql.slice(0, 100))
  }
  let res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: '21' }, body: { title: '标题' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('不在投稿时间') >= 0, res.body.message)

  handler = () => { throw new Error('参数校验失败不应触达数据库') }
  res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: '21' }, body: { title: '   ' } }, res)
  assert.strictEqual(res.body.code, 400)
  assert.ok(res.body.message.indexOf('请填写作品标题') >= 0)

  res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: '21' }, body: { title: '一'.repeat(21) } }, res)
  assert.strictEqual(res.body.code, 400)

  res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: '21' }, body: { title: '正常标题', description: '字'.repeat(201) } }, res)
  assert.strictEqual(res.body.code, 400)

  res = makeRes()
  await controller.updateEntry({ userId: 9, params: { id: 'abc' }, body: { title: '标题' } }, res)
  assert.strictEqual(res.body.code, 400)
}

// ======================= 静态护栏 =======================
check('B1. 详情页「···」：作者菜单新增「编辑」，跳转编辑页（仅改标题、说明）', () => {
  const detailJs = read('pkg-feature/pages/photo-contest/detail.js')
  const start = detailJs.indexOf('onEntryMoreTap() {')
  const body = detailJs.slice(start, detailJs.indexOf('goEntryEdit() {', start))
  assert.ok(start >= 0, '缺 onEntryMoreTap')
  assert.ok(body.indexOf("itemList: ['编辑', '分享至朋友', '删除']") >= 0, '菜单需加上「编辑」')
  assert.ok(body.indexOf('res.tapIndex === 0) this.goEntryEdit()') >= 0, '第一项「编辑」跳编辑页')
  assert.ok(body.indexOf('res.tapIndex === 1) this.goEntryPoster()') >= 0)
  assert.ok(body.indexOf('res.tapIndex === 2) this.onDeleteMine()') >= 0)
  assert.ok(detailJs.indexOf('goEntryEdit() {') >= 0)
  assert.ok(detailJs.indexOf("wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/edit?id=' + entry.id })") >= 0)

  const routes = read('server/routes/contestRoutes.js')
  assert.ok(routes.indexOf("router.put('/entry/:id', auth, contentSecurity, contestController.attachEntryContest, contestController.updateEntry)") >= 0, '缺编辑作品路由')
  const ctrl = readServer('controllers/contestController.js')
  assert.ok(ctrl.indexOf('exports.updateEntry =') >= 0)
  assert.ok(ctrl.indexOf("SET title = ?, description = ? WHERE id = ? AND user_id = ?") >= 0, '仅允许改标题与说明')
  assert.ok(ctrl.indexOf('exports.updateEntry') < ctrl.indexOf('exports.removeEntry'), 'updateEntry 应在 removeEntry 之前')
  const api = read('utils/api.js')
  assert.ok(api.indexOf('function updateContestEntry(entryId, data)') >= 0 && api.indexOf('/contest/entry/" + entryId') >= 0)
  assert.ok(api.indexOf('  updateContestEntry,') >= 0, 'api.js 需导出 updateContestEntry')
})

check('B2. 编辑页四件套：图片锁定不可改，标题/说明可编辑并保存', () => {
  ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
    assert.ok(fs.existsSync(path.join(ROOT, 'pkg-feature/pages/photo-contest/edit.' + ext)), '缺 edit.' + ext)
  })
  const wxml = read('pkg-feature/pages/photo-contest/edit.wxml')
  ;['pe-page', '图片不可修改', 'pe-lock', 'bindinput="onTitleInput"', 'bindinput="onDescInput"',
    'bindtap="onSave"', 'bindtap="onCancel"', 'pe-btn--hover', '<update-dialog', 'TITLE_MAX', 'DESC_MAX'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'edit.wxml 缺 ' + s)
  })
  // 图片只展示不可选择：不出现选图 / 上传能力
  ;['chooseMedia', 'chooseImage', 'onPickImage', 'uploadImages'].forEach((s) => {
    assert.ok(wxml.indexOf(s) < 0, 'edit.wxml 不应提供更换图片入口：' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/edit.js')
  ;['const TITLE_MAX = 20', 'const DESC_MAX = 200', 'api.getContestEntry(id)', 'entry.isMine',
    'api.updateContestEntry(this.data.entryId, { title, description })', '请填写作品标题', '只能编辑自己的作品'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'edit.js 缺 ' + s)
  })
  ;['chooseMedia', 'chooseImage', 'uploadImages'].forEach((s) => {
    assert.ok(js.indexOf(s) < 0, 'edit.js 不应提供更换图片能力：' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/edit.wxss')
  ;['.pe-page {', '.pe-page', '.pe-card {', '.pe-cover-wrap {', '.pe-lock {', '.pe-cover-tip {', '.pe-label-row {',
    '.pe-input {', '.pe-textarea {', '.pe-actions {', '.pe-btn {', '.pe-btn--primary {', '.pe-btn--hover {', '.pe-placeholder {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'edit.wxss 缺 ' + s))
  const hoverBlock = css.slice(css.indexOf('.pe-btn--hover {'), css.indexOf('.pe-btn--hover {') + 120)
  assert.ok(/scale\(0\.96\)/.test(hoverBlock), '按钮按压需 scale(0.96)')
  const app = JSON.parse(read('app.json'))
  const feature = (app.subPackages || []).find((p) => p.root === 'pkg-feature')
  assert.ok(feature.pages.indexOf('pages/photo-contest/edit') >= 0, 'app.json 未注册编辑页')
  const pageList = require(path.join(ROOT, 'utils/page-list.js'))
  assert.ok(pageList.EXCLUDED['/pkg-feature/pages/photo-contest/edit'], 'page-list EXCLUDED 未登记编辑页')
})

check('B3. 扫码直达作品详情：page 纯路径 + scene=id；详情页解析 scene；后台唤起/旧码落到活动首页都兜底转跳详情', () => {
  const wxacode = readServer('controllers/wxacodeController.js')
  // 微信 getwxacodeunlimit 的 page 带 query 会报 41030 invalid page，只能纯路径 + scene
  assert.ok(wxacode.indexOf('page: "pkg-feature/pages/photo-contest/detail"') >= 0, 'page 用纯路径')
  assert.ok(wxacode.indexOf('?id=') < 0 || wxacode.indexOf('page: `pkg-feature/pages/photo-contest/detail') < 0, 'page 不应带 query')
  assert.ok(wxacode.indexOf('scene: `id=${entryId}`') >= 0, '作品 id 走 scene')
  assert.ok(wxacode.indexOf('wxacode-contest-entry-detail-v3-') >= 0, '缓存 key 需升到 v3')
  // 作品海报码只允许落到作品详情页（获奖公示海报码有自己的 contestAwardWxacode，指向活动页）
  const entryWxacodeBlock = wxacode.slice(wxacode.indexOf('exports.entryWxacode'), wxacode.indexOf('exports.contestAwardWxacode'))
  assert.ok(entryWxacodeBlock.indexOf('photo-contest/index') < 0, '作品码不应再落到活动首页')

  // 小程序已在后台时扫码：微信只触发 App.onShow 不切页，app.js 需兜底跳到作品详情
  const appJs = read('app.js')
  ;['this._justLaunched = true', 'if (this._justLaunched) this._justLaunched = false',
    'else if (typeof wx.getEnterOptionsSync === \'function\') this.handleContestEntryScan(wx.getEnterOptionsSync())',
    'handleContestEntryScan(options)', "const m = scene.match(/(?:^|&)id=(\\d+)/)",
    "const url = '/pkg-feature/pages/photo-contest/detail?id=' + entryId", "this._lastContestEntryScan = ''"].forEach((s) => {
    assert.ok(appJs.indexOf(s) >= 0, 'app.js 缺 ' + s)
  })
  const scanStart = appJs.indexOf('handleContestEntryScan(options) {')
  const scanBody = appJs.slice(scanStart, scanStart + 1600)
  assert.ok(scanBody.indexOf('decodeURIComponent') >= 0, 'scene 需兼容 URL 编码')
  assert.ok(scanBody.indexOf('wx.navigateTo({ url })') >= 0, '从任意页面扫码都跳到作品详情')
  assert.ok(scanBody.indexOf("cur.route === 'pkg-feature/pages/photo-contest/detail' && curId === entryId") >= 0, '已在目标作品页时不重复跳')
  assert.ok(scanBody.indexOf('wx.redirectTo({ url })') >= 0, '已在其他作品详情页时替换为该作品')

  const indexJs = read('pkg-feature/pages/photo-contest/index.js')
  const start = indexJs.indexOf('onLoad(options) {')
  const body = indexJs.slice(start, indexJs.indexOf('\n  },', start))
  assert.ok(start >= 0, '活动页 onLoad 需接收 options')
  assert.ok(body.indexOf('options.scene') >= 0 && body.indexOf("scene.match(/(?:^|&)id=(\\d+)/)") >= 0, '活动页需解析 scene=id=xx')
  assert.ok(body.indexOf("wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + sceneEntryId })") >= 0, '旧码落到活动首页需自动转跳详情页')
  assert.ok(body.indexOf('this.loadOverview()') > body.indexOf('wx.redirectTo'), '转跳后不应再加载活动首页数据')

  const detailJs = read('pkg-feature/pages/photo-contest/detail.js')
  assert.ok(detailJs.indexOf('Number(options && options.id) || 0') >= 0, '详情页需直接支持 ?id=')
})

check('B4. 海报页一屏排版：等比缩放完整显示、按钮固定可见；放大查看用原生 wx.previewImage（与微信图片预览样式一致）', () => {
  const wxml = read('pkg-feature/pages/photo-contest/poster.wxml')
  ;['pc-poster-stage', 'pc-poster-container', 'previewW', 'previewH', 'mode="aspectFit"',
    'bindtap="onPreviewPoster"', 'show-menu-by-longpress="{{true}}"', 'pc-poster-actions', 'pc-poster-tip',
    'pc-poster-btns', 'bindtap="onSharePosterImage"', 'bindtap="onSaveToAlbum"', 'pc-poster-btn--hover'].forEach((s) => {
    assert.ok(wxml.indexOf(s) >= 0, 'poster.wxml 缺 ' + s)
  })
  // 主页保持一屏缩略图（不用 widthFix 撑高）；不再自建放大弹层，放大交给微信原生图片预览
  assert.ok(wxml.indexOf('mode="widthFix"') < 0, '主页面缩略图不能用 widthFix 撑高页面')
  ;['pc-poster-preview', '<scroll-view', 'bindtap="closePosterPreview"'].forEach((s) => {
    assert.ok(wxml.indexOf(s) < 0, '海报页不应再保留自定义放大弹层标记：' + s)
  })
  const js = read('pkg-feature/pages/photo-contest/poster.js')
  ;['previewW: 0', 'previewH: 0', 'this._winW', 'this._winH', 'computePreviewSize(canvasW, canvasH)',
    'const scale = Math.min(maxW / canvasW, maxH / canvasH)', 'previewW: preview.w', 'previewH: preview.h',
    'onPreviewPoster()', 'wx.previewImage', 'current: this.data.posterTempPath', 'urls: [this.data.posterTempPath]',
    'showmenu: true'].forEach((s) => {
    assert.ok(js.indexOf(s) >= 0, 'poster.js 缺 ' + s)
  })
  ;['previewVisible', 'zoomW', 'closePosterPreview'].forEach((s) => {
    assert.ok(js.indexOf(s) < 0, 'poster.js 不应再保留自定义放大弹层逻辑：' + s)
  })
  const css = read('pkg-feature/pages/photo-contest/poster.wxss')
  ;['.pc-poster-page {', '.pc-poster-stage {', '.pc-poster-container {', '.pc-poster-image {',
    '.pc-poster-actions {', '.pc-poster-tip {', '.pc-poster-btns {', '.pc-poster-btn {', '.pc-poster-btn--primary {', '.pc-poster-btn--hover {']
    .forEach((s) => assert.ok(css.indexOf(s) >= 0, 'poster.wxss 缺 ' + s))
  assert.ok(css.indexOf('.pc-poster-preview') < 0, 'poster.wxss 应清理自定义放大弹层样式')
  const pageBlock = css.slice(css.indexOf('.pc-poster-page {'), css.indexOf('.pc-poster-stage {'))
  assert.ok(/height:\s*100vh/.test(pageBlock) && /overflow:\s*hidden/.test(pageBlock), '海报页需固定一屏高度（不滚动裁切）')
  const stageBlock = css.slice(css.indexOf('.pc-poster-stage {'), css.indexOf('.pc-poster-container {'))
  assert.ok(/flex:\s*1/.test(stageBlock) && /min-height:\s*0/.test(stageBlock), '海报舞台需占满剩余空间并居中')
  const btnBlock = css.slice(css.indexOf('.pc-poster-btn {'), css.indexOf('.pc-poster-btn--primary {'))
  assert.ok(/flex:\s*1/.test(btnBlock), '底部两个操作按钮一行并排')
  const hoverBlock = css.slice(css.indexOf('.pc-poster-btn--hover {'), css.indexOf('.pc-poster-btn--hover {') + 120)
  assert.ok(/scale\(0\.96\)/.test(hoverBlock), '按钮按压需 scale(0.96)')
})

// ======================= 执行 =======================
;(async () => {
  await checkAsync('A1. 作者编辑作品：仅更新标题 / 说明（image_url 不参与）', testUpdateEntrySuccess)
  await checkAsync('A2. 非作者 404 / 已下架作品 400', testUpdateEntryPermissions)
  await checkAsync('A3. 非投稿时间 / 标题必填与超长 / 说明超长 / 非法 id 全部 400', testUpdateEntryValidation)
  console.log('\nphoto-contest-edit-scan: ' + passed + ' tests passed.')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
