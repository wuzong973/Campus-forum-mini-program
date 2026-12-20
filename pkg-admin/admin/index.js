const admin = require('../utils/admin')
const wechat = require('../../utils/wechat')
const qr = require('../../utils/qr')
const { runPullDownRefresh } = require('../../utils/refresh')
const drivingSchool = require('../utils/driving-school')
// 头衔表（与服务端 levelConfig.TITLES 同表）：生成兑换码时选要发放的头衔
const titleMeta = require('../../utils/title-meta')
// 卡片动效降级开关（低端机 / 设置页关闭），样式见 styles/card-fx.wxss
const motion = require('../../utils/motion')

// 提现账单状态文案（与 walletController 状态机对齐；打款失败的单会回到 PENDING 并带 last_error）
const WITHDRAWAL_STATUS_TEXT = {
  PENDING: '待审核',
  PROCESSING: '打款处理中',
  WAIT_CONFIRM: '待收款确认',
  SUCCESS: '已成功',
  REJECTED: '已驳回',
  FAILED: '打款失败'
}

// 评分对象分类文案（与 reviewController.CATEGORIES 对齐）
const REVIEW_CATEGORY_TEXT = { course: '课程', canteen: '食堂', business: '商圈' }

const TAB_PERMISSIONS = {
  overview: 'stats.view',
  // 校园摄影大赛管理（2026-12-16）：跟在「概览」之后
  contest: 'content.manage',
  posts: 'content.manage',
  content: 'config.manage',
  items: 'item.manage',
  services: 'config.manage',
  // 合并父级菜单：拥有任一子页权限即可见（数组=或关系）
  clubGroup: ['config.manage', 'content.manage'],
  userAdmin: ['user.manage', 'admin.manage'],
  // 「群聊审核」已迁移到「群聊/社团 → 群聊 → 群聊审核」，「活动审核」已迁移到「活动 → 活动审核」，
  // 本菜单只需剩余两个子页的权限（提现/认证）
  review: ['payment.manage', 'user.manage'],
  logs: 'admin.manage'
}

// ===== 合并父级菜单的子页定义：perm 为该子页自身的可见权限 =====
const SUB_TABS = {
  clubGroup: [
    { key: 'groupChat', name: '群聊', perm: 'config.manage' },
    { key: 'clubs', name: '社团', perm: 'config.manage' },
    // 「活动」已并入「群聊/社团/活动」作为第三个子页（位于「社团」之后）
    { key: 'activities', name: '活动', perm: 'content.manage' }
  ],
  userAdmin: [
    { key: 'users', name: '用户', perm: 'user.manage' },
    { key: 'admins', name: '管理员', perm: 'admin.manage' }
  ],
  review: [
    { key: 'studentVerify', name: '认证审核', perm: 'user.manage' },
    { key: 'withdrawals', name: '提现审核', perm: 'payment.manage' }
  ]
}

const ROLE_OPTIONS = ['user', 'content_admin', 'user_admin', 'operator', 'super_admin']
const ROLE_SHEET = ['普通用户', '内容管理员', '用户管理员', '运营管理员', '超级管理员']
// 新建管理员可选角色（不含普通用户）
const CREATE_ROLE_KEYS = ['content_admin', 'user_admin', 'operator', 'super_admin']
const CREATE_ROLE_NAMES = ['内容管理员', '用户管理员', '运营管理员', '超级管理员']
const ROLE_LABELS = {
  super_admin: '超级管理员',
  content_admin: '内容管理员',
  user_admin: '用户管理员',
  operator: '运营管理员',
  user: '普通用户'
}
const ROLE_PERMISSION_TEXT = {
  super_admin: '全部权限（含管理员管理与操作日志）',
  content_admin: '内容管理 · 内容配置 · 数据看板',
  user_admin: '用户管理 · 数据看板',
  operator: '物品管理 · 内容配置 · 数据看板 · 资金管理'
}
const STATS_POLL_MS = 15000

// 发布页横幅可选颜色（与小程序端 style-red/green/... 样式对应）
const BANNER_STYLE_VALUES = ['red', 'green', 'orange', 'blue', 'purple']

// ===== 群聊管理：建群申请状态与可选群类别（与设计稿九大分类一致，顺序即展示顺序） =====
const GC_APPLY_STATUS_TEXT = { pending: '待审核', approved: '已通过', rejected: '已驳回' }
const GC_CATEGORIES = ['学院群', '线下桌游群', '体育运动群', '老乡群', '学习竞赛', '交易群', '游戏群', '新生群']

// ===== 社团审核：用户端「申请创建社团」提交的申请状态（与服务端 club_apply.status 一致） =====
const CLUB_APPLY_STATUS_TEXT = { pending: '待审核', approved: '已通过', rejected: '已驳回' }

// ===== 群聊进群方式（与服务端 groupChatController 的 JOIN_MODES 及用户端
//       pages/group-chat/detail 的文案保持一致） =====
const JOIN_MODE_OPTIONS = [
  { label: '扫码进群', value: 'qrcode' },
  { label: '加管理员拉群', value: 'admin' },
  { label: '仅群成员邀请', value: 'invite' },
]
const DEFAULT_JOIN_MODE = 'qrcode'
// 群成员规模展示上限（与服务端 MAX_MEMBER_COUNT 一致）
const MAX_MEMBER_COUNT = 100000

function pad2(n) { return (n < 10 ? '0' : '') + n }

// ===== 管理操作日志的可读化描述 =====
const CONTENT_TYPE_NAMES = {
  category: '分类', tag: '标签', notice: '公告', banner: '首页轮播', publish_banner: '发布横幅', app_version_notes: '版本更新说明', message_banner: '消息通知横幅', post_banner: '热榜横幅'
}
const TARGET_TYPE_NAMES = {
  post: '帖子', content: '内容配置', virtual_item: '虚拟物品', user: '用户', feature: '功能开关',
  content_report: '举报', rider_verification: '骑手认证', wallet_withdrawal: '提现申请', admin: '管理员',
  club_category: '社团分类', club: '社团', club_apply: '社团申请', group_chat_apply: '建群申请', group_chat: '群聊',
  group_category: '群聊类别',
  campus_activity: '校园活动',
  photo_contest: '校园摄影大赛',
  photo_contest_entry: '摄影参赛作品'
}
const ACTION_TEXT_MAP = {
  'content.create': '新增内容配置',
  'content.update': '更新内容配置',
  'content.delete': '删除内容配置',
  'reviewTarget.delete': '删除评分对象',
  'reviewTarget.restore': '恢复评分对象',
  'feature.save': '保存功能开关',
  'post.edit': '编辑帖子',
  'post.approve': '审核通过帖子',
  'post.reject': '驳回帖子',
  'post.hide': '隐藏帖子',
  'post.delete': '删除帖子',
  'post.pin': '置顶帖子',
  'post.unpin': '取消置顶帖子',
  'post.review_note': '填写帖子审核备注',
  'post.not_interested': '设置帖子不感兴趣',
  'post.batch.approve': '批量审核通过帖子',
  'post.batch.hide': '批量隐藏帖子',
  'post.batch.delete': '批量删除帖子',
  'post.batch.pin': '批量置顶帖子',
  'post.batch.unpin': '批量取消置顶帖子',
  'item.create': '新增虚拟物品',
  'item.update': '更新虚拟物品',
  'user.enable': '启用用户账号',
  'user.disable': '禁用用户账号',
  'user.role': '调整用户角色',
  'user.cert_label': '设置用户认证标签',
  'student_verify.revoke': '解除学生认证',
  'admin.create': '新增管理员',
  'report.update': '处理举报',
  'rider_verification.approve': '通过骑手认证',
  'rider_verification.reject': '驳回骑手认证',
  'wallet.withdrawal.approve': '通过提现申请',
  'wallet.withdrawal.reject': '驳回提现申请',
  'club.category.create': '新增社团分类',
  'club.category.update': '更新社团分类',
  'club.category.delete': '删除社团分类',
  'club.club.create': '新增社团',
  'club.club.update': '更新社团',
  'club.club.delete': '删除社团',
  'club.apply.approve': '通过社团申请',
  'club.apply.reject': '驳回社团申请',
  'groupchat.apply.approve': '通过建群申请',
  'groupchat.apply.reject': '驳回建群申请',
  'groupchat.group.create': '新增群聊',
  'groupchat.group.update': '更新群聊',
  'groupchat.group.delete': '删除群聊',
  'activity.update': '更新校园活动',
  'activity.delete': '删除校园活动'
}

// 活动状态徽标文案（与用户端一致）
const ACTIVITY_BADGE_TEXT = { signing: '报名中', notStarted: '报名未开始', ended: '已结束' }
const ACTIVITY_AUDIT_STATUS_TEXT = { pending: '待审核', approved: '已通过', rejected: '已驳回' }

// 把一条审计记录转换为详细的中文描述：{ actionText, targetText, timeText }
function describeAudit(row) {
  const action = String(row.action || '')
  let detail = row.detail
  if (typeof detail === 'string') { try { detail = JSON.parse(detail) || {} } catch (e) { detail = {} } }
  detail = detail || {}
  let actionText = ACTION_TEXT_MAP[action] || ''
  if (!actionText) {
    if (action.indexOf('post.batch.') === 0) actionText = '批量处理帖子'
    else if (action.indexOf('rider_verification.') === 0) actionText = '处理骑手认证'
    else actionText = action
  }
  // 补充具体对象：内容配置带类型与标题、物品带名称、角色变更带前后值等
  if (action === 'content.create' || action === 'content.update' || action === 'content.delete') {
    const typeName = CONTENT_TYPE_NAMES[detail.type]
    if (typeName) actionText += '（' + typeName + (detail.title ? '「' + detail.title + '」' : '') + '）'
    if (action === 'content.update' && Array.isArray(detail.fields) && detail.fields.length) actionText += ' 字段：' + detail.fields.join('、')
  } else if (action.indexOf('item.') === 0 && detail.name) {
    actionText += '「' + detail.name + '」'
  } else if (action === 'user.role' && detail.to) {
    const roleNames = { content_admin: '内容管理员', user_admin: '用户管理员', operator: '运营管理员', super_admin: '超级管理员', user: '普通用户' }
    actionText += '（调整为' + (roleNames[detail.to] || detail.to) + '）'
  } else if (action === 'user.cert_label') {
    actionText += '「' + (detail.certLabel ? String(detail.certLabel) : '已清除') + '」'
  } else if (action === 'feature.save' && row.targetId) {
    actionText += '（' + row.targetId + '）'
  } else if (action.indexOf('post.batch.') === 0 && detail.count) {
    actionText += ' ' + detail.count + ' 条'
  } else if (action === 'report.update' && detail.status) {
    const statusNames = { processing: '受理', resolved: '解决', rejected: '驳回' }
    if (statusNames[detail.status]) actionText += '（' + statusNames[detail.status] + '）'
  } else if ((action.indexOf('club.category.') === 0 || action.indexOf('club.club.') === 0 || action.indexOf('groupchat.group.') === 0) && detail.name) {
    actionText += '「' + detail.name + '」'
  } else if (action.indexOf('groupchat.apply.') === 0) {
    if (detail.name) actionText += '「' + detail.name + '」'
    if (detail.note) actionText += ' 意见：' + detail.note
  } else if (action.indexOf('club.apply.') === 0) {
    if (detail.name) actionText += '「' + detail.name + '」'
    if (detail.note) actionText += ' 意见：' + detail.note
  }
  const targetName = TARGET_TYPE_NAMES[row.targetType] || row.targetType || ''
  const targetId = row.targetId ? ' #' + row.targetId : ''
  const targetText = targetName ? targetName + targetId : (row.targetId || '')
  const d = row.createdAt ? new Date(row.createdAt) : null
  const timeText = d && !isNaN(d.getTime())
    ? d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    : ''
  return { actionText, targetText, timeText }
}

// ===== 日志 tab：跑腿订单流程展示 =====
const ERRAND_STATUS_TEXT = { pending: '待接单', accepted: '进行中', finishing: '待确认', finished: '已完成', cancelled: '已取消', disputed: '有异议' }

// ===== 日志 tab：维修信息（用户提交的预约维修）=====
// 状态取值与 server/sql/init.sql 的 repair_order.status 一致。
// statusClass 复用日志页既有的 .st-xx 胶囊配色（wxml 里不写长三元，配色跟着状态表走）。
const REPAIR_STATUS_TEXT = { unpaid: '待支付', paid: '已支付', accepted: '已接单', repairing: '维修中', finished: '已完成', cancelled: '已取消' }
const REPAIR_STATUS_CLASS = { unpaid: 'pending', paid: 'accepted', accepted: 'accepted', repairing: 'finishing', finished: 'finished', cancelled: 'cancelled' }

// ===== 日志 tab：订阅消息发送流水 =====
// 客服排查「用户反馈收不到微信通知」看这里。状态语义与 server/services/subscribeService.js 一致：
//   sent 已交给微信（之后的到达时间由微信决定）· merged 被合并窗口去重（现会补发）
//   skipped 额度不足（没授权或次数用尽）· failed 发送失败（看 errcode：43101 拒收 / 47003 字段不符）
const SUBSCRIBE_STATUS_TEXT = { sent: '已发送', merged: '已合并', skipped: '额度不足', failed: '发送失败', throttled: '命中节流' }
const SUBSCRIBE_STATUS_HINT = {
  sent: '已成功交给微信，到达时间由微信决定',
  merged: '窗口内已发过同类，已转入待发补发',
  skipped: '用户没授权或授权次数已用尽',
  failed: '发送失败，看错误详情',
  // 命中节流是**客户端本地**判定的结果：该触发组当天已弹满 3 次，本次连微信都没调用。
  // 与 skipped 的区别：skipped 是服务端查额度不足，throttled 是本地弹窗次数用尽。
  throttled: '命中弹窗节流（该组当天已达 3 次上限，未调用微信）'
}
// 微信错误码 → 中文解释。
// 微信返回的 errmsg 是英文原文（如 `invalid credential, access_token is invalid or not latest`），
// 客服看日志时读不懂，这里给一句中文结论；**原文仍然照常展示**，方便对照微信官方文档排查。
const SUBSCRIBE_ERRCODE_HINT = {
  40001: '接口凭据失效（access_token 被其它实例刷新顶掉），系统已自动换新凭据重发',
  42001: '接口凭据已过期，系统已自动换新凭据重发',
  40014: '接口凭据非法',
  40003: 'openid 无效（用户不存在或未关注小程序）',
  43101: '用户拒收：没授权过，或授权次数已用尽（该模板额度已清零）',
  47003: '模板字段不符：字段名 / 长度 / 空值问题，需与微信后台模板逐字段核对',
  45009: '微信接口调用超限（限流）',
  43004: '需要接收者先关注小程序',
  '-1': '微信系统繁忙，稍后重试'
}
const ERRAND_PAYMENT_TEXT = { UNPAID: '未支付', PREPAY: '支付中', SUCCESS: '已支付', REFUNDING: '退款中', REFUNDED: '已退款', CLOSED: '已关闭' }
const ERRAND_LOG_TEXT = {
  created: '发布订单，等待同学接单',
  accepted: '接单，订单进行中',
  finish_submitted: '提交完成，等待发单人确认',
  confirmed: '发单人确认完成，赏金转入接单方钱包',
  auto_confirmed: '超时未确认，系统自动确认完成',
  disputed: '发单人提出异议，等待客服核实',
  dispute_approved: '客服判定异议成立，订单取消并退款',
  dispute_rejected: '客服驳回异议，订单成立并完成',
  finished: '完成订单',
  cancelled: '取消订单，赏金原路退回',
  cancel_requested: '申请取消接单',
  cancel_approved: '同意取消接单，订单终止',
  cancel_rejected: '拒绝取消接单申请',
  self_cancel: '因自身原因取消接单，赏金原路退回',
  timeout_cancelled: '超时未支付/无人接单，系统自动取消',
  deadline_cancelled: '超过截止接单时间，系统自动取消'
}

// DATETIME/ISO → 本地 'YYYY-MM-DD HH:mm:ss'，空值返回 ''
function fmtDateTime(value) {
  if (!value) return ''
  const d = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'))
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
}

// 校园摄影大赛：参赛号补零展示（1 → 001）
function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

// 接单完成率行：状态文案 + 冻结到期时间。
// 冻结是「冷却期」而不是永久封禁，所以必须把到期时间显示出来，
// 否则管理员看到一个孤零零的「已冻结」无法判断该不该介入。
function formatRunnerRow(row) {
  return {
    frozenUntilText: fmtDateTime(row.frozenUntil),
    unfrozenAtText: fmtDateTime(row.unfrozenAt),
    updatedAtText: fmtDateTime(row.updatedAt)
  }
}

// 列表行展示：状态文案 + 「xx 发布订单 · xx 接单」过程描述
function formatErrandRow(row) {
  const publisher = row.publisherName || '未知用户'
  const acceptor = row.acceptorName || ''
  let flowText = publisher + ' 发布订单'
  if (row.status === 'pending') flowText += acceptor ? ' · ' + acceptor + ' 接单中' : ' · 暂无人接单'
  else if (row.status === 'accepted') flowText += ' · ' + (acceptor || '同学') + ' 已接单'
  else if (row.status === 'finishing') flowText += ' · ' + (acceptor || '同学') + ' 已提交完成，待发单人确认'
  else if (row.status === 'disputed') flowText += ' · ' + (acceptor || '同学') + ' 接单，发单人提出异议'
  else if (row.status === 'finished') flowText += ' · ' + (acceptor || '同学') + ' 接单并已完成'
  else if (row.status === 'cancelled') flowText += acceptor ? ' · ' + acceptor + ' 接单后订单已取消' : ' · 无人接单，订单已取消'
  return {
    statusText: ERRAND_STATUS_TEXT[row.status] || row.status,
    paymentText: ERRAND_PAYMENT_TEXT[row.paymentStatus] || '',
    flowText,
    lastDetailText: row.lastDetail || '',
    lastAtText: fmtDateTime(row.lastAt),
    createdAtText: fmtDateTime(row.createdAt),
    acceptedAtText: fmtDateTime(row.acceptedAt),
    finishedAtText: fmtDateTime(row.finishedAt),
    disputeReason: row.disputeReason || '',
    rewardText: Number(row.reward || 0).toFixed(2)
  }
}

// 异议处理结果文案（与后端 dispute_result 取值对应）
const ERRAND_DISPUTE_RESULT_TEXT = { refunded: '异议成立，订单已取消并退款', completed: '异议不成立，订单已完成' }

// 十六进制颜色校验：合法返回 #RRGGBB，否则返回空串（表示未自定义）
function normalizeHex(v) {
  const s = String(v || '').trim()
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s
  if (/^[0-9a-fA-F]{6}$/.test(s)) return '#' + s
  return ''
}

