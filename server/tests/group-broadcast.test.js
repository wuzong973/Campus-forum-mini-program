/**
 * 微信群播报文案组装 回归测试（无需数据库 / 无需网络）
 *
 * 覆盖 services/groupBroadcastService.js 的纯逻辑部分：
 *   A. clip：连续空白折叠成单空格；超长截断并以「…」结尾且不超过上限
 *   B. composeBroadcast：每条「摘要+短链」、条目间空行、————— 分隔线、页脚与论坛入口
 *   C. composeBroadcast：单条帖子分隔线只在帖子区与入口区之间
 *   D. 短链保持 genwxashortlink 返回的 #小程序:// 原文，不被改写（改写后聊天里点不开）
 *   E. summaryTag：内容/标题含「投票」→ 标签「投票」，否则为空
 *   F. composeBroadcast + tag：命中关键词的摘要前加【投票】
 *   G. composeErrandBroadcast：跑腿/互助订单独立播报的格式（标签+摘要+短链）
 */
const assert = require('assert')
const {
  clip, composeBroadcast, composeErrandBroadcast, composeContestBroadcast,
  parseContestCursor, summaryTag, normalizeFooterItems,
  DEFAULT_FOOTER_ITEMS, DEFAULT_ERRAND_FOOTER_ITEMS, FOOTER_CONFIG_TYPES, SEPARATOR,
} = require('../services/groupBroadcastService')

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

// A. clip
check(() => {
  assert.strictEqual(clip('  出一把   战载\n8000  '), '出一把 战载 8000')
}, 'clip 折叠连续空白并去首尾')

check(() => {
  const out = clip('找'.repeat(100))
  assert.strictEqual(out.length, 42)
  assert.ok(out.endsWith('…'))
}, 'clip 超长截断为 42 字符并以省略号结尾')

check(() => {
  assert.strictEqual(clip('短内容'), '短内容')
}, 'clip 不截断短文本')

// B/C. composeBroadcast
check(() => {
  const text = composeBroadcast(
    [
      { id: 1, title: '出一把战载 8000 4ug5', content: '', link: '#小程序://广轻论坛/AbCdEf1G' },
      { id: 2, title: '', content: '有谁可以说一下在万象影城看复联的场次', link: '#小程序://广轻论坛/xYzWq9876' }
    ],
    '#小程序://广轻论坛/EntrY99',
    '考驾照就选【晨曦驾校】'
  )
  const lines = text.split('\n')
  assert.strictEqual(lines[0], '出一把战载 8000 4ug5')
  assert.strictEqual(lines[1], '#小程序://广轻论坛/AbCdEf1G')
  assert.strictEqual(lines[2], '')
  assert.strictEqual(lines[3], '有谁可以说一下在万象影城看复联的场次')
  assert.ok(lines.includes(SEPARATOR), '应有分隔线')
  assert.ok(lines.includes('考驾照就选【晨曦驾校】'), '应包含自定义页脚')
  const entryIdx = lines.indexOf('最新投稿广轻工论坛入口：')
  assert.ok(entryIdx > 0)
  assert.strictEqual(lines[entryIdx + 1], '#小程序://广轻论坛/EntrY99', '末行应为论坛入口短链')
  assert.strictEqual(lines[lines.length - 1], '#小程序://广轻论坛/EntrY99', '短链必须是最后一行（微信识别依赖行尾）')
}, 'composeBroadcast 组装多条播报：摘要+短链+分隔线+页脚+入口')

check(() => {
  const text = composeBroadcast(
    [{ id: 1, title: '唯一一条', content: '', link: '#小程序://广轻论坛/Only1Post' }],
    '#小程序://广轻论坛/EntrY99'
  )
  // 分隔线固定出现在「帖子区」与「论坛入口」之间，单条也应有
  assert.ok(text.includes(SEPARATOR), '单条也应有帖子区与入口区之间的分隔线')
  assert.strictEqual(text.split('\n')[0], '唯一一条')
}, 'composeBroadcast 单条：分隔线仅在帖子区与入口区之间')

// D. 短链原样保留
check(() => {
  const text = composeBroadcast(
    [{ id: 1, title: 't', content: '', link: '#小程序://在校生/F1lehHfeRoY1fH' }],
    '#小程序://在校生/EntrY00'
  )
  assert.ok(text.includes('#小程序://在校生/F1lehHfeRoY1fH'))
  assert.ok(!text.includes('mp://'), '不应改写短链前缀')
}, '短链保持 #小程序:// 原文不被改写')

