/**
 * 「更新说明」弹窗：**每个页面都能触发**，且内容没变不重复弹（2026-11-24 用户要求）
 *
 * 背景：此前弹窗只挂在首页（pages/index 的 JS），用户从其它页面进来看不到任何提示；
 * 且它只在「微信下载完新包、等重启」时才触发 —— 后台改文案不发包，永远不会弹。
 *
 * 现在的口径：
 *   1) 每个页面 wxml 都挂一个 <update-dialog auto />（组件全局注册，页面零 JS）；
 *   2) 组件在 pageLifetimes.show 时调 checkNotesUpdate()；
 *   3) 工具层按「说明内容 + 发布日期」的指纹去重：内容变了才弹，相同内容永不重复；
 *   4) 「新包待重启」弹窗开着时不叠说明弹窗（restartPromptActive）。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let testCount = 0
function check(fn, message) {
  try {
    fn()
    testCount++
    console.log('PASS:', message)
  } catch (err) {
    console.error('FAILED:', message || err.message)
    throw err
  }
}

// 页面目录：pages/ 与 pkg-*/（排除 components 子目录）
function pageWxmls() {
  const out = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'components' || name === 'node_modules' || name === 'miniprogram_npm') continue
      const full = path.join(dir, name)
      const st = fs.statSync(full)
      if (st.isDirectory()) walk(full)
      else if (name.endsWith('.wxml')) out.push(full)
    }
  }
  for (const name of fs.readdirSync(ROOT)) {
    if (name !== 'pages' && !name.startsWith('pkg-')) continue
    const full = path.join(ROOT, name)
    if (fs.statSync(full).isDirectory()) walk(full)
  }
  return out
}

// 旧路径转发壳（帖子详情/发帖/热榜已迁 pkg-post）：主包里只做一次 redirectTo，
// 不挂更新弹窗 —— 否则会在跳转前闪一下提示，且这个壳不该再下载任何组件。
const LEGACY_REDIRECT_PAGES = [
  path.join('pages', 'post-detail', 'index.wxml'),
  path.join('pages', 'post-publish', 'index.wxml'),
  path.join('pages', 'hot-rank', 'index.wxml')
]

const PAGES = pageWxmls().filter((file) => LEGACY_REDIRECT_PAGES.indexOf(path.relative(ROOT, file)) === -1)

check(() => {
  assert.ok(PAGES.length >= 70, '页面数量异常（' + PAGES.length + '），判据可能失效')
}, 'A0. 扫描到全部页面 wxml（' + PAGES.length + ' 个）')

check(() => {
  const missing = PAGES
    .filter((file) => read(path.relative(ROOT, file)).indexOf('<update-dialog') === -1)
    .map((file) => path.relative(ROOT, file))
  assert.deepStrictEqual(missing, [], '以下页面没有挂更新说明弹窗（用户在这些页面看不到提示）：\n  ' + missing.join('\n  '))
}, 'A1. 每个页面都挂了 <update-dialog>')

check(() => {
  const appJson = JSON.parse(read('app.json'))
  const map = appJson.usingComponents || {}
  assert.strictEqual(map['update-dialog'], '/components/update-dialog/index',
    'app.json 必须全局注册 update-dialog，否则页面要各自写 usingComponents（80 个页面必然漏）')
}, 'A2. app.json 全局注册组件')

