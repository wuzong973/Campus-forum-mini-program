// 学生认证页（2026-11-27 按旧「骑手认证」版式 1:1 还原）
//
// 两条认证路径，任一条通过即可接单：
//   1) 教务系统认证：学号 + 密码，即时通过（写 jw_credential）；
//   2) 证件人工审核：上传证件图 + 备注，管理员在后台审核（student_verify_request）。
// 认证只作为「跑腿接单」的门槛；课表、发帖、聊天、活动等功能对所有登录用户开放。
const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const request = require('../../../utils/request')
const subscribe = require('../../../utils/subscribe')
const wechat = require('../../../utils/wechat')

const app = getApp()
const MAX_IMAGES = 3

Page({
  data: {
    bound: false,
    verifySource: '',
    bindUsername: '',
    bindTime: '',
    // 证件审核：待审申请（只读展示）与最近一次结果（驳回理由）
    manualPending: null,
    manualLatest: null,
    manualImages: [],
    manualRemark: '',
    notifyOn: false,
    tab: 'jw',
    username: '',
    password: '',
    agreed: false,
    loading: false
  },

  onLoad() {
    const user = (app.globalData && app.globalData.userInfo) || wx.getStorageSync('userInfo') || {}
    if (user.studentId) this.setData({ username: String(user.studentId) })
    // 订阅开关回显：用本地偏好即可（微信不提供「是否已订阅」的可靠查询）
    try { this.setData({ notifyOn: wx.getStorageSync('student_verify_notify') === 1 }) } catch (e) {}
    this.loadStatus()
  },

  onShow() {
    // 从课表页补完验证码回来：刷新一次认证态
    if (!this._needRefresh) return
    this._needRefresh = false
    this.loadStatus()
  },

  // 统一认证状态：教务绑定或人工审核通过都算 verified，并带出待审/最近一次申请
  loadStatus() {
    request.get('/user/student-verify', {}, true, { silent: true }).then((d) => {
      if (!d) return
      this.setData({
        bound: !!d.verified,
        verifySource: d.source || '',
        bindUsername: d.jwUsername || this.data.bindUsername,
        manualPending: d.pending || null,
        manualLatest: d.latest || null
      })
    }).catch(() => {})
  },

  onTabTap(e) {
    this.setData({ tab: e.currentTarget.dataset.tab })
  },

  onUsernameInput(e) {
    this.setData({ username: e.detail.value })
  },

  onPasswordInput(e) {
    this.setData({ password: e.detail.value })
  },

  onRemarkInput(e) {
    this.setData({ manualRemark: e.detail.value })
  },

  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },

  openAgreement() {
    wx.navigateTo({ url: '/pkg-feature/pages/agreement/index' })
  },

  openPrivacy() {
    wx.navigateTo({ url: '/pkg-feature/pages/privacy/index' })
  },

  // 「订阅审核结果提醒」开关（图一版式）
  onNotifyChange(e) {
    const on = !!(e && e.detail && e.detail.value)
    if (!on) {
      this.setData({ notifyOn: false })
      try { wx.removeStorageSync('student_verify_notify') } catch (err) {}
      return
    }
    if (typeof subscribe.requestTriggerByTap !== 'function') {
      this.setData({ notifyOn: false })
      return
    }
    subscribe.requestTriggerByTap('riderVerify').then((res) => {
      const accepted = !res || !res.rejected || res.rejected.length === 0
      this.setData({ notifyOn: accepted })
      if (accepted) {
        try { wx.setStorageSync('student_verify_notify', 1) } catch (err) {}
      } else {
        wx.showToast({ title: '未开启通知，可稍后在设置里打开', icon: 'none' })
      }
    }).catch(() => this.setData({ notifyOn: false }))
  },

  // ===== 证件审核：选图 / 删除 / 预览 =====
  onChooseVerifyImage() {
    const remain = MAX_IMAGES - this.data.manualImages.length
    if (remain <= 0) {
      wx.showToast({ title: '最多上传 ' + MAX_IMAGES + ' 张', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean)
        if (!paths.length) return
        this.setData({ manualImages: this.data.manualImages.concat(paths).slice(0, MAX_IMAGES) })
      }
    })
  },

  onRemoveVerifyImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    const list = this.data.manualImages.slice()
    list.splice(index, 1)
    this.setData({ manualImages: list })
  },

  previewVerifyImage(e) {
    const current = this.data.manualImages[Number(e.currentTarget.dataset.index)]
    if (current) wx.previewImage({ urls: this.data.manualImages, current, showmenu: true })
  },

  // 主按钮：教务 tab = 立即验证；证件 tab = 提交审核
  onVerify() {
    if (this.data.tab === 'manual') {
      this.onSubmitManual()
      return
    }
    if (this.data.loading) return
    if (!this.data.agreed) {
      wx.showToast({ title: '请先阅读并同意协议', icon: 'none' })
      return
    }
    const username = String(this.data.username || '').trim()
    if (!username) {
      wx.showToast({ title: '请输入学号', icon: 'none' })
      return
    }
    if (!this.data.password) {
      wx.showToast({ title: '请输入密码', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    // 只验证教务账号并落凭证（= 学生认证通过），不拉课表：认证要「即时通过」，
    // 课表同步仍由课程表页的 /schedule/sync 负责。
    api.verifyJwAccount(username, this.data.password)
      .then(() => auth.syncProfile().catch(() => {}))
      .then(() => {
        this.setData({
          loading: false,
          bound: true,
          verifySource: 'jw',
          bindUsername: username,
          bindTime: this.today(),
          password: ''
        })
        wx.showToast({ title: '认证成功，可以接单了', icon: 'success' })
        setTimeout(() => wx.navigateBack({ fail: () => {} }), 1200)
      })
      .catch((err) => this.handleError(err, username))
  },

  // 提交证件审核：先传图拿到 https 地址，再提交图片 + 备注
  onSubmitManual() {
    if (this.data.loading) return
    if (!this.data.agreed) {
      wx.showToast({ title: '请先阅读并同意协议', icon: 'none' })
      return
    }
    if (!this.data.manualImages.length) {
      wx.showToast({ title: '请上传至少一张证件照片', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    wechat.uploadImages(this.data.manualImages)
      .then((urls) => request.post('/user/student-verify', {
        images: urls,
        remark: String(this.data.manualRemark || '').trim()
      }, true, { showLoading: '正在提交…' }))
      .then(() => {
        this.setData({ loading: false, manualImages: [], manualRemark: '' })
        wx.showToast({ title: '已提交，等待审核', icon: 'success' })
        this.loadStatus()
      })
      .catch((err) => {
        this.setData({ loading: false })
        wx.showToast({ title: (err && err.message) || '提交失败，请稍后重试', icon: 'none' })
      })
  },

  today() {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  },

  handleError(err, username) {
    this.setData({ loading: false })
    const data = (err && err.data) || {}
    const code = (err && err.bizCode) || data.code || ''
    // 教务要验证码：纯验证接口不带挑战，交给课表页既有流程（它支持 handoff），输完即完成绑定
    if (code === 'CAPTCHA_REQUIRED' && data.challengeId) {
      app.globalData.jwCaptchaHandoff = {
        challengeId: data.challengeId,
        captchaImage: (data.captcha && data.captcha.dataUrl) || '',
        username,
        message: '教务系统需要验证码，完成后即认证成功'
      }
      this._needRefresh = true
      wx.navigateTo({ url: '/pkg-schedule/schedule-login/index' })
      return
    }
    const message = (err && err.message) || '认证失败，请检查学号和密码'
    if (/验证码/.test(message)) {
      wx.showModal({
        title: '教务系统需要验证码',
        content: '请先到「课程表」页完成一次教务同步（会要求输入验证码），完成后认证即生效。',
        cancelText: '取消',
        confirmText: '去同步',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pkg-schedule/schedule-login/index' })
        }
      })
      return
    }
    wx.showToast({ title: message, icon: 'none' })
  }
})