// E. summaryTag 关键词标签
check(() => {
  assert.strictEqual(summaryTag({ title: '', content: '搞个长期组队投票，快来' }), '投票')
  assert.strictEqual(summaryTag({ title: '发起一个投票', content: '' }), '投票')
  assert.strictEqual(summaryTag({ title: '普通帖子', content: '没有关键词' }), '')
  assert.strictEqual(summaryTag({ title: '', content: '' }), '')
}, 'summaryTag 命中「投票」返回标签，未命中返回空')

// F. composeBroadcast 带标签
check(() => {
  const text = composeBroadcast(
    [
      { id: 1, title: '捞一捞 MC 搭子，男女皆可', content: '来投票', link: '#小程序://帕云校园/AbCdEf1G', tag: summaryTag({ title: '捞一捞 MC 搭子', content: '来投票' }) },
      { id: 2, title: '普通帖子没有标签', content: '', link: '#小程序://帕云校园/xYzWq9876', tag: '' }
    ],
    '#小程序://广轻论坛/EntrY99'
  )
  const lines = text.split('\n')
  assert.strictEqual(lines[0], '【投票】捞一捞 MC 搭子，男女皆可', '命中关键词的摘要前应有【投票】标签')
  assert.strictEqual(lines[3], '普通帖子没有标签', '未命中的摘要不带标签')
}, 'composeBroadcast 标签只加在命中的摘要前')

// G. 跑腿/互助订单独立播报（摘要优先用公开描述 description）
// 2026-12-20 起格式对齐新帖播报：订单区（摘要+短链）→ ————— → 空行 → 入口区（后台按「跑腿播报」单独配置）
check(() => {
  const text = composeErrandBroadcast([
    { id: 9, title: '.', description: '取快递三个大件，一个', link: '#小程序://帕云校园/Errand01' },
    { id: 10, title: '帮我带一份麻辣烫到宿舍', description: '', link: '#小程序://帕云校园/Errand02' }
  ], [{ text: '最新代拿跑腿广轻工发/接单入口：', link: '#小程序://帕云校园/HallEntrY' }])
  const lines = text.split('\n')
  assert.strictEqual(lines[0], '【新跑腿/互助订单】取快递三个大件，一个', '优先显示公开描述')
  assert.strictEqual(lines[1], '#小程序://帕云校园/Errand01')
  assert.strictEqual(lines[2], '')
  assert.strictEqual(lines[3], '【新跑腿/互助订单】帮我带一份麻辣烫到宿舍', '描述为空时回退标题')
  assert.strictEqual(lines[4], '#小程序://帕云校园/Errand02')
  assert.strictEqual(lines[5], SEPARATOR, '订单区后应有分隔线（对齐新帖播报）')
  assert.strictEqual(lines[6], '最新代拿跑腿广轻工发/接单入口：', '分隔线后直接放入口文字（紧凑无空行）')
  assert.strictEqual(lines[7], '#小程序://帕云校园/HallEntrY')
  assert.strictEqual(lines.length, 8, '分隔线后不插入空行')
  assert.strictEqual(lines[lines.length - 1], '#小程序://帕云校园/HallEntrY', '入口短链必须是最后一行')
  assert.ok(!text.includes('论坛入口'), '跑腿播报不带论坛入口文字')
}, 'composeErrandBroadcast 订单播报：公开描述优先、标签+短链、分隔线+跑腿入口区（紧凑无空行）')

check(() => {
  // 入口区为空（短链生成失败/未配置）时只发订单区，不留空入口
  const text = composeErrandBroadcast([
    { id: 9, title: '带饭', description: '带一份麻辣烫', link: '#小程序://帕云校园/Errand01' }
  ])
  assert.ok(!text.includes(SEPARATOR), '无入口条目时不输出分隔线')
  assert.ok(!text.includes('最新代拿跑腿广轻工发/接单入口'), '无入口条目时不输出入口文字')
  assert.strictEqual(text.split('\n').length, 2)
}, 'composeErrandBroadcast 无入口条目时只发订单区')

