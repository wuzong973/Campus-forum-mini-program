/**
 * 「后台更新了版本说明，更新公告页也要跟着变」回归（无需数据库 / 无需真机）
 *
 * 背景（2026-11-06）：更新公告页 pkg-feature/pages/announcements 的三条卡片是硬编码在
 * 页面 data 里的，与后台「配置 → 更新说明」（system_content type='app_version_notes'）
 * 没有任何连接 —— 运营在后台发新版，更新弹窗会变，公告页永远不变。
 * 现在公告页改读 GET /config/app-version-list（启用条目全量），后台没配置时回退硬编码兜底。
 *
 * 覆盖：
 *   A. 服务端出口：条目全量、排序与弹窗一致、notes 解析收口一处、弹窗 .env 兜底未被改坏
 *   B. 前端接线（用 vm 跑真实页面代码）：条目映射、编号、版本号归一、后台零条目时保留兜底
 *      （接口失败也走同一条兜底路径 —— utils/api 已把它退化成空数组，见 D 段）
 *   C. 模板与样式：三节点渲染 + wx:key + 多行必需 white-space
 *   D. utils/api：地址、公开只读、静默、失败退空数组
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const readServer = (p) => fs.readFileSync(path.join(ROOT, 'server', p), 'utf8')

let testCount = 0
const asyncTasks = []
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
// 异步用例必须排队后统一 await：否则失败只成为 unhandled rejection，退出码仍是 0
function checkAsync(fn, message) {
  asyncTasks.push(Promise.resolve().then(fn).then(
    () => { testCount++; console.log('PASS:', message) },
    (err) => { console.error('FAILED:', message || err.message); process.exitCode = 1 }
  ))
}

const PAGE = 'pkg-feature/pages/announcements/index.js'

// 用 vm 跑页面真实代码：Page 收配置，require 只桩掉 utils/{api,request,qr}
// （2026-11-24 起公告页多了管理员「排序/修改/删除」与图片长按识别，故多两个依赖）
function loadPage(getNotes, opts) {
  let options = null
  const userInfo = (opts && opts.userInfo) || { id: 1, role: 'user' }
  const calls = []
  const sandbox = {
    Page: (o) => { options = o },
    require: (p) => {
      assert.ok(/utils\/(api|request|qr)$/.test(p), '公告页只应依赖 utils/api、utils/request、utils/qr，实际依赖：' + p)
      if (/utils\/api$/.test(p)) return { getAppVersionNotes: getNotes }
      if (/utils\/request$/.test(p)) {
        return {
          put: (url, data) => { calls.push(['put', url, data]); return Promise.resolve(null) },
          del: (url) => { calls.push(['del', url]); return Promise.resolve(null) },
        }
      }
      return { recognize: (url, urls, o) => calls.push(['qr', url, o && o.save]) }
    },
    module: { exports: {} },
    console,
    getApp: () => ({ globalData: { userInfo } }),
    wx: {
      getStorageSync: () => '',
      showToast: () => {},
      showLoading: () => {},
      hideLoading: () => {},
      showActionSheet: () => {},
      showModal: () => {},
      navigateTo: (o) => calls.push(['nav', o && o.url]),
      previewImage: (o) => calls.push(['preview', o && o.current]),
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(read(PAGE), sandbox)
  assert.ok(options && typeof options.onLoad === 'function', '公告页必须有 onLoad 拉取入口')
  options._calls = calls
  return options
}

function runOnLoad(options) {
  const applied = []
  const page = Object.assign({}, options, {
    setData: (patch) => { applied.push(patch); Object.assign(page.data, patch) },
  })
  return Promise.resolve(page.onLoad()).then(() => ({ page, applied }))
}

// ===== A. 服务端出口 =====
check(() => {
  const ctrl = readServer('controllers/configController.js')
  assert.ok(/exports\.appVersionList\s*=\s*async/.test(ctrl), 'appVersionList 控制器存在')
  assert.ok((ctrl.match(/type = 'app_version_notes' AND status = 1/g) || []).length >= 2,
    '弹窗与公告都只取启用条目（两处口径必须一致）')
  assert.ok((ctrl.match(/ORDER BY sort_order, id DESC/g) || []).length >= 2,
    '公告列表与弹窗共用同一排序（最新在前），否则两页会各说一套')
  assert.ok(/function versionNoteFromRow/.test(ctrl),
    'notes 解析必须收口在 versionNoteFromRow：两处各写一遍迟早分叉')
  // 2026-11-24：上限 20 → 50（历史公告全部保留在列表里，不再只留最近几条）
  assert.ok(/LIMIT 50/.test(ctrl), '公告列表要有条数上限（50），避免无限增长拖慢页面')
  // 运营在后台常把整段说明一次贴进来，不拆行就会渲染成一长句
  assert.ok(/typeof meta\.notes === 'string'/.test(ctrl),
    'notes 写成整段文本时按行拆分（公告页逐行编号依赖它）')
}, 'A1. configController：条目全量出口 + 与弹窗共用排序/解析')

check(() => {
  const ctrl = readServer('controllers/configController.js')
  // 弹窗行为不能被这次重构改掉：仍只取最新一条，仍有 .env 兜底
  assert.ok(/APP_RELEASE_DATE/.test(ctrl) && /APP_RELEASE_NOTES/.test(ctrl), '弹窗保留 .env 发布日期/说明兜底')
  assert.ok(/LIMIT 1/.test(ctrl), '弹窗仍只取最新一条')
  assert.ok(/if \(meta\.notes\.length\) notes = meta\.notes/.test(ctrl),
    '后台没写说明时不得用空数组覆盖 .env 兜底（否则弹窗条目会凭空消失）')
  const routes = readServer('routes/configRoutes.js')
  assert.ok(/router\.get\('\/app-version-list', controller\.appVersionList\)/.test(routes),
    'GET /config/app-version-list 已注册')
  assert.ok(!/app-version-list[^,]*,\s*auth[,)]/.test(routes),
    '公告页对未登录用户也开放，该路由不得挂 auth')
}, 'A2. 弹窗旧行为未回退 + 新路由公开只读')

// ===== B. 前端接线（真实页面代码） =====
const TWO_ENTRIES = [
  { version: '6.17.1', releasedAt: '2026-08-15', notes: ['热帖可以查看本月本周本年等', '对隐藏和删除做了加强', '热度排序大幅优化'] },
  { version: 'v6.16.0', releasedAt: '', notes: ['新增意见(必回)公开'] },
]

checkAsync(() => {
  const options = loadPage(() => Promise.resolve(TWO_ENTRIES))
  const fallbackCount = options.data.notices.length
  return runOnLoad(options).then(({ page, applied }) => {
    // 2026-11-24 起 onLoad 还会写一次 isAdmin，这里只数「写 notices」的那次
    const noticePatches = applied.filter((p) => p && p.notices)
    assert.strictEqual(noticePatches.length, 1, '拉到条目后应只 setData 一次（notices 只写一次）')
    const cards = page.data.notices
    assert.strictEqual(cards.length, 2, '两条后台条目 → 两张卡片（历史全保留）')
    assert.strictEqual(cards[0].version, '2026-08-15', '标签位显示发布日期')
    assert.strictEqual(cards[0].title, 'v6.17.1', '标题位显示版本号')
    assert.strictEqual(cards[1].title, 'v6.16.0', '版本号已带 v 前缀时不重复加')
    assert.strictEqual(cards[1].version, '最新', '没填发布日期时标签退回「最新」')
    assert.strictEqual(cards[0].content,
      '1. 热帖可以查看本月本周本年等\n2. 对隐藏和删除做了加强\n3. 热度排序大幅优化',
      '说明逐行编号，与更新弹窗同款编号')
    assert.ok(cards[0].content.indexOf('\n') > 0, '多行必须用真实换行拼接（配合 white-space: pre-line）')
    assert.ok(cards.every((item) => item.id !== undefined), '卡片必须带 id 供 wx:key 使用')
    assert.strictEqual(fallbackCount, 3, '初始态应先渲染兜底三条，避免白屏')
  })
}, 'B1. 后台条目 → 卡片：日期/版本号/编号说明映射正确')

checkAsync(() => {
  const options = loadPage(() => Promise.resolve([]))
  const before = options.data.notices
  return runOnLoad(options).then(({ page, applied }) => {
    const noticePatches = applied.filter((p) => p && p.notices)
    assert.strictEqual(noticePatches.length, 0, '后台没配置时不应覆盖页面内容')
    assert.strictEqual(page.data.notices, before, '空列表 → 保留兜底卡片（页面不空）')
    assert.ok(page.data.notices.length >= 3, '兜底卡片至少三条')
  })
}, 'B2. 后台零条目：保留兜底，不出空白页')

checkAsync(() => {
  const options = loadPage(() => Promise.resolve([{ version: '1.0.0', releasedAt: '2026-11-06', notes: [] }]))
  return runOnLoad(options).then(({ page }) => {
    assert.ok(page.data.notices[0].content.length > 0, '条目只有版本号没写说明时也要有文案，不能渲染空卡片')
  })
}, 'B3. 条目缺说明：给出占位文案')

// ===== C. 模板与样式 =====
check(() => {
  const wxml = read('pkg-feature/pages/announcements/index.wxml')
  assert.ok(/wx:for="\{\{notices\}\}" wx:key="id"/.test(wxml), '列表按 id 作 key（后台允许重复版本号）')
  assert.ok(/item\.version/.test(wxml) && /item\.title/.test(wxml) && /item\.content/.test(wxml),
    '标签/标题/正文三节点都要在，少一个卡片就缺一层信息')
  assert.ok(/anim-stagger/.test(wxml) && /--i:/.test(wxml), '入场交错动画保留')
}, 'C1. 模板：三节点 + wx:key + 入场动画')

check(() => {
  const wxss = read('pkg-feature/pages/announcements/index.wxss')
  // 选择器会先命中合并声明（`.head-title, ... , .notice-content { display: block }`），
  // 所以取全部 .notice-content 规则再判断，而不是取第一条
  const rules = wxss.match(/\.notice-content\s*\{[^}]*\}/g) || []
  assert.ok(rules.length >= 1, '找不到 .notice-content 样式')
  assert.ok(rules.some((rule) => /white-space:\s*pre-line/.test(rule)),
    '正文是多行 \\n 拼接的字符串，不写 pre-line 会挤成一行')
}, 'C2. 样式：正文 white-space: pre-line（多行必需）')

// ===== D. utils/api =====
check(() => {
  const api = read('utils/api.js')
  const fn = api.match(/function getAppVersionNotes\(\)[\s\S]*?\n\}/)
  assert.ok(fn, 'utils/api.js 缺少 getAppVersionNotes')
  assert.ok(/\/config\/app-version-list/.test(fn[0]), '指向新出口 /config/app-version-list')
  assert.ok(/\.get\("\/config\/app-version-list", \{\}, false/.test(fn[0]),
    '公开只读：needAuth 必须为 false（未登录用户也看得到更新公告）')
  assert.ok(/silent: true/.test(fn[0]), '静默失败：公告页有兜底，不该弹「加载失败」')
  assert.ok(/catch\(\(\) => \[\]\)/.test(fn[0]), '失败退化为空数组，交给页面兜底分支')
  assert.ok(/getAppVersionNotes,/.test(api), 'getAppVersionNotes 必须导出')
}, 'D. utils/api：地址、公开、静默、失败退空、已导出')

// ===== E. 发布日期格式（2026-11-24 用户截图：弹窗版本号下面显示「Tue Nov 24」）=====
// 根因：mysql2 的 DATETIME 默认返回 Date 对象，`String(date).slice(0,10)` 取到的是
// 英文星期 + 月份，不是 YYYY-MM-DD。
checkAsync(() => {
  const POOL_PATH = require.resolve('../config/pool')
  const fakePool = {
    async query() {
      return [[{
        id: 40,
        title: '1.40',
        sort_order: 0,
        body: JSON.stringify({
          releasedAt: '',
          notes: ['新增：课程表支持单双周'],
          images: ['https://payun01.cn/uploads/a.jpg', '/uploads/relative.jpg', 'javascript:alert(1)'],
        }),
        updated_at: new Date('2026-11-24T08:26:57Z')
      }]]
    }
  }
  require.cache[POOL_PATH] = { id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: fakePool }
  const controller = require('../controllers/configController')
  const res = {
    locals: {},
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
  return controller.appVersion({ query: {} }, res).then(() => {
    const data = res.body && res.body.data
    assert.ok(data, '接口应返回数据：' + JSON.stringify(res.body))
    assert.match(String(data.releasedAt), /^\d{4}-\d{2}-\d{2}$/,
      '发布日期必须是 YYYY-MM-DD（实际：' + data.releasedAt + '）')
    assert.deepStrictEqual(data.notes, ['新增：课程表支持单双周'], '说明按行下发')
    // 公告配图：只留 https（相对路径与 javascript: 一律丢弃），最多 3 张
    assert.deepStrictEqual(data.images, ['https://payun01.cn/uploads/a.jpg'],
      '公告配图只下发 https 地址（实际：' + JSON.stringify(data.images) + '）')
  })
}, 'E1. 发布日期按 YYYY-MM-DD 下发 + 公告配图过滤')

// ===== F. 2026-11-24：公告配图 + 管理员「···」（排序/修改/删除，仅管理员可见）=====
checkAsync(() => {
  const items = [{ id: 11, version: '1.41', releasedAt: '2026-11-24', sortOrder: 0, notes: ['新增：x'], images: ['https://payun01.cn/uploads/a.jpg'] }]
  const options = loadPage(() => Promise.resolve(items))
  return runOnLoad(options).then(({ page }) => {
    const card = page.data.notices[0]
    assert.deepStrictEqual(card.images, ['https://payun01.cn/uploads/a.jpg'], '公告配图要透传到卡片')
    assert.strictEqual(card.noticeId, 11, '卡片要带真实公告 id（管理员的排序/修改/删除都靠它）')
    assert.strictEqual(card.sortOrder, 0, '卡片要带 sortOrder（排序按钮用）')
  })
}, 'F1. 配图与公告 id 透传到卡片')

checkAsync(() => {
  const roles = ['super_admin', 'content_admin', 'operator']
  return roles.reduce((chain, role) => chain.then(() => {
    const options = loadPage(() => Promise.resolve([{ id: 1, version: '1.0', notes: ['a'] }]), { userInfo: { id: 9, role } })
    return runOnLoad(options).then(({ page }) => {
      assert.strictEqual(page.data.isAdmin, true, role + ' 有 config.manage，应看得到「···」（否则与后端 403 不一致）')
    })
  }), Promise.resolve()).then(() => {
    // 普通用户看不到
    const options = loadPage(() => Promise.resolve([{ id: 1, version: '1.0', notes: ['a'] }]), { userInfo: { id: 9, role: 'user' } })
    return runOnLoad(options).then(({ page }) => {
      assert.strictEqual(page.data.isAdmin, false, '普通用户不得看到「···」')
    })
  })
}, 'F2. 管理员识别（与后端 config.manage 权限一致）')

checkAsync(() => {
  const items = [
    { id: 21, version: '1.41', releasedAt: '2026-11-24', sortOrder: 0, notes: ['a'] },
    { id: 22, version: '1.40', releasedAt: '2026-11-23', sortOrder: 0, notes: ['b'] },
  ]
  const options = loadPage(() => Promise.resolve(items))
  return runOnLoad(options).then(({ page }) => page.moveNotice(1, -1).then(() => {
    const puts = options._calls.filter((c) => c[0] === 'put')
    // 整体重排：22 本来就是 0（不变），只有 21 需要改成 1
    assert.strictEqual(puts.length, 1, '只提交真正变化的那条')
    assert.strictEqual(puts[0][1], '/admin/content/21', '改的是被跨过那条')
    assert.strictEqual(puts[0][2].sortOrder, 1, '它要挪到 1，上移才真的生效（两条都是 0 时互换等于没动）')
  }))
}, 'F3. 上移：sort_order 重复时整体重排')

checkAsync(() => {
  const items = [
    { id: 31, version: '1.43', releasedAt: '2026-11-24', sortOrder: 0, notes: ['a'] },
    { id: 32, version: '1.42', releasedAt: '2026-11-23', sortOrder: 1, notes: ['b'] },
    { id: 33, version: '1.41', releasedAt: '2026-11-22', sortOrder: 2, notes: ['c'] },
  ]
  const options = loadPage(() => Promise.resolve(items))
  return runOnLoad(options).then(({ page }) => page.pinNotice(2).then(() => {
    const puts = options._calls.filter((c) => c[0] === 'put')
    // 置顶后顺序：33, 31, 32 → sort_order 0, 1, 2（其余两条相对顺序不变，整体顺移一位）
    assert.strictEqual(puts.length, 3, '三条的 sort_order 都要重排')
    assert.strictEqual(puts[0][1], '/admin/content/33', '先落置顶那条')
    assert.strictEqual(puts[0][2].sortOrder, 0, '置顶的排到 0')
    assert.deepStrictEqual(
      puts.slice(1).map((p) => [p[1], p[2].sortOrder]),
      [['/admin/content/31', 1], ['/admin/content/32', 2]],
      '其余保持原相对顺序（31 仍在 32 之前）'
    )
  }))
}, 'F5. 置顶：提到第一位，其余相对顺序不变')

check(() => {
  const wxml = read('pkg-feature/pages/announcements/index.wxml')
  assert.ok(/wx:if="\{\{isAdmin && item\.noticeId\}\}"/.test(wxml),
    '「···」必须只在管理员且有真实 id 时渲染（普通用户看不到）')
  // 必须 catchtap：否则点「···」会冒泡成「点卡片」
  assert.ok(/catchtap="onNoticeMore"/.test(wxml), '「···」要绑点击处理（catchtap 防冒泡）')
  assert.ok(/class="notice-images"/.test(wxml) && /bindlongpress="onImageLongPress"/.test(wxml),
    '公告配图要能点开看大图、长按识别/保存')
  const page = read(PAGE)
  assert.ok(/itemList: \['置顶', '上移', '下移', '修改', '删除'\]/.test(page),
    '「···」菜单要有置顶（管理员把某条提到第一位）')
  assert.ok(/pinNotice\(/.test(page), '置顶处理函数要存在')
  assert.ok(/qr\.recognize\(url, urls, \{ save: true \}\)/.test(page), '长按菜单要带「保存图片」')
  assert.ok(/\/admin\/content\//.test(page), '排序/删除走后台内容接口')
  assert.ok(/scope=content&type=app_version_notes&id=/.test(page), '「修改」跳后台编辑页（带 id）')
}, 'F4. 模板与接口接线')

Promise.all(asyncTasks).then(() => {
  console.log(testCount + ' tests passed.')
  if (process.exitCode) process.exit(process.exitCode)
})