check(() => {
  const js = read('components/update-dialog/index.js')
  assert.ok(/auto:\s*\{\s*type:\s*Boolean/.test(js), '组件要有 auto 属性（自动模式开关）')
  assert.ok(/pageLifetimes:\s*\{[\s\S]{0,200}show\(\)/.test(js), '自动检查必须挂在 pageLifetimes.show（每次页面显示都触发）')
  assert.ok(/checkNotesUpdate\(/.test(js), '组件要调用 checkNotesUpdate')
  assert.ok(/markNotesSeen\(/.test(js), '关闭时要记录已读指纹，否则同一内容会反复弹')
  assert.ok(/autoVisible/.test(js), '自动模式的显隐要独立于受控的 visible')
}, 'A3. 组件自动模式：pageLifetimes.show + 指纹已读')

check(() => {
  const wxml = read('components/update-dialog/index.wxml')
  assert.ok(/wx:if="\{\{visible \|\| autoVisible\}\}"/.test(wxml),
    '显隐条件必须兼容受控（visible）与自动（autoVisible）两种模式')
}, 'A4. 模板显隐兼容两种模式')

check(() => {
  const util = read('utils/version-update.js')
  assert.ok(/function checkNotesUpdate/.test(util), '工具层要有 checkNotesUpdate')
  assert.ok(/notesFingerprint/.test(util) && /hasSeenNotes/.test(util), '去重必须基于内容指纹')
  assert.ok(/restartPromptActive/.test(util), '「待重启」弹窗开着时不能叠说明弹窗')
  assert.ok(/INFO_CACHE_MS/.test(util), '随页面触发的检查要有短缓存，避免翻页翻出大量请求')
  // 只升不降：说明弹窗绝不能复用 app_update_dismissed（会吞掉重启提示）
  assert.ok(/NOTES_SEEN_STORAGE_KEY = 'app_notes_seen'/.test(util),
    '说明的已读指纹要单独一个 key，不能与 app_update_dismissed 混用')
}, 'A5. 工具层：指纹去重 + 独立存储 + 不叠弹窗')

check(() => {
  const indexJs = read('pages/index/index.js')
  assert.ok(/checkNotesUpdate\(/.test(indexJs), '首页仍要能弹（首次先查重启，再查说明）')
  const adminEdit = read('pkg-admin/admin/edit/index.js')
  assert.ok(/clearVersionInfoCache\(\)/.test(adminEdit),
    '后台保存「更新说明」后要清缓存，否则运营改完回首页还在缓存窗口内，以为没生效')
}, 'A6. 首页触发 + 后台保存后清缓存')

check(() => {
  const wxml = read('components/update-dialog/index.wxml')
  const wxss = read('components/update-dialog/index.wxss')
  // 2026-11-24 用户报障：公告配图（群二维码）只露半截，弹窗像没展示完。
  // 原因是 180rpx 固定高 + aspectFill 把图裁成了横条 —— 配图必须整体缩放、不裁切。
  assert.ok(/mode="aspectFit"/.test(wxml), '公告配图必须 aspectFit（整体缩放，不裁切）')
  assert.ok(!/mode="aspectFill"/.test(wxml), '公告配图不能用 aspectFill（会把二维码裁掉半截）')
  assert.ok(/\.update-image\{[^}]*height:\s*[\d.]+vh/.test(wxss), '配图要给固定展示区高度（vh 随屏幕自适应），否则长图会把按钮顶出屏幕')
  assert.ok(/\.update-body\{[^}]*max-height/.test(wxss), '说明+配图的可滚区域要有上限高度，否则大图会把按钮顶出屏幕')
  const bodyAt = wxml.indexOf('class="update-body"')
  const imagesAt = wxml.indexOf('class="update-images')
  assert.ok(bodyAt > -1 && imagesAt > bodyAt, '配图要放进 update-body 滚动区，才能随内容滚动')
}, 'A7. 公告配图完整展示 + 弹窗不超屏')

check(() => {
  const wxml = read('components/update-dialog/index.wxml')
  const wxss = read('components/update-dialog/index.wxss')
  const js = read('components/update-dialog/index.js')
  const qrUtil = read('utils/qr.js')
  // 2026-11-24 用户报障：点图放大后长按没有任何响应。
  // 微信自带查看器（wx.previewImage）的 showmenu 默认 false，自定义 longpress 也注入不进去，
  // 所以放大态必须是「弹窗内就地放大 + 自己的 bindlongpress」。
  assert.ok(!/wx\.previewImage\(/.test(js), '放大态不能交给 wx.previewImage（长按菜单由微信决定，注入不进去）')
  assert.ok(/zoomUrl/.test(js) && /onZoomLongPress/.test(js), '组件要有就地放大态与放大态长按处理器')
  assert.ok(/onZoomLongPress\([^)]*\)[\s\S]{0,200}qr\.recognize\([^)]*save:\s*true/.test(js), '放大态长按必须调 qr.recognize（与缩略图同一个菜单）')
  assert.ok(/class="update-zoom"/.test(wxml), '模板要有放大层')
  assert.ok(/class="update-zoom-img"[\s\S]{0,300}bindlongpress="onZoomLongPress"/.test(wxml), '放大层里的 <image> 必须挂 bindlongpress')
  assert.ok(/\.update-zoom\{[^}]*z-index/.test(wxss), '放大层要压过弹窗（父级 mask 之上）')
  // 「预览大图」那条仍走原生查看器，至少要打开长按菜单
  assert.ok(/wx\.previewImage\(\{[^}]*showmenu:\s*true/.test(qrUtil), 'qr.recognize 的「预览大图」要带 showmenu: true')
}, 'A8. 放大态长按可用（不走原生查看器）')

check(() => {
  const js = read('components/update-dialog/index.js')
  // 2026-11-24 用户截图报障：放大后自定义 tabBar 还浮在上面，提示文字被压住、也不像全屏。
  // 自定义 tabBar 由框架渲染在页面内容之上，z-index 盖不住 —— 只能临时整块隐藏（同 push-groups）。
  const openFn = (js.match(/onPreviewImage\(e\)\s*\{[\s\S]*?\n    \},/) || [''])[0]
  assert.ok(/setTabBarHidden\(true\)/.test(openFn), '打开放大态必须隐藏自定义 tabBar')
  const closeFn = (js.match(/closeZoom\(\)\s*\{[\s\S]*?\n    \},/) || [''])[0]
  assert.ok(/setTabBarHidden\(false\)/.test(closeFn), '关闭放大态必须恢复 tabBar')
  assert.ok(/detached\(\)\s*\{[\s\S]{0,120}setTabBarHidden\(false\)/.test(js), '组件销毁时兜底恢复 tabBar（否则那个 tab 页永久没有 tabBar）')
  assert.ok(/hide\(\)\s*\{[\s\S]{0,120}closeZoom\(\)/.test(js), '页面切走时要收起放大态并恢复 tabBar')
  assert.ok(/onCancel\(\)\s*\{[\s\S]{0,120}closeZoom\(\)/.test(js), '关闭弹窗要收起放大态')
  assert.ok(/onConfirm\(\)\s*\{[\s\S]{0,160}closeZoom\(\)/.test(js), '确认/重启也要收起放大态')
}, 'A9. 放大态隐藏自定义 tabBar + 恢复点齐全')

console.log(testCount + ' tests passed.')