check(() => {
  // 跑腿入口默认条目 + 帖子/跑腿两套配置互相独立
  assert.strictEqual(DEFAULT_ERRAND_FOOTER_ITEMS[0].text, '最新代拿跑腿广轻工发/接单入口：')
  assert.strictEqual(DEFAULT_ERRAND_FOOTER_ITEMS[0].link, 'pages/errand/index', '跑腿入口默认指向接单大厅页')
  assert.strictEqual(DEFAULT_FOOTER_ITEMS[0].text, '最新投稿广轻工论坛入口：')
  assert.strictEqual(DEFAULT_FOOTER_ITEMS[0].link, 'pages/index/index')
  assert.strictEqual(FOOTER_CONFIG_TYPES.post, 'broadcast_footer')
  assert.strictEqual(FOOTER_CONFIG_TYPES.errand, 'broadcast_errand_footer', '跑腿播报配置独立存一张表记录')
  const fs = require('fs')
  const path = require('path')
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'groupBroadcastService.js'), 'utf8')
  const start = src.indexOf('async function generateErrandBroadcast()')
  // 结束标记必须从函数起点之后找：常量区也有同名的「校园摄影大赛新作品播报」注释
  const fn = src.slice(start, src.indexOf('// ===== 校园摄影大赛新作品播报', start))
  assert.ok(fn.length > 200, 'generateErrandBroadcast 函数体切片应有效')
  assert.ok(/loadFooterConfig\('errand'\)/.test(fn), '跑腿播报读取独立的跑腿配置（scope=errand）')
  assert.ok(/resolveFooterLink\(item\.link\)/.test(fn), '配置里的页面路径需解析成短链')
  assert.ok(/composeErrandBroadcast\(items, footerItems\)/.test(fn), '入口条目需传入 composeErrandBroadcast')
  assert.ok(/if \(item\.link && !link\) continue/.test(fn), '链接生成失败只跳过该条，不留空入口')
}, '跑腿播报入口：默认接单大厅、独立配置 scope、失败跳过')

// I. 校园摄影新作品播报（独立一条消息）
check(() => {
  const text = composeContestBroadcast([
    { id: 7, title: '图书馆的黄昏', entry_no: 3, author_name: '小李', link: '#小程序://广轻论坛/Contest01' },
    { id: 8, title: '', description: '操场晚霞', entry_no: 4, author_name: '参赛选手', link: '#小程序://广轻论坛/Contest02' }
  ])
  const lines = text.split('\n')
  assert.strictEqual(lines[0], '【校园摄影大赛】 No.3（小李）图书馆的黄昏')
  assert.strictEqual(lines[1], '#小程序://广轻论坛/Contest01')
  assert.strictEqual(lines[2], '')
  assert.strictEqual(lines[3], '【校园摄影大赛】 No.4（参赛选手）操场晚霞', '标题为空时回退描述')
  assert.strictEqual(lines[4], '#小程序://广轻论坛/Contest02')
  assert.ok(!text.includes(SEPARATOR), '摄影播报不带新帖分隔线')
  assert.ok(!text.includes('论坛入口'), '摄影播报不带论坛入口')
}, 'composeContestBroadcast 摄影作品播报：【校园摄影大赛】 No.x（作者）标题+短链')

// J. 摄影播报游标解析：「时间|id」复合游标
check(() => {
  assert.deepStrictEqual(parseContestCursor('2026-12-17 10:00:00|123'), { at: '2026-12-17 10:00:00', id: 123 })
  assert.deepStrictEqual(parseContestCursor(''), { at: '', id: 0 })
}, 'parseContestCursor 解析「时间|id」复合游标')

// K. 摄影播报静态护栏：在架过滤、复合游标、40066 不推进游标、runOnce 隔离调用
check(() => {
  const fs = require('fs')
  const path = require('path')
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'groupBroadcastService.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function generateContestBroadcast()'), src.indexOf('// ===== 企业微信自建应用投递'))
  assert.ok(fn.length > 200, 'generateContestBroadcast 应存在')
  assert.ok(/FROM photo_contest_entry e/.test(fn) && /e\.status = 1/.test(fn), '只播报已通过（在架）作品')
  assert.ok(/e\.created_at > \? OR \(e\.created_at = \? AND e\.id > \?\)/.test(fn), '游标按「时间|id」续传，防同秒作品漏播')
  assert.ok(fn.indexOf('wechatCode) === 40066') > 0 && fn.indexOf('contest-page-unavailable') > 0, '线上缺摄影页（40066）时跳过')
  assert.ok(fn.indexOf('contest-page-unavailable') < fn.indexOf('broadcast_cursor (name, value) VALUES'), '40066 跳过必须在推进游标之前返回（否则这批作品永久丢失）')
  assert.ok(fn.indexOf("CONTEST_CURSOR_NAME, nextCursor") > 0, '成功后才把「时间|id」写入游标')
  const runFn = src.slice(src.indexOf('async function runOnce('), src.indexOf('async function generateBroadcast('))
  assert.ok(/await generateContestBroadcast\(\)/.test(runFn) && /result\.contest/.test(runFn), 'runOnce 必须调用摄影播报并汇总结果')
  assert.ok(/try \{[\s\S]*?generateContestBroadcast\(\)[\s\S]*?\} catch/.test(runFn), '摄影播报失败不能影响帖子/跑腿播报')
}, '摄影播报服务：在架过滤、复合游标、40066 不推进游标、runOnce 隔离调用')

