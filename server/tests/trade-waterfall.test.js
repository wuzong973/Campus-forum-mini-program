/**
 * 「校园交易」双列瀑布流卡片回归（无需数据库 / 无需真机）
 *
 * 背景（2026-11-06）：交易页原先直接复用论坛 post-card（单列长卡片），与运营给的
 * 参考图（双列商品卡：封面色块/首图 + 类型角标 + 地点标签 + 卖家与价格）完全不同版式。
 * 现在改用独立组件 components/trade-card，页面走双列网格。
 *
 * 覆盖：
 *   A. trade-card 组件：字段映射（封面/角标/地点/价格/卖家）、无图色块按 id 稳定取色、
 *      首图加载失败退回色块、面议态、删除/隐藏/举报沿用既有接口与事件契约
 *   B. 页面接线：组件注册、双列容器、分页条数、不再挂 post-card
 *   C. 样式：双列宽度口径（不用 flex gap，旧安卓 webview 不支持）
 *   E. 首页「校园交易」分类 tab：同一套双列卡片，其他分类保持帖子卡
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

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

const DIR = 'components/trade-card'

// 用 vm 跑组件真实代码：Component 收配置，wx/getApp 给最小桩
function loadComponent(userInfo) {
  let config = null
  const sandbox = {
    Component: (c) => { config = c },
    require: (p) => {
      assert.ok(/utils\/api$/.test(p), 'trade-card 应只依赖 utils/api，实际：' + p)
      return { deletePost: () => Promise.resolve(), markPostNotInterested: () => Promise.resolve(), reportPost: () => Promise.resolve() }
    },
    module: { exports: {} },
    console,
    getApp: () => ({ globalData: { userInfo: userInfo || {} } }),
    wx: {
      getStorageSync: () => userInfo || {},
      showToast: () => {},
      showModal: (o) => o.success && o.success({ confirm: true }),
      showActionSheet: (o) => o.success && o.success({ tapIndex: 0 }),
      navigateTo: () => {},
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(read(DIR + '/trade-card.js'), sandbox)
  assert.ok(config && config.observers && config.observers.post, 'trade-card 必须有 post observer 做字段派生')
  return config
}

// 跑一次 observer，返回它 setData 出来的视图字段
function render(config, post) {
  const view = Object.assign({}, config.data)
  const ctx = {
    data: view,
    setData: (patch) => Object.assign(view, patch),
    triggerEvent: () => {},
  }
  config.observers.post.call(ctx, post)
  return view
}

// ===== A. 组件视图派生 =====
check(() => {
  const config = loadComponent()
  const view = render(config, {
    id: 3, title: '', content: '出单车 有意私', tradeType: '求购', price: 8.8,
    campus: '南海北校区', nickName: '714^', avatarUrl: '/a.png', images: ['/cover.jpg', '/b.jpg'],
  })
  assert.strictEqual(view.coverImage, '/cover.jpg', '有图时封面取首图')
  assert.strictEqual(view.isBuy, true, '求购 → 橙角标分支')
  assert.strictEqual(view.typeLabel, '求购', '角标文案用交易类型')
  assert.strictEqual(view.place, '南海北校区', '地点标签取校区')
  assert.strictEqual(view.priceText, '8.8元', '价格保留小数：8.8 → 8.8元')
  assert.strictEqual(view.hasPrice, true, '有价 → 正常价样式')
  assert.strictEqual(view.nick, '714^', '卖家昵称（分身帖由服务端换成分身名，组件不特殊处理）')
  assert.strictEqual(view.avatar, '/a.png', '卖家头像')
  assert.strictEqual(view.title, '出单车 有意私', '交易帖常无标题，回退描述正文')
  assert.ok(/gradient/.test(view.coverStyle), '无图/有图都保留底色，图挂了不至于白块')
}, 'A1. 字段映射：首图 / 角标 / 地点 / 价格 / 卖家')

check(() => {
  const config = loadComponent()
  const noImage = render(config, { id: 4, content: '收乒乓球拍(南海北)', tradeType: '出售', price: null, campus: '' })
  assert.strictEqual(noImage.coverImage, '', '无图走文字色块')
  assert.strictEqual(noImage.coverText, '收乒乓球拍(南海北)', '色块上显示描述文字')
  assert.strictEqual(noImage.hasPrice, false, 'price 为 null → 面议态')
  assert.strictEqual(noImage.priceText, '面议', '面议文案')
  assert.strictEqual(noImage.isBuy, false, '出售 → 红角标分支')
  assert.strictEqual(noImage.place, '', '无校区时不渲染地点标签')
  const zero = render(config, { id: 5, content: '免费送出', price: 0 })
  assert.strictEqual(zero.priceText, '面议', '0 元不当作有效价格（发布页本就不允许 0）')
  const ten = render(config, { id: 6, content: '十元出', price: 10.0 })
  assert.strictEqual(ten.priceText, '10元', '整数价不带小数点')
  // 多行描述只取第一行（2026-11-08，与发布页「第一行默认为标题」规则一致）
  const multi = render(config, { id: 7, content: '出军训服155~160，\n女生，具体可谈，有意者私', price: null })
  assert.strictEqual(multi.coverText, '出军训服155~160，', '多行描述封面只显示第一行')
  assert.strictEqual(multi.title, '出军训服155~160，', '标题同样只取第一行')
  // 旧帖的 title 是 content 前 30 字的扁平截取（换行被吞）：必须优先从 content 取第一行
  const legacy = render(config, { id: 8, title: '出军训服155~160，女生，具体可谈，有意者私', content: '出军训服155~160，\n女生，具体可谈，有意者私', price: null })
  assert.strictEqual(legacy.coverText, '出军训服155~160，', '旧帖扁平 title 不能盖过 content 的第一行')
  // 描述为空（纯图帖）回退 title，再回退占位文案
  const emptyContent = render(config, { id: 9, title: '九成新台灯', content: '', price: 20 })
  assert.strictEqual(emptyContent.coverText, '九成新台灯', '无描述时回退 title')
}, 'A2. 无图 / 面议 / 价格格式 / 多行只取第一行')

check(() => {
  const src = read(DIR + '/trade-card.js')
  // 2026-11-08 用户要求：封面底色配色更多样，且每次刷新自动换色 —— observer 里随机取色。
  // 随机值无法断言具体颜色，改为断言「取自调色板 + 调色板足够丰富 + 确实走随机」。
  const paletteMatch = src.match(/const COVER_STYLES = \[([\s\S]*?)\]/)
  assert.ok(paletteMatch, 'COVER_STYLES 调色板必须存在')
  const palette = paletteMatch[1].match(/linear-gradient\([^)]*\)/g) || []
  assert.ok(palette.length >= 6, '调色板至少 6 种底色（颜色要多样）')
  const config = loadComponent()
  const a = render(config, { id: 2, content: 'x' }).coverStyle
  const b = render(config, { id: 3, content: 'x' }).coverStyle
  const a2 = render(config, { id: 12, content: 'x' }).coverStyle
  assert.ok(palette.indexOf(a) > -1 && palette.indexOf(b) > -1 && palette.indexOf(a2) > -1,
    '每次渲染的底色都必须取自调色板')
  assert.ok(/Math\.random\(\)\s*\*\s*COVER_STYLES\.length/.test(src),
    '取色必须走随机（每次刷新自动换色）')
}, 'A3. 封面底色：调色板丰富且每次刷新随机换色')

check(() => {
  const src = read(DIR + '/trade-card.js')
  assert.ok(/onCoverError\(\)\s*\{\s*this\.setData\(\{ coverImage: '' \}\)/.test(src),
    '首图加载失败要退回文字色块，否则封面区整块空白')
  const wxml = read(DIR + '/trade-card.wxml')
  assert.ok(/binderror="onCoverError"/.test(wxml), '封面 image 必须绑 binderror')
}, 'A4. 首图加载失败退回色块')

check(() => {
  const src = read(DIR + '/trade-card.js')
  // 与 post-card 同一套接口与事件契约，父页的摘除逻辑才能原样复用
  assert.ok(/api\.deletePost\(post\.id\)/.test(src) && /triggerEvent\('remove', \{ postId: post\.id \}\)/.test(src),
    '删除走 api.deletePost 并 triggerEvent remove')
  assert.ok(/api\.markPostNotInterested\(post\.id, true\)/.test(src) && /triggerEvent\('close', \{ postId: post\.id \}\)/.test(src),
    '隐藏走 markPostNotInterested 并 triggerEvent close')
  assert.ok(/api\.reportPost\(post\.id\)/.test(src), '举报入口保留（交易帖常有二维码，不能因为换卡片就丢掉举报）')
  // 2026-11-10：菜单首位新增「标记已售出 / 取消已售出」（仅帖主/管理员可见的分支内）
  assert.ok(/isAuthor \|\| isAdmin \? \[soldOption, '删除', '隐藏'\] : \['隐藏', '举报内容'\]/.test(src),
    '菜单按身份分支：本人/管理员可标记已售出与删除，其他人只能隐藏与举报')
}, 'A5. 删除 / 隐藏 / 举报沿用既有契约')

check(() => {
  const wxml = read(DIR + '/trade-card.wxml')
  assert.ok(/wx:if="\{\{canManage\}\}"/.test(wxml), '「···」入口仅本人/管理员可见（普通访客视角与参考图一致）')
  const src = read(DIR + '/trade-card.js')
  assert.ok(/canManage: isAdmin \|\| Number\(me\.id\) === Number\(post\.userId\)/.test(src),
    'canManage = 本人或内容管理员')
}, 'A6. 操作入口按身份收口')

// ===== B. 页面接线 =====
check(() => {
  const json = JSON.parse(read('pkg-feature/pages/trade/index.json'))
  const comps = json.usingComponents || {}
  assert.strictEqual(comps['trade-card'], '/components/trade-card/trade-card', '页面注册 trade-card')
  assert.ok(!comps['post-card'], '交易页不再挂 post-card（单列论坛卡片已被替换）')
  const wxml = read('pkg-feature/pages/trade/index.wxml')
  assert.ok(/<trade-card[\s\S]*?post="\{\{item\}\}"[\s\S]*?bind:close="onPostClose"[\s\S]*?bind:remove="onPostRemove"/.test(wxml),
    '卡片事件仍接回父页的摘除逻辑')
  assert.ok(/class="trade-grid"/.test(wxml) && /class="trade-cell anim-stagger"/.test(wxml), '双列容器 + 入场交错动画')
  assert.ok(/wx:for="\{\{posts\}\}" wx:key="id"/.test(wxml), '列表按 id 作 key')
}, 'B1. 页面注册与事件接线')

check(() => {
  const js = read('pkg-feature/pages/trade/index.js')
  assert.ok(/const PAGE_SIZE = 20/.test(js), '双列后分页提到 20 条')
  assert.ok(/CATEGORY = '校园交易'/.test(js), '数据源仍是 forum_post 的校园交易分类（不新建表）')
}, 'B2. 分页与数据源')

check(() => {
  // 栅格样式收在 app.wxss：首页交易 tab 与独立交易页共用同一份，不各写一套
  const wxss = read('app.wxss')
  const grid = (wxss.match(/\.trade-grid\s*\{[^}]*\}/) || [''])[0]
  const cell = (wxss.match(/\.trade-cell\s*\{[^}]*\}/) || [''])[0]
  assert.ok(/display:\s*flex/.test(grid) && /flex-wrap:\s*wrap/.test(grid) && /justify-content:\s*space-between/.test(grid),
    '双列用 flex + space-between')
  assert.ok(!/gap:/.test(grid), '不用 flex gap：旧安卓 webview 不生效会塌成一列')
  assert.ok(/width:\s*4[0-9](\.\d+)?%/.test(cell), '单元格宽度接近半屏')
}, 'B3. 双列样式口径')

check(() => {
  const card = read(DIR + '/trade-card.wxss')
  const title = (card.match(/\.tc-title\s*\{[^}]*\}/) || [''])[0]
  // 2026-11-08 用户要求：标题只显示一行（描述第一行规则）——高度仍写死，卡片等高不随文案长短错位
  assert.ok(/-webkit-line-clamp:\s*1/.test(title) && /display:\s*-webkit-box/.test(title),
    '标题单行截断（第一行规则）')
  assert.ok(/height:\s*44rpx/.test(title), '标题高度写死 44rpx，保证双列卡片等高')
  const cover = (card.match(/\.tc-cover\s*\{[^}]*\}/) || [''])[0]
  assert.ok(/padding-bottom:\s*100%/.test(cover), '封面用 1:1 占位，图片与色块共用同一高度')
}, 'B4. 卡片样式：标题单行截断 + 封面等比')

// ===== E. 首页「校园交易」分类 tab 同款双列 =====
check(() => {
  const json = JSON.parse(read('pages/index/index.json'))
  assert.strictEqual((json.usingComponents || {})['trade-card'], '/components/trade-card/trade-card',
    '首页必须注册 trade-card（主包页面不能引分包组件，所以组件留在主包）')
  const wxml = read('pages/index/index.wxml')
  assert.ok(/wx:if="\{\{isTradeCategory\}\}"[\s\S]*?class="trade-grid"/.test(wxml),
    '首页交易分类走双列栅格')
  assert.ok(/<trade-card[\s\S]*?post="\{\{item\}\}"[\s\S]*?bind:close="onPostClose"[\s\S]*?bind:remove="onPostRemove"/.test(wxml),
    '首页交易卡片接回父页的隐藏/删除摘除逻辑')
  assert.ok(/wx:else[\s\S]*?<post-card/.test(wxml), '其余分类仍是帖子卡，不能被双列分支吃掉')
}, 'E1. 首页：交易 tab 双列、其他 tab 保持帖子卡')

check(() => {
  const js = read('pages/index/index.js')
  assert.ok(/isTradeCategory: false/.test(js), 'data 里要有 isTradeCategory 初始值')
  assert.ok(/const isTradeCategory = (?:this\.data\.categories\[index\]|name) === '校园交易'/.test(js),
    '切 tab 时按分类名判定，不能写死下标（tab 顺序会变）')
  assert.ok(/skeleton: !isHotCategory && !isPhotoCategory/.test(js),
    '热榜/摄影分类不显示帖子骨架屏')
  assert.ok(/isHotCategory,\s*isTradeCategory,\s*isPhotoCategory/.test(js),
    'isTradeCategory 必须与 isHotCategory 一起 setData，漏一个就会停在旧分类的版式')
}, 'E2. 首页：分类判定与状态写入在位')

console.log(testCount + ' tests passed.')