Page({
  data: {
    ready: false,
    role: '',
    permissions: [],
    // 首屏横幅动效降级：true 时卡片挂 fx-off，只停动画、静态描边保留
    fxOff: false,
    activeTab: 'overview',
    activeSubTab: 'groupChat',
    subTabs: {},
    tabs: [],
    // 学生认证 - 证件审核（2026-11-27）：列表 + 驳回理由弹窗
    verifyRequests: [],
    verifyStatus: 0,
    showRejectModal: false,
    rejectId: 0,
    rejectDraft: '',
    savingReject: false,
    // 待审核数量（/admin/pending-count）：top 级 tab 与子 tab 上的红点角标
    pendingStats: { total: 0, breakdown: {} },
    pendingBadges: {},
    stats: null,
    statsUpdatedAt: '',
    reports: [],
    // ===== 校园摄影大赛管理（2026-12-16）=====
    // 与前台作品展示页共用 photo_contest_* 表：作品列表 / 参赛信息两个视图 + 赛事统计
    // 多期次（2026-12-17）：期次列表 + 当前管理的期次（contestActiveId）
    contestView: 'entries',
    contestEditions: [],
    contestActiveId: 0,
    contestActiveLabel: '',
    contestEditionBusy: false,
    // 复制新建一期弹窗（自定义弹窗：管理员填写新一期标题）
    contestCreate: { show: false, saving: false, title: '', sourceId: 0, sourceTitle: '' },
    // 编辑参赛者信息弹窗（自定义弹窗：展示昵称 + 联系方式）
    contestParticipantEdit: { show: false, saving: false, id: 0, entryNoText: '', displayName: '', realName: '', phone: '', email: '' },
    contestOverview: null,
    contestEntries: [],
    contestParticipants: [],
    contestKeyword: '',
    contestStatus: 'all',
    // 作品排序（默认 hot 票数最高，可切 latest 最新发布 / reported 待处理举报最多优先）与批量勾选项
    contestSort: 'hot',
    contestSelectedIds: [],
    contestPage: 1,
    contestMore: false,
    contestLoading: false,
    contestLoaded: false,
    // 奖项设置（默认方案兜底；实际展示以服务端 contestOverview.contest.awardScheme 为准，后台可编辑）
    contestAwardScheme: [
      { level: 1, name: '第一名', prize: '800元银准创意园消费代金券' },
      { level: 2, name: '第二名', prize: '500元银准创意园消费代金券' },
      { level: 3, name: '第三名', prize: '300元银准创意园消费代金券' },
      { level: 4, name: '第4—50名', prize: '20元银准创意园消费代金券' },
      { level: 5, name: '第51—100名', prize: '10元银准创意园消费代金券' }
    ],
    // 奖项编辑：名称 + 奖品文案（保存后同步前台活动页奖品展示与获奖公示）
    awardEditOpen: false,
    awardEditSaving: false,
    awardEdit: [],
    // 活动信息与截止时间编辑：文字（标题 / 副标题 / 说明）+ 投稿 / 投票起止日期 + 每日票数
    contestEditOpen: false,
    contestEditSaving: false,
    contestCoverUploading: false,
    contestEdit: {
      coverUrl: '', title: '', subtitle: '', intro: '',
      entryOpenDate: '', entryCloseDate: '', voteOpenDate: '', voteCloseDate: '',
      dailyVoteLimit: '10'
    },
    posts: [],
    postStatus: '',
    postKeyword: '',
    selectedPostIds: [],
    contentType: 'notice',
    // 发布横幅分两个独立区域（发布帖子 / 发布跑腿），各自一套数据，切换只影响列表来源
    publishBannerScope: 'post',
    contentList: [],
    // 微信群播报「横线下方内容」（2026-12-20）：帖子播报 / 跑腿播报两块独立配置，
    // 条目列表 [{ text, link }]；最后一条固定为入口条目（始终显示在最下方），新增条目插在它上面
    broadcastFooterScope: 'post',
    broadcastFooterItems: [],
    // 页面路径 → 已缓存短链（服务端只读查询返回），供底部实时预览展示真实短链
    broadcastFooterShortLinks: {},
    // 底部「实时预览」文本：按当前编辑条目实时渲染的横线下方最终排版
    broadcastFooterPreview: '',
    broadcastFooterSaving: false,
    broadcastFooterIsDefault: false,
    broadcastFooterUpdatedAtText: '',
    items: [],
    // 头衔兑换码（2026-11-25）：本页只负责「看 / 复制 / 作废」。
    // 生成入口已合并到「头衔管理 → 编辑 → 发布并生成兑换码」（2026-11-25d），本页不再有生成表单。
    titleCodes: [],
    // 自定义头衔（2026-11-25c）：运营自建的头衔列表（含草稿），编辑跳独立页 title-edit
    customTitles: [],
    // 区块折叠开关（默认收起，点「展开 ▼」显示内容）：校园卡页面/评分对象管理/找驾校/服务宫格/群聊列表/群聊类别/社团分类/管理员账号
    // customTitle / titleCode 默认展开（false）：发布头衔与查看兑换码是连着的动作，藏起来会让流程卡住
    sectionCollapsed: { customTitle: false, titleCode: false, campusCard: true, market: true, drivingGuide: true, promoLanding: true, drivingPromo: true, drivingTags: true, reviewTargets: true, drivingSchools: true, services: true, gcGroups: true, gcCategories: true, clubCategories: true, admins: true, pushGroups: true },
    // 校园卡自定义页面列表，可维护多张（编辑跳 pages/banner-detail?scope=campusCard）
    campusCards: [],
    // 校园市场四分类页面（每类一张，编辑跳 pages/banner-detail?scope=market&category=<key>）
    marketCategories: [
      { key: 'rental', name: '租赁服务' },
      { key: 'digital', name: '校园数码' },
      { key: 'housekeeping', name: '校园家政' },
      { key: 'diypc', name: 'DIY电脑' }
    ],
    marketPages: [],
    // 找驾校内容管理（「物品」tab，校园卡页面下方）
    drivingSchools: [],
    drivingSchoolCampusOptions: ['广州校区', '佛山校区'],
    // 信息推送群卡片（「物品」tab，评分对象管理下方）：首页悬浮微信入口落地页的内容
    pushGroups: [],
    // 评分对象治理（「物品」tab，找驾校下方）：软删可在「已删除」里恢复
    reviewTargets: [],
    reviewTargetCategory: '',
    reviewTargetState: '',
    reviewTargetKeyword: '',
    // 两级钻取：0 = 食堂/商圈/课程根列表，非 0 = 该根条目下的窗口/店铺
    reviewTargetParentId: 0,
    reviewTargetParentName: '',
    reviewTargetPage: 1,
    reviewTargetTotal: 0,
    reviewTargetHasMore: false,
    reviewTargetLoading: false,
    // 驾校运营位（「物品」tab 内联编辑，每类只有一条记录）
    promoForm: { title: '', sub: '', btnText: '', tagsText: '', image: '', status: 1 },
    promoUpdatedAtText: '',
    promoSaving: false,
    drivingTags: [],
    drivingTagInput: '',
    // false = 尚未保存过自定义配置，框里显示的是内置默认池
    drivingTagsSaved: false,
    drivingTagsUpdatedAtText: '',
    drivingTagsSaving: false,
    // 学车指南自定义页摘要（编辑跳 pages/banner-detail?scope=drivingGuide）
    drivingGuide: { title: '', status: true, updatedAtText: '' },
    // 校园圈学车落地页摘要（编辑跳 pages/banner-detail?scope=promoLanding）
    promoLanding: { title: '', status: true, updatedAtText: '' },
    services: [],
    serviceCategories: [],
    serviceCategoryNames: [],
    users: [],
    withdrawals: [],
    // 提现审核筛选：'' = 全部（含成功/失败/驳回），默认展示全部账单
    withdrawalStatus: '',
    // 审核 tab：活动审核子页（普通用户发布的活动需审核通过后才公开）
    activityAudits: [],
    activityAuditStatus: '',
    activityAuditDetail: null,
    // 活动模块内的两个功能区：活动信息（活动列表与上下架）/ 活动审核（自原「审核」菜单迁移）
    activityView: 'info',
    userKeyword: '',
    admins: [],
    roleLabels: ROLE_LABELS,
    rolePermissionText: ROLE_PERMISSION_TEXT,
    showAdminModal: false,
    adminQuery: '',
    adminRoleIndex: 0,
    adminRoleNames: CREATE_ROLE_NAMES,
    adminSaving: false,
    // 日志 tab：跑腿订单流程列表（xx 发布订单 → xx 接单 → 完成/取消）
    errandOrders: [],
    errandStatus: '',
    errandKeyword: '',
    errandPage: 1,
    errandHasMore: false,
    errandLoading: false,
    errandDetail: null,
    // 日志 tab：接单完成率 / 冻结名单（冻结为冷却期，可手动解除）
    errandRunners: [],
    runnerOnly: '',
    runnerKeyword: '',
    runnerPage: 1,
    runnerHasMore: false,
    runnerLoading: false,
    // 「解除接单冻结」确认弹窗状态（show/userId/note/loading/text）
    runnerConfirm: { show: false, userId: null, note: '', loading: false, text: '' },
    // 日志 tab 内部分段：跑腿订单流程 / 接单完成率 / 订阅消息发送流水 / 维修信息
    logScope: 'errand',
    subscribeLogs: [],
    subscribeLogStatus: '',
    subscribeLogKeyword: '',
    subscribeLogPage: 1,
    subscribeLogHasMore: false,
    subscribeLogLoading: false,
    subscribeQuota: [],
    subscribePendingTotal: 0,
    // 维修信息：用户提交的预约维修（含提交人资料）
    repairOrders: [],
    repairStatus: '',
    repairKeyword: '',
    repairPage: 1,
    repairHasMore: false,
    repairLoading: false,
    repairDetail: null,
    // 群聊管理 tab：建群申请审核 + 群聊上下架 + 群聊类别编辑
    groupChatApplies: [],
    groupChatApplyStatus: 'pending',
    groupChatGroups: [],
    gcCategories: [],
    chatCategoryNames: GC_CATEGORIES,
    // 活动管理 tab：活动列表 + 关键词搜索
    activities: [],
    activityKeyword: '',
    // 活动详情弹窗：报名用户名单（仅管理员可见）
    activitySignupDetail: null,
    activitySignupKeyword: '',
    activitySignupLoading: false,
    // 社团管理 tab：分类（含各分类下社团明细）+ 展开状态
    clubCategories: [],
    clubCategoryNames: [],
    expandedClubCategory: -1,
    // 社团模块内的两个功能区：社团分类管理（现有页面）/ 社团审核（用户端提交的申请）
    clubAuditView: 'categories',
    clubApplies: [],
    clubApplyStatus: 'pending',
    clubAuditDetail: null,
    // 群聊模块内的两个功能区：群聊信息（群聊列表与类别维护，即原有页面）/ 群聊审核（用户端提交的建群申请）
    groupChatView: 'info',
    // 编辑类操作已全部迁移到独立页面 pkg-admin/admin/edit/index（原抽屉 form 状态已移除）
    showCertModal: false,
    certUserId: 0,
    certDraft: '',
    savingCert: false
  },

  async onLoad() {
    try {
      const access = await admin.me()
      // The server is authoritative for roles. Refresh the cached profile so
      // post actions reflect a role change without requiring another login.
      const app = getApp()
      const currentUser = app.globalData.userInfo || wx.getStorageSync('userInfo') || {}
      const userInfo = Object.assign({}, currentUser, { role: access.role || 'user' })
      app.globalData.userInfo = userInfo
      wx.setStorageSync('userInfo', userInfo)
      this.meId = Number(access.id || 0)
      const tabs = [
        { key: 'overview', name: '概览' },
        { key: 'contest', name: '校园摄影' },
        { key: 'posts', name: '帖子' },
        { key: 'content', name: '配置' },
        { key: 'items', name: '物品' },
        { key: 'services', name: '服务' },
        { key: 'clubGroup', name: '群聊/社团/活动' },
        { key: 'userAdmin', name: '用户管理' },
        { key: 'review', name: '审核' },
        { key: 'logs', name: '日志' }
      ].filter((tab) => {
        const required = TAB_PERMISSIONS[tab.key]
        const perms = access.permissions || []
        // 数组权限=任一满足即可见（用于合并后的父级菜单）
        return Array.isArray(required) ? required.some((p) => this.can(perms, p)) : this.can(perms, required)
      })
      if (!tabs.length) throw new Error('无可用管理权限')
      // 计算每个合并父级菜单下当前角色可见的子页（子页按各自权限过滤）
      const perms = access.permissions || []
      const subTabs = {}
      Object.keys(SUB_TABS).forEach((parent) => {
        subTabs[parent] = SUB_TABS[parent].filter((sub) => this.can(perms, sub.perm))
      })
      const firstSubs = subTabs[tabs[0].key] || []
      this.setData({
        ready: true,
        role: access.role,
        permissions: perms,
        tabs,
        subTabs,
        activeTab: tabs[0].key,
        activeSubTab: firstSubs.length ? firstSubs[0].key : this.data.activeSubTab
      })
      this.loadCurrent()
      this.startStatsTimer()
      this.loadPendingCount()
    } catch (e) {
      wx.showModal({ title: '无法访问', content: '当前账号没有管理员权限或权限已变更。', showCancel: false, complete: () => wx.navigateBack() })
    }
  },

  onShow() {
    // 动效降级每次回到本页都同步：设置页刚关掉要立即生效，低端机判定结果不会变但成本极低（照首页写法）
    const fxOff = motion.isCardFxOff()
    if (fxOff !== this.data.fxOff) this.setData({ fxOff })
    // 从独立编辑页（pkg-admin/admin/edit/index）保存后返回：重拉当前 tab，列表即时反映修改。
    // 编辑页保存成功时写 app.globalData.adminEditDone，这里读取后清理，避免重复刷新。
    const app = getApp()
    const done = app && app.globalData && app.globalData.adminEditDone
    if (done) {
      app.globalData.adminEditDone = null
      if (this.data.ready) this.loadCurrent()
      return
    }
    // 返回本页时重启轮询并立即刷新概览，保证数字尽量新
    if (this.data.ready && this.data.activeTab === 'overview') this.refreshStats(true)
    if (this.data.ready) this.startStatsTimer()
    // 从校园卡/学车指南/校园市场编辑器返回时刷新摘要（标题/发布状态/更新时间即时可见）
    if (this.data.ready && this.data.activeTab === 'items') { this.loadCampusCards(); this.loadMarketPages(); this.loadDrivingOps() }
  },

  onHide() { this.stopStatsTimer() },

  onUnload() { this.stopStatsTimer() },

  onPullDownRefresh() {
    runPullDownRefresh(this, this.loadCurrent)
  },

  startStatsTimer() {
    if (this._statsTimer) return
    this._statsTimer = setInterval(() => {
      const busy = this.data.showCertModal || this.data.showAdminModal
      if (this.data.ready && !busy) this.loadPendingCount()
      if (this.data.ready && this.data.activeTab === 'overview' && !busy) this.refreshStats(true)
    }, STATS_POLL_MS)
  },

  stopStatsTimer() {
    if (this._statsTimer) { clearInterval(this._statsTimer); this._statsTimer = null }
  },

  can(permissions, permission) {
    return permissions.indexOf('*') >= 0 || permissions.indexOf(permission) >= 0
  },

  async loadCurrent(opts) {
    const silent = !!(opts && opts.silent)
    const tab = this.data.activeTab
    const seq = (this._loadSeq = (this._loadSeq || 0) + 1)
    // 切 tab 顺手刷新待审核角标：处理完审核切走时数字立即减少
    this.loadPendingCount()
    try {
      if (tab === 'overview') await this.refreshStats(silent)
      if (tab === 'contest') await this.loadContest(true)
      if (tab === 'posts') {
        // 「举报」已并入「帖子」页的筛选条（位于「已删除」之后），选中时只拉举报列表
        if (this.data.postStatus === 'reports') await this.loadReports()
        else await this.loadPosts()
      }
      if (tab === 'content') { await this.loadContent(); this.loadPushGroups() }
      if (tab === 'items') {
        const items = await admin.items()
        const list = items && items.list
        this.setData({ items: Array.isArray(list) ? list : [] })
        this.loadCustomTitles()
        this.loadTitleCodes()
        this.loadCampusCards()
        this.loadMarketPages()
        this.loadDrivingSchools()
        this.loadReviewTargets(1)
        this.loadDrivingOps()
      }
      if (tab === 'services') await this.loadServices()
      if (tab === 'clubGroup' && this.data.activeSubTab === 'groupChat') {
        // 「群聊审核」只取建群申请；「群聊信息」还要带出群聊列表与类别
        if (this.data.groupChatView === 'audit') await this.loadGroupChatApplies()
        else await this.loadGroupChatData()
      }
      if (tab === 'clubGroup' && this.data.activeSubTab === 'clubs') {
        if (this.data.clubAuditView === 'audit') await this.loadClubApplies()
        else await this.loadClubCategories()
      }
      if (tab === 'clubGroup' && this.data.activeSubTab === 'activities') {
        if (this.data.activityView === 'audit') await this.loadActivityAudits()
        else await this.loadActivities()
      }
      if (tab === 'userAdmin' && this.data.activeSubTab === 'users') await this.loadUsers()
      if (tab === 'review' && this.data.activeSubTab === 'studentVerify') await this.loadStudentVerify()
      if (tab === 'userAdmin' && this.data.activeSubTab === 'admins') await this.loadAdmins()
      if (tab === 'review' && this.data.activeSubTab === 'withdrawals') await this.loadWithdrawals()
      if (tab === 'logs') {
        if (this.data.logScope === 'subscribe') await this.loadSubscribeLogs(1)
        else if (this.data.logScope === 'repair') await this.loadRepairOrders(1)
        else await this.loadErrandOrders(1)
      }
    } catch (e) {
      // 请求返回顺序可能与点击顺序不一致，过期请求失败不打扰用户
      if (seq !== this._loadSeq) return
      if (!silent) wx.showToast({ title: (e && e.message) || '加载失败，请下拉重试', icon: 'none' })
    }
  },

  async refreshStats(silent) {
    const seq = (this._statsSeq = (this._statsSeq || 0) + 1)
    try {
      const raw = await admin.stats()
      if (seq !== this._statsSeq) return
      const stats = raw && typeof raw === 'object' ? Object.assign({}, raw, {
        users: raw.users && typeof raw.users === 'object' ? raw.users : {},
        posts: raw.posts && typeof raw.posts === 'object' ? raw.posts : {},
        errands: raw.errands && typeof raw.errands === 'object' ? raw.errands : {},
        items: raw.items && typeof raw.items === 'object' ? raw.items : {},
        recentActions: Array.isArray(raw.recentActions)
          ? raw.recentActions.map((row) => Object.assign({}, row, describeAudit(row)))
          : []
      }) : null
      const d = stats && stats.generatedAt ? new Date(stats.generatedAt) : new Date()
      const stamp = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
      this.setData({ stats, statsUpdatedAt: stamp })
    } catch (e) {
      if (!silent) wx.showToast({ title: (e && e.message) || '统计数据加载失败', icon: 'none' })
    }
  },

  refreshStatsTap() { this.refreshStats(false) },

  // 各 tab / 子 tab 上的待审核角标：把 pendingCount 的分项折算到对应菜单位置
  async loadPendingCount() {
    try {
      const d = await admin.pendingCount()
      const b = (d && d.breakdown) || {}
      const sum = (...keys) => keys.reduce((s, k) => s + (Number(b[k]) || 0), 0)
      this.setData({
        pendingStats: d || { total: 0, breakdown: {} },
        pendingBadges: {
          reports: Number(b.reports) || 0,
          posts: Number(b.posts) || 0,
          review: sum('withdrawals', 'studentVerify'),
          activities: Number(b.activities) || 0,
          clubGroup: sum('chatApplies', 'clubApplies', 'activities'),
          activityAudit: Number(b.activities) || 0,
          withdrawals: Number(b.withdrawals) || 0,
          groupChat: Number(b.chatApplies) || 0,
          clubs: Number(b.clubApplies) || 0
        }
      })
    } catch (e) {}
  },

  switchTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.activeTab) return
    // 进入合并父级菜单时，重置为其可见子页中的第一个
    const subs = this.data.subTabs[key] || []
    const patch = { activeTab: key, selectedPostIds: [] }
    if (subs.length) patch.activeSubTab = subs[0].key
    this.setData(patch)
    this.loadCurrent()
  },

  // 区块折叠：点标题右侧「展开 ▼／收起 ▲」切换该区块内容显隐（各区块互不影响）
  toggleSection(e) {
    const key = e.currentTarget.dataset.key
    if (!key || !(key in this.data.sectionCollapsed)) return
    this.setData({ ['sectionCollapsed.' + key]: !this.data.sectionCollapsed[key] })
  },

  // 合并父级菜单（社团/群聊、用户管理、审核）内的子页面切换：点击切换入口即可在子页面之间直接切换，无需返回上级菜单
  switchSubTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.activeSubTab) return
    this.setData({ activeSubTab: key })
    this.loadCurrent()
  },

  async loadPosts() {
    const data = await admin.posts({ status: this.data.postStatus, keyword: this.data.postKeyword, page: 1, pageSize: 50 })
    // checked 标志驱动复选框勾选状态（WXML 不支持方法调用，不能在模板里做 indexOf 判断）
    const posts = ((data && data.list) || []).map((row) => Object.assign({}, row, { checked: false }))
    this.setData({ posts, selectedPostIds: [] })
  },

  async loadReports() {
    const data = await admin.reports({ page: 1, pageSize: 50 })
    this.setData({ reports: (data && data.list) || [] })
  },

  async updateReport(e) {
    const id = Number(e.currentTarget.dataset.id)
    const status = String(e.currentTarget.dataset.status || '')
    const labels = { processing: '受理举报', resolved: '解决举报', rejected: '驳回举报' }
    if (!id || !labels[status]) return
    if (!await this.confirm(labels[status], '确认更新此举报的处理状态吗？')) return
    try {
      await admin.updateReport(id, status)
      wx.showToast({ title: '处理状态已更新', icon: 'success' })
      this.loadReports()
    } catch (err) {}
  },

  // 举报一键处理：下架被举报的摄影作品，并把举报标记为已解决（不再需要跑去「校园摄影」标签手动下架）
  async reportRemoveContestEntry(e) {
    const reportId = Number(e.currentTarget.dataset.id)
    const entryId = Number(e.currentTarget.dataset.targetId)
    if (!reportId || !entryId) return
    if (!await this.confirm('下架作品并解决举报', '将下架该摄影作品（前台不再可见），并把此举报标记为已解决。确定继续吗？')) return
    try {
      try {
        await admin.auditContestEntry(entryId, { action: 'remove', note: '举报核实下架' })
      } catch (err) {
        // 作品已被下架 / 状态已变化：仍继续把举报标记为已解决
        const msg = String((err && err.message) || '')
        if (msg.indexOf('状态') < 0 && msg.indexOf('已下架') < 0 && msg.indexOf('不存在') < 0) throw err
      }
      await admin.updateReport(reportId, 'resolved', '已下架被举报作品')
      wx.showToast({ title: '已下架作品并解决举报', icon: 'success' })
      this.loadReports()
      if (typeof this.loadPendingCount === 'function') this.loadPendingCount()
    } catch (err) {}
  },

  // 举报一键处理：删除被举报的摄影评论（顶层连带其下回复），并把举报标记为已解决
  async reportDeleteContestComment(e) {
    const reportId = Number(e.currentTarget.dataset.id)
    const commentId = Number(e.currentTarget.dataset.targetId)
    if (!reportId || !commentId) return
    if (!await this.confirm('删除评论并解决举报', '将删除该摄影评论（顶层评论连带其下回复），并把此举报标记为已解决。确定继续吗？')) return
    try {
      try {
        await admin.deleteContestComment(commentId)
      } catch (err) {
        // 评论已被删除：仍继续把举报标记为已解决
        const msg = String((err && err.message) || '')
        if (msg.indexOf('不存在') < 0 && msg.indexOf('已删除') < 0) throw err
      }
      await admin.updateReport(reportId, 'resolved', '已删除被举报评论')
      wx.showToast({ title: '已删除评论并解决举报', icon: 'success' })
      this.loadReports()
      if (typeof this.loadPendingCount === 'function') this.loadPendingCount()
    } catch (err) {}
  },

  onPostKeyword(e) { this.setData({ postKeyword: e.detail.value }) },
  searchPosts() { this.loadPosts() },
  choosePostStatus(e) {
    const value = e.currentTarget.dataset.status
    // 「举报」筛选与状态筛选互斥：选中时改拉举报列表，切回其它状态恢复帖子列表
    if (value === 'reports') {
      this.setData({ postStatus: 'reports', selectedPostIds: [] })
      this.loadReports()
      return
    }
    this.setData({ postStatus: value === '' ? '' : Number(value) })
    this.loadPosts()
  },
  selectPosts(e) {
    const ids = (e.detail.value || []).map(Number)
    // checkbox-group 只返回选中项，这里同步每行的 checked 标志，保持勾选框与已选列表一致
    const posts = this.data.posts.map((row) => Object.assign({}, row, { checked: ids.indexOf(Number(row.id)) >= 0 }))
    this.setData({ selectedPostIds: ids, posts })
  },

  confirm(title, content) {
    return new Promise((resolve) => wx.showModal({ title, content, confirmColor: '#e64340', success: (res) => resolve(res.confirm) }))
  },

  async doPostAction(e) {
    const id = Number(e.currentTarget.dataset.id); const action = e.currentTarget.dataset.action
    const labels = { approve: '审核通过', delete: '删除', hide: '隐藏', pin: '置顶', unpin: '取消置顶' }
    if (!await this.confirm(labels[action] + '帖子', '该操作将立即影响用户可见内容。')) return
    try { await admin.postAction(id, action); wx.showToast({ title: '操作成功', icon: 'success' }); this.loadPosts() } catch (err) {}
  },

  batchPostAction() {
    const ids = this.data.selectedPostIds
    if (!ids.length) return wx.showToast({ title: '请先选择帖子', icon: 'none' })
    wx.showActionSheet({ itemList: ['审核通过', '隐藏', '删除', '置顶', '取消置顶'], success: async (res) => {
      const actions = ['approve', 'hide', 'delete', 'pin', 'unpin']; const action = actions[res.tapIndex]
      if (!await this.confirm('批量' + ['审核通过', '隐藏', '删除', '置顶', '取消置顶'][res.tapIndex], `将处理 ${ids.length} 条帖子。`)) return
      try { const result = await admin.batchPostAction(ids, action); wx.showToast({ title: `已处理${result.affected || 0}条`, icon: 'success' }); this.loadPosts() } catch (err) {}
    } })
  },

  beginPostEdit(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=post&id=' + id })
  },

  chooseContentType(e) { this.setData({ contentType: e.currentTarget.dataset.type }); this.loadContent() },

  // 「发布横幅」内部拆成三个独立区域：发布帖子 / 发布跑腿 / 接单大厅。
  // 三个 type 各自保存，切换区域只换列表来源，新增/编辑都带当前区域的 type，互不影响。
  publishBannerType() {
    const scope = this.data.publishBannerScope
    if (scope === 'errand') return 'publish_banner_errand'
    if (scope === 'hall') return 'hall_banner'
    return 'publish_banner_post'
  },
  contentRequestType() {
    return this.data.contentType === 'publish_banner' ? this.publishBannerType() : this.data.contentType
  },
  choosePublishBannerScope(e) {
    const raw = e.currentTarget.dataset.scope
    const scope = raw === 'errand' || raw === 'hall' ? raw : 'post'
    if (scope === this.data.publishBannerScope) return
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' })
    this.setData({ publishBannerScope: scope })
    this.loadContent()
  },

  // 页面横幅编辑：跳转到 banner-detail 页的编辑模式（scope 区分两条独立横幅）
  goBannerEditor(e) {
    const scope = e.currentTarget.dataset.scope === 'post' ? 'post' : 'message'
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=' + scope })
  },

  async loadContent() {
    // 群播报横线下方内容不是 system_content 列表式条目，走独立配置接口
    if (this.data.contentType === 'broadcast_footer') return this.loadBroadcastFooter()
    const data = await admin.content(this.contentRequestType())
    const list = ((data && data.list) || []).map((row) => {
      if (row.type !== 'tag') return row
      const meta = this.parseContentMeta('tag', row.body)
      return Object.assign({}, row, { tagBg: meta.bgColor, tagFg: meta.textColor })
    })
    this.setData({ contentList: list })
  },
  // 轮播/公告的 body 存 JSON，表单里拆成结构化字段；分类/标签仍用纯文本
  parseContentMeta(type, body) {
    let meta = {}
    try { meta = JSON.parse(body) || {} } catch (e) {}
    if (type === 'banner') return { image: meta.image || '', subtitle: meta.subtitle || '', tag: meta.tag || '', link: meta.link || '', accent: normalizeHex(meta.accent) }
    if (type === 'notice') return { tailText: meta.tailText || '', tailImage: meta.tailImage || '', linkText: meta.linkText || '', linkUrl: meta.linkUrl || '', bgColor: normalizeHex(meta.bgColor), textColor: normalizeHex(meta.textColor) }
    if (String(type).indexOf('publish_banner') === 0) {
      const styleIndex = Math.max(0, BANNER_STYLE_VALUES.indexOf(meta.style || 'red'))
      return { style: BANNER_STYLE_VALUES[styleIndex], styleIndex, icon: meta.icon || '', bgColor: normalizeHex(meta.bgColor), textColor: normalizeHex(meta.textColor), link: meta.link || '', linkText: meta.linkText || '', detailTitle: meta.detailTitle || '', detailContent: meta.detailContent || '' }
    }
    // 标签：新格式 body 为 JSON { text, bgColor, textColor }；旧格式 body 为纯文本描述，需兼容回退
    if (type === 'tag') {
      if (meta && typeof meta === 'object' && (meta.text !== undefined || meta.bgColor || meta.textColor)) {
        return { text: String(meta.text || ''), bgColor: normalizeHex(meta.bgColor), textColor: normalizeHex(meta.textColor) }
      }
      return { text: String(body || ''), bgColor: '', textColor: '' }
    }
    return null
  },
  // ===== 微信群播报「横线下方内容」（2026-12-20）=====
  // 分「帖子播报」(scope=post) / 「跑腿播报」(scope=errand) 两块独立配置，各自维护条目。
  // 条目 = 文字 + 链接：链接填小程序页面路径（播报生成时自动 genwxashortlink 短链）、
  // #小程序:// 现成短链或 https 外链；未保存过时展示服务端默认（帖子：论坛入口；跑腿：跑腿入口）。
  // 最后一条固定为入口条目（始终显示在最下方），「添加一条」插在入口上面。
  // 页面底部实时预览：按当前编辑条目渲染「横线下方」最终发到群里的排版（纯前端，不触发短链生成）。
  // 页面路径：已有缓存短链则直接显示短链（如 pages/index/index → #小程序://帕云校园/60bcVGlvSGLExnH），
  // 没有缓存则显示「路径 → 发送时自动转成 #小程序:// 短链」；#小程序:// 短链与 http(s) 链接原样显示。
  buildBroadcastFooterPreview(items, shortLinks) {
    const map = shortLinks || {}
    // 分隔线与服务端 groupBroadcastService.SEPARATOR 保持一致（连续 U+2501 粗横线，渲染成一条直线）；
    // 条目之间不留空行，和服务端实际发出的排版一致
    const lines = ['━━━━━━━━━━']
    ;(items || []).forEach((it) => {
      const text = String((it && it.text) || '').trim()
      const rawLink = String((it && it.link) || '').trim()
      if (!text && !rawLink) return
      let linkText = ''
      if (rawLink) {
        if (rawLink.indexOf('#小程序://') === 0 || /^https?:\/\//i.test(rawLink)) {
          linkText = rawLink
        } else {
          const key = rawLink.replace(/^\/+/, '')
          linkText = map[key] || (key + ' → 发送时自动转成 #小程序:// 短链')
        }
      }
      if (text) lines.push(text)
      if (linkText) lines.push(linkText)
    })
    return lines.join('\n')
  },
  setBroadcastFooterItems(items, shortLinks) {
    const map = shortLinks === undefined ? (this.data.broadcastFooterShortLinks || {}) : shortLinks
    this.setData({
      broadcastFooterItems: items,
      broadcastFooterShortLinks: map,
      broadcastFooterPreview: this.buildBroadcastFooterPreview(items, map)
    })
  },
  chooseBroadcastFooterScope(e) {
    const raw = e.currentTarget.dataset.scope
    const scope = raw === 'errand' ? 'errand' : 'post'
    if (scope === this.data.broadcastFooterScope) return
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' })
    this.setData({
      broadcastFooterScope: scope,
      broadcastFooterItems: [],
      broadcastFooterShortLinks: {},
      broadcastFooterPreview: '',
      broadcastFooterIsDefault: false,
      broadcastFooterUpdatedAtText: ''
    })
    this.loadBroadcastFooter()
  },
  async loadBroadcastFooter() {
    const scope = this.data.broadcastFooterScope === 'errand' ? 'errand' : 'post'
    try {
      const data = await admin.broadcastFooter(scope)
      // 切换区域期间旧请求返回则丢弃，避免帖子/跑腿数据串区
      if (scope !== this.data.broadcastFooterScope) return
      const items = ((data && data.items) || []).map((it) => ({
        text: String((it && it.text) || ''),
        link: String((it && it.link) || '')
      }))
      const shortLinks = (data && data.shortLinks) || {}
      this.setData({
        contentList: [],
        broadcastFooterItems: items,
        broadcastFooterShortLinks: shortLinks,
        broadcastFooterPreview: this.buildBroadcastFooterPreview(items, shortLinks),
        broadcastFooterIsDefault: !!(data && data.isDefault),
        broadcastFooterUpdatedAtText: data && data.updatedAt ? fmtDateTime(data.updatedAt) : ''
      })
    } catch (err) {}
  },
  addBroadcastFooterItem() {
    const items = (this.data.broadcastFooterItems || []).slice()
    if (items.length >= 10) {
      wx.showToast({ title: '最多 10 条', icon: 'none' })
      return
    }
    // 插在最后一条（固定入口条目）之前：新增内容显示在入口上面，入口始终在最下方
    const insertAt = items.length ? items.length - 1 : 0
    items.splice(insertAt, 0, { text: '', link: '' })
    this.setBroadcastFooterItems(items)
  },
  removeBroadcastFooterItem(e) {
    const index = Number(e.currentTarget.dataset.index)
    const items = this.data.broadcastFooterItems || []
    if (!Number.isInteger(index) || index < 0 || index >= items.length) return
    if (index === items.length - 1) {
      wx.showToast({ title: '入口条目固定在最后，不能删除', icon: 'none' })
      return
    }
    this.setBroadcastFooterItems(items.filter((_, i) => i !== index))
  },
  onBroadcastFooterInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    const key = e.currentTarget.dataset.key
    if (!Number.isInteger(index) || ['text', 'link'].indexOf(key) < 0) return
    const value = e.detail.value
    // 单字段 setData（避免整数组重设打断输入框光标）+ 同步重算底部实时预览
    const nextItems = (this.data.broadcastFooterItems || []).map((it, i) => {
      if (i !== index) return it
      const patchItem = Object.assign({}, it)
      patchItem[key] = value
      return patchItem
    })
    this.setData({
      ['broadcastFooterItems[' + index + '].' + key]: value,
      broadcastFooterPreview: this.buildBroadcastFooterPreview(nextItems, this.data.broadcastFooterShortLinks || {})
    })
  },
  async saveBroadcastFooter() {
    if (this.data.broadcastFooterSaving) return
    const scope = this.data.broadcastFooterScope === 'errand' ? 'errand' : 'post'
    const items = (this.data.broadcastFooterItems || [])
      .map((it) => ({ text: String(it.text || '').trim(), link: String(it.link || '').trim() }))
      .filter((it) => it.text || it.link)
    if (!items.length) {
      wx.showToast({ title: '至少保留一条内容', icon: 'none' })
      return
    }
    this.setData({ broadcastFooterSaving: true })
    try {
      await admin.saveBroadcastFooter(scope, items)
      wx.showToast({ title: '已保存，下一条播报生效', icon: 'none' })
      await this.loadBroadcastFooter()
    } catch (err) {
    } finally {
      this.setData({ broadcastFooterSaving: false })
    }
  },

  // ===== 内容配置弹窗颜色选择：背景颜色 / 文字颜色 / 轮播主题色 / 社团分类主题色 =====
  beginContentCreate() {
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=content&type=' + this.contentRequestType() })
  },
  beginContentEdit(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=content&type=' + this.contentRequestType() + '&id=' + id })
  },
  async deleteContent(e) { const id = Number(e.currentTarget.dataset.id); if (!await this.confirm('删除内容', '删除后无法恢复。')) return; try { await admin.deleteContent(id); this.loadContent() } catch (err) {} },

  beginItemCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=item' }) },
  beginItemEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=item&id=' + id }) },

  // ===== 头衔兑换码（2026-11-25）=====
  // 随机码只能由管理员生成：服务端 /admin/title-codes 挂 requireAdmin('item.manage')，
  // 用户端只有 POST /user/title-redeem（输入核销），不存在任何用户可调的生成接口。
  // 2026-11-25b：口径是「次数」不是「个数」—— 一个码带 N 次额度，可被 N 个不同用户各兑一次。
  async loadTitleCodes() {
    try {
      const d = await admin.titleCodes({ pageSize: 50 })
      const list = (d && d.list) || []
      this.setData({
        titleCodes: list.map((row) => {
          const picked = titleMeta.TITLES.find((t) => t.level === Number(row.titleLevel))
          const customName = [row.customMain, row.customSub].filter(Boolean).join(' ')
          const maxUses = Math.max(Number(row.maxUses) || 1, 1)
          const usedCount = Math.max(Number(row.usedCount) || 0, 0)
          const remaining = row.remaining === undefined || row.remaining === null
            ? Math.max(maxUses - usedCount, 0)
            : Math.max(Number(row.remaining) || 0, 0)
          const status = Number(row.status)
          return Object.assign({}, row, {
            // 自定义头衔没有等级，标题取服务端 JOIN 出来的两段名称
            titleLabel: row.customTitleId
              ? ('限定 · ' + (customName || '已删除头衔'))
              : (picked ? picked.level + '级 ' + picked.title : String(row.titleLevel) + '级'),
            maxUses,
            usedCount,
            remaining,
            // 「次数」文案：剩余 9/10 次 / 次数已用完（10/10）/ 已作废
            remainText: status === 2
              ? '已作废'
              : (remaining <= 0 ? '次数已用完（' + maxUses + '/' + maxUses + '）' : '剩余 ' + remaining + '/' + maxUses + ' 次'),
            usedText: usedCount > 0 ? '已兑换 ' + usedCount + ' 次' : '尚未兑换',
            createdAtText: fmtDateTime(row.createdAt)
          })
        })
      })
    } catch (e) {}
  },

  // 自定义头衔列表（含草稿）：管理员要能看到全部状态接着改，所以不按 status 过滤
  async loadCustomTitles() {
    try {
      const d = await admin.customTitles({ pageSize: 50 })
      const list = (d && d.list) || []
      this.setData({
        customTitles: list.map((row) => Object.assign({}, row, {
          statusText: ['草稿', '已发布', '已下架'][Number(row.status)] || '未知',
          styleText: ['', '渐变文字', '渐变底白字', '主名色块+子名渐变'][Number(row.textStyle)] || ''
        }))
      })
    } catch (e) {}
  },

  beginCustomTitleCreate() { wx.navigateTo({ url: '/pkg-admin/admin/title-edit/index' }) },
  beginCustomTitleEdit(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (id) wx.navigateTo({ url: '/pkg-admin/admin/title-edit/index?id=' + id })
  },
  async toggleCustomTitleStatus(e) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.customTitles.find((r) => Number(r.id) === id)
    if (!row) return
    const next = Number(row.status) === 1 ? 2 : 1
    const label = next === 1 ? '发布' : '下架'
    if (!await this.confirm(label + '头衔', '确定' + label + '「' + row.name + '」吗？' + (next === 2 ? '下架后用户端不再展示该头衔。' : ''))) return
    try {
      await admin.setCustomTitleStatus(id, next)
      wx.showToast({ title: '已' + label, icon: 'none' })
      this.loadCustomTitles()
    } catch (err) {}
  },
  async deleteCustomTitle(e) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.customTitles.find((r) => Number(r.id) === id)
    if (!row) return
    if (!await this.confirm('删除头衔', '确定删除草稿「' + row.name + '」吗？删除后不可恢复。')) return
    try {
      await admin.deleteCustomTitle(id)
      wx.showToast({ title: '已删除', icon: 'none' })
      this.loadCustomTitles()
    } catch (err) {}
  },

  copyTitleCode(e) {
    const code = e.currentTarget.dataset.code
    if (!code) return
    wx.setClipboardData({ data: String(code), success: () => wx.showToast({ title: '已复制', icon: 'none' }) })
  },

  async disableTitleCode(e) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.titleCodes.find((r) => Number(r.id) === id)
    if (!row) return
    if (!await this.confirm('作废兑换码', '确定作废「' + row.code + '」吗？作废后不能再被兑换，并会从列表移除。')) return
    try {
      await admin.disableTitleCode(id)
      // 服务端默认列表已排除「已作废」，重新拉一次这条就从列表消失；
      // 补一句 toast，否则用户只觉得「少了一条」不确定是否成功
      wx.showToast({ title: '已作废', icon: 'none' })
      this.loadTitleCodes()
    } catch (err) {}
  },

  async toggleItem(e) { const item = this.data.items.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id)); if (!item) return; const status = item.status ? 0 : 1; if (!await this.confirm(status ? '上架物品' : '下架物品', `确定${status ? '上架' : '下架'}“${item.name}”吗？`)) return; try { await admin.updateItem(item.id, { status }); this.loadCurrent() } catch (err) {} },

  // ===== 校园卡自定义页面（「物品」tab 列表；编辑器复用公告详情页表单 pages/banner-detail） =====
  async loadCampusCards() {
    try {
      const list = await admin.campusCardPages()
      this.setData({
        campusCards: (list || []).map((page) => Object.assign({}, page, {
          updatedAtText: page.updatedAt ? String(page.updatedAt).slice(0, 10) : ''
        }))
      })
    } catch (e) { /* 读取失败保留当前列表，不阻塞物品列表 */ }
  },
  findCampusCard(id) {
    return this.data.campusCards.find((page) => Number(page.id) === Number(id))
  },
  beginCampusCardCreate() {
    // 不带 id 即新建，编辑器（pages/banner-detail）据此直接进空表单编辑态
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=campusCard' })
  },
  openCampusCardEditor(e) {
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=campusCard&edit=1&id=' + e.currentTarget.dataset.id })
  },
  // 上下架需回传整张页面内容：保存接口按 title/content/images 全量校验
  async toggleCampusCard(e) {
    const page = this.findCampusCard(e.currentTarget.dataset.id)
    if (!page) return
    const status = page.status ? 0 : 1
    if (!await this.confirm(status ? '发布页面' : '下线页面', `确定${status ? '发布' : '下线'}“${page.title}”吗？`)) return
    try {
      await admin.updateCampusCardPage(page.id, { title: page.title, content: page.content, images: page.images, status })
      this.loadCampusCards()
    } catch (err) {}
  },
  async deleteCampusCard(e) {
    const page = this.findCampusCard(e.currentTarget.dataset.id)
    if (!page) return
    if (!await this.confirm('删除校园卡页面', `删除“${page.title}”后无法恢复。`)) return
    try { await admin.deleteCampusCardPage(page.id); this.loadCampusCards() } catch (err) {}
  },

  // ===== 校园市场四分类页面（「物品」tab；每类一张，编辑器复用 pages/banner-detail?scope=market） =====
  // 四行固定渲染：单个分类读取失败（如服务端未更新到新接口）不影响其它行显示
  async loadMarketPages() {
    const rows = this.data.marketCategories.map((item) => ({
      category: item.key,
      name: item.name,
      page: null,
      updatedAtText: ''
    }))
    this.setData({ marketPages: rows })
    await Promise.all(this.data.marketCategories.map((item, index) =>
      admin.marketPage(item.key).then((page) => {
        this.setData({
          ['marketPages[' + index + '].page']: page || null,
          ['marketPages[' + index + '].updatedAtText']: page && page.updatedAt ? String(page.updatedAt).slice(0, 10) : ''
        })
      }).catch(() => { /* 单个分类读取失败：保留「尚未创建」占位 */ })
    ))
  },
  openMarketEditor(e) {
    wx.navigateTo({
      url: '/pkg-feature/pages/banner-detail/index?scope=market&category=' + e.currentTarget.dataset.category + '&edit=1',
      fail: () => wx.showToast({ title: '打开编辑器失败，请稍后重试', icon: 'none' })
    })
  },

  // ===== 找驾校内容管理（「物品」tab；字段与前台卡片一一对应） =====
  async loadDrivingSchools() {
    try {
      const data = await admin.drivingSchools()
      const list = data && data.list
      this.setData({ drivingSchools: Array.isArray(list) ? list : [] })
    } catch (e) { /* 读取失败保留旧列表 */ }
  },
  // 表单/列表行 → 服务端提交体（tags 支持数组或逗号分隔文本）
  buildSchoolPayload(form) {
    const tags = Array.isArray(form.tags)
      ? form.tags
      : String(form.tags || '').split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
    return {
      name: String(form.name || '').trim(),
      campus: form.campus || this.data.drivingSchoolCampusOptions[0],
      region: String(form.region || '').trim(),
      address: String(form.address || '').trim(),
      phone: String(form.phone || '').trim(),
      carTypes: String(form.carTypes || '').trim(),
      price: String(form.price || '').trim(),
      intro: String(form.intro || '').trim(),
      passRate: Number(form.passRate) || 0,
      level: form.level || 'A',
      tags,
      distanceKm: Number(form.distanceKm) || 0,
      cover: String(form.cover || '').trim(),
      contactQr: String(form.contactQr || '').trim(),
      contactName: String(form.contactName || '').trim(),
      // 坐标由「在地图上选点」得到（wx.chooseLocation）；0 = 未选点，用户端不显示地图入口。
      // 必须回传，否则编辑任一字段都会把已有坐标清零
      lat: Number(form.lat) || 0,
      lng: Number(form.lng) || 0,
      images: (form.images || []).slice(0, 9),
      detail: String(form.detail || '').trim(),
      sortOrder: Number(form.sortOrder) || 0,
      status: form.status === false || Number(form.status) === 0 ? 0 : 1
    }
  },
  beginDrivingSchoolCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=drivingSchool' }) },
  beginDrivingSchoolEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=drivingSchool&id=' + id }) },
  // 咨询二维码：单图上传，与封面同一套 wechat.uploadImages 通道
  // ===== 信息推送群卡片（「物品」tab，评分对象管理下方） =====
  async loadPushGroups() {
    try { this.setData({ pushGroups: await admin.pushGroups() }) } catch (err) {}
  },
  beginPushGroupCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=pushGroup' }) },
  beginPushGroupEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=pushGroup&id=' + id }) },
  // 卡片配图：与「驾校场地图片」同一套（扁平 form.images + .img-grid），一次可多选、追加不覆盖
  async togglePushGroup(e) {
    const row = this.data.pushGroups.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    const status = row.status ? 0 : 1
    if (!await this.confirm(status ? '启用卡片' : '停用卡片', `确定${status ? '启用' : '停用'}“${row.title}”吗？`)) return
    try {
      await admin.savePushGroup(row.id, { title: row.title, desc: row.desc, icon: row.icon, iconPath: row.iconPath, theme: row.theme, link: row.link, copyText: row.copyText, sortOrder: row.sortOrder, status })
      this.loadPushGroups()
    } catch (err) {}
  },
  async deletePushGroup(e) {
    const row = this.data.pushGroups.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    if (!await this.confirm('删除卡片', `删除后无法恢复。确定删除“${row.title}”吗？`)) return
    try { await admin.deletePushGroup(row.id); this.loadPushGroups() } catch (err) {}
  },
  // 训练场坐标：手动选点。高德对「公司全称」类地址的地理编码只到区县级（会钉到市中心），
  // POI 搜索又常命中别家驾校，所以这里不给自动解析，必须由管理员在地图上确认一次
  async toggleDrivingSchool(e) {
    const row = this.data.drivingSchools.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    const next = row.status ? 0 : 1
    if (!await this.confirm(next ? '启用驾校' : '停用驾校', `确定${next ? '启用' : '停用'}“${row.name}”吗？${next ? '启用后立即在用户端展示。' : '停用后用户端不再展示。'}`)) return
    try {
      await admin.updateDrivingSchool(row.id, this.buildSchoolPayload(Object.assign({}, row, { status: next })))
      this.loadDrivingSchools()
    } catch (err) {}
  },
  async deleteDrivingSchool(e) {
    const row = this.data.drivingSchools.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    if (!await this.confirm('删除驾校', `确定删除“${row.name}”吗？该操作不可恢复。`)) return
    try {
      await admin.deleteDrivingSchool(row.id)
      wx.showToast({ title: '已删除', icon: 'success' })
      this.loadDrivingSchools()
    } catch (err) {}
  },
  // ===== 驾校运营位（「物品」tab；横幅 / 筛选标签池 / 学车指南自定义页 / 校园圈学车落地页） =====
  async loadDrivingOps() {
    try {
      // 用 allSettled 而不是 all：Promise.all 只要一个接口 reject（如某个路由还没部署返回 404），
      // 整组结果全丢，后台四块内容一起变空白且没有任何提示。
      const settled = await Promise.allSettled([
        admin.drivingPromo(),
        admin.drivingServiceTags(),
        admin.drivingGuidePage(),
        admin.promoLandingPage()
      ])
      const [promo, tags, guide, promoLanding] = settled.map((r) => (r.status === 'fulfilled' ? r.value : null))
      const patch = {}
      if (promo) {
        patch.promoForm = {
          title: promo.title || '',
          sub: promo.sub || '',
          btnText: promo.btnText || '',
          tagsText: (promo.tags || []).join('、'),
          image: promo.image || '',
          status: promo.status ? 1 : 0
        }
        patch.promoUpdatedAtText = promo.updatedAt ? String(promo.updatedAt).slice(0, 10) : ''
      }
      // 与前台 loadTagPool 同口径：未配置/已下线 → 内置池；已保存（哪怕是空）→ 以配置为准。
      // 请求本身失败时不动这块 —— null 不等于「未配置」，误填内置池会让保存覆盖掉真配置
      if (settled[1].status === 'fulfilled') {
        const savedTags = tags && tags.status && Array.isArray(tags.tags) ? tags.tags : null
        const effectiveTags = savedTags || drivingSchool.SERVICE_TAGS
        patch.drivingTags = effectiveTags.map((name) => ({ name, removing: false }))
        patch.drivingTagInput = ''
        patch.drivingTagsSaved = !!savedTags
        patch.drivingTagsUpdatedAtText = tags && tags.updatedAt ? String(tags.updatedAt).slice(0, 10) : ''
      }
      patch.drivingGuide = {
        title: (guide && guide.title) || '',
        status: guide ? !!guide.status : true,
        updatedAtText: guide && guide.updatedAt ? String(guide.updatedAt).slice(0, 10) : ''
      }
      // 校园圈学车落地页（找驾校横幅跳转目标；与学车指南相互独立）
      patch.promoLanding = {
        title: (promoLanding && promoLanding.title) || '',
        status: promoLanding ? !!promoLanding.status : true,
        updatedAtText: promoLanding && promoLanding.updatedAt ? String(promoLanding.updatedAt).slice(0, 10) : ''
      }
      this.setData(patch)
    } catch (e) { /* 读取失败保留当前表单，不阻塞其他区块 */ }
  },
  onPromoInput(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ ['promoForm.' + key]: e.detail.value })
  },
  onPromoStatusSwitch(e) { this.setData({ 'promoForm.status': e.detail.value ? 1 : 0 }) },
  choosePromoImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = (res.tempFiles || [])[0]
        if (!file || !file.tempFilePath) return
        wx.showLoading({ title: '上传中...', mask: true })
        wechat.uploadImages([file.tempFilePath]).then((urls) => {
          wx.hideLoading()
          const url = (urls || [])[0]
          if (!url || !/^https:\/\//.test(url)) throw new Error('upload failed')
          this.setData({ 'promoForm.image': url })
        }).catch(() => {
          wx.hideLoading()
          wx.showToast({ title: '背景图上传失败，请重试', icon: 'none' })
        })
      }
    })
  },
  clearPromoImage() { this.setData({ 'promoForm.image': '' }) },
  async saveDrivingPromo() {
    const form = this.data.promoForm
    if (this.data.promoSaving) return
    if (!String(form.title || '').trim()) { wx.showToast({ title: '请填写主标题', icon: 'none' }); return }
    const tags = String(form.tagsText || '').split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
    this.setData({ promoSaving: true })
    try {
      await admin.saveDrivingPromo({
        title: String(form.title).trim(),
        sub: String(form.sub || '').trim(),
        btnText: String(form.btnText || '').trim(),
        tags,
        image: form.image || '',
        status: form.status ? 1 : 0
      })
      wx.showToast({ title: '已保存', icon: 'success' })
      this.loadDrivingOps()
    } catch (e) { /* 服务端校验信息已由 request 弹出 */ } finally {
      this.setData({ promoSaving: false })
    }
  },
  onDrivingTagInput(e) { this.setData({ drivingTagInput: e.detail.value }) },
  // 一次可粘贴多个（、或逗号分隔）；重复项静默跳过，超限与超长明确提示，口径与服务端一致
  addDrivingTags() {
    const parts = String(this.data.drivingTagInput || '').split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
    if (!parts.length) { wx.showToast({ title: '请先输入标签', icon: 'none' }); return }
    const list = this.data.drivingTags.slice()
    const exist = list.map((item) => item.name)
    for (const name of parts) {
      if (name.length > 8) { wx.showToast({ title: '「' + name + '」超过 8 字', icon: 'none' }); return }
      if (exist.indexOf(name) >= 0) continue
      if (list.length >= 12) { wx.showToast({ title: '最多 12 个标签', icon: 'none' }); return }
      list.push({ name, removing: false })
      exist.push(name)
    }
    this.setData({ drivingTags: list, drivingTagInput: '' })
  },
  // 两段式删除：先播「缩成圆点」动画，动画结束再真正移出数组。
  // transform 不影响布局，所以动画里同时收 max-width/margin，后面的标签才会平滑补位、容器高度同步收缩
  removeDrivingTag(e) {
    const index = Number(e.currentTarget.dataset.index)
    const tag = this.data.drivingTags[index]
    if (!tag || tag.removing) return
    this.setData({ ['drivingTags[' + index + '].removing']: true })
    setTimeout(() => {
      const list = this.data.drivingTags.filter((item) => item.name !== tag.name)
      this.setData({ drivingTags: list })
    }, 240)
  },
  async saveDrivingTags() {
    if (this.data.drivingTagsSaving) return
    const tags = this.data.drivingTags.filter((item) => !item.removing).map((item) => item.name)
    this.setData({ drivingTagsSaving: true })
    try {
      await admin.saveDrivingServiceTags({ tags, status: 1 })
      wx.showToast({ title: tags.length ? '已保存 ' + tags.length + ' 个标签' : '已清空标签', icon: 'none' })
      this.loadDrivingOps()
    } catch (e) {} finally {
      this.setData({ drivingTagsSaving: false })
    }
  },
  openDrivingGuideEditor() {
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=drivingGuide&edit=1' })
  },
  // 校园圈学车落地页（找驾校横幅跳转目标）：与学车指南分开的独立编辑入口
  openPromoLandingEditor() {
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=promoLanding&edit=1' })
  },

  // ===== 评分对象治理（「物品」tab；删除为软删，用户端立即不可见，可在「已删除」里恢复） =====
  async loadReviewTargets(page) {
    if (this.data.reviewTargetLoading) return
    const targetPage = Math.max(1, Number(page) || 1)
    this.setData({ reviewTargetLoading: true })
    try {
      const data = await admin.reviewTargets({
        category: this.data.reviewTargetCategory,
        state: this.data.reviewTargetState,
        keyword: this.data.reviewTargetKeyword,
        parentId: this.data.reviewTargetParentId,
        page: targetPage,
        pageSize: 20
      })
      const list = ((data && data.list) || []).map((row) => {
        const scope = []
        if (!row.parentId) scope.push(REVIEW_CATEGORY_TEXT[row.category] || row.category)
        if (row.campus) scope.push(row.campus)
        if (row.floor) scope.push(row.floor)
        if (row.grade) scope.push(row.grade)
        return Object.assign({}, row, {
          scopeText: scope.join(' · '),
          statText: `${row.ratingCount ? row.ratingAvg : '暂无'} 分 · ${row.ratingCount} 人评分 · ${row.commentCount} 条评价`,
          ownerText: '创建人：' + (row.createdByName || '未知') + (row.createdAt ? ' · ' + row.createdAt.slice(0, 10) : ''),
          // 根级食堂/商圈可下钻看子条目，子条目数直接标在行上
          childText: row.parentId || row.category === 'course'
            ? ''
            : `${row.childCount} 个${row.category === 'canteen' ? '窗口' : '店铺'}`,
          // 只有食堂/商圈的根级条目才带子对象，删除提示要说明连带范围
          childTip: row.category === 'course' || row.parentId ? '' : '，其下的窗口/店铺会一并删除'
        })
      })
      this.setData({
        reviewTargets: targetPage > 1 ? this.data.reviewTargets.concat(list) : list,
        reviewTargetPage: targetPage,
        reviewTargetTotal: Number((data && data.total) || 0),
        reviewTargetHasMore: !!(data && data.hasMore)
      })
    } catch (e) { /* 读取失败保留旧列表 */ } finally {
      this.setData({ reviewTargetLoading: false })
    }
  },
  // 点根条目行进子列表；课程与子条目本身没有下一级，直接忽略
  openReviewTargetChildren(e) {
    const dataset = e.currentTarget.dataset
    if (dataset.parent || dataset.category === 'course') return
    this.setData({
      reviewTargetParentId: Number(dataset.id) || 0,
      reviewTargetParentName: dataset.name || '',
      reviewTargetKeyword: ''
    })
    this.loadReviewTargets(1)
  },
  backReviewTargets() {
    this.setData({ reviewTargetParentId: 0, reviewTargetParentName: '' })
    this.loadReviewTargets(1)
  },
  chooseReviewTargetCategory(e) {
    this.setData({ reviewTargetCategory: String(e.currentTarget.dataset.cat || '') })
    this.loadReviewTargets(1)
  },
  chooseReviewTargetState(e) {
    this.setData({ reviewTargetState: String(e.currentTarget.dataset.state || '') })
    this.loadReviewTargets(1)
  },
  onReviewTargetKeyword(e) { this.setData({ reviewTargetKeyword: e.detail.value }) },
  searchReviewTargets() { this.loadReviewTargets(1) },
  loadMoreReviewTargets() { if (this.data.reviewTargetHasMore) this.loadReviewTargets(this.data.reviewTargetPage + 1) },
  async deleteReviewTarget(e) {
    const row = this.data.reviewTargets.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    if (!await this.confirm('删除评分对象', `删除“${row.name}”后用户端立即不可见${row.childTip}，可在「已删除」里恢复。`)) return
    try {
      const data = await admin.deleteReviewTarget(row.id)
      wx.showToast({ title: data && data.affected > 1 ? `已删除 ${data.affected} 条` : '已删除', icon: 'none' })
      this.loadReviewTargets(1)
    } catch (err) {}
  },
  async restoreReviewTarget(e) {
    const row = this.data.reviewTargets.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    try { await admin.restoreReviewTarget(row.id); wx.showToast({ title: '已恢复', icon: 'success' }); this.loadReviewTargets(1) } catch (err) {}
  },

  async loadServices() { const data = await admin.services(); const categories = (data && data.categories) || []; this.setData({ services: (data && data.list) || [], serviceCategories: categories, serviceCategoryNames: categories.map((c) => c.name) }) },
  beginServiceCreate() { if (!this.data.serviceCategories.length) { wx.showToast({ title: '请先在配置里添加服务分类', icon: 'none' }); return } wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=service' }) },
  beginServiceEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=service&id=' + id }) },
  async toggleService(e) { const row = this.data.services.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id)); if (!row) return; const status = row.status ? 0 : 1; if (!await this.confirm(status ? '上架服务' : '下架服务', `确定${status ? '上架' : '下架'}“${row.name}”吗？`)) return; try { await admin.updateService(row.id, { status }); this.loadServices() } catch (err) {} },
  async deleteService(e) { const row = this.data.services.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id)); if (!row) return; if (!await this.confirm('删除服务', `确定删除服务“${row.name}”吗？该操作不可恢复。`)) return; try { await admin.deleteService(row.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadServices() } catch (err) {} },

  onUserKeyword(e) { this.setData({ userKeyword: e.detail.value }) },
  async loadUsers() {
    const data = await admin.users({ keyword: this.data.userKeyword, page: 1, pageSize: 50 })
    const list = data && data.list
    this.setData({ users: Array.isArray(list) ? list : [] })
  },
  searchUsers() { this.loadUsers().catch(() => {}) },

  // ===== 学生认证 - 证件审核（2026-11-27）=====
  async loadStudentVerify() {
    const data = await admin.studentVerifyRequests({ status: this.data.verifyStatus, page: 1, pageSize: 50 })
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      statusText: row.status === 0 ? '待审核' : row.status === 1 ? '已通过' : '已驳回',
      statusClass: row.status === 0 ? 'pending' : row.status === 1 ? 'approved' : 'rejected',
      createdAtText: String(row.createdAt || '').replace('T', ' ').slice(0, 16)
    }))
    this.setData({ verifyRequests: list })
  },

  setVerifyStatus(e) {
    const status = Number(e.currentTarget.dataset.status)
    if (status === this.data.verifyStatus) return
    this.setData({ verifyStatus: status })
    this.loadStudentVerify().catch(() => {})
  },

  previewVerifyImage(e) {
    const urls = e.currentTarget.dataset.urls || []
    const current = e.currentTarget.dataset.current || (urls.length ? urls[0] : '')
    if (urls.length) wx.previewImage({ urls, current, showmenu: true })
  },

  approveVerify(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.showModal({
      title: '通过认证',
      content: '通过后该用户即可接单。',
      confirmText: '通过',
      success: (res) => {
        if (!res.confirm) return
        admin.reviewStudentVerify(id, 'approve', '').then(() => {
          wx.showToast({ title: '已通过', icon: 'success' })
          this.loadStudentVerify().catch(() => {})
        }).catch(() => {})
      }
    })
  },

  openRejectVerify(e) {
    this.setData({ showRejectModal: true, rejectId: Number(e.currentTarget.dataset.id) || 0, rejectDraft: '' })
  },

  closeRejectModal() {
    if (this.data.savingReject) return
    this.setData({ showRejectModal: false, rejectId: 0, rejectDraft: '' })
  },

  onRejectInput(e) { this.setData({ rejectDraft: e.detail.value }) },

  async confirmReject() {
    if (this.data.savingReject) return
    const id = this.data.rejectId
    const note = String(this.data.rejectDraft || '').trim()
    if (!id) return
    if (!note) {
      wx.showToast({ title: '请填写驳回理由', icon: 'none' })
      return
    }
    this.setData({ savingReject: true })
    try {
      await admin.reviewStudentVerify(id, 'reject', note)
      wx.showToast({ title: '已驳回', icon: 'success' })
      this.setData({ savingReject: false, showRejectModal: false, rejectId: 0, rejectDraft: '' })
      await this.loadStudentVerify()
    } catch (e) {
      this.setData({ savingReject: false })
    }
  },
  async loadWithdrawals() {
    const data = await admin.withdrawals({ page: 1, pageSize: 50, status: this.data.withdrawalStatus })
    const list = ((data && data.list) || []).map((row) => {
      // last_error 存的是「结论｜处置指引」，列表只显示结论，完整指引在失败弹窗里看
      const raw = String(row.lastError || '')
      return { ...row, lastErrorBrief: raw ? raw.split('｜')[0] : '', statusText: WITHDRAWAL_STATUS_TEXT[row.status] || row.status }
    })
    this.setData({ withdrawals: list })
  },
  chooseWithdrawalStatus(e) {
    this.setData({ withdrawalStatus: String(e.currentTarget.dataset.status || '') })
    this.loadWithdrawals()
  },

  // ===== 活动审核子页 =====
  chooseActivityAuditStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ activityAuditStatus: value === '' ? '' : String(value) })
    this.loadActivityAudits()
  },

  async loadActivityAudits() {
    const data = await admin.activityAudits({ page: 1, pageSize: 50, status: this.data.activityAuditStatus })
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      auditStatusText: ACTIVITY_AUDIT_STATUS_TEXT[row.auditStatus] || row.auditStatus || '已通过',
      badgeText: ACTIVITY_BADGE_TEXT[row.badge] || '',
      signupImages: Array.isArray(row.signupImages) ? row.signupImages : [],
      createdAtText: fmtDateTime(row.createdAt),
      auditTimeText: fmtDateTime(row.auditTime)
    }))
    this.setData({ activityAudits: list, activityAuditDetail: null })
  },

  // 查看活动详情（弹层）
  viewActivityAudit(e) {
    const id = Number(e.currentTarget.dataset.id)
    const item = this.data.activityAudits.find((row) => Number(row.id) === id)
    if (!item) return
    this.setData({ activityAuditDetail: item })
  },
  closeActivityAuditDetail() { this.setData({ activityAuditDetail: null }) },

  // 通过：确认后直接过审；驳回：打开意见表单（必填）
  async approveActivityAudit(e) {
    const id = Number(e.currentTarget.dataset.id)
    const item = this.data.activityAudits.find((row) => Number(row.id) === id)
      || (this.data.activityAuditDetail && this.data.activityAuditDetail.id === id ? this.data.activityAuditDetail : null)
    if (!item) return
    if (!await this.confirm('通过活动审核', `通过后「${item.title}」将对全校用户公开可见。`)) return
    try {
      await admin.auditActivity(id, 'approve')
      wx.showToast({ title: '已通过并发布', icon: 'success' })
      this.setData({ activityAuditDetail: null })
      this.loadActivityAudits()
    } catch (err) {}
  },

  rejectActivityAudit(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=activityAudit&id=' + id })
  },
  async reviewWithdrawal(e) {
    const id = Number(e.currentTarget.dataset.id); const action = e.currentTarget.dataset.action
    const retry = e.currentTarget.dataset.retry === '1'
    if (action === 'approve') {
      if (!await this.confirm(retry ? '重试打款' : '是否确定通过', retry ? '将用原商户单号重新向微信发起转账。' : '请确认该提现申请信息无误。')) return
    } else {
      if (!await this.confirm('驳回提现申请', '驳回后金额将退回用户余额。')) return
    }
    try {
      // silent：失败时由下方 showModal 展示完整处置指引，避免 toast 一闪而过
      await admin.reviewWithdrawal(id, action, '', { silent: true })
      wx.showToast({ title: action === 'approve' ? '已通过' : '已驳回', icon: 'success' })
      this.loadWithdrawals()
    } catch (err) {
      // 提现打款失败基本都不是程序问题，而是商户侧资金/权限配置问题
      //（最常见：微信商户【运营账户】余额不足）。必须把原因和怎么处理讲清楚。
      const detail = (err && err.data) || {}
      const lines = [String((err && err.message) || '提现审核失败')]
      if (detail.hint) lines.push('', detail.hint)
      if (detail.code) lines.push('', `错误码：${detail.code}`)
      wx.showModal({ title: '打款失败', content: lines.join('\n'), showCancel: false, confirmText: '知道了' })
      this.loadWithdrawals()
    }
  },
  async toggleUser(e) { const user = this.data.users.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id)); if (!user) return; const status = user.status ? 0 : 1; if (!await this.confirm(status ? '启用账号' : '禁用账号', `确定${status ? '启用' : '禁用'} ${user.nickName} 吗？`)) return; try { await admin.updateUserStatus(user.id, status); await this.loadUsers() } catch (err) {} },
  changeRole(e) { const id = Number(e.currentTarget.dataset.id); wx.showActionSheet({ itemList: ROLE_SHEET, success: async (res) => { const role = ROLE_OPTIONS[res.tapIndex]; if (!await this.confirm('修改角色', '角色变更会立即改变该账号的管理范围。')) return; try { await admin.updateUserRole(id, role); await this.loadUsers() } catch (err) {} } }) },

  // ===== 管理员管理 =====
  async loadAdmins() {
    const data = await admin.admins()
    const meId = Number(this.meId || 0)
    const admins = ((data && data.list) || []).map((row) => Object.assign({}, row, { isSelf: Number(row.id) === meId }))
    this.setData({ admins })
  },

  async changeAdminRole(e) {
    const id = Number(e.currentTarget.dataset.id)
    const admin0 = this.data.admins.find((row) => Number(row.id) === id)
    if (!admin0) return
    if (admin0.isSelf) return wx.showToast({ title: '不能修改自己的角色', icon: 'none' })
    wx.showActionSheet({ itemList: ROLE_SHEET, success: async (res) => {
      const role = ROLE_OPTIONS[res.tapIndex]
      if (role === admin0.role) return
      const roleName = ROLE_SHEET[res.tapIndex]
      if (!await this.confirm('调整角色', `将 ${admin0.nickName || '用户#' + id} 设为「${roleName}」？该操作会记录到操作日志。`)) return
      try {
        await admin.updateUserRole(id, role)
        wx.showToast({ title: '角色已调整', icon: 'success' })
        this.loadAdmins()
      } catch (err) {}
    } })
  },

  async toggleAdmin(e) {
    const id = Number(e.currentTarget.dataset.id)
    const admin0 = this.data.admins.find((row) => Number(row.id) === id)
    if (!admin0) return
    if (admin0.isSelf) return wx.showToast({ title: '不能停用自己的账号', icon: 'none' })
    const status = admin0.status ? 0 : 1
    if (!await this.confirm(status ? '启用管理员' : '停用管理员', `确定${status ? '启用' : '停用'} ${admin0.nickName || '用户#' + id} 吗？停用后该账号将无法登录。`)) return
    try {
      await admin.updateUserStatus(id, status)
      wx.showToast({ title: status ? '已启用' : '已停用', icon: 'success' })
      this.loadAdmins()
    } catch (err) {}
  },

  openAdminModal() { this.setData({ showAdminModal: true, adminQuery: '', adminRoleIndex: 0 }) },
  closeAdminModal() { if (!this.data.adminSaving) this.setData({ showAdminModal: false }) },
  onAdminQueryInput(e) { this.setData({ adminQuery: e.detail.value }) },
  onAdminRoleChange(e) { this.setData({ adminRoleIndex: Number(e.detail.value) || 0 }) },
  noop() {},

  async submitAdminCreate() {
    if (this.data.adminSaving) return
    const query = String(this.data.adminQuery || '').trim()
    if (!query) return wx.showToast({ title: '请填写用户 ID / 手机号 / 学号', icon: 'none' })
    const role = CREATE_ROLE_KEYS[this.data.adminRoleIndex] || 'content_admin'
    this.setData({ adminSaving: true })
    try {
      const result = await admin.createAdmin(query, role)
      wx.showToast({ title: '已设为管理员', icon: 'success' })
      this.setData({ showAdminModal: false, adminSaving: false, adminQuery: '' })
      this.loadAdmins()
      return result
    } catch (e) {
      this.setData({ adminSaving: false })
    }
  },

  // ===== 日志 tab：跑腿订单流程（替代原管理员操作日志） =====
  onErrandKeywordInput(e) { this.setData({ errandKeyword: e.detail.value }) },
  searchErrandOrders() { this.loadErrandOrders(1) },
  chooseErrandStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ errandStatus: value === '' ? '' : String(value) })
    this.loadErrandOrders(1)
  },
  async loadErrandOrders(page) {
    if (this.data.errandLoading) return
    this.setData({ errandLoading: true })
    try {
      const data = await admin.errandOrders({ page: page || 1, pageSize: 20, status: this.data.errandStatus, keyword: this.data.errandKeyword })
      const list = ((data && data.list) || []).map((row) => Object.assign({}, row, formatErrandRow(row)))
      this.setData({
        errandOrders: (page || 1) <= 1 ? list : this.data.errandOrders.concat(list),
        errandPage: page || 1,
        errandHasMore: !!(data && data.hasMore)
      })
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '订单流程加载失败', icon: 'none' })
    } finally {
      this.setData({ errandLoading: false })
    }
  },
  loadMoreErrandOrders() { if (this.data.errandHasMore) this.loadErrandOrders(this.data.errandPage + 1) },

  // ===== 日志 tab：接单完成率 / 冻结名单 =====
  onRunnerKeywordInput(e) { this.setData({ runnerKeyword: e.detail.value }) },
  searchRunners() { this.loadErrandRunners(1) },
  chooseRunnerOnly(e) {
    const value = e.currentTarget.dataset.only
    this.setData({ runnerOnly: value === '' ? '' : String(value) })
    this.loadErrandRunners(1)
  },
  async loadErrandRunners(page) {
    if (this.data.runnerLoading) return
    this.setData({ runnerLoading: true })
    try {
      const data = await admin.errandRunners({ page: page || 1, pageSize: 20, only: this.data.runnerOnly, keyword: this.data.runnerKeyword })
      const list = ((data && data.list) || []).map((row) => Object.assign({}, row, formatRunnerRow(row)))
      this.setData({
        errandRunners: (page || 1) <= 1 ? list : this.data.errandRunners.concat(list),
        runnerPage: page || 1,
        runnerHasMore: !!(data && data.hasMore)
      })
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '完成率数据加载失败', icon: 'none' })
    } finally {
      this.setData({ runnerLoading: false })
    }
  },
  loadMoreRunners() { if (this.data.runnerHasMore) this.loadErrandRunners(this.data.runnerPage + 1) },
  // 打开「解除接单冻结」确认弹窗（按钮只在「当前确实冻结中」时出现）。
  // 不用 wx.showModal：它的 content 在「多行 + editable 同开」时会被截断（只显示一行半），
  // editable 的输入框也是单行，长原因看不全。这里用自定义居中弹窗，正文完整换行、原因用 textarea。
  unfreezeRunner(e) {
    const userId = e.currentTarget.dataset.userId
    const name = e.currentTarget.dataset.name || userId
    if (!userId) return
    this.setData({
      runnerConfirm: {
        show: true,
        userId,
        loading: false,
        note: '',
        text: `确认解除「${name}」的接单冻结？`
      }
    })
  },
  closeRunnerConfirm() {
    this.setData({ 'runnerConfirm.show': false })
  },
  onRunnerNoteInput(e) {
    this.setData({ 'runnerConfirm.note': e.detail.value })
  },
  async submitRunnerConfirm() {
    const { userId, note } = this.data.runnerConfirm || {}
    if (!userId) return
    this.setData({ 'runnerConfirm.loading': true })
    try {
      await admin.unfreezeErrandRunner(userId, note || '')
      wx.showToast({ title: '已解除冻结', icon: 'success' })
      this.setData({ 'runnerConfirm.show': false })
      this.loadErrandRunners(1)
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '解除失败', icon: 'none' })
    } finally {
      this.setData({ 'runnerConfirm.loading': false })
    }
  },

  // ===== 日志 tab：订阅消息发送流水（客服排查「用户说收不到微信通知」）=====
  chooseLogScope(e) {
    const scope = String(e.currentTarget.dataset.scope || 'errand')
    if (scope === this.data.logScope) return
    // 切换分段时一并关掉其它分段残留的弹窗，避免「切过去又弹出来」
    this.setData({ logScope: scope, errandDetail: null, repairDetail: null, 'runnerConfirm.show': false })
    if (scope === 'subscribe') this.loadSubscribeLogs(1)
    else if (scope === 'repair') this.loadRepairOrders(1)
    else if (scope === 'runner') this.loadErrandRunners(1)
    else this.loadErrandOrders(1)
  },
  onSubscribeLogKeywordInput(e) { this.setData({ subscribeLogKeyword: e.detail.value }) },
  searchSubscribeLogs() { this.loadSubscribeLogs(1) },
  chooseSubscribeLogStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ subscribeLogStatus: value === '' ? '' : String(value) })
    this.loadSubscribeLogs(1)
  },
  async loadSubscribeLogs(page) {
    if (this.data.subscribeLogLoading) return
    this.setData({ subscribeLogLoading: true })
    try {
      const data = await admin.subscribeLogs({
        page: page || 1,
        pageSize: 20,
        status: this.data.subscribeLogStatus,
        keyword: this.data.subscribeLogKeyword
      })
      const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
        // 中文标签由服务端下发（subscribeService 的 TPL_CONFIG 是唯一真源）；老服务端没这字段时回落为原键
        tplLabel: row.tplLabel || row.tplType,
        statusText: SUBSCRIBE_STATUS_TEXT[row.status] || row.status,
        statusHint: SUBSCRIBE_STATUS_HINT[row.status] || '',
        errcodeHint: row.errcode ? (SUBSCRIBE_ERRCODE_HINT[Number(row.errcode)] || '') : '',
        // 必须走 fmtDateTime（按本机时区解析）。
        // 曾写成 String(row.createdAt).replace('T',' ').slice(0,19) —— 那是直接切 ISO 字符串，
        // 显示的是 UTC，比北京时间少 8 小时（截图里 #733 显示 15:49，实际是当天 23:49），
        // 排障时会误判「这条失败发生在下午」。
        timeText: fmtDateTime(row.createdAt)
      }))
      this.setData({
        subscribeLogs: (page || 1) <= 1 ? list : this.data.subscribeLogs.concat(list),
        subscribeLogPage: page || 1,
        subscribeLogHasMore: !!(data && data.hasMore),
        subscribeQuota: (data.quota || []).map((q) => {
          const users = Number(q.users || 0)
          const remain = Number(q.remain || 0)
          const sent = Number(q.sent || 0)
          // availableUsers 是服务端后加的字段。未升级时它是 undefined，
          // 此时不能照抄「N 人有额度」的文案（数字会空着），退化成只报订阅人数。
          const availableUsers = (q.availableUsers === undefined || q.availableUsers === null)
            ? null
            : Number(q.availableUsers)
          return Object.assign({}, q, {
            label: q.label || q.tplType,
            users,
            remain,
            sent,
            availableUsers,
            quotaText: availableUsers === null
              ? `${users} 人订阅过 / 剩余 ${remain} / 已发 ${sent}`
              : `${availableUsers} 人有额度（共 ${users} 人订阅过）/ 剩余 ${remain} / 已发 ${sent}`
          })
        }),
        subscribePendingTotal: Number(data.pendingTotal || 0)
      })
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '订阅日志加载失败', icon: 'none' })
    } finally {
      this.setData({ subscribeLogLoading: false })
    }
  },
  loadMoreSubscribeLogs() { if (this.data.subscribeLogHasMore) this.loadSubscribeLogs(this.data.subscribeLogPage + 1) },

  // ===== 日志 tab：维修信息（用户端提交的预约维修）=====
  // 用户提交预约后只落 repair_order 表，管理员此前没有入口可看，只能等用户自己反馈。
  // 这里按「预约时间倒序」列出全部预约，并把提交人的头像/昵称/手机号一并带出。
  onRepairKeywordInput(e) { this.setData({ repairKeyword: e.detail.value }) },
  searchRepairOrders() { this.loadRepairOrders(1) },
  chooseRepairStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ repairStatus: value === '' ? '' : String(value) })
    this.loadRepairOrders(1)
  },
  async loadRepairOrders(page) {
    if (this.data.repairLoading) return
    this.setData({ repairLoading: true })
    try {
      const data = await admin.repairOrders({
        page: page || 1,
        pageSize: 20,
        status: this.data.repairStatus,
        keyword: this.data.repairKeyword
      })
      const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
        nickName: row.nickName || ('用户 #' + row.userId),
        statusText: REPAIR_STATUS_TEXT[row.status] || row.status,
        statusClass: REPAIR_STATUS_CLASS[row.status] || 'cancelled',
        createdText: fmtDateTime(row.createdAt),
        paidText: fmtDateTime(row.paidAt),
        amountText: Number(row.amount || 0).toFixed(2),
        images: Array.isArray(row.images) ? row.images : [],
        // 上门服务内容：用户端只填了「故障描述」，device_type 是描述的前 20 字，优先展示完整描述
        serviceText: row.description || row.deviceType || '未填写'
      }))
      this.setData({
        repairOrders: (page || 1) <= 1 ? list : this.data.repairOrders.concat(list),
        repairPage: page || 1,
        repairHasMore: !!(data && data.hasMore),
        // 列表刷新后原弹窗里的对象已过期，一并关掉
        repairDetail: null
      })
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '维修信息加载失败', icon: 'none' })
    } finally {
      this.setData({ repairLoading: false })
    }
  },
  loadMoreRepairOrders() { if (this.data.repairHasMore) this.loadRepairOrders(this.data.repairPage + 1) },
  // 完整资料弹窗：提交人 + 上门信息 + 故障照片
  openRepairDetail(e) {
    const row = this.data.repairOrders.find((r) => Number(r.id) === Number(e.currentTarget.dataset.id))
    if (!row) return
    this.setData({ repairDetail: row })
  },
  closeRepairDetail() { this.setData({ repairDetail: null }) },
  previewRepairImage(e) {
    const detail = this.data.repairDetail
    if (!detail || !detail.images.length) return
    wx.previewImage({ current: detail.images[Number(e.currentTarget.dataset.index) || 0], urls: detail.images, showmenu: true })
  },
  // 管理员要打电话/加微信约上门时间，联系方式支持一键复制
  copyRepairContact(e) {
    const value = String(e.currentTarget.dataset.value || '')
    if (!value) return
    wx.setClipboardData({ data: value })
  },

  // 查看订单全流程详情：双方用户信息 + 各节点时间 + 流程时间线
  async openErrandDetail(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    try {
      const data = await admin.errandOrderDetail(id)
      const order = data.order || {}
      const logs = (data.logs || []).map((log) => ({
        id: log.id,
        text: ((log.actorName || '系统') + ' ' + (ERRAND_LOG_TEXT[log.action] || log.detail || log.action)),
        detail: log.detail || '',
        timeText: fmtDateTime(log.createdAt)
      }))
      const cancelledAt = data.cancelledAt || order.cancelledAt
      this.setData({
        errandDetail: {
          id: order.id,
          title: order.title,
          rewardText: Number(order.reward || 0).toFixed(2),
          statusText: ERRAND_STATUS_TEXT[order.status] || order.status,
          paymentText: ERRAND_PAYMENT_TEXT[order.paymentStatus] || order.paymentStatus || '',
          publisherName: order.publisherName || '未知用户',
          publisherAvatar: order.publisherAvatar || '',
          publisherPhone: order.publisherPhone || order.receiver_phone || order.receiverPhone || '未绑定',
          acceptorName: order.acceptorName || '',
          acceptorAvatar: order.acceptorAvatar || '',
          acceptorPhone: order.acceptorPhone || '未绑定',
          createdAtText: fmtDateTime(order.createdAt || order.created_at),
          acceptedAtText: fmtDateTime(order.acceptedAt || order.accepted_at) || '--',
          finishedAtText: fmtDateTime(order.finishedAt || order.finished_at) || '--',
          cancelledAtText: fmtDateTime(cancelledAt) || '--',
          remark: order.remark || '',
          // 异议裁决所需的原始状态与异议内容（disputed 时展示裁决按钮）
          status: order.status,
          finishDescription: order.finish_description || '',
          finishImages: Array.isArray(order.finish_images) ? order.finish_images : [],
          disputeReason: order.dispute_reason || '',
          disputedAtText: order.disputed_at ? fmtDateTime(order.disputed_at) : '',
          disputeResultText: ERRAND_DISPUTE_RESULT_TEXT[order.dispute_result] || '',
          disputeNote: order.dispute_note || '',
          disputeHandledAtText: order.dispute_handled_at ? fmtDateTime(order.dispute_handled_at) : '',
          logs
        }
      })
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '详情加载失败', icon: 'none' })
    }
  },
  closeErrandDetail() { this.setData({ errandDetail: null }) },

  // 订单详情内预览接单方提交的凭证图
  previewErrandImage(e) {
    const current = e.currentTarget.dataset.src
    const urls = (this.data.errandDetail && this.data.errandDetail.finishImages) || []
    if (current && urls.length) wx.previewImage({ current, urls, showmenu: true })
  },

  // 裁决议异订单：通过 = 异议成立（订单取消，赏金原路退回发单人）；拒绝 = 异议不成立（订单成立并结算给接单方）
  async reviewErrandDispute(e) {
    const detail = this.data.errandDetail
    if (!detail || detail.status !== 'disputed') return
    const action = e.currentTarget.dataset.action === 'approve' ? 'approve' : 'reject'
    const confirmText = action === 'approve'
      ? `确认「${detail.title}」的异议成立？订单将取消，赏金按原支付路径退回发单人。`
      : `确认驳回「${detail.title}」的异议？订单将成立并显示已完成，赏金转入接单方钱包。`
    if (!await this.confirm(action === 'approve' ? '通过异议' : '拒绝异议', confirmText)) return
    try {
      await admin.reviewErrandDispute(detail.id, action)
      wx.showToast({ title: action === 'approve' ? '已通过，订单取消并退款' : '已驳回，订单成立', icon: 'none' })
      this.setData({ errandDetail: null })
      this.loadErrandOrders(1)
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '处理失败', icon: 'none' })
    }
  },

  // ===== 群聊管理 tab =====
  // 群聊模块内的两个功能区切换：群聊信息（群聊列表与类别维护，即原有页面）/ 群聊审核（用户提交的建群申请）
  switchGroupChatView(e) {
    const view = e.currentTarget.dataset.view === 'audit' ? 'audit' : 'info'
    if (view === this.data.groupChatView) return
    wx.vibrateShort({ type: 'light' })
    // 与社团功能区切换保持一致：切换时关闭进行中的表单与详情弹窗，避免跨视图残留
    this.setData({ groupChatView: view, chatApplyDetail: null })
    this.loadCurrent()
  },

  async loadGroupChatData() {
    await Promise.all([this.loadGroupChatApplies(), this.loadGroupChatGroups(), this.loadGcCategories()])
  },

  // 群聊类别：服务端维护（回退内置默认），供类别编辑列表与群聊表单选择器共用
  async loadGcCategories() {
    try {
      const data = await admin.groupChatCategories()
      const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
        statusText: row.status ? '' : '已停用'
      }))
      const names = list.filter((row) => row.status).map((row) => row.name)
      this.setData({
        gcCategories: list,
        chatCategoryNames: names.length ? names : GC_CATEGORIES
      })
    } catch (e) {
      this.setData({ gcCategories: [], chatCategoryNames: GC_CATEGORIES })
    }
  },

  chooseGcApplyStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ groupChatApplyStatus: value === '' ? '' : String(value) })
    this.loadGroupChatApplies()
  },

  async loadGroupChatApplies() {
    const data = await admin.groupChatApplies({ page: 1, pageSize: 50, status: this.data.groupChatApplyStatus })
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      statusText: GC_APPLY_STATUS_TEXT[row.status] || row.status,
      images: Array.isArray(row.images) ? row.images : [],
      createdAtText: fmtDateTime(row.createdAt),
      reviewedAtText: row.reviewedAt ? fmtDateTime(row.reviewedAt) : '',
      // 创建人首字符头像兜底
      creatorChar: (row.nickName || '友').charAt(0),
      groupChar: (row.name || '群').charAt(0)
    }))
    this.setData({ groupChatApplies: list, chatApplyDetail: null })
  },

  // 群聊审核详情弹窗（审核 tab 用）
  viewChatApply(e) {
    const id = Number(e.currentTarget.dataset.id)
    const apply = this.data.groupChatApplies.find((row) => Number(row.id) === id)
    if (apply) this.setData({ chatApplyDetail: apply })
  },

  closeChatApplyDetail() {
    this.setData({ chatApplyDetail: null })
  },

  async loadGroupChatGroups() {
    const data = await admin.groupChatGroups({ page: 1, pageSize: 100 })
    const list = ((data && data.list) || []).map((item) => {
      const joinMode = JOIN_MODE_OPTIONS.find((opt) => opt.value === (item.joinMode || DEFAULT_JOIN_MODE)) || JOIN_MODE_OPTIONS[0]
      return Object.assign({}, item, {
        joinModeText: joinMode.label,
        // 进群方式为「扫码进群」但没传二维码：用户点进详情根本进不了群，列表上直接标红提醒
        missingQrcode: joinMode.value === 'qrcode' && !item.qrcodeUrl
      })
    })
    this.setData({ groupChatGroups: list })
  },

  // 通过/驳回：先打开审核意见表单，确认后提交（驳回必填意见）
  openChatReview(e) {
    const id = Number(e.currentTarget.dataset.id)
    const action = e.currentTarget.dataset.action === 'approve' ? 'approve' : 'reject'
    if (!id) return
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=chatReview&id=' + id + '&action=' + action })
  },

  async toggleChatGroup(e) {
    const group = this.data.groupChatGroups.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!group) return
    const status = group.status ? 0 : 1
    if (!await this.confirm(status ? '上架群聊' : '下架群聊', `确定${status ? '上架' : '下架'}「${group.name}」吗？下架后用户端立即不可见。`)) return
    try { await admin.updateGroupChatGroup(group.id, { status }); wx.showToast({ title: status ? '已上架' : '已下架', icon: 'success' }); this.loadGroupChatGroups() } catch (err) {}
  },

  async deleteChatGroup(e) {
    const group = this.data.groupChatGroups.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!group) return
    if (!await this.confirm('删除群聊', `确定删除「${group.name}」吗？删除后用户端不再展示该群聊。`)) return
    try { await admin.deleteGroupChatGroup(group.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadGroupChatGroups() } catch (err) {}
  },

  // 群聊编辑表单：字段与服务端 group_chat 表一一对应
  //   基础信息：name / categoryIndex / campus / intro / notice
  //   群成员与权限：ownerName / memberCount / joinModeIndex / needAudit
  //   展示素材：meta.avatarUrl / meta.qrcodeUrl / meta.gzhQrcodeUrl / meta.images
  //   展示与状态：isOfficial / customTag / sortOrder / status
  beginChatGroupCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=chatGroup' }) },

  beginChatGroupEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=chatGroup&id=' + id }) },

  // 群聊表单图片介绍：多张上传

  // ===== 群聊类别编辑 =====
  beginGcCategoryCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=gcCategory' }) },

  beginGcCategoryEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=gcCategory&id=' + id }) },

  async deleteGcCategory(e) {
    const category = this.data.gcCategories.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!category) return
    if (category.groupCount > 0) {
      wx.showModal({ title: '无法删除', content: `「${category.name}」下仍有 ${category.groupCount} 个群聊，请先移动或删除这些群聊。`, showCancel: false })
      return
    }
    if (!await this.confirm('删除群聊类别', `确定删除「${category.name}」吗？删除后用户端不再展示该类别。`)) return
    try { await admin.deleteGroupChatCategory(category.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadGcCategories() } catch (err) {}
  },

  // ===== 校园摄影大赛管理 tab（2026-12-16） =====
  // 前台「校园活动 → 校园摄影」的作品展示页与本页读同一套 photo_contest_* 表：
  // 本页下架 / 恢复会立即改变前台可见性与可投票状态；两处状态文案共用同一口径。
  onContestKeywordInput(e) { this.setData({ contestKeyword: e.detail.value }) },
  searchContest() { this.loadContest(true) },

  switchContestView(e) {
    const view = e.currentTarget.dataset.view === 'participants' ? 'participants' : 'entries'
    if (view === this.data.contestView) return
    this.setData({ contestView: view, contestPage: 1, contestMore: false, contestEntries: [], contestParticipants: [] })
    this.loadContest(true)
  },

  chooseContestStatus(e) {
    const status = e.currentTarget.dataset.status || 'all'
    if (status === this.data.contestStatus) return
    this.setData({ contestStatus: status })
    this.loadContest(true)
  },

  loadMoreContest() {
    if (this.data.contestLoading || !this.data.contestMore) return
    this.loadContest(false)
  },

  chooseContestSort(e) {
    const sort = e.currentTarget.dataset.sort || 'latest'
    if (sort === this.data.contestSort) return
    this.setData({ contestSort: sort, contestSelectedIds: [] })
    this.loadContest(true)
  },

  selectContestEntries(e) {
    const ids = (e.detail.value || []).map(Number)
    const entries = this.data.contestEntries.map((row) => Object.assign({}, row, { checked: ids.indexOf(Number(row.id)) >= 0 }))
    this.setData({ contestSelectedIds: ids, contestEntries: entries })
  },

  clearContestSelection() {
    const entries = this.data.contestEntries.map((row) => Object.assign({}, row, { checked: false }))
    this.setData({ contestSelectedIds: [], contestEntries: entries })
  },

  async batchAuditContestEntries(e) {
    const action = e.currentTarget.dataset.action === 'restore' ? 'restore' : 'remove'
    const ids = this.data.contestSelectedIds
    if (!ids.length) { wx.showToast({ title: '请先勾选作品', icon: 'none' }); return }
    const label = action === 'remove' ? '下架' : '恢复'
    if (!await this.confirm('批量' + label + '作品', '将' + label + '已选中的 ' + ids.length + ' 件作品，确定继续吗？')) return
    try {
      const res = await admin.batchAuditContestEntries(ids, action, '批量' + label, this.data.contestActiveId)
      wx.showToast({ title: '已' + label + ' ' + (Number(res && res.updated) || 0) + ' 件', icon: 'success' })
      this.setData({ contestSelectedIds: [] })
      this.loadContest(true)
    } catch (err) {}
  },

  // ===== 参赛信息：编辑 / 删除（多期次后台，2026-12-18） =====
  openContestParticipantEdit(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const p = (this.data.contestParticipants || []).find((row) => Number(row.id) === id)
    if (!id || !p) return
    this.setData({
      contestParticipantEdit: {
        show: true,
        saving: false,
        id,
        entryNoText: padNo(p.entryNo),
        displayName: p.displayName || '',
        realName: p.realName || '',
        phone: p.phone || '',
        email: p.email || ''
      }
    })
  },

  closeContestParticipantEdit() {
    if (this.data.contestParticipantEdit && this.data.contestParticipantEdit.saving) return
    this.setData({ 'contestParticipantEdit.show': false })
  },

  onContestParticipantInput(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    const patch = {}
    patch['contestParticipantEdit.' + key] = e.detail.value
    this.setData(patch)
  },

  async submitContestParticipantEdit() {
    const f = this.data.contestParticipantEdit || {}
    if (f.saving || !f.id) return
    const displayName = String(f.displayName || '').trim()
    if (!displayName) { wx.showToast({ title: '请填写展示昵称', icon: 'none' }); return }
    if (displayName.length > 16) { wx.showToast({ title: '展示昵称不能超过16个字', icon: 'none' }); return }
    const realName = String(f.realName || '').trim()
    if (realName && (realName.length < 2 || realName.length > 32)) { wx.showToast({ title: '真实姓名需为 2-32 个字', icon: 'none' }); return }
    const phone = String(f.phone || '').trim()
    const email = String(f.email || '').trim()
    this.setData({ 'contestParticipantEdit.saving': true })
    try {
      await admin.updateContestParticipant(f.id, { displayName, realName, phone, email })
      wx.showToast({ title: '参赛信息已保存', icon: 'success' })
      this.setData({ 'contestParticipantEdit.show': false, 'contestParticipantEdit.saving': false })
      this.loadContest(true)
    } catch (err) {
      this.setData({ 'contestParticipantEdit.saving': false })
    }
  },

  // 删除参赛者信息：需确认；已有作品记录时服务端拒绝（提示改用作品管理）
  async deleteContestParticipant(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const p = (this.data.contestParticipants || []).find((row) => Number(row.id) === id)
    if (!id || !p) return
    if (!await this.confirm('删除参赛人员', '确定删除 No.' + padNo(p.entryNo) + '「' + (p.displayName || '参赛选手') + '」的参赛信息吗？会同时清除其展示昵称与联系方式，删除后不可恢复；已有作品的参赛者不可删除。')) return
    try {
      await admin.deleteContestParticipant(id)
      wx.showToast({ title: '已删除', icon: 'success' })
      this.loadContest(true)
    } catch (err) {}
  },

  // 获奖名单导出：按表格（CSV）格式复制到剪贴板（含领奖联系方式），可直接粘贴到 Excel / 在线表格线下发奖
  async exportContestAwards() {
    if (this._exportingAwards) return
    this._exportingAwards = true
    try {
      const res = await admin.contestAwardExport(this.data.contestActiveId)
      const rows = (res && res.list) || []
      if (!rows.length) { wx.showToast({ title: '暂无获奖名单可导出', icon: 'none' }); return }
      const esc = (v) => '"' + String(v === undefined || v === null ? '' : v).replace(/"/g, '""') + '"'
      const header = ['奖项', '名次', '参赛号', '作品标题', '展示昵称', '真实姓名', '微信号或手机号', '邮箱', '票数', '奖品']
      const lines = [header.map(esc).join(',')]
      rows.forEach((r) => {
        lines.push([
          r.awardText, r.rankNo, 'No.' + padNo(r.entryNo), r.title, r.authorName, r.realName,
          r.phone, r.email, r.voteCount, r.awardPrize
        ].map(esc).join(','))
      })
      const csv = '\uFEFF' + lines.join('\r\n')
      wx.setClipboardData({
        data: csv,
        success: () => {
          wx.showModal({
            title: '获奖名单已复制',
            content: '已按表格（CSV）格式复制 ' + rows.length + ' 条获奖记录（含领奖联系方式），可直接粘贴到 Excel 或在线表格用于线下发奖。',
            showCancel: false,
            confirmText: '知道了'
          })
        }
      })
    } catch (err) {} finally { this._exportingAwards = false }
  },

  // 获奖公示海报：进入独立生成页（管理端 canvas 绘制后保存到相册）
  goContestAwardPoster() {
    const cid = Number(this.data.contestActiveId) || 0
    wx.navigateTo({ url: '/pkg-admin/admin/award-poster/index' + (cid ? '?contestId=' + cid : '') })
  },

  // ===== 期次管理（多期次，2026-12-17）：列表 / 切换 / 复制新建草稿 / 发布或重新开启 / 归档 =====
  async loadContestEditions() {
    try {
      const res = await admin.contestList()
      // 期次展示完全按管理员填写的标题（不再自动拼「第N期」前缀）
      const list = ((res && res.list) || []).map((item) => Object.assign({}, item))
      const picked = Number(this.data.contestActiveId) || 0
      const exists = picked && list.some((item) => Number(item.id) === picked)
      const activeId = exists ? picked : (Number(res && res.currentId) || (list[0] && Number(list[0].id)) || 0)
      const active = list.find((item) => Number(item.id) === activeId) || null
      this.setData({
        contestEditions: list,
        contestActiveId: activeId,
        contestActiveLabel: active ? (active.title || '校园摄影大赛') : ''
      })
    } catch (e) {
      // 期次列表失败不阻断主流程（按默认期次继续）
    }
  },

  // 切换当前管理的期次：清空该期列表与概览后重新加载
  chooseContestEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (!id || id === Number(this.data.contestActiveId)) return
    wx.vibrateShort({ type: 'light' })
    this.setData({
      contestActiveId: id,
      contestOverview: null,
      contestEntries: [],
      contestParticipants: [],
      contestSelectedIds: [],
      contestPage: 1,
      contestMore: false,
      contestLoaded: false,
      contestEditOpen: false
    })
    this.loadContest(true)
  },

  // 复制新建一期：打开自定义弹窗，由管理员填写新一期标题；以当前选中期次为模板建草稿（不含作品 / 票数 / 获奖）
  createContestEdition() {
    if (this.data.contestEditionBusy) return
    const sourceId = Number(this.data.contestActiveId) || 0
    const source = (this.data.contestEditions || []).find((item) => Number(item.id) === sourceId)
    const sourceTitle = source ? (source.title || '校园摄影大赛') : '当前期'
    this.setData({
      contestCreate: { show: true, saving: false, title: '', sourceId, sourceTitle }
    })
  },

  closeContestCreate() {
    if (this.data.contestCreate && this.data.contestCreate.saving) return
    this.setData({ 'contestCreate.show': false })
  },

  onContestCreateTitleInput(e) {
    this.setData({ 'contestCreate.title': e.detail.value })
  },

  async submitContestCreate() {
    const cfg = this.data.contestCreate || {}
    if (cfg.saving) return
    const newTitle = String(cfg.title || '').trim()
    if (!newTitle) { wx.showToast({ title: '请填写新一期标题', icon: 'none' }); return }
    if (newTitle.length > 64) { wx.showToast({ title: '标题不能超过64个字', icon: 'none' }); return }
    const ok = await this.confirm('创建新一期草稿', '将以「' + (cfg.sourceTitle || '当前期') + '」的说明、奖项方案与规则为模板，创建标题为「' + newTitle + '」的新一期草稿（不含作品、票数与获奖名单），创建后可在期次列表中点「发布」开启。确定创建吗？')
    if (!ok) return
    this.setData({ 'contestCreate.saving': true, contestEditionBusy: true })
    try {
      const created = await admin.createContest({ copyFromId: cfg.sourceId || undefined, title: newTitle })
      const contest = (created && created.contest) || null
      const patch = { 'contestCreate.show': false, 'contestCreate.saving': false, contestEditionBusy: false }
      if (contest && contest.id) patch.contestActiveId = Number(contest.id) || cfg.sourceId
      this.setData(patch)
      wx.showToast({ title: '已创建新一期草稿', icon: 'success' })
      await this.loadContestEditions()
      this.loadContest(true)
    } catch (err) {
      this.setData({ 'contestCreate.saving': false, contestEditionBusy: false })
    }
  },

  // 发布新一期草稿 / 重新开启已结束的往期（全局同一时间只允许一期进行中）
  async publishContestEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const item = (this.data.contestEditions || []).find((it) => Number(it.id) === id)
    if (!id || !item || this.data.contestEditionBusy) return
    const isDraft = !!item.isDraft
    const title = isDraft ? '发布新一期' : '重新开启往期'
    const content = isDraft
      ? '发布后「' + (item.title || '校园摄影大赛') + '」立即进行中，前台默认展示这一期。确定发布吗？'
      : '重新开启后该期恢复为进行中，已公布的获奖名单将清空（下次结束时重新评奖），前台默认展示这一期。确定重新开启吗？'
    if (!await this.confirm(title, content)) return
    this.setData({ contestEditionBusy: true })
    try {
      await admin.publishContest(id)
      wx.showToast({ title: isDraft ? '已发布' : '已重新开启', icon: 'success' })
      this.setData({ contestActiveId: id, contestEditionBusy: false })
      await this.loadContestEditions()
      this.loadContest(true)
    } catch (err) {
      this.setData({ contestEditionBusy: false })
    }
  },

  // 删除期次：仅草稿或空白期次可删；二次确认后彻底删除
  async deleteContestEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const item = (this.data.contestEditions || []).find((it) => Number(it.id) === id)
    if (!id || !item || this.data.contestEditionBusy) return
    const label = item.title || '校园摄影大赛'
    const first = await this.confirm('删除期次', '确定删除「' + label + '」吗？仅草稿或没有任何参赛 / 作品 / 票数 / 获奖记录的空白期次可删除，已有数据的往期请用「归档」保留。')
    if (!first) return
    const second = await this.confirm('再次确认删除', '删除后该期配置将彻底清除且不可恢复（无法通过「重新开启」找回）。确认删除「' + (item.title || '校园摄影大赛') + '」吗？')
    if (!second) return
    this.setData({ contestEditionBusy: true })
    try {
      await admin.deleteContest(id)
      wx.showToast({ title: '已删除', icon: 'success' })
      const patch = { contestEditionBusy: false }
      if (Number(this.data.contestActiveId) === id) {
        patch.contestActiveId = 0
        patch.contestOverview = null
        patch.contestEntries = []
        patch.contestParticipants = []
        patch.contestSelectedIds = []
        patch.contestEditOpen = false
      }
      this.setData(patch)
      await this.loadContestEditions()
      this.loadContest(true)
    } catch (err) {
      this.setData({ contestEditionBusy: false })
    }
  },

  // 取消归档：恢复可编辑（保持原已结束状态，不会自动重新开启）
  async unarchiveContestEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const item = (this.data.contestEditions || []).find((it) => Number(it.id) === id)
    if (!id || !item || this.data.contestEditionBusy) return
    if (!await this.confirm('取消归档', '取消归档后「' + (item.title || '校园摄影大赛') + '」恢复为可编辑（仍保持已结束状态，可修改信息、奖项或手动「重新开启」）。确定取消归档吗？')) return
    this.setData({ contestEditionBusy: true })
    try {
      await admin.unarchiveContest(id)
      wx.showToast({ title: '已取消归档', icon: 'success' })
      this.setData({ contestEditionBusy: false })
      await this.loadContestEditions()
      this.loadContest(true)
    } catch (err) {
      this.setData({ contestEditionBusy: false })
    }
  },

  // 归档往期：归档后只读，前台仍可在往期回顾中查看
  async archiveContestEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    const item = (this.data.contestEditions || []).find((it) => Number(it.id) === id)
    if (!id || !item || this.data.contestEditionBusy) return
    if (!await this.confirm('归档往期', '归档后「' + (item.title || '校园摄影大赛') + '」只读（不能再编辑或重新开启），前台仍可在往期回顾中查看。确定归档吗？')) return
    this.setData({ contestEditionBusy: true })
    try {
      await admin.archiveContest(id)
      wx.showToast({ title: '已归档', icon: 'success' })
      this.setData({ contestEditionBusy: false })
      await this.loadContestEditions()
      this.loadContest(true)
    } catch (err) {
      this.setData({ contestEditionBusy: false })
    }
  },

  async loadContest(reset) {
    const view = this.data.contestView
    const page = reset ? 1 : this.data.contestPage + 1
    // 请求令牌：快速切视图 / 搜索时丢弃过期响应，避免旧数据覆盖新列表
    const seq = (this._contestSeq = (this._contestSeq || 0) + 1)
    this.setData({ contestLoading: true, contestLoaded: false })
    if (reset) this.setData({ contestSelectedIds: [] })
    try {
      if (reset) {
        await this.loadContestEditions()
        if (seq !== this._contestSeq) return
      }
      const cid = Number(this.data.contestActiveId) || 0
      let overview = this.data.contestOverview
      if (reset) {
        const data = await admin.contestOverview(cid)
        if (seq !== this._contestSeq) return
        overview = {
          contest: (data && data.contest) || {},
          stats: (data && data.stats) || {},
          awards: ((data && data.awards) || []).map((row) => Object.assign({}, row, { entryNoText: padNo(row.entryNo) }))
        }
        // 奖项设置以服务端返回为准（后台可编辑，NULL 时服务端回退默认方案）
        const scheme = (overview.contest && Array.isArray(overview.contest.awardScheme) && overview.contest.awardScheme.length)
          ? overview.contest.awardScheme.map((item) => ({
            level: Number(item.level) || 0,
            name: item.name || '',
            prize: item.prize || ''
          }))
          : this.data.contestAwardScheme
        this.setData({ contestAwardScheme: scheme })
      }
      const params = { page, pageSize: 50, keyword: this.data.contestKeyword }
      if (cid) params.contestId = cid
      if (view === 'entries') {
        params.status = this.data.contestStatus
        params.sort = this.data.contestSort
        const res = await admin.contestEntries(params)
        if (seq !== this._contestSeq) return
        const selectedIds = reset ? [] : this.data.contestSelectedIds
        const rows = ((res && res.list) || []).map((row) => {
          const imageUrls = (Array.isArray(row.imageUrls) && row.imageUrls.length ? row.imageUrls : [row.imageUrl]).filter((url) => !!url)
          return Object.assign({}, row, {
            entryNoText: padNo(row.entryNo),
            createdAtText: fmtDateTime(row.createdAt),
            reportCount: Number(row.reportCount) || 0,
            // 多图作品：imageUrls 为全部图片（第一张封面），列表展示其余缩略图，点任意一张进大图预览
            imageUrls,
            checked: selectedIds.indexOf(Number(row.id)) >= 0,
            author: Object.assign({}, row.author, {
              nickName: (row.author && (row.author.displayName || row.author.nickName)) || '参赛选手'
            })
          })
        })
        this.setData({
          contestOverview: overview,
          contestEntries: reset ? rows : this.data.contestEntries.concat(rows),
          contestPage: page,
          contestMore: !!(res && res.hasMore),
          contestLoading: false,
          contestLoaded: true
        })
      } else {
        const res = await admin.contestParticipants(params)
        if (seq !== this._contestSeq) return
        const rows = ((res && res.list) || []).map((row) => Object.assign({}, row, {
          entryNoText: padNo(row.entryNo),
          createdAtText: fmtDateTime(row.createdAt)
        }))
        this.setData({
          contestOverview: overview,
          contestParticipants: reset ? rows : this.data.contestParticipants.concat(rows),
          contestPage: page,
          contestMore: !!(res && res.hasMore),
          contestLoading: false,
          contestLoaded: true
        })
      }
    } catch (err) {
      if (seq !== this._contestSeq) return
      this.setData({ contestLoading: false, contestLoaded: true })
      wx.showToast({ title: (err && err.message) || '加载失败，请重试', icon: 'none' })
    }
  },

  // 重新结算：按当前合法作品与固定奖项方案重算获奖名单（同奖项已通知过的不重复通知）
  async resettleContest() {
    if (!await this.confirm('重新结算获奖名单', '将按当前合法作品（已通过且未下架）的最终票数与固定奖项方案（第1名至第100名）重新评奖，并补发新获奖者通知。确定重新结算吗？')) return
    try {
      const res = await admin.settleContest({ force: true, contestId: this.data.contestActiveId || undefined })
      wx.showToast({ title: '已重新结算' + (res && res.awardsCount ? '（' + res.awardsCount + ' 件获奖）' : ''), icon: 'success' })
      this.loadContest(true)
    } catch (err) {}
  },

  previewContestImage(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const id = Number(ds.id) || 0
    const entry = id ? (this.data.contestEntries || []).find((row) => Number(row.id) === id) : null
    // 优先用该作品的全部图片（3-6 张，可左右滑）；旧数据 / 兜底用单张 data-url
    let urls = entry && Array.isArray(entry.imageUrls) && entry.imageUrls.length ? entry.imageUrls.slice() : []
    if (!urls.length) {
      const single = String(ds.url || (entry && entry.imageUrl) || '')
      if (single) urls = [single]
    }
    if (!urls.length) return
    const index = Math.max(0, Math.min(urls.length - 1, Number(ds.index) || 0))
    const current = urls[index] || urls[0]
    wx.previewImage({ urls, current, showmenu: true })
  },

  // 作品审核：下架（前台立即不可见、停止投票）/ 恢复
  async toggleContestEntry(e) {
    const id = Number(e.currentTarget.dataset.id)
    const entry = this.data.contestEntries.find((row) => Number(row.id) === id)
    if (!entry) return
    const action = entry.status === 1 ? 'remove' : 'restore'
    const title = action === 'remove' ? '下架作品' : '恢复作品'
    const content = action === 'remove'
      ? '下架后该作品在前台立即不可见、不能再被投票（已获得的票数保留）。确定下架吗？'
      : '恢复后该作品在前台重新展示并可继续被投票。确定恢复吗？'
    if (!await this.confirm(title, content)) return
    try {
      await admin.auditContestEntry(id, { action, note: action === 'remove' ? '管理员审核下架' : '', contestId: this.data.contestActiveId || undefined })
      wx.showToast({ title: action === 'remove' ? '已下架' : '已恢复', icon: 'success' })
      this.loadContest(true)
    } catch (err) {}
  },

  // 活动开关：结束活动后前台不能继续投稿 / 投票，已有作品与票数保留
  async toggleContestStatus() {
    const overview = this.data.contestOverview
    const contest = overview && overview.contest
    if (!contest) return
    const next = Number(contest.status) === 1 ? 0 : 1
    const title = next === 1 ? '重新开启活动' : '结束活动'
    const content = next === 1
      ? '重新开启后将清空已公布的获奖名单（已获通知不会撤回），用户可以继续投稿与投票，下次结束时重新评奖。确定开启吗？'
      : '结束后用户不能继续投稿与投票，系统将立即按当前票数与固定奖项方案（第1名至第100名）自动评奖并公布、通知获奖者（已有作品与票数保留）。确定结束吗？'
    if (!await this.confirm(title, content)) return
    try {
      await admin.updateContest({ status: next, contestId: this.data.contestActiveId || undefined })
      wx.showToast({ title: next === 1 ? '活动已开启' : '活动已结束', icon: 'success' })
      this.loadContest(true)
    } catch (err) {}
  },

  // ===== 校园摄影大赛：活动文字与截止时间编辑 =====
  // 'YYYY-MM-DD HH:mm:ss' → 'YYYY-MM-DD'（骨架屏/日期选择器只认日期）
  contestDateOf(text) {
    const m = String(text || '').match(/^(\d{4}-\d{2}-\d{2})/)
    return m ? m[1] : ''
  },

  buildContestEdit(contest) {
    const c = contest || {}
    return {
      coverUrl: c.coverUrl || '',
      title: c.title || '',
      subtitle: c.subtitle || '',
      intro: c.intro || '',
      entryOpenDate: this.contestDateOf(c.entryOpenAt),
      entryCloseDate: this.contestDateOf(c.entryCloseAt),
      voteOpenDate: this.contestDateOf(c.voteOpenAt),
      voteCloseDate: this.contestDateOf(c.voteCloseAt),
      dailyVoteLimit: String(c.dailyVoteLimit || 10)
    }
  },

  openContestEdit() {
    const overview = this.data.contestOverview
    const contest = (overview && overview.contest) || {}
    this.setData({ contestEditOpen: true, contestEdit: this.buildContestEdit(contest) })
  },

  closeContestEdit() {
    this.setData({ contestEditOpen: false })
  },

  onContestEditInput(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    const patch = {}
    patch['contestEdit.' + key] = e.detail.value
    this.setData(patch)
  },

  onContestEditDate(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    const patch = {}
    patch['contestEdit.' + key] = e.detail.value
    this.setData(patch)
  },

  clearContestEditDate(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    const patch = {}
    patch['contestEdit.' + key] = ''
    this.setData(patch)
  },

  // 活动封面图：选图后立即上传，保存修改时才落库生效（与标题/时间同一次保存）
  chooseContestCover() {
    if (this.data.contestCoverUploading) return
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = (res.tempFiles || [])[0]
        if (!file || !file.tempFilePath) return
        this.setData({ contestCoverUploading: true })
        wx.showLoading({ title: '上传中...', mask: true })
        wechat.uploadImages([file.tempFilePath]).then((urls) => {
          wx.hideLoading()
          const url = (urls || [])[0]
          if (!url || !/^https:\/\//.test(url)) throw new Error('upload failed')
          this.setData({ contestCoverUploading: false, 'contestEdit.coverUrl': url })
          wx.showToast({ title: '封面已上传，保存后生效', icon: 'none' })
        }).catch(() => {
          wx.hideLoading()
          this.setData({ contestCoverUploading: false })
          wx.showToast({ title: '封面上传失败，请重试', icon: 'none' })
        })
      }
    })
  },

  clearContestCover() {
    this.setData({ 'contestEdit.coverUrl': '' })
  },

  async saveContestEdit() {
    if (this.data.contestEditSaving) return
    if (this.data.contestCoverUploading) { wx.showToast({ title: '封面上传中，请稍候', icon: 'none' }); return }
    const f = this.data.contestEdit || {}
    const title = String(f.title || '').trim()
    if (!title) { wx.showToast({ title: '请填写活动标题', icon: 'none' }); return }
    const dailyVoteLimit = Number(f.dailyVoteLimit)
    if (!Number.isInteger(dailyVoteLimit) || dailyVoteLimit < 1 || dailyVoteLimit > 100) {
      wx.showToast({ title: '每人每天票数需为 1-100 的整数', icon: 'none' })
      return
    }
    if (f.entryOpenDate && f.entryCloseDate && f.entryOpenDate > f.entryCloseDate) {
      wx.showToast({ title: '投稿截止日期不能早于开始日期', icon: 'none' })
      return
    }
    if (f.voteOpenDate && f.voteCloseDate && f.voteOpenDate > f.voteCloseDate) {
      wx.showToast({ title: '投票截止日期不能早于开始日期', icon: 'none' })
      return
    }
    // 开始日期 00:00:00 生效 / 截止日期 23:59:59 结束（与前台 phaseOf 口径一致）；空值 = 不限制
    const buildTime = (date, suffix) => (date ? date + ' ' + suffix : null)
    const payload = {
      contestId: this.data.contestActiveId || undefined,
      coverUrl: String(f.coverUrl || '').trim(),
      title,
      subtitle: String(f.subtitle || '').trim(),
      intro: String(f.intro || '').trim(),
      entryOpenAt: buildTime(f.entryOpenDate, '00:00:00'),
      entryCloseAt: buildTime(f.entryCloseDate, '23:59:59'),
      voteOpenAt: buildTime(f.voteOpenDate, '00:00:00'),
      voteCloseAt: buildTime(f.voteCloseDate, '23:59:59'),
      dailyVoteLimit
    }
    this.setData({ contestEditSaving: true })
    try {
      await admin.updateContest(payload)
      wx.showToast({ title: '活动信息已保存', icon: 'success' })
      this.setData({ contestEditSaving: false, contestEditOpen: false })
      this.loadContest(true)
    } catch (err) {
      this.setData({ contestEditSaving: false })
    }
  },

  // ===== 奖项设置编辑（各档名称 / 奖品文案；保存后同步前台活动页奖品展示、获奖公示与结算） =====
  openAwardEdit() {
    const rows = (this.data.contestAwardScheme || []).map((item) => ({
      level: Number(item.level) || 0,
      name: item.name || '',
      prize: item.prize || ''
    }))
    this.setData({ awardEditOpen: true, awardEdit: rows })
  },

  closeAwardEdit() {
    if (this.data.awardEditSaving) return
    this.setData({ awardEditOpen: false })
  },

  onAwardEditInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    const key = e.currentTarget.dataset.key
    if (!Number.isInteger(index) || !key) return
    const patch = {}
    patch['awardEdit[' + index + '].' + key] = e.detail.value
    this.setData(patch)
  },

  async saveAwardEdit() {
    if (this.data.awardEditSaving) return
    const rows = (this.data.awardEdit || []).map((item) => ({
      level: Number(item.level) || 0,
      name: String(item.name || '').trim(),
      prize: String(item.prize || '').trim()
    }))
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i].name) { wx.showToast({ title: '请填写第' + (i + 1) + '档奖项名称', icon: 'none' }); return }
      if (rows[i].name.length > 20) { wx.showToast({ title: '奖项名称不能超过20个字', icon: 'none' }); return }
      if (!rows[i].prize) { wx.showToast({ title: '请填写第' + (i + 1) + '档奖品', icon: 'none' }); return }
      if (rows[i].prize.length > 60) { wx.showToast({ title: '奖品内容不能超过60个字', icon: 'none' }); return }
    }
    this.setData({ awardEditSaving: true })
    try {
      const payload = { awardScheme: rows }
      if (Number(this.data.contestActiveId) > 0) payload.contestId = Number(this.data.contestActiveId)
      const data = await admin.updateContest(payload)
      const scheme = (data && data.contest && Array.isArray(data.contest.awardScheme) && data.contest.awardScheme.length)
        ? data.contest.awardScheme
        : rows
      wx.showToast({ title: '奖项设置已保存', icon: 'success' })
      this.setData({ awardEditSaving: false, awardEditOpen: false, contestAwardScheme: scheme })
      this.loadContest(true)
    } catch (err) {
      this.setData({ awardEditSaving: false })
    }
  },

  // ===== 活动管理 tab =====
  // 活动模块内的两个功能区切换：活动信息（活动列表与上下架）/ 活动审核（用户发布的活动审核）
  switchActivityView(e) {
    const view = e.currentTarget.dataset.view === 'audit' ? 'audit' : 'info'
    if (view === this.data.activityView) return
    wx.vibrateShort({ type: 'light' })
    this.setData({ activityView: view, activityAuditDetail: null })
    this.loadCurrent()
  },
  onActivityKeywordInput(e) { this.setData({ activityKeyword: e.detail.value }) },
  searchActivities() { this.loadActivities() },
  async loadActivities() {
    const data = await admin.activities({ page: 1, pageSize: 50, keyword: this.data.activityKeyword })
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      badgeText: ACTIVITY_BADGE_TEXT[row.badge] || '',
      createdAtText: fmtDateTime(row.createdAt)
    }))
    this.setData({ activities: list })
  },

  // 活动详情：查看该活动的报名用户名单（入口仅出现在管理端活动卡片，接口侧校验 content.manage）
  openActivitySignups(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    this.signupActivityId = id
    this.signupSeq = 0
    this.setData({
      activitySignupKeyword: '',
      activitySignupLoading: true,
      activitySignupDetail: { activity: {}, list: [], total: 0, page: 0, hasMore: false }
    })
    this.loadActivitySignups(true)
  },

  closeActivitySignups() {
    this.signupActivityId = 0
    this.signupSeq = 0
    this.setData({ activitySignupDetail: null, activitySignupKeyword: '', activitySignupLoading: false })
  },

  onSignupKeywordInput(e) { this.setData({ activitySignupKeyword: e.detail.value }) },
  searchActivitySignups() { this.loadActivitySignups(true) },

  loadMoreActivitySignups() {
    const detail = this.data.activitySignupDetail
    if (this.data.activitySignupLoading || !detail || !detail.hasMore) return
    this.loadActivitySignups(false)
  },

  async loadActivitySignups(reset) {
    const id = this.signupActivityId
    if (!id) return
    if (!reset && this.data.activitySignupLoading) return
    const detail = this.data.activitySignupDetail || {}
    const page = reset ? 1 : (Number(detail.page) || 1) + 1
    // 请求令牌：切换活动或重复搜索时丢弃过期响应，避免旧数据覆盖新列表
    const seq = (this.signupSeq || 0) + 1
    this.signupSeq = seq
    this.setData({ activitySignupLoading: true })
    try {
      const data = await admin.activitySignups(id, { page, pageSize: 50, keyword: this.data.activitySignupKeyword })
      if (this.signupSeq !== seq || this.signupActivityId !== id) return
      const rows = ((data && data.list) || []).map((row) => Object.assign({}, row, {
        signedAtText: fmtDateTime(row.signedAt).slice(0, 16)
      }))
      const prev = reset ? [] : (detail.list || [])
      this.setData({
        activitySignupDetail: {
          activity: data.activity || {},
          list: prev.concat(rows),
          total: Number((data && data.total) || 0),
          page,
          hasMore: !!(data && data.hasMore)
        },
        activitySignupLoading: false
      })
    } catch (err) {
      if (this.signupSeq !== seq) return
      this.setData({ activitySignupLoading: false })
      if (reset) this.setData({ activitySignupDetail: null })
    }
  },

  // 点击手机号复制，便于管理员线下联系报名用户
  copySignupPhone(e) {
    const phone = String(e.currentTarget.dataset.phone || '').trim()
    if (phone) wx.setClipboardData({ data: phone })
  },

  beginActivityEdit(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=activity&id=' + id })
  },

  async toggleActivity(e) {
    const activity = this.data.activities.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!activity) return
    const status = activity.status ? 0 : 1
    if (!await this.confirm(status ? '上架活动' : '下架活动', `确定${status ? '上架' : '下架'}「${activity.title}」吗？下架后用户端立即不可见。`)) return
    try { await admin.updateActivity(activity.id, { status }); wx.showToast({ title: status ? '已上架' : '已下架', icon: 'success' }); this.loadActivities() } catch (err) {}
  },

  async deleteActivity(e) {
    const activity = this.data.activities.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!activity) return
    if (!await this.confirm('删除活动', `确定删除「${activity.title}」吗？删除后用户端不再展示该活动。`)) return
    try { await admin.deleteActivity(activity.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadActivities() } catch (err) {}
  },

  // ===== 社团管理 tab =====
  // 社团模块内的两个功能区切换：社团分类管理（现有页面）/ 社团审核
  switchClubView(e) {
    const view = e.currentTarget.dataset.view === 'audit' ? 'audit' : 'categories'
    if (view === this.data.clubAuditView) return
    wx.vibrateShort({ type: 'light' })
    this.setData({ clubAuditView: view, clubAuditDetail: null })
    this.loadCurrent()
  },

  async loadClubCategories() {
    const data = await admin.clubCategories()
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      scope: Array.isArray(row.scope) ? row.scope : [],
      features: Array.isArray(row.features) ? row.features : [],
      clubs: Array.isArray(row.clubs) ? row.clubs : []
    }))
    this.setData({ clubCategories: list, clubCategoryNames: list.map((row) => row.name) })
  },

  toggleExpandClubCategory(e) {
    const id = Number(e.currentTarget.dataset.id)
    this.setData({ expandedClubCategory: this.data.expandedClubCategory === id ? -1 : id })
  },

  async deleteClubCategory(e) {
    const category = this.data.clubCategories.find((row) => Number(row.id) === Number(e.currentTarget.dataset.id))
    if (!category) return
    if (!await this.confirm('删除社团分类', `确定删除「${category.name}」吗？该分类及其中 ${category.clubTotal} 个社团将一并隐藏，用户端立即不再展示。`)) return
    try { await admin.deleteClubCategory(category.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadClubCategories() } catch (err) {}
  },

  async toggleClub(e) {
    const club = this.findClubById(Number(e.currentTarget.dataset.id))
    if (!club) return
    const status = club.status ? 0 : 1
    if (!await this.confirm(status ? '上架社团' : '下架社团', `确定${status ? '上架' : '下架'}「${club.name}」吗？`)) return
    try { await admin.updateClub(club.id, { status }); wx.showToast({ title: status ? '已上架' : '已下架', icon: 'success' }); this.loadClubCategories() } catch (err) {}
  },

  async deleteClub(e) {
    const club = this.findClubById(Number(e.currentTarget.dataset.id))
    if (!club) return
    if (!await this.confirm('删除社团', `确定删除「${club.name}」吗？删除后无法恢复。`)) return
    try { await admin.deleteClub(club.id); wx.showToast({ title: '已删除', icon: 'success' }); this.loadClubCategories() } catch (err) {}
  },

  findClubById(id) {
    for (const category of this.data.clubCategories) {
      const club = (category.clubs || []).find((row) => Number(row.id) === id)
      if (club) return club
    }
    return null
  },

  // ===== 社团审核（用户端「申请创建社团」提交的申请） =====
  chooseClubApplyStatus(e) {
    const value = e.currentTarget.dataset.status
    this.setData({ clubApplyStatus: value === '' ? '' : String(value) })
    this.loadClubApplies()
  },

  async loadClubApplies() {
    const seq = (this._clubApplySeq = (this._clubApplySeq || 0) + 1)
    const data = await admin.clubApplies({ page: 1, pageSize: 50, status: this.data.clubApplyStatus })
    if (seq !== this._clubApplySeq) return
    const list = ((data && data.list) || []).map((row) => Object.assign({}, row, {
      statusText: CLUB_APPLY_STATUS_TEXT[row.status] || row.status,
      images: Array.isArray(row.images) ? row.images : [],
      createdAtText: fmtDateTime(row.createdAt),
      reviewedAtText: row.reviewedAt ? fmtDateTime(row.reviewedAt) : '',
      // 申请人首字符头像兜底
      creatorChar: (row.nickName || '友').charAt(0),
      clubChar: (row.name || '社').charAt(0)
    }))
    this.setData({ clubApplies: list, clubAuditDetail: null })
  },

  // 申请详情弹窗：申请人头像、昵称、手机号等个人信息与全部申请材料
  viewClubApply(e) {
    const id = Number(e.currentTarget.dataset.id)
    const apply = this.data.clubApplies.find((row) => Number(row.id) === id)
    if (apply) this.setData({ clubAuditDetail: apply })
  },

  closeClubApplyDetail() {
    this.setData({ clubAuditDetail: null })
  },

  previewClubApplyImg(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const apply = this.data.clubAuditDetail
    const urls = apply ? [apply.avatarUrl, apply.qrcodeUrl, apply.adminQrcodeUrl, apply.gzhQrcodeUrl].filter(Boolean).concat(apply.images || []) : [url]
    wx.previewImage({ urls: urls.length ? urls : [url], current: url, showmenu: true })
  },

  // 通过/驳回：先打开审核意见表单，确认后提交（驳回必填意见）
  openClubReview(e) {
    const id = Number(e.currentTarget.dataset.id)
    const action = e.currentTarget.dataset.action === 'approve' ? 'approve' : 'reject'
    if (!id) return
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=clubReview&id=' + id + '&action=' + action })
  },

  beginClubCategoryCreate() { wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=clubCategory' }) },

  beginClubCategoryEdit(e) { const id = Number(e.currentTarget.dataset.id); if (id) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=clubCategory&id=' + id }) },

  beginClubCreate(e) {
    const categoryId = Number(e.currentTarget.dataset.id || 0)
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=club' + (categoryId ? '&categoryId=' + categoryId : '') })
  },

  beginClubEdit(e) {
    const clubId = Number(e.currentTarget.dataset.id)
    if (clubId) wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=club&id=' + clubId })
  },

  // 表单内校区选择（全部校区 + 四个校区）

  // 取消：与打开表单时的快照比对，有未保存的修改时先二次确认，避免误触丢数据

  editCertLabel(e) {
    const userId = Number(e.currentTarget.dataset.id)
    const currentLabel = String(e.currentTarget.dataset.certlabel || '')
    this.setData({ showCertModal: true, certUserId: userId, certDraft: currentLabel })
  },

  onCertInput(e) { this.setData({ certDraft: e.detail.value }) },

  previewVerifyImg(e) {
    const src = e.currentTarget.dataset.src
    if (src) wx.previewImage({ urls: [src], current: src, showmenu: true })
  },

  // 长按认证截图：统一二维码识别菜单（识别 / 预览）
  onImageQrScan(e) {
    const src = e.currentTarget.dataset.src
    qr.recognize(src, src ? [src] : [])
  },

  closeCertModal() {
    if (!this.data.savingCert) this.setData({ showCertModal: false, certUserId: 0, certDraft: '' })
  },

  async saveCertLabel() {
    if (this.data.savingCert) return
    const userId = this.data.certUserId
    if (!userId) return
    const certLabel = String(this.data.certDraft || '').trim()
    this.setData({ savingCert: true })
    try {
      await admin.updateCertLabel(userId, certLabel)
      wx.showToast({ title: certLabel ? '认证已设置' : '认证已清除', icon: 'success' })
      this.setData({ showCertModal: false, certUserId: 0, certDraft: '', savingCert: false })
      await this.loadUsers()
    } catch (e) {
      this.setData({ savingCert: false })
    }
  },

  // 解除学生认证（删除教务绑定）：认证只影响接单，解除后需重新认证才能接单
  revokeStudentVerify(e) {
    const userId = Number(e.currentTarget.dataset.id)
    const username = String(e.currentTarget.dataset.username || '')
    if (!userId) return
    wx.showModal({
      title: '解除学生认证',
      content: '解除后该用户将无法接单，需要重新用学号密码认证。' + (username ? '\n当前绑定学号：' + username : ''),
      confirmText: '解除',
      confirmColor: '#e5484d',
      success: (res) => {
        if (!res.confirm) return
        admin.revokeStudentVerify(userId).then(() => {
          wx.showToast({ title: '已解除学生认证', icon: 'success' })
          this.loadUsers()
        }).catch(() => {})
      }
    })
  }
})