// H. 启动补跑：pm2 重启会把 20 分钟定时器归零，连续发布/重启时新帖会漏播 → 启动后必须有一次性补跑（stop 要清理）
check(() => {
  const fs = require('fs')
  const path = require('path')
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'groupBroadcastService.js'), 'utf8')
  const startBlock = src.slice(src.indexOf('function start() {'), src.indexOf('function stop() {'))
  assert.ok(/setTimeout\(\(\) => \{[\s\S]*?runOnce\(\)[\s\S]*?\}, 8 \* 1000\)/.test(startBlock),
    'start() 必须在启动 8 秒后补跑一轮 runOnce（不能只靠 setInterval）')
  assert.ok(startBlock.indexOf('bootTimer = setTimeout') >= 0, '补跑定时器需存入 bootTimer')
  const stopBlock = src.slice(src.indexOf('function stop() {'))
  assert.ok(/clearTimeout\(bootTimer\)/.test(stopBlock), 'stop() 必须清理 bootTimer')
  assert.ok(src.indexOf('let bootTimer = null') >= 0)
}, '启动补跑：pm2 restart 重置定时器后仍能立即播报积压的新帖（幂等，双实例有 GET_LOCK 互斥）')

// J0. 分隔线：连续 U+2501 粗横线（无缝拼成一条直线），不得再用中文破折号
check(() => {
  assert.ok(/^━+$/.test(SEPARATOR) && SEPARATOR.length >= 8, '分隔线必须是连续 U+2501 粗横线（无缝拼成一条直线）')
  assert.ok(SEPARATOR.indexOf('—') < 0, '不得再用中文破折号（微信里会断成多段短线）')
}, '分隔线：连续制表符粗横线')

// J. 横线下方内容可配置（2026-12-20）：后台条目模式 / 归一化
check(() => {
  const text = composeBroadcast(
    [{ id: 1, title: '新帖', content: '', link: '#小程序://帕云校园/Post01' }],
    '#小程序://帕云校园/EntrY99',
    '',
    [
      { text: '最新投稿广轻工论坛入口：', link: '#小程序://帕云校园/EntrY99' },
      { text: '考驾校就选【驾顺驾校】', link: '#小程序://帕云校园/Drive01' },
      { text: '只有文字没有链接', link: '' }
    ]
  )
  const lines = text.split('\n')
  const sep = lines.indexOf(SEPARATOR)
  assert.ok(sep > 0, '应有分隔线')
  assert.strictEqual(lines[sep + 1], '最新投稿广轻工论坛入口：', '分隔线后直接放第一条（不再空行）')
  assert.strictEqual(lines[sep + 2], '#小程序://帕云校园/EntrY99')
  assert.strictEqual(lines[sep + 3], '考驾校就选【驾顺驾校】', '条目之间不空行')
  assert.strictEqual(lines[sep + 4], '#小程序://帕云校园/Drive01')
  assert.strictEqual(lines[sep + 5], '只有文字没有链接')
  assert.strictEqual(lines[lines.length - 1], '只有文字没有链接', '最后一条文字应在末尾')
  assert.strictEqual(lines.slice(sep + 1).indexOf(''), -1, '横线下方不得再出现空行（间隔改小）')
  // 配置模式完全以条目为准：配置里没有的旧默认入口不得再出现
  const custom = composeBroadcast(
    [{ id: 1, title: '新帖', content: '', link: '#小程序://帕云校园/Post01' }],
    '#小程序://帕云校园/EntrY99',
    '旧版 env 页脚',
    [{ text: '自定义入口', link: '#小程序://帕云校园/Custom01' }]
  )
  assert.ok(custom.includes('自定义入口') && custom.includes('#小程序://帕云校园/Custom01'))
  assert.ok(!custom.includes('最新投稿广轻工论坛入口：'), '配置模式不得混入旧默认入口')
  assert.ok(!custom.includes('旧版 env 页脚'), '配置模式不得混入旧 env 页脚')
}, 'composeBroadcast 后台配置模式：横线下方按条目渲染文字+链接，不混入旧默认内容')

