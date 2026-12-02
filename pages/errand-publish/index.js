const auth = require('../../utils/auth')
const request = require('../../utils/request')
const api = require('../../utils/api')
const wechat = require('../../utils/wechat')
const subscribe = require('../../utils/subscribe')
const campusUtil = require('../../utils/campus')
const { runPullDownRefresh } = require('../../utils/refresh')
const LAST_FORM_KEY = 'errand_last_form'

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    privateInfo: '',
    wechatId: '',
    useLastContact: false,
    // 校区不再手选：取个人资料里的校区随订单提交（服务端要求非空）
    campus: '',
    receiverName: '',
    receiverPhone: '',
    // 备注凭证
    remark: '',
    // 公开描述不传照片（2026-11-10）：取件截图等凭证统一引导到下方「隐私信息」的上传区
    // 隐私信息（可选文字 + 图片）：文案 privateInfo，图片走独立数组 ——
    // 必须与公开 images 分开，否则隐私图会随公开图进大厅
    privateImages: [],
    maxPrivateImages: 3,
    // 金额
    baseAmount: '',
    totalAmount: '',
    // 期望完成时间（2026-11-10）：独立输入框已删，改为公开描述卡片的快捷标签
    // （点击把「期望完成时间：」插入描述正文），不再单独收集期望时间输入
    agreed: false,
    submitting: false,
    publishBanners: [],
    // 顶部「订阅跑腿订单提醒」入口：订阅生效（偏好开 + 微信侧已授权）后隐藏，
    // 在设置页关闭「代拿/跑腿通知」后重新出现（见 refreshErrandPublishSubscribeEntry）
    showErrandPublishSubscribeEntry: false,
    errandPublishSubscribeChecked: false
  },

  onLoad() {
    // 未支付订单复用记录：{ id, formKey, images }，支付成功/订单关闭后清除
    this._pendingOrder = null
    this._createKey = ''
    const app = getApp()
    this.setData({ statusBarHeight: app.globalData.statusBarHeight || 20, navBarHeight: app.globalData.navBarHeight || 44 })
    if (!auth.requireLogin('发布跑腿需要先登录')) {
      setTimeout(() => wx.navigateBack(), 500)
    }
    // 轮播横幅由 onShow 统一拉取（首次进入 onShow 也会触发）
    // 根据个人设置（个人中心校区）自动选中校区
    this.applyProfileCampus()
  },

  onShow() {
    // 管理员后台更新发布横幅样式后，再次进入发布页即可同步（onLoad 只走一次）
    this.loadPublishBanners()
    // 订阅状态可能在设置页被改动（开启/关闭「代拿/跑腿通知」），每次进入都重算入口显隐
    this.refreshErrandPublishSubscribeEntry()
  },

  // ===== 顶部「订阅跑腿订单提醒」入口 =====
  // 与原「支付发布」按钮走同一个 errandPublish 触发组（errandAccepted + errandFinished +
  // errandCancelled），逻辑复用 utils/subscribe.js 的统一封装，原有逻辑一概不动。
  // 显隐口径 entryVisible('errandPublish')：偏好已开且微信侧已授权才隐藏，
  // 因此在设置页关闭「代拿/跑腿通知」后入口会自动重新出现。
  refreshErrandPublishSubscribeEntry() {
    // 本地判定为「需要引导」时直接显示（不发额外请求）；
    // 本地认为「已订阅」时再复核一次服务端额度 —— 额度是「点一次允许发一条」，
    // 高频场景（评论/私信）极易用尽；用尽后必须让入口重新出现，否则用户无从重新订阅。
    if (typeof subscribe.entryVisibleAsync === 'function') {
      subscribe.entryVisibleAsync('errandPublish')
        .then((need) => this.setData({ showErrandPublishSubscribeEntry: !!need, errandPublishSubscribeChecked: false }))
        .catch(() => {})
      return
    }
    const visible = typeof subscribe.entryVisible === 'function' ? subscribe.entryVisible('errandPublish') : false
    this.setData({ showErrandPublishSubscribeEntry: !!visible, errandPublishSubscribeChecked: false })
  },
  // 点击整行（左半区）与拨动开关走同一条路径
  onErrandPublishSubscribeTap(e) {
    // 开关被拨到「关」时不申请授权，只回正视觉状态（入口在订阅生效后本就会整体隐藏）
    if (e && e.detail && e.detail.value === false) { this.setData({ errandPublishSubscribeChecked: false }); return }
    this.setData({ errandPublishSubscribeChecked: true })
    if (typeof subscribe.requestEntryByTap !== 'function') { this.refreshErrandPublishSubscribeEntry(); return }
    // 必须在 tap 同步链内进入原生 API；requestEntryByTap = requestTriggerByTap + 允许后写偏好
    subscribe.requestEntryByTap('errandPublish')
      .then(() => this.refreshErrandPublishSubscribeEntry())
      .catch(() => this.refreshErrandPublishSubscribeEntry())
  },

  // 「支付发布」按钮点击是跑腿订阅授权的真实用户手势入口（见提交处理函数）

  // ===== 顶部轮播横幅（发布跑腿页专属，与发布帖子页互不共享） =====
  loadPublishBanners() {
    api.getHomeConfig().then((config) => {
      const list = (config.errandPublishBanners || []).map((b, i) => ({
        id: b.id || 'b' + i,
        text: b.text,
        style: b.style || 'red',
        icon: b.icon || '',
        link: b.link || '',
        linkText: b.linkText || '',
        bannerStyle: (b.bgColor ? 'background:' + b.bgColor + ';' : '') + (b.textColor ? 'color:' + b.textColor + ';' : '')
      }))
      if (list.length) this.setData({ publishBanners: list })
    }).catch(() => {})
  },

  // 点击发布横幅：配置了跳转链接则按类型跳转，未配置则打开横幅详情页
  onPublishBannerTap(e) {
    const banner = this.data.publishBanners[Number(e.currentTarget.dataset.index)] || {}
    const link = String(banner.link || '').trim()
    if (/^https?:\/\//i.test(link)) {
      wx.navigateTo({
        url: '/pages/webview/index?url=' + encodeURIComponent(link) + '&title=' + encodeURIComponent(banner.linkText || '公告详情')
      })
      return
    }
    if (link) {
      const path = link.charAt(0) === '/' ? link : '/' + link
      wx.navigateTo({
        url: path,
        fail: () => wx.switchTab({ url: path, fail: () => wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=publish&id=' + (banner.id || '') }) })
      })
      return
    }
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index?scope=publish&id=' + (banner.id || '') })
  },
  onClosePublishBanner(e) {
    const index = Number(e.currentTarget.dataset.index)
    const list = this.data.publishBanners.slice()
    list.splice(index, 1)
    this.setData({ publishBanners: list })
  },

  // 校区取个人资料（userInfo.campus），未设置时回退默认校区：服务端要求订单校区非空
  applyProfileCampus() {
    const userInfo = getApp().globalData.userInfo || wx.getStorageSync('userInfo') || {}
    const campus = String(userInfo.campus || '').trim()
    this.setData({ campus: campusUtil.isValidCampus(campus) ? campus : campusUtil.getDefaultCampus() })
  },

  onPullDownRefresh() {
    runPullDownRefresh(this)
  },

  // 输入处理
  onInput(e) {
    const field = e.currentTarget.dataset.field
    this.setData({ [field]: e.detail.value })
  },

  goBack() { wx.navigateBack() },

  // ===== 使用上次：开关打开时，从本地存储读取上次成功发布的表单信息并填充 =====
  getLastForm() {
    return wx.getStorageSync(LAST_FORM_KEY) || null
  },

  onToggleLastContact(e) {
    const on = !!e.detail.value
    this.setData({ useLastContact: on })
    if (!on) return
    const last = this.getLastForm()
    if (!last || (!last.wechatId && !last.receiverPhone)) {
      wx.showToast({ title: '暂无上次的联系方式', icon: 'none' })
      this.setData({ useLastContact: false })
      return
    }
    this.setData({ wechatId: last.wechatId || '', receiverPhone: last.receiverPhone || '' })
  },

  // 发布成功后记录本次表单，供“使用上次”填充
  _saveLastForm() {
    const d = this.data
    wx.setStorageSync(LAST_FORM_KEY, {
      wechatId: d.wechatId.trim(),
      receiverPhone: d.receiverPhone.trim()
    })
  },

  // 基础金额输入（整数，不低于2）
  onBaseAmountInput(e) {
    let val = e.detail.value.replace(/\D/g, '')
    if (val === '') {
      this.setData({ baseAmount: '', totalAmount: '' })
      return
    }
    let num = parseInt(val, 10)
    if (num < 2) num = 2
    this.setData({ baseAmount: String(num) })
    this._recalcTotal()
  },

  // ===== 自动填充选项：点击将标签模板追加到对应输入框，已存在则不重复添加 =====
  onQuickTagTap(e) {
    const { field, tag } = e.currentTarget.dataset
    const current = String(this.data[field] || '')
    if (current.indexOf(tag) > -1) {
      wx.showToast({ title: '已添加过该选项', icon: 'none' })
      return
    }
    const trimmed = current.replace(/\s+$/, '')
    this.setData({ [field]: (trimmed ? trimmed + '\n' : '') + tag })
  },

  // 重新计算总金额
  _recalcTotal() {
    const base = parseInt(this.data.baseAmount, 10)
    if (!base) {
      this.setData({ totalAmount: '' })
      return
    }
    this.setData({ totalAmount: String(base) })
  },

  // 隐私信息图片（仅接单者可见）：发布页唯一的图片上传入口（公开描述不传图）
  onChoosePrivateImage() {
    const remain = this.data.maxPrivateImages - this.data.privateImages.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const paths = res.tempFiles.map((f) => f.tempFilePath)
        this.setData({
          privateImages: [...this.data.privateImages, ...paths]
        })
      }
    })
  },

  onRemovePrivateImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    const privateImages = this.data.privateImages.slice()
    privateImages.splice(index, 1)
    this.setData({ privateImages })
  },

  onPreviewPrivateImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    wx.previewImage({
      current: this.data.privateImages[index],
      urls: this.data.privateImages,
      showmenu: true
    })
  },

  // 计算费用
  getFeeDetail() {
    const base = parseInt(this.data.baseAmount) || 2
    const total = base
    return {
      baseAmount: base.toFixed(2),
      total: total.toFixed(2)
    }
  },

  // ===== 发单系统协议 =====
  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },

  openAgreement() {
    wx.navigateTo({ url: '/pkg-feature/pages/agreement/index?type=errand' })
  },

  // 发布并支付
  onSubmit() {
    const { remark, baseAmount, wechatId, receiverPhone } = this.data
    if (!this.data.agreed) {
      wx.showToast({ title: '请先阅读并同意发单系统协议', icon: 'none' })
      return
    }
    if (!remark.trim()) {
      wx.showToast({ title: '请填写公开描述', icon: 'none' })
      return
    }
    const baseNum = parseInt(baseAmount) || 0
    if (baseNum < 2 || baseNum > 500) {
      wx.showToast({ title: '金额需为2-500元', icon: 'none' })
      return
    }
    if (!wechatId.trim() && !receiverPhone.trim()) {
      wx.showToast({ title: '请填写微信号或手机号', icon: 'none' })
      return
    }
    if (receiverPhone.trim() && !/^1[3-9]\d{9}$/.test(receiverPhone.trim())) {
      wx.showToast({ title: '请输入正确的11位手机号', icon: 'none' })
      return
    }
    if (this.data.submitting) return
    // 必须在「支付发布」点击同步链内发起，不能等建单/支付接口完成后再申请。
    if (typeof subscribe.requestTriggerByTap === 'function') subscribe.requestTriggerByTap('errandPublish')
    this.setData({ submitting: true })

    const fee = this.getFeeDetail()
    const payload = {
      // 标题不再单独填写：由公开描述派生（截前 50 字），保证大厅卡片与详情页显示一致
      title: remark.trim().slice(0, 50),
      type: '其他',
      campus: this.data.campus,
      genderRequirement: '不限性别',
      receiverName: this.data.receiverName.trim() || '待联系',
      // 手机号与微信号分开存：不填手机号时不再把微信号兜底塞进 receiverPhone
      // （旧兜底污染了该列的语义，历史数据由服务端 backfillErrandWechatId 清洗）
      receiverPhone: receiverPhone.trim(),
      pickupAddr: '',
      deliveryAddr: '',
      deliveryBuilding: '',
      deliveryRoom: '',
      pickupTimeType: '预约',
      // 期望完成时间：不再单独收集（已改为描述快捷标签），固定存空 → 服务端存 NULL
      appointmentTime: '',
      remark: remark.trim(),
      privateInfo: this.data.privateInfo.trim(),
      privateImages: this.data.privateImages,
      wechatId: this.data.wechatId.trim(),
      // 公开描述不再传照片：固定空数组，服务端 images 列对老数据保持兼容
      images: [],
      baseAmount: parseFloat(fee.baseAmount),
      totalAmount: parseFloat(fee.total),
    }

    // 表单指纹（取上传前的本地输入）：内容相同则复用已创建的未支付订单，避免重试时重复建单
    const formKey = JSON.stringify([
      payload.title, payload.type, payload.campus, payload.genderRequirement,
      payload.receiverName, payload.receiverPhone,
      payload.remark, payload.privateInfo, this.data.privateImages,
      payload.wechatId, payload.baseAmount, payload.totalAmount
    ])
    const pending = this._pendingOrder
    const reuse = pending && pending.formKey === formKey ? pending : null
    // 新一轮发布才生成创建幂等键：同一订单创建请求若因网络重试，服务端可凭此键去重
    if (!reuse) this._createKey = 'errand_create_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10)

    // 复用订单时跳过重新上传，直接使用上次上传得到的图片 URL（公开图固定空，只传隐私图）
    const prepareImages = reuse
      ? Promise.resolve({ privateImages: reuse.privateImages || [] })
      : (this.data.privateImages.length
        ? wechat.uploadImages(this.data.privateImages).then((privateImages) => ({ privateImages }))
        : Promise.resolve({ privateImages: [] }))

    prepareImages.then(({ privateImages }) => {
      if (reuse) return reuse.id
      payload.privateImages = privateImages
      return request.post('/errand', payload, true, { silent: true, idempotencyKey: this._createKey }).then((order) => {
        this._pendingOrder = { id: order.id, formKey, privateImages }
        return order.id
      })
    }).then((orderId) => this._payFlow(orderId)).then(() => {
      this._pendingOrder = null
      this._saveLastForm()
      wx.showToast({ title: '发布成功', icon: 'success' })
      setTimeout(() => wx.navigateBack(), 1200)
    }).catch((error) => this._handlePayError(error))
      .finally(() => this.setData({ submitting: false }))
  },

  // 支付流程：先同步一次支付状态（重试场景下订单可能已实际支付），未支付才重新拉起微信支付
  _payFlow(orderId) {
    return request.get('/errand/' + orderId + '/payment-status', {}, true, { silent: true, retries: 0 })
      .catch(() => null)
      .then((state) => {
        if (state && state.status === 'SUCCESS') return state
        // 订单已被服务端关闭（超时 30 分钟自动取消）：清除本地复用记录，让下次提交走新建
        if (state && state.status === 'CLOSED') {
          this._pendingOrder = null
          throw new Error('order closed')
        }
        return request.post('/errand/' + orderId + '/pay', {}, true, {
          silent: true,
          idempotencyKey: 'errand_pay_' + orderId
        }).then((payment) => {
          // alreadyPaid = 已扣款且已补结算：跳过拉起支付，直接轮询入账
          if (payment && payment.alreadyPaid) return null
          return new Promise((resolve, reject) => wx.requestPayment({
            ...payment,
            success: resolve,
            fail: reject
          }))
        }).then(() => this.waitForPaymentStatus(orderId))
      })
  },

  // 支付/发布失败分流：按真实原因提示，避免"超时未确认"被误报为"支付未完成"导致用户重复支付
  _handlePayError(error) {
    const message = String((error && (error.errMsg || error.message)) || '')
    if (/closed/.test(message)) {
      wx.showToast({ title: '订单已超时关闭，请重新提交', icon: 'none' })
      return
    }
    if (message === 'payment pending') {
      // 轮询超时 ≠ 支付失败：微信侧可能已扣款、服务端结算稍慢
      wx.showModal({
        title: '支付确认中',
        content: '暂时未查到支付结果。若已扣款，订单将在几分钟内自动生效，请勿重复支付。也可前往「我的订单」查看状态。',
        confirmText: '查看订单',
        cancelText: '知道了',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/errand-order/index' })
        }
      })
      return
    }
    if (message.indexOf('幂等键') > -1 || message.indexOf('重复提交') > -1) {
      wx.showToast({ title: '请求处理中，请稍后重试', icon: 'none' })
      return
    }
    wx.showToast({ title: /cancel/.test(message) ? '已取消支付' : (message || '支付未完成'), icon: 'none' })
  },

  async waitForPaymentStatus(orderId) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const data = await request.get('/errand/' + orderId + '/payment-status', {}, true, { silent: true, retries: 0 })
      if (data.status === 'SUCCESS') return data
      if (data.status === 'CLOSED') throw new Error('payment closed')
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }
    throw new Error('payment pending')
  },

  onSubTab(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (index === 0) {
      wx.switchTab({ url: '/pages/errand/index' })
    } else if (index === 2) {
      wx.navigateTo({ url: '/pages/errand-order/index' })
    }
  }
})
