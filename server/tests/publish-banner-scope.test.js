/**
 * 发布横幅「双区域隔离」回归（无需数据库）
 *
 * 需求（2026-11-24）：后台「配置 → 发布横幅」要能分别编辑
 *   ①「发布帖子」页顶部横幅  ②「发布跑腿」页顶部横幅
 * 两者配置/内容各自独立保存与生效，改一处不能影响另一处。
 *
 * 实现口径：
 *   - 数据层拆成两个 type：publish_banner_post / publish_banner_errand（旧 publish_banner 仅留作历史备份）；
 *   - /config/home 分别下发 publishBanners / errandPublishBanners；
 *   - 后台列表按 publishBannerScope 切换请求的 type，新增/编辑都带当前区域 type。
 *
 * 这里做双层护栏：
 *   1) 行为层：顶掉 pool 后调真实的 configController.home，断言两份列表互不串数据；
 *      旧类型只在「新类型完全没有记录」时作为升级兜底，不能反过来覆盖新配置。
 *   2) 静态层：钉死服务端类型白名单 / 迁移 / 管理端区域切换 / 两个页面各读各的字段，
 *      防止以后有人把某一侧改回共享的 publishBanners。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SERVER_ROOT = path.resolve(__dirname, '..')
const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..')

// ===== 1. 行为层：桩 pool =====
let currentRows = []
const fakePool = {
  async query() { return [currentRows, []] }
}

function stub(rel, exportsValue) {
  const resolved = require.resolve(rel)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue }
}
stub(path.join(SERVER_ROOT, 'config/pool'), fakePool)

const configController = require(path.join(SERVER_ROOT, 'controllers/configController'))

async function callHome() {
  let captured = null
  const res = {
    locals: {},
    json(body) { captured = body.data },
    status() { return res }
  }
  await configController.home({}, res)
  return captured
}

function row(id, type, title, body = '{}') {
  return { id, type, title, body, sortOrder: 0 }
}

async function run() {
  // 1.1 两个发布页新类型各读各的（旧池即使还有启用记录也不参与）；接单大厅横幅独立
  currentRows = [
    row(1, 'publish_banner_post', '帖子页横幅A'),
    row(2, 'publish_banner_post', '帖子页横幅B'),
    row(3, 'publish_banner_errand', '跑腿页横幅'),
    row(4, 'publish_banner', '旧共享横幅'),
    row(6, 'hall_banner', '大厅横幅', '{"style":"blue","icon":"！警示","image":"https://cdn.example.com/hall.png","link":"/pages/index/index","textColor":"#ffffff"}')
  ]
  let data = await callHome()
  assert.deepStrictEqual(data.publishBanners.map((b) => b.text), ['帖子页横幅A', '帖子页横幅B'], '帖子页只取自己的两条')
  assert.deepStrictEqual(data.errandPublishBanners.map((b) => b.text), ['跑腿页横幅'], '跑腿页只取自己的一条')
  assert.deepStrictEqual(data.hallBanners.map((b) => b.text), ['大厅横幅'], '接单大厅只取 hall_banner')
  // 接单大厅横幅的配图/标签/链接/颜色必须原样下发（后台编辑的三类内容：文案、图片、链接）
  assert.strictEqual(data.hallBanners[0].icon, '！警示', '大厅横幅左侧标签丢失')
  assert.strictEqual(data.hallBanners[0].image, 'https://cdn.example.com/hall.png', '大厅横幅配图丢失')
  assert.strictEqual(data.hallBanners[0].link, '/pages/index/index', '大厅横幅跳转链接丢失')
  assert.strictEqual(data.hallBanners[0].textColor, '#ffffff', '大厅横幅文字颜色丢失')

  // 1.2 改跑腿页不影响帖子页：删除/替换跑腿配置后，帖子侧输出不变
  currentRows = [
    row(1, 'publish_banner_post', '帖子页横幅A'),
    row(2, 'publish_banner_post', '帖子页横幅B'),
    row(5, 'publish_banner_errand', '跑腿页新横幅')
  ]
  data = await callHome()
  assert.deepStrictEqual(data.publishBanners.map((b) => b.text), ['帖子页横幅A', '帖子页横幅B'], '改跑腿侧不能影响帖子侧')
  assert.deepStrictEqual(data.errandPublishBanners.map((b) => b.text), ['跑腿页新横幅'], '跑腿侧读到自己新配置')
  assert.deepStrictEqual(data.hallBanners, [], '大厅未配置时必须为空（由端上回退内置警示条）')

  // 1.3 升级兜底：两个新类型都没有记录时，两页回退旧共享池（保证升级瞬间不空白）；
  //     接单大厅没有历史池，必须保持空，不能把旧发布横幅串进大厅
  currentRows = [row(4, 'publish_banner', '旧共享横幅')]
  data = await callHome()
  assert.deepStrictEqual(data.publishBanners.map((b) => b.text), ['旧共享横幅'], '新类型未迁移时帖子页回退旧池')
  assert.deepStrictEqual(data.errandPublishBanners.map((b) => b.text), ['旧共享横幅'], '新类型未迁移时跑腿页回退旧池')
  assert.deepStrictEqual(data.hallBanners, [], '接单大厅不得回退旧发布池')

  // 1.4 只有一侧有新配置时，另一侧才允许回退；已配置一侧不能被旧池污染
  currentRows = [
    row(1, 'publish_banner_post', '帖子页横幅A'),
    row(4, 'publish_banner', '旧共享横幅')
  ]
  data = await callHome()
  assert.deepStrictEqual(data.publishBanners.map((b) => b.text), ['帖子页横幅A'], '已配置侧必须忽略旧池')
  assert.deepStrictEqual(data.errandPublishBanners.map((b) => b.text), ['旧共享横幅'], '未配置侧回退旧池')

  // ===== 2. 静态层 =====
  const read = (rel) => fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8')

  const adminController = read('server/controllers/adminController.js')
  assert.match(adminController, /publish_banner_post/, '服务端内容类型白名单缺少「发布帖子横幅」')
  assert.match(adminController, /publish_banner_errand/, '服务端内容类型白名单缺少「发布跑腿横幅」')
  assert.match(adminController, /hall_banner/, '服务端内容类型白名单缺少「接单大厅横幅」')

  const config = read('server/controllers/configController.js')
  assert.match(config, /publish_banner_post[\s\S]{0,200}publish_banner_errand|publish_banner_errand[\s\S]{0,200}publish_banner_post/, 'home 查询必须同时包含两个新类型')
  assert.match(config, /errandPublishBanners/, 'home 必须下发 errandPublishBanners')
  assert.match(config, /hallBanners/, 'home 必须下发 hallBanners')
  assert.match(config, /function pickPublishBanners/, '缺少新类型→旧池的升级兜底函数')

  const migrations = read('server/utils/migrations.js')
  assert.match(migrations, /async function migratePublishBannerScopes/, '缺少发布横幅拆分迁移')
  assert.match(migrations, /INSERT INTO system_content[\s\S]{0,200}WHERE type = 'publish_banner'/, '迁移必须复制旧池数据')
  assert.match(migrations, /UPDATE system_content SET status = 0 WHERE type = 'publish_banner'/, '迁移后必须停用旧共享池')

  const adminJs = read('pkg-admin/admin/index.js')
  assert.match(adminJs, /publishBannerScope: 'post'/, '后台缺少发布横幅区域状态')
  assert.match(adminJs, /publishBannerType\(\)/, '后台缺少区域→type 映射方法')
  assert.match(adminJs, /contentRequestType\(\)/, '后台加载列表必须走区域映射后的 type')
  assert.match(adminJs, /publish_banner_errand/, '后台缺少跑腿区域 type')

  const adminWxml = read('pkg-admin/admin/index.wxml')
  assert.match(adminWxml, /data-scope="post"[\s\S]{0,200}发布帖子横幅/, '后台缺少「发布帖子横幅」区域入口')
  assert.match(adminWxml, /data-scope="errand"[\s\S]{0,200}发布跑腿横幅/, '后台缺少「发布跑腿横幅」区域入口')
  assert.match(adminWxml, /data-scope="hall"[\s\S]{0,200}接单大厅横幅/, '后台缺少「接单大厅横幅」区域入口')

  const editWxml = read('pkg-admin/admin/edit/index.wxml')
  assert.match(editWxml, /publish_banner_post/, '编辑页表单未覆盖「发布帖子横幅」类型')
  assert.match(editWxml, /publish_banner_errand/, '编辑页表单未覆盖「发布跑腿横幅」类型')
  assert.match(editWxml, /hall_banner/, '编辑页表单未覆盖「接单大厅横幅」类型')
  assert.match(editWxml, /data-key="image"/, '接单大厅横幅缺少配图上传字段')

  const meta = read('pkg-admin/utils/admin-edit-meta.js')
  assert.match(meta, /publish_banner_post: \{/, '编辑页元数据缺少发布帖子横幅')
  assert.match(meta, /publish_banner_errand: \{/, '编辑页元数据缺少发布跑腿横幅')
  assert.match(meta, /hall_banner: \{/, '编辑页元数据缺少接单大厅横幅')

  const postPublish = read('pkg-post/pages/post-publish/index.js')
  assert.match(postPublish, /config\.publishBanners/, '发布帖子页必须读 publishBanners')
  assert.doesNotMatch(postPublish, /errandPublishBanners/, '发布帖子页不能读跑腿横幅')

  const errandPublish = read('pages/errand-publish/index.js')
  assert.match(errandPublish, /config\.errandPublishBanners/, '发布跑腿页必须读 errandPublishBanners')
  assert.doesNotMatch(errandPublish, /config\.publishBanners/, '发布跑腿页不能再读共享/帖子横幅')

  const api = read('utils/api.js')
  assert.match(api, /errandPublishBanners: \(d && d\.errandPublishBanners\)/, 'api.getHomeConfig 缺少跑腿横幅字段')
  assert.match(api, /hallBanners: \(d && d\.hallBanners\)/, 'api.getHomeConfig 缺少接单大厅横幅字段')
  assert.match(api, /concat\(\(d && d\.errandPublishBanners\) \|\| \[\]\)/, '横幅详情必须同时检索两套发布页列表')

  const hallPage = read('pages/errand/index.js')
  assert.match(hallPage, /config\.hallBanners/, '接单大厅必须读取 hallBanners')
  assert.match(hallPage, /onHallBannerTap/, '接单大厅横幅缺少点击处理')
  assert.match(hallPage, /onCloseHallBanner/, '接单大厅横幅缺少关闭处理')
  const hallWxml = read('pages/errand/index.wxml')
  assert.match(hallWxml, /hallBanners\.length/, '接单大厅 wxml 缺少可配置横幅')
  assert.match(hallWxml, /wx:elif="\{\{!hallBannerConfigured\}\}"[\s\S]{0,300}warn-banner|wx:elif="\{\{!hallBannerConfigured\}\}"[\s\S]{0,300}warn-chip/, '未配置时才回退内置警示条（关闭全部后不能又冒出来）')

  console.log('publish-banner-scope: 全部通过')
}

run().catch((e) => {
  console.error(e && e.stack || e)
  process.exit(1)
})
