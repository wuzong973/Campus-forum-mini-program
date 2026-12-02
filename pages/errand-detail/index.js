const auth = require('../../utils/auth')
const request = require('../../utils/request')
const qr = require('../../utils/qr')
const { runPullDownRefresh } = require('../../utils/refresh')
const errandStatus = require('../../utils/errand-status')
const nav = require('../../utils/nav')

// 订单信息统一使用 YYYY-MM-DD HH:mm:ss 展示（与订单编号的紧凑时间规则一致）
function toDashText(value) {
  if (!value) return ''
  const d = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

// 期望完成时间独立展示行已删除（2026-11-10）：该信息改由公开描述正文的
// 「期望完成时间：」快捷标签承载，详情页不再单独解析/展示。

// 订单记录动作 → 展示文案（与后端 errand_order_log.action 对应）
// 订单流水文案：取消申请已改为「谁申请、对方批」的双向流程，同一个 action 双方都会用到。
// 因此这几条一律写成方向中立的一句话，谁申请/谁同意由服务端写入的 detail 说明；
// 取值顺序改为 detail 优先（见 showLogs），否则中立文案会把关键上下文盖掉。
const LOG_LABELS = {
  created: '发布订单，等待同学接单',
  accepted: '同学接单，订单进行中',
  cancel_requested: '有新的取消申请，等待对方处理',
  cancel_approved: '取消申请已同意，订单已终止，赏金原路退回',
  cancel_rejected: '取消申请被拒绝，订单继续进行',
  self_cancel: '接单方因自身原因取消接单，订单已终止，赏金原路退回',
  finished: '订单完成',
  cancelled: '发布者取消订单，赏金原路退回',
  timeout_cancelled: '订单超时，系统自动取消',
  deadline_cancelled: '超过截止接单时间，系统自动取消，赏金原路退回'
}

const STATUS_TEXT = {
  pending: '待接单 ···',
  accepted: '进行中 ···',
  finishing: '待确认 ···',
  disputed: '有异议 ···',
  finished: '已完成',
  cancelled: '已取消'
}

// 接单方提交完成后，发单人需在 2 小时内确认；逾期既未确认也未提出异议时由系统自动确认完成
const AUTO_CONFIRM_HOURS = 2

const PUBLISHER_AVATARS = ['👨🏻', '👩🏻', '🧑🏻', '👨🏼', '👩🏼', '🧑🏼']

Page({
  data: {
    id: '',
    order: null,
    loading: true,
    canViewRemark: false,
    statusBarHeight: 20,
    navBarHeight: 44,
    statusText: '',
    bottomMode: '', // acceptor / publisher / ownerPending / pending / finished / ''
    requestPending: false,
    canHandleRequest: false,
    canViewLogs: false,
    canContact: false,
    cancelRequest: null,
    logs: [],
    showLogs: false,
    guideStep: 0,
    accepting: false,
    showReview: false,
    reviewRating: 5,
    reviewContent: '',
    reviewing: false,
    showContactSheet: false,
    contactPhoneText: '',
    contactWechat: '',
    // 进行中的订单（非发单人非接单人）打开时提示「已被接走」并引导返回接单大厅
    showTakenPopup: false,
    takenAcceptorName: '',
    takenAcceptorAvatar: '',
    // 发单人查看接单方提交完成的详情弹窗（含确认完成 / 拒绝并提异议入口）
    showSubmitSheet: false,
    // 异议填写弹窗
    showDisputeSheet: false,
    disputeContent: '',
    disputing: false,
    confirming: false,
    // 待确认状态下的等待时长（HH:mm:ss，每秒刷新）
    waitText: '00:00:00',
    autoConfirmHours: AUTO_CONFIRM_HOURS
  },

  onLoad(options) {
    if (!auth.requireLogin('查看订单详情需要先登录')) {
      setTimeout(() => nav.goBack('/pages/errand/index'), 300)
      return
    }
    const app = getApp()
    this.setData({
      id: options.id || '',
      statusBarHeight: app.globalData.statusBarHeight || 20,
      navBarHeight: app.globalData.navBarHeight || 44
    })
    this.loadOrder()
  },

  onShow() {
    // 从取消接单/提交完成页返回时刷新订单状态
    if (this._entered) this.loadOrder()
    this._entered = true
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadOrder())
  },

  onUnload() {
    // 待确认等待计时器：页面销毁时清理，避免后台持续 setData
    this.stopWaitTimer()
  },

  goBack() {
    // 订单详情是群播报短链 / 订阅消息的落地页，可能是冷启动进来的第一页：
    // 那时页面栈里只有本页，wx.navigateBack 会失败，按钮看起来「点了没反应」
    // （2026-11-24 录屏反馈）。没有上一页就回接单大厅。
    nav.goBack('/pages/errand/index')
  },

  loadOrder() {
    if (!this.data.id) return
    this.setData({ loading: true })
    request.get('/errand/' + this.data.id, {}, true).then((data) => {
      const order = this.normalizeOrder(data.order)
      this.applyOrder(order, data.cancelRequest || null, !!data.canViewRemark)
      this.reconcilePendingPayment(order)
    }).catch(() => this.setData({ loading: false }))
  },

  // 支付后小程序被杀（没点「返回商家」）时客户端轮询中断，订单会短暂停留在「待支付」。
  // 发单人打开这类订单时主动问一次服务端支付状态（服务端向微信查单并入账），
  // 已扣款的单当场变「待接单」—— 与回调、卡单兜底任务形成三重保险
  reconcilePendingPayment(order) {
    if (!order || order.role !== 'publisher' || order.status !== 'pending') return
    if (this._reconciledSuccess === this.data.id) return
    const payStatus = String(order.paymentStatus || order.payment_status || '').toUpperCase()
    if (['SUCCESS', 'REFUNDED', 'REFUNDING'].indexOf(payStatus) > -1) return
    request.get('/errand/' + this.data.id + '/payment-status', {}, true, { silent: true, retries: 0 }).then((state) => {
      if (state && state.status === 'SUCCESS' && this._reconciledSuccess !== this.data.id) {
        this._reconciledSuccess = this.data.id
        wx.showToast({ title: '支付已确认，订单生效', icon: 'success' })
        this.loadOrder()
      }
    }).catch(() => {})
  },

  applyOrder(order, cancelRequest, canViewRemark) {
    const status = order ? order.status : ''
    const role = order ? order.role : 'viewer'
    const requestPending = !!(cancelRequest && cancelRequest.status === 'pending' && status === 'accepted')
    // 取消申请是「谁申请、对方批」：接单方申请 → 发单人处显按钮；发单人申请 → 接单方处显按钮。
    // 用 requesterId 与订单双方比对（而不是看当前用户是发单人还是接单人），
    // 否则发单人自己提交的申请会在自己页面上出现「同意取消」按钮，等于单方面取消。
    const requestByPublisher = requestPending &&
      Number(cancelRequest.requesterId || cancelRequest.requester_id) ===
        Number(order && (order.publisherId || order.publisher_id))
    const canHandleRequest = requestPending &&
      ((requestByPublisher && role === 'acceptor') || (!requestByPublisher && role === 'publisher'))
    let bottomMode = ''
    if (status === 'accepted') {
      if (role === 'acceptor') bottomMode = requestByPublisher ? 'acceptorReview' : 'acceptor'
      else if (role === 'publisher') bottomMode = 'publisher'
    } else if (status === 'finishing') {
      // 接单方已提交完成：发单人看到「提出异议 / 确认完成」，接单方等待发单人确认
      bottomMode = role === 'publisher' ? 'publisherConfirm' : (role === 'acceptor' ? 'acceptorFinishing' : '')
    } else if (status === 'disputed') {
      bottomMode = role === 'publisher' ? 'disputedPublisher' : (role === 'acceptor' ? 'disputedAcceptor' : '')
    }     else if (status === 'pending') bottomMode = role === 'publisher' ? 'ownerPending' : (role === 'viewer' ? 'pending' : '')
    // 已完成：只有接单人能去评价（此前未判角色，浏览者也会看到「到手佣金 / 去评价」）
    else if (status === 'finished') bottomMode = role === 'viewer' ? '' : 'finished'
    const guideStep = status === 'pending' ? 1
      : (status === 'accepted' || status === 'finishing' || status === 'disputed' ? 3 : (status === 'finished' ? 4 : 0))
    // 浏览者点开已被他人接走的订单：仅首次进入时弹窗引导返回大厅，避免刷新反复打扰。
    // 待确认/有异议同属「已被接走」，一并引导 —— 否则第三方会停在别人的交接阶段页面上
    const showTaken = (status === 'accepted' || status === 'finishing' || status === 'disputed')
      && role === 'viewer' && !this._takenPrompted
    if (showTaken) this._takenPrompted = true
    this.setData({
      order,
      cancelRequest,
      canViewRemark,
      loading: false,
      statusText: STATUS_TEXT[status] || '',
      bottomMode,
      guideStep,
      requestPending,
      requestByPublisher,
      canHandleRequest,
      requestRequesterLabel: requestByPublisher ? '发单人' : '接单方',
      requestReviewerLabel: requestByPublisher ? '接单方' : '发单人',
      // 订单流水与联系方式只对当事人开放（后端 /logs 对第三方直接 403）；
      // 待接单订单的浏览者保留联系入口，点了走 onContact 的「先接单」引导。
      canViewLogs: role !== 'viewer',
      canContact: role === 'publisher' || role === 'acceptor' || status === 'pending',
      // 隐私信息卡（收件人/电话/楼栋房号等）：接单后仅订单双方可见
      privacyVisible: !!order && canViewRemark !== false &&
        ['accepted', 'finishing', 'disputed', 'finished'].indexOf(status) > -1,
      privacyHasContent: this.hasPrivacyContent(order),
      contactPhoneText: this.buildContactPhoneText(order),
      contactWechat: this.buildContactWechat(order),
      showTakenPopup: showTaken,
      takenAcceptorName: (order && order.acceptorName) || '其他同学',
      takenAcceptorAvatar: (order && order.acceptorAvatar) || ''
    })
    this.startWaitTimer(order)
  },

  // 待确认状态下的「已等待」计时：以接单方提交完成时间为起点，每秒刷新一次
  startWaitTimer(order) {
    this.stopWaitTimer()
    if (!order || order.status !== 'finishing' || !order.finishSubmittedAt) return
    const base = new Date(String(order.finishSubmittedAt).replace(' ', 'T')).getTime()
    if (Number.isNaN(base)) return
    const tick = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - base) / 1000))
      this.setData({ waitText: this.formatDuration(elapsed) })
    }
    tick()
    this._waitTimer = setInterval(tick, 1000)
  },

  stopWaitTimer() {
    if (this._waitTimer) {
      clearInterval(this._waitTimer)
      this._waitTimer = null
    }
  },

  formatDuration(seconds) {
    const p = (n) => String(n).padStart(2, '0')
    return p(Math.floor(seconds / 3600)) + ':' + p(Math.floor((seconds % 3600) / 60)) + ':' + p(seconds % 60)
  },

  // 电话联系文案：接单方优先拨"发单方发布订单时填写的手机号"（receiver_phone），
  // 发单人联系接单方时展示接单人注册手机号（服务端 contact_phone）
  buildContactPhoneText(order) {
    return this.getContactPhone(order) ? '拨打 ' + this.getContactPhone(order) : ''
  },

  // 联系方式里的电话：只认真正的 11 位大陆手机号。
  // 历史订单的 receiver_phone 有可能存的是微信号（旧版发布页在没填手机号时会把微信号塞进这个字段，
  // 详见 server/utils/migrations.js 的 backfillErrandWechatId），拿它去拨号只会打不通。
  getContactPhone(order) {
    if (!order) return ''
    const raw = order.role === 'publisher'
      ? (order.contactPhone || '')
      : (order.receiverPhone || order.contactPhone || '')
    return /^1[3-9]\d{9}$/.test(String(raw).trim()) ? String(raw).trim() : ''
  },

  // 微信号：接单人用发单人发布时留的订单级微信号（wechat_id）；
  // 发单人联系接单人用接单人的用户级微信号（服务端 detail 下发的 contact_wechat）。
  // 没值时返回空串，弹窗里就不显示这一行，避免出现点了没反应的入口。
  buildContactWechat(order) {
    if (!order) return ''
    if (order.role === 'publisher') {
      return String(order.contactWechat || order.contact_wechat || '').trim()
    }
    return String(order.wechatId || order.wechat_id || '').trim()
  },

  // 隐私信息卡有没有内容可展示：全空时按参考版式显示居中的「暂无隐私信息」，
  // 不留一张只有标题的空卡。
  // 接单方视角（2026-11-10）：结构化行已删，只看发单人写的原文（privateInfo）与图片
  hasPrivacyContent(order) {
    if (!order) return false
    if (order.role === 'publisher') return !!(order.acceptorName || order.contactPhone || order.acceptedText)
    return !!(order.privateInfo || (order.privateImages || []).length)
  },

  normalizeOrder(order) {
    if (!order) return null
    const createdText = toDashText(order.createdAt || order.created_at)
    const deadlineText = toDashText(order.acceptDeadline || order.accept_deadline)
    const acceptedRaw = order.acceptedAt || order.accepted_at
    const finishedRaw = order.finishedAt || order.finished_at
    const contactPhone = order.contact_phone || ''
    // 接单人的用户级微信号（服务端只对发单人下发，联系方式弹窗的「微信联系」用）
    const contactWechat = order.contactWechat || order.contact_wechat || ''
    const finishImages = order.finishImages || order.finish_images || []
    const orderImages = order.images || []
    // 订单编号：按图四版式 “e + 下单时间 + 订单id” 展示
    const orderNo = 'e' + String(createdText).replace(/\D/g, '') + order.id
    const reward = Number(order.reward || order.totalAmount || 0)
    const publisherId = Number(order.publisherId || order.publisher_id || 0)
    // 发单人真实头像与昵称（服务端 JOIN sys_user 返回；账号注销等缺失时兜底匿名形象）
    const publisherName = order.publisher_name || order.publisherName || ('神秘同学' + publisherId)
    const publisherAvatarUrl = order.publisher_avatar || order.publisherAvatar || ''
    // mock 数据历史拼写为 accepter，统一归一化为后端的 acceptor
    const role = order.role === 'publisher' ? 'publisher' : (order.role === 'acceptor' || order.role === 'accepter' ? 'acceptor' : 'viewer')
    return Object.assign({}, order, {
      role,
      rewardText: reward ? reward.toFixed(2) : '0.00',
      publisherEmoji: PUBLISHER_AVATARS[publisherId % PUBLISHER_AVATARS.length],
      publisherAvatar: publisherAvatarUrl,
      publisherName,
      pickupAddr: order.pickupAddr || order.pickup_addr || '',
      deliveryAddr: order.deliveryAddr || order.delivery_addr || '',
      receiverName: order.receiverName || order.receiver_name || '',
      receiverPhone: order.receiverPhone || order.receiver_phone || '',
      // 发单人发布时填的微信号（服务端只对订单双方下发）
      wechatId: order.wechatId || order.wechat_id || '',
      deliveryBuilding: order.deliveryBuilding || order.delivery_building || '',
      deliveryRoom: order.deliveryRoom || order.delivery_room || '',
      // 发布页「隐私信息」（取件码/门牌号等）：仅订单双方可见，服务端对 viewer 剔除
      privateInfo: order.privateInfo || order.private_info || '',
      // 发布页「隐私信息」区上传的图片（仅接单者可见）：与公开 images 完全分开
      privateImages: Array.isArray(order.privateImages || order.private_images)
        ? (order.privateImages || order.private_images)
        : [],
      description: order.description || order.desc || '',
      genderRequirement: order.genderRequirement || order.gender_requirement || '',
      pickupTimeType: order.pickupTimeType || order.pickup_time_type || '尽快',
      createdText,
      deadlineText,
      acceptedText: toDashText(acceptedRaw),
      finishedText: toDashText(finishedRaw),
      orderNoText: orderNo,
      contactPhone,
      contactWechat,
      finishImages: Array.isArray(finishImages) ? finishImages : [],
      orderImages: Array.isArray(orderImages) ? orderImages : [],
      finishDescription: order.finish_description || order.finishDescription || '',
      finishSubmittedAt: order.finish_submitted_at || order.finishSubmittedAt || '',
      finishSubmittedText: toDashText(order.finish_submitted_at || order.finishSubmittedAt),
      // 接单方身份（发单人视角的「接单人」卡片与「已被接走」弹窗都需要）
      acceptorName: order.acceptor_name || order.acceptorName || '',
      acceptorAvatar: order.acceptor_avatar || order.acceptorAvatar || '',
      // 异议信息
      disputeReason: order.dispute_reason || order.disputeReason || '',
      disputedText: toDashText(order.disputed_at || order.disputedAt),
      disputeResult: order.dispute_result || order.disputeResult || '',
      disputeNote: order.dispute_note || order.disputeNote || '',
      disputeHandledText: toDashText(order.dispute_handled_at || order.disputeHandledAt),
      isOwner: order.role === 'publisher'
    })
  },

  // 接单：大厅与详情页两个入口都必须过学生认证守卫。
  // 此前详情页没有守卫，未认证用户从详情页点「立即接单」会直接撞到服务端的 403，
  // 只看到一句错误提示而得不到「去认证」的引导。
  async onAccept() {
    const order = this.data.order
    if (!order || order.status !== 'pending' || this.data.accepting) return
    if (!(await auth.requireStudentReady())) return
    // 联系方式预检：本地两个都空时引导先去资料页填写（服务端 accept 仍会兜底校验）
    if (!(await auth.requireContactReady())) return
    wx.showModal({
      title: '确认接单',
      content: '接单后请尽快完成订单，30分钟内因自身原因可直接取消接单。',
      success: (result) => {
        if (!result.confirm) return
        this.setData({ accepting: true })
        request.post('/errand/' + order.id + '/accept', {}, true).then(() => {
          errandStatus.publish(order.id, 'accepted')
          wx.showToast({ title: '接单成功', icon: 'success' })
          this.loadOrder()
        }).finally(() => this.setData({ accepting: false }))
      }
    })
  },

  openComplete() {
    if (this.data.requestPending) {
      wx.showToast({ title: '取消申请处理中，请耐心等待', icon: 'none' })
      return
    }
    if (this.data.order && this.data.order.id) wx.navigateTo({ url: '/pages/errand-complete/index?id=' + this.data.order.id })
  },

  openCancel() {
    if (this.data.order && this.data.order.id) wx.navigateTo({ url: '/pages/errand-cancel/index?id=' + this.data.order.id })
  },

  // ===== 待确认状态：查看提交详情 / 确认完成 / 提出异议 =====
  openSubmitSheet() {
    const order = this.data.order
    if (!order) return
    // 该弹窗是发给发单人核对提交结果的（内含「确认已完成」），第三方不得打开
    if (order.role !== 'publisher') return
    this.setData({ showSubmitSheet: true })
  },

  closeSubmitSheet() {
    if (this.data.confirming) return
    this.setData({ showSubmitSheet: false })
  },

  // 发单人确认完成：订单正式完成，赏金自动转入接单方钱包
  onConfirmComplete() {
    const order = this.data.order
    if (!order || this.data.confirming) return
    // 与服务端 confirm 的「仅发单人可确认完成」保持同一条口径：
    // 不在前端先把确认弹窗放出来，避免第三方点了弹窗、后端 403、界面却毫无反馈
    if (order.role !== 'publisher') return
    wx.showModal({
      title: '确认完成',
      content: '确认后订单正式完成，赏金将转入接单方钱包，且不可撤销。',
      cancelText: '再想想',
      confirmText: '确认完成',
      confirmColor: '#347ff2',
      success: (r) => {
        if (!r.confirm) return
        this.setData({ confirming: true })
        request.post('/errand/' + order.id + '/confirm', {}, true).then(() => {
          errandStatus.publish(order.id, 'done')
          wx.showToast({ title: '订单已完成', icon: 'success' })
          this.setData({ showSubmitSheet: false })
          this.loadOrder()
        }).catch((error) => {
          // 不静默吞错：此前这里是空 catch，确认失败时用户看到的是「点了没反应」。
          // 401 已由 utils/request 统一弹过「登录已失效」，这里不重复提示。
          if (!(error && error.requiresLogin)) {
            wx.showToast({ title: (error && error.message) || '确认失败，请重试', icon: 'none' })
          }
        }).finally(() => this.setData({ confirming: false }))
      }
    })
  },

  // 拒绝提交结果并提出异议：填写异议内容后订单转「有异议」，由客服介入并推送管理后台
  openDisputeSheet() {
    if (!this.data.order) return
    this.setData({ showSubmitSheet: false, showDisputeSheet: true })
  },

  closeDisputeSheet() {
    if (this.data.disputing) return
    this.setData({ showDisputeSheet: false })
  },

  onDisputeInput(e) {
    this.setData({ disputeContent: e.detail.value })
  },

  submitDispute() {
    const order = this.data.order
    if (!order || this.data.disputing) return
    const reason = this.data.disputeContent.trim()
    if (!reason) {
      wx.showToast({ title: '请填写异议内容', icon: 'none' })
      return
    }
    this.setData({ disputing: true })
    request.post('/errand/' + order.id + '/dispute', { reason }, true).then(() => {
      wx.showToast({ title: '异议已提交', icon: 'success' })
      this.setData({ showDisputeSheet: false, disputeContent: '' })
      this.loadOrder()
    }).catch(() => {}).finally(() => this.setData({ disputing: false }))
  },

  // 联系客服：复用页面内 contact-admin 组件（在线联系微信客服 / 添加管理员微信）
  contactService() {
    const comp = this.selectComponent('#serviceAdmin')
    if (comp) comp.openMenu()
  },

  // 「来晚啦！该订单已被其他同学接走」弹窗
  closeTakenPopup() {
    this.setData({ showTakenPopup: false })
  },

  backToHall() {
    this.setData({ showTakenPopup: false })
    wx.switchTab({ url: '/pages/errand/index' })
  },

  openCancelPublisher() {
    if (this.data.order && this.data.order.id) wx.navigateTo({ url: '/pages/errand-cancel/index?id=' + this.data.order.id + '&role=publisher' })
  },

  onContact() {
    const order = this.data.order
    if (!order) return
    // 尚未接单的浏览者：聊天/电话仅限接单人与发单人，引导先接单
    if (order.role !== 'publisher' && order.role !== 'acceptor' && order.status === 'pending') {
      wx.showToast({ title: '接单后即可与发单人沟通', icon: 'none' })
      return
    }
    // 两种联系方式都拿不到时不开空弹窗，直接说明原因
    if (!this.buildContactWechat(order) && !this.getContactPhone(order)) {
      wx.showToast({ title: '对方暂未提供联系方式', icon: 'none' })
      return
    }
    // 弹出联系方式选择：微信联系 / 电话联系
    this.setData({ showContactSheet: true })
  },

  closeContactSheet() {
    this.setData({ showContactSheet: false })
  },

  // 微信联系：复制发单人发布时填写的微信号，由用户自行到微信添加好友。
  // 站内「在线联系」（errand-chat）已按需求从本弹窗移除，大厅/消息页的入口不受影响。
  onWechatContact() {
    this.setData({ showContactSheet: false })
    const wechat = this.data.contactWechat
    if (!wechat) {
      wx.showToast({ title: '对方未填写微信号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: wechat,
      success: () => wx.showToast({ title: '微信号已复制，去微信添加好友', icon: 'none' })
    })
  },

  // 电话联系：调起系统拨号。号码取"发单方发布订单时填写的手机号"；
  // 发单人联系接单方时无发布手机号，使用接单人注册手机号
  onPhoneContact() {
    this.setData({ showContactSheet: false })
    const phone = this.getContactPhone(this.data.order)
    if (!phone) {
      wx.showToast({ title: '对方暂未提供联系电话', icon: 'none' })
      return
    }
    wx.makePhoneCall({
      phoneNumber: String(phone),
      fail: () => {} // 用户取消拨号属正常操作，不提示错误
    })
  },

  copyOrderNo() {
    const order = this.data.order
    if (!order) return
    wx.setClipboardData({
      data: order.orderNoText,
      success: () => wx.showToast({ title: '订单编号已复制', icon: 'none' })
    })
  },

  // 复制隐私信息字段（收件人/电话/地址等）：data-text 由 WXML 传入
  copyPrivacy(e) {
    const text = String((e.currentTarget && e.currentTarget.dataset.text) || '').trim()
    if (!text) return
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '已复制', icon: 'none' })
    })
  },

  // 拨打隐私信息里的电话（data-phone 由 WXML 传入）
  onDialPrivacy(e) {
    const phone = String((e.currentTarget && e.currentTarget.dataset.phone) || '').trim()
    if (!phone || !/^[\d\-+ ]+$/.test(phone)) return
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
  },

  previewFinishImage(e) {
    const current = e.currentTarget.dataset.src
    if (!current) return
    wx.previewImage({ current, urls: this.data.order.finishImages, showmenu: true })
  },

  previewOrderImage(e) {
    const current = e.currentTarget.dataset.src
    if (!current) return
    wx.previewImage({ current, urls: this.data.order.orderImages || [], showmenu: true })
  },

  // 隐私信息图片预览（取件码截图等，仅接单者可见）
  previewPrivateImage(e) {
    const current = e.currentTarget.dataset.src
    if (!current) return
    wx.previewImage({ current, urls: this.data.order.privateImages || [], showmenu: true })
  },

  // 长按图片：统一二维码识别菜单（识别 / 预览），完成凭证图与取消凭证图共用
  onImageQrScan(e) {
    const { url, urls } = e.currentTarget.dataset
    qr.recognize(url, urls)
  },

  openLogs() {
    // 与 /errand/:id/logs 的「仅参与双方可见」同口径，避免第三方点了只收到 403
    if (!this.data.canViewLogs) return
    request.get('/errand/' + this.data.id + '/logs', {}, true).then((data) => {
      const list = (data && data.list) || []
      this.setData({
        logs: list.map((item) => ({
          id: item.id,
          // detail 优先：服务端写入的流水已含「谁申请、什么原因、是否同意」，
          // 比这里的通用文案更准确（双向取消申请尤其依赖它）
          text: (item.actor_name ? item.actor_name + '　' : '') + (item.detail || LOG_LABELS[item.action] || item.action),
          timeText: toDashText(item.created_at)
        })),
        showLogs: true
      })
    }).catch(() => { /* request.js 已按服务端 message 弹过提示，这里不再覆盖成笼统文案 */ })
  },

  closeLogs() {
    this.setData({ showLogs: false })
  },

  // 处理取消申请（谁申请、对方批）：接单方申请→发单人处理；发单人申请→接单方处理
  respondRequest(e) {
    const request_ = this.data.cancelRequest
    if (!request_ || !this.data.canHandleRequest) return
    const approve = e.currentTarget.dataset.approve === '1'
    const byPublisher = !!this.data.requestByPublisher
    const requesterLabel = byPublisher ? '发单人' : '接单方'
    wx.showModal({
      title: approve ? `同意${requesterLabel}取消` : `拒绝${requesterLabel}取消`,
      content: approve
        ? `同意后订单将终止，赏金将按原支付路径退回。`
        : `拒绝后订单继续进行，${requesterLabel}需按要求完成订单。`,
      cancelText: '再想想',
      confirmText: approve ? '同意取消' : '确认拒绝',
      confirmColor: approve ? '#347ff2' : '#ee4444',
      success: (r) => {
        if (!r.confirm) return
        request.post('/errand/cancel-requests/' + request_.id + '/review', { approve }, true).then(() => {
          wx.showToast({ title: approve ? '已同意取消' : '已拒绝该申请', icon: 'success' })
          this.loadOrder()
        }).catch(() => {})
      }
    })
  },

  previewRequestImage(e) {
    const request_ = this.data.cancelRequest
    const current = e.currentTarget.dataset.src
    if (!request_ || !current) return
    const urls = Array.isArray(request_.images) ? request_.images : []
    if (!urls.length) return
    wx.previewImage({ current, urls, showmenu: true })
  },

  noop() {},

  openReview() {
    this.setData({ showReview: true })
  },

  closeReview() {
    if (!this.data.reviewing) this.setData({ showReview: false })
  },

  chooseRating(e) {
    this.setData({ reviewRating: Number(e.currentTarget.dataset.rating) })
  },

  onReviewInput(e) {
    this.setData({ reviewContent: e.detail.value })
  },

  submitReview() {
    const order = this.data.order
    if (!order || this.data.reviewing) return
    this.setData({ reviewing: true })
    request.post('/errand/' + order.id + '/review', {
      rating: this.data.reviewRating,
      content: this.data.reviewContent.trim()
    }, true).then(() => {
      wx.showToast({ title: '评价成功', icon: 'success' })
      this.setData({ showReview: false, reviewContent: '' })
    }).finally(() => this.setData({ reviewing: false }))
  },

  // 右侧浮动导航
  goPublish() {
    if (!auth.requireLogin('发布跑腿需要先登录')) return
    wx.navigateTo({ url: '/pages/errand-publish/index' })
  },

  goHallHome() {
    wx.switchTab({ url: '/pages/errand/index' })
  }
})