check(() => {
  const items = normalizeFooterItems([
    { text: ' 入口 ', link: ' pages/index/index ' },
    { text: '', link: '' },
    null,
    { text: '', link: '#小程序://帕云校园/OnlyLink' }
  ])
  assert.deepStrictEqual(items, [
    { text: '入口', link: 'pages/index/index' },
    { text: '', link: '#小程序://帕云校园/OnlyLink' }
  ], '去空白、丢空项、保留仅链接条目')
}, 'normalizeFooterItems 归一化后台条目')

// L. 后台「群播报」分帖子/跑腿两块独立编辑（2026-12-20）
check(() => {
  const fs = require('fs')
  const path = require('path')
  const root = path.join(__dirname, '..', '..')
  const wxml = fs.readFileSync(path.join(root, 'pkg-admin', 'admin', 'index.wxml'), 'utf8')
  const js = fs.readFileSync(path.join(root, 'pkg-admin', 'admin', 'index.js'), 'utf8')
  const adminJs = fs.readFileSync(path.join(root, 'pkg-admin', 'utils', 'admin.js'), 'utf8')
  const wxss = fs.readFileSync(path.join(root, 'pkg-admin', 'admin', 'index.wxss'), 'utf8')
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'configController.js'), 'utf8')
  assert.ok(wxml.includes('data-scope="post" bindtap="chooseBroadcastFooterScope"')
    && wxml.includes('data-scope="errand" bindtap="chooseBroadcastFooterScope"'),
    '群播报页需有「帖子播报」「跑腿播报」两个切换按钮')
  assert.ok(wxml.includes('固定入口（始终显示在最下方）'), '最后一条需标注固定入口')
  assert.ok(wxml.includes('wx:if="{{index < broadcastFooterItems.length - 1}}"><text class="danger" data-index="{{index}}" bindtap="removeBroadcastFooterItem">删除这条</text>'),
    '固定入口条目不得显示删除按钮')
  const addStart = js.indexOf('addBroadcastFooterItem() {')
  const addFn = js.slice(addStart, js.indexOf('removeBroadcastFooterItem', addStart))
  assert.ok(addFn.length > 50, 'addBroadcastFooterItem 函数体切片应有效')
  assert.ok(/items\.length - 1/.test(addFn) && /items\.splice\(insertAt, 0/.test(addFn),
    '「添加一条」必须插在最后一条（固定入口）之前')
  const removeStart = js.indexOf('removeBroadcastFooterItem(e) {')
  const removeFn = js.slice(removeStart, js.indexOf('onBroadcastFooterInput', removeStart))
  assert.ok(removeFn.length > 50, 'removeBroadcastFooterItem 函数体切片应有效')
  assert.ok(/index === items\.length - 1/.test(removeFn), '固定入口条目不可删除')
  assert.ok(adminJs.includes("broadcastFooter: (scope) => request.get('/config/broadcast-footer', { scope: scope || 'post' }"),
    '接口封装需带 scope')
  assert.ok(ctrl.includes("type: 'broadcast_footer'") && ctrl.includes("type: 'broadcast_errand_footer'"),
    '服务端需分别落 broadcast_footer / broadcast_errand_footer')
  assert.ok(wxml.includes('实时预览（发到群里的横线下方内容）') && wxml.includes('{{broadcastFooterPreview}}'),
    '群播报页最下面需有实时预览区')
  assert.ok(js.includes('buildBroadcastFooterPreview')
    && /broadcastFooterPreview: this\.buildBroadcastFooterPreview\(nextItems/.test(js),
    '输入时需实时重算预览（不等保存）')
  assert.ok(js.includes('map[key] || (key + \' → 发送时自动转成 #小程序:// 短链\')'),
    '页面路径无缓存短链时预览需标注「发送时自动转成短链」')
  assert.ok(wxss.includes('.bc-preview') && wxss.includes('.bc-preview-text'), '预览区样式需存在')
  assert.ok(ctrl.includes('broadcast_short_link') && ctrl.includes('shortLinks'),
    '服务端 GET 需返回已缓存短链映射供预览显示真实短链')
  assert.ok(js.includes("const lines = ['" + SEPARATOR + "']"), '后台实时预览分隔线需与服务端一致')
  assert.ok(!wxml.includes('—————'), '后台提示文案不得再出现旧破折号分隔线')
}, '后台群播报：帖子/跑腿分开编辑、入口固定最下方、新增插在入口上面、底部实时预览')

console.log(`\n共 ${testCount} 项断言通过`)
