/**
 * 「学生认证只作用于跑腿接单」回归（2026-11-27）
 *
 * 需求：
 *   1) 「我的 → 学生认证」恢复成旧「骑手认证」版式的独立页（pkg-user/pages/student-verify）；
 *   2) 学生认证的唯一口径 = 绑定教务系统（jw_credential），服务端 accept 同口径；
 *   3) 认证只拦「接单」：课表、发帖、聊天、活动、评价、群聊等功能对所有登录用户开放。
 *
 * 覆盖：
 *   A. 页面与入口：新页已注册、两个入口都指向它（我的页宫格 + 接单引导弹窗）；
 *   B. 门槛口径：accept 只查 jw_credential，不再看 is_verified / rider_verification；
 *   C. 其他功能不查认证：requireFeatureAccess 只判断登录，页面调用不带认证条件。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const stripComments = (src) => src.split('\n').map((line) => {
  const i = line.indexOf('//')
  return i >= 0 ? line.slice(0, i) : line
}).join('\n')

// ===== A. 页面与入口 =====
const appJson = JSON.parse(read('app.json'))
const pkgUser = (appJson.subPackages || []).find((p) => p.root === 'pkg-user')
assert.ok(pkgUser, 'pkg-user 分包必须存在')
assert.ok(
  pkgUser.pages.indexOf('pages/student-verify/index') > -1,
  '学生认证页必须注册在 pkg-user 分包'
)

;['index.js', 'index.wxml', 'index.wxss', 'index.json'].forEach((f) => {
  const full = path.join(ROOT, 'pkg-user', 'pages', 'student-verify', f)
  assert.ok(fs.existsSync(full), '学生认证页缺少文件：' + f)
})

const pageWxml = read('pkg-user/pages/student-verify/index.wxml')
assert.ok(pageWxml.indexOf('<update-dialog') > -1, '学生认证页必须挂更新说明弹窗')
assert.ok(/教务系统认证/.test(pageWxml), '页面必须保留教务系统认证方式')
assert.ok(/立即验证/.test(pageWxml), '页面必须有「立即验证」主按钮')
// 1:1 还原旧「骑手认证」页（2026-11-27）：订阅开关、4 步流程、双 tab 一个都不能少
assert.ok(/订阅审核结果提醒/.test(pageWxml), '缺「订阅审核结果提醒」开关')
assert.ok(/认证审核/.test(pageWxml) && /成为骑手/.test(pageWxml), '步骤条必须是图一的 4 步')
assert.ok(/证件人工审核/.test(pageWxml), '缺「证件人工审核」tab')

// 认证走「纯验证」接口：只落凭证不拉课表（syncSchedule 要 1-2 分钟，认证页等不起）
const pageJs = stripComments(read('pkg-user/pages/student-verify/index.js'))
assert.match(
  pageJs,
  /api\.verifyJwAccount\(username, this\.data\.password\)/,
  '认证页必须调用 /schedule/verify（纯验证），不能触发课表同步'
)
assert.ok(pageJs.indexOf('syncSchedule') < 0, '认证页不应调用 syncSchedule')
assert.match(
  read('server/routes/scheduleRoutes.js'),
  /router\.post\('\/verify', auth, scheduleController\.verifyJw\)/,
  '服务端缺少 POST /schedule/verify 路由'
)
const scheduleCtrl = stripComments(read('server/controllers/scheduleController.js'))
assert.match(scheduleCtrl, /exports\.verifyJw = async/, '缺少 verifyJw 控制器')
assert.match(
  scheduleCtrl,
  /verifyAndSaveJwCredential\(\{ userId: req\.userId, username, password \}\)/,
  'verifyJw 必须验证并落 jw_credential（认证成功的唯一判据）'
)

const userPage = stripComments(read('pages/user/index.js'))
assert.match(
  userPage,
  /name: '学生认证', route: '\/pkg-user\/pages\/student-verify\/index'/,
  '「我的」页学生认证入口必须指向独立认证页（不能再跳教务同步页）'
)

const auth = stripComments(read('utils/auth.js'))
assert.match(
  auth,
  /wx\.navigateTo\(\{ url: '\/pkg-user\/pages\/student-verify\/index' \}\)/,
  '接单引导「去认证」必须跳独立认证页'
)
assert.ok(
  auth.indexOf('isStudentVerifiedLocal') < 0,
  '不能再用本地 is_verified 直通（旧骑手认证标记，可能没绑教务）'
)
assert.match(
  auth,
  /function requireStudentReady\(\)[\s\S]{0,260}return getStudentVerifyState\(\)\.then/,
  '接单门槛必须问 /user/student-verify（教务绑定或证件审核通过，与服务端 accept 同口径）'
)

// ===== B. 服务端 accept 口径 =====
const errand = stripComments(read('server/controllers/errandController.js'))
const acceptBlock = errand.slice(
  errand.indexOf('exports.accept'),
  errand.indexOf('exports.', errand.indexOf('exports.accept') + 20)
)
assert.match(
  acceptBlock,
  /studentVerify\.verifiedOf\(req\.userId, conn\)/,
  'accept 必须用统一的认证判定（教务绑定 or 证件审核通过）'
)
assert.ok(
  acceptBlock.indexOf('rider_verification') < 0,
  'accept 不能再依赖已下线的 rider_verification'
)
assert.ok(
  acceptBlock.indexOf('is_verified') < 0,
  'accept 不能再依赖旧 is_verified 标记'
)
assert.match(
  acceptBlock,
  /if \(!runner\.phone && !runner\.wechat_id\)/,
  '联系方式必须按「微信号或手机号二选一」校验'
)

const verifyUtil = stripComments(read('server/utils/studentVerify.js'))
assert.match(verifyUtil, /FROM jw_credential WHERE user_id = \?/, '认证判定必须包含教务绑定')
assert.match(
  verifyUtil,
  /FROM student_verify_request WHERE user_id = \? AND status = 1/,
  '认证判定必须包含证件审核通过（status=1）'
)

// ===== B2. 用户侧证件审核接口 =====
const verifyCtrl = stripComments(read('server/controllers/studentVerifyController.js'))
assert.match(verifyCtrl, /exports\.status = async/, '缺少认证状态接口')
assert.match(verifyCtrl, /exports\.apply = async/, '缺少证件审核提交接口')
assert.match(verifyCtrl, /INSERT INTO student_verify_request/, '提交必须落 student_verify_request')
assert.match(verifyCtrl, /status = 0 LIMIT 1/, '已有待审申请时不能重复提交')

const userRoutes = stripComments(read('server/routes/userRoutes.js'))
assert.match(userRoutes, /router\.get\('\/student-verify', auth, studentVerifyController\.status\)/, '缺少 GET /user/student-verify')
assert.match(userRoutes, /router\.post\('\/student-verify', auth, contentSecurity, studentVerifyController\.apply\)/, '缺少 POST /user/student-verify（备注要过内容安全）')

// ===== C. 其他功能不查认证 =====
assert.match(
  auth,
  /function requireFeatureAccess\(featureName, options\) \{[\s\S]{0,300}if \(isLoggedIn\(\)\) \{/,
  'requireFeatureAccess 只判断登录，不能掺入学生认证'
)
const featureBlock = auth.slice(auth.indexOf('function requireFeatureAccess'))
assert.ok(
  featureBlock.slice(0, 700).indexOf('getJwBound') < 0,
  '功能区访问控制不能依赖教务绑定'
)

// 六个功能区入口都应只走 requireFeatureAccess，不带认证前置
;[
  'pages/index/index.js',
  'pkg-feature/pages/activity/index.js',
  'pkg-feature/pages/club/index.js',
  'pkg-feature/pages/group-chat/index.js',
  'pkg-feature/pages/review/index.js',
  'pkg-feature/pages/couple/index.js'
].forEach((rel) => {
  const src = stripComments(read(rel))
  assert.ok(src.indexOf('requireFeatureAccess(') > -1, rel + ' 应走统一的登录门槛')
  assert.ok(src.indexOf('requireStudentReady(') < 0, rel + ' 不能要求接单才用的学生认证')
})

// ===== D. 管理后台：学生认证状态 + 解除 =====
const adminCtrl = stripComments(read('server/controllers/adminController.js'))
assert.match(adminCtrl, /jc\.username jwUsername/, '用户列表必须带出绑定学号')
assert.match(adminCtrl, /\(jc\.user_id IS NOT NULL\) jwBound/, '用户列表必须带出认证状态')
assert.match(adminCtrl, /exports\.revokeStudentVerify = async/, '缺少解除学生认证接口')
assert.match(adminCtrl, /DELETE FROM jw_credential WHERE user_id = \?/, '解除必须删除教务绑定')
assert.match(adminCtrl, /audit\(req, 'student_verify\.revoke'/, '解除必须写审计日志')

assert.match(
  read('server/routes/adminRoutes.js'),
  /router\.delete\('\/users\/:id\/student-verify', requireAdmin\('user\.manage'\)/,
  '解除认证必须按 user.manage 鉴权的 DELETE 路由'
)
assert.match(
  read('pkg-admin/utils/admin.js'),
  /revokeStudentVerify: \(id\) => del\('\/users\/' \+ id \+ '\/student-verify'\)/,
  '管理端封装缺少 revokeStudentVerify'
)

const adminWxml = read('pkg-admin/admin/index.wxml')
assert.ok(adminWxml.indexOf('revokeStudentVerify') > -1, '用户卡片缺少「解除认证」入口')
assert.ok(adminWxml.indexOf('学生认证：') > -1, '用户卡片需显示学生认证状态')

// ===== D2. 证件审核：页面上传 + 备注，管理端查看 + 审核 =====
const pageWxml2 = read('pkg-user/pages/student-verify/index.wxml')
assert.ok(pageWxml2.indexOf('onChooseVerifyImage') > -1, '证件 tab 必须有图片上传入口')
assert.ok(pageWxml2.indexOf('onRemarkInput') > -1, '证件 tab 必须有备注输入')
assert.ok(pageWxml2.indexOf('manualPending') > -1, '证件 tab 必须能展示「审核中」状态')
assert.ok(pageWxml2.indexOf('manualLatest.status === 2') > -1, '驳回后必须展示理由与重新提交入口')

const adminCtrl2 = stripComments(read('server/controllers/adminController.js'))
assert.match(adminCtrl2, /exports\.listStudentVerifyRequests = async/, '缺少审核列表接口')
assert.match(adminCtrl2, /exports\.reviewStudentVerifyRequest = async/, '缺少审核处理接口')
assert.match(adminCtrl2, /UPDATE student_verify_request SET status = \?/, '审核必须更新申请状态')
assert.match(adminCtrl2, /student_verify\.approve/, '审核必须写审计日志')

const adminRoutes2 = read('server/routes/adminRoutes.js')
assert.match(adminRoutes2, /router\.get\('\/student-verify', requireAdmin\('user\.manage'\)/, '缺少 GET /admin/student-verify')
assert.match(adminRoutes2, /router\.put\('\/student-verify\/:id', requireAdmin\('user\.manage'\)/, '缺少 PUT /admin/student-verify/:id')

const adminApi = read('pkg-admin/utils/admin.js')
assert.match(adminApi, /studentVerifyRequests: \(data\) => get\('\/student-verify', data\)/, '管理端封装缺少审核列表')
assert.match(adminApi, /reviewStudentVerify: \(id, action, note\)/, '管理端封装缺少审核处理')

const adminWxml2 = read('pkg-admin/admin/index.wxml')
assert.ok(
  /activeTab === 'review' && activeSubTab === 'studentVerify'/.test(adminWxml2),
  '认证审核必须挂在「审核」页（与提现审核并列）'
)
assert.ok(
  adminWxml2.indexOf("activeTab === 'userAdmin' && activeSubTab === 'studentVerify'") < 0,
  '认证审核不能留在「用户管理」页'
)
assert.ok(adminWxml2.indexOf('previewVerifyImage') > -1, '审核列表必须能预览证件图')
assert.ok(adminWxml2.indexOf('confirmReject') > -1, '审核列表必须有驳回理由弹窗')

// 子页配置：review 组必须包含 studentVerify，userAdmin 组不能再有
const adminPage = stripComments(read('pkg-admin/admin/index.js'))
const subTabsBlock = adminPage.slice(adminPage.indexOf('const SUB_TABS'), adminPage.indexOf('const ROLE_OPTIONS'))
assert.match(
  subTabsBlock.slice(subTabsBlock.indexOf('review: [')),
  /key: 'studentVerify', name: '认证审核'/,
  '「审核」页子页签必须包含认证审核'
)
const userAdminBlock = subTabsBlock.slice(subTabsBlock.indexOf('userAdmin: ['), subTabsBlock.indexOf('review: ['))
assert.ok(
  userAdminBlock.indexOf('studentVerify') < 0,
  '「用户管理」页不能再挂认证审核'
)
assert.match(
  adminPage,
  /review: sum\('withdrawals', 'studentVerify'\)/,
  '认证待审数量必须折进「审核」页角标（活动审核已迁至「活动」页）'
)
assert.match(
  adminPage,
  /activities: Number\(b\.activities\) \|\| 0/,
  '活动待审数量必须折进「活动」页角标'
)

// ===== D3. 历史骑手认证记录迁移 =====
const migrations = stripComments(read('server/utils/migrations.js'))
assert.match(migrations, /source = 'rider' AND sv\.legacy_id = rv\.id/, '历史记录迁移必须幂等（按 legacy_id 去重）')
assert.match(migrations, /'rider', rv\.id/, '旧骑手认证记录必须迁进 student_verify_request')
assert.match(
  migrations,
  /CASE rv\.status WHEN 'approved' THEN 1 WHEN 'rejected' THEN 2 ELSE 0 END/,
  '状态映射必须保留原审核结果（approved→1/rejected→2/pending→0）'
)
assert.match(adminCtrl2, /r\.source/, '审核列表必须返回来源字段（区分「历史记录」）')

console.log('student-verify-entry: 全部通过')
