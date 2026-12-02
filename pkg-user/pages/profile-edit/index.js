const request = require('../../../utils/request')
const wechat = require('../../../utils/wechat')
const avatar = require('../../../utils/avatar')
const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const titleMeta = require('../../../utils/title-meta')
const { runPullDownRefresh } = require('../../../utils/refresh')

const PROFILE_EXT_KEY = 'profile_ext'

function maskPhone(phone) {
  const value = String(phone || '').trim()
  if (!/^1\d{10}$/.test(value)) return ''
  return value.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')
}

Page({
  data: {
    statusBarHeight: 20,
    nickName: '',
    avatarUrl: '',
    phoneMasked: '',
    // 微信号：接单前的「联系方式」校验要求微信号与手机号至少有一项
    wechatId: '',
    wechatDraft: '',
    // 头衔显示开关：关闭后其他用户看不到你的等级头衔（本人视角不受影响）
    titleVisible: true,
    // 头衔设置卡片：当前佩戴的头衔文案 + 颜色渐变（帖子/评论同源）
    titleSettings: { title: '', colorBg: '', level: 0 },
    // 兑换头衔行右侧提示：未兑换过显示「输入兑换码」，兑换过显示已解锁数量
    redeemHint: '输入兑换码',
    signature: '',
    showSheet: '',
    signatureDraft: '',
    nickDraft: '',
    // 头像自选弹层
    avatarList: [],
    pickedIndex: -1,
    currentAvatarIndex: -1,
    savingAvatar: false
  },

  onPullDownRefresh() {
    runPullDownRefresh(this)
  },

  onLoad() {
    // 未登录：弹窗引导去登录（取消则退回），登录后回到本页在 onShow 补初始化
    if (!auth.guardPage('编辑资料需要先登录')) return
    this._initialized = true
    this.initProfile()
  },

  onShow() {
    // 从登录页返回时补执行初始化（首次进入已在 onLoad 完成）
    if (!this._initialized) {
      if (!auth.isLoggedIn()) return
      this._initialized = true
      this._shownOnce = true
      this.initProfile()
      return
    }
    // 首次 onShow 紧跟 initProfile 不重复刷；之后回到本页（如从经验等级页
    // 佩戴/取消头衔返回）时同步头衔设置卡的当前态
    if (this._shownOnce) {
      this.refreshTitleSettings(Object.assign({}, getApp().globalData.userInfo || {}))
    }
    this._shownOnce = true
  },

  initProfile() {
    const app = getApp()
    this.setData({ statusBarHeight: app.globalData.statusBarHeight || 20 })
    const defaults = avatar.getDefaultProfile()
    const user = Object.assign({}, defaults, app.globalData.userInfo || {})
    user.avatarUrl = avatar.normalizeLegacyAvatar(user.avatarUrl)
    if (!avatar.isStoredAvatar(user.avatarUrl)) user.avatarUrl = defaults.avatarUrl
    if (avatar.isDefaultName(user.nickName)) user.nickName = defaults.nickName
    const ext = wx.getStorageSync(PROFILE_EXT_KEY) || {}
    this.setData({
      nickName: user.nickName || '',
      avatarUrl: user.avatarUrl || avatar.getRandomAvatar(),
      signature: ext.signature || '',
      phoneMasked: maskPhone(user.phone),
      wechatId: String(user.wechatId || user.wechat_id || '').trim()
    })
    this.refreshTitleSettings(user)
    this.refreshFromServer()
  },

  // 服务端补拉一次资料：老用户的微信号保存在 DB，本地 userInfo 只在登录时整体刷新，
  // 不补拉的话换设备/重新登录后微信号输入框会一直显示为空（DB 明明有值）
  refreshFromServer() {
    request.get('/user/info', {}, true, { silent: true }).then((u) => {
      if (!u) return
      const patch = {}
      if (u.wechatId !== undefined && String(u.wechatId) !== this.data.wechatId) {
        patch.wechatId = String(u.wechatId || '').trim()
      }
      if (u.phone) patch.phoneMasked = maskPhone(u.phone)
      if (u.titleVisible !== undefined) patch.titleVisible = Number(u.titleVisible) !== 0
      if (!Object.keys(patch).length) return
      this.setData(patch)
      // 同步进本地缓存，接单校验等读 userInfo 的地方拿到的也是最新值
      // （仅 titleVisible 变化时不动 wechat/phone，避免把 undefined 写进缓存）
      if (patch.wechatId !== undefined || patch.phoneMasked !== undefined) {
        this._applyProfile(patch.phoneMasked ? { wechatId: patch.wechatId, phone: u.phone } : { wechatId: patch.wechatId })
      }
      // 输入框还没被用户碰过才回填草稿，避免覆盖正在输入的内容
      const draft = this.data.wechatDraft
      if (patch.wechatId !== undefined && (draft === undefined || draft === null || String(draft) === '')) {
        this.setData({ wechatDraft: patch.wechatId })
      }
    }).catch(() => {})
  },

  goBack() { wx.navigateBack() },

  // 头衔显示开关：乐观更新 PUT /user/info，失败回滚；同步本地缓存让「我的」页胶囊立即生效
  onTitleVisibleChange(e) {
    const next = e.detail.value ? 1 : 0
    const prev = this.data.titleVisible
    this.setData({ titleVisible: next === 1 })
    request.put('/user/info', { titleVisible: next }, true).then(() => {
      const app = getApp()
      const fresh = Object.assign({}, app.globalData.userInfo || {}, { titleVisible: next })
      app.globalData.userInfo = fresh
      wx.setStorageSync('userInfo', fresh)
      wx.showToast({ title: next === 1 ? '已显示头衔' : '已隐藏头衔', icon: 'none' })
    }).catch(() => {
      this.setData({ titleVisible: prev === 1 })
      wx.showToast({ title: '设置失败，请重试', icon: 'none' })
    })
  },
  // ===== 头衔设置（2026-11-11 自系统设置迁入） =====
  // 先用登录缓存里的等级/佩戴字段渲染；缓存里没有等级时拉一次 exp-detail 补齐，
  // 在别处改过佩戴后回来也能立刻同步
  refreshTitleSettings(userInfo) {
    const level = Number(userInfo && userInfo.level) || 0
    if (level) this.applyTitleSettings(level, userInfo.displayTitleLevel, userInfo.displayTitleColor, userInfo.extraTitleLevels, userInfo.customTitle)
    request.get('/user/exp-detail', {}, true, { silent: true }).then((d) => {
      if (!d || !d.level) return
      this.applyTitleSettings(d.level, d.displayTitleLevel, d.displayTitleColor, d.extraTitleLevels, d.customTitle)
    }).catch(() => {})
  },

  applyTitleSettings(level, titleLevel, colorIndex, extraTitleLevels, customTitle) {
    const extras = titleMeta.extraLevelsOf(extraTitleLevels)
    // 2026-11-25c：佩戴了自定义头衔时优先回显它（两段名称 + 真实渐变），
    // 否则「当前头衔」会显示成「未佩戴」，与帖子里实际显示的芯片不一致
    if (customTitle && customTitle.name) {
      this.setData({
        titleSettings: { title: customTitle.name, colorBg: customTitle.gradient, level },
        redeemHint: extras.length ? '已解锁 ' + extras.length + ' 个' : '输入兑换码'
      })
      return
    }
    // 2026-11-18：只回显「已解锁 + 已佩戴」的头衔 —— 未佩戴留空由 wxml 显示「未佩戴」，
    // 不再用当前等级头衔冒充；颜色只在已解锁的佩戴色/等级默认档里取，杜绝未解锁配色。
    const worn = titleMeta.displayTitle(level, titleLevel, extras)
    const bg = titleMeta.gradientOf(titleMeta.displayColorIndex(level, colorIndex))
    this.setData({
      titleSettings: { title: worn.worn ? worn.title : '', colorBg: bg, level },
      redeemHint: extras.length ? '已解锁 ' + extras.length + ' 个' : '输入兑换码'
    })
  },

  // 兑换头衔（2026-11-25）：弹窗由共享组件提供，兑换成功后重拉一次头衔态
  openRedeem() {
    const comp = this.selectComponent('#titleRedeem')
    if (comp) comp.open()
  },

  onRedeemSuccess(e) {
    const d = e.detail || {}
    wx.showToast({ title: '已解锁「' + (d.title || '头衔') + '」', icon: 'none' })
    // 服务端已改写 extra_title_levels（未佩戴时还会顺手佩戴）：拉一次最新资料覆盖缓存，
    // 否则本地 userInfo 仍缺 extraTitleLevels，评论乐观上屏的芯片会退回等级头衔
    request.get('/user/info', {}, true, { silent: true }).then((u) => {
      if (u) this._applyProfile(u)
    }).catch(() => {}).then(() => {
      this.refreshTitleSettings(Object.assign({}, getApp().globalData.userInfo || {}))
    })
  },

  // 三行都跳经验等级页，按 data-section 定位到「头衔」或「头衔颜色」板块
  goTitlePage(e) {
    const section = (e.currentTarget.dataset.section) || 'titles'
    wx.navigateTo({ url: '/pkg-user/pages/exp-level/index?section=' + section })
  },

  noop() {},
  goProfile() {
    const app = getApp()
    const userId = Number((app.globalData.userInfo || wx.getStorageSync('userInfo') || {}).id || 0)
    if (!userId) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/profile/index?id=' + userId })
  },
  goBlacklist() { wx.navigateTo({ url: '/pkg-user/pages/blacklist/index' }) },

  // ===== 昵称 =====
  openNickEdit() {
    this.setData({ showSheet: 'nick', nickDraft: this.data.nickName })
  },
  onNickInput(e) { this.setData({ nickDraft: e.detail.value }) },
  async saveNick() {
    const nick = this.data.nickDraft.trim()
    if (!nick) { wx.showToast({ title: '昵称不能为空', icon: 'none' }); return }
    wx.showLoading({ title: '保存中...', mask: true })
    try {
      await request.put('/user/info', { nickName: nick }, true)
      this._applyProfile({ nickName: nick })
      this.setData({ showSheet: '', nickName: nick })
      wx.hideLoading()
      wx.showToast({ title: '昵称已更新', icon: 'success' })
    } catch (e) {
      wx.hideLoading()
      wx.showToast({ title: e.message || '保存失败', icon: 'none' })
    }
  },

  // ===== 微信号 =====
  // 失焦即保存：与手机号同属「接单前要有联系方式」的数据源，不必额外做确认弹层
  onWechatInput(e) { this.setData({ wechatDraft: e.detail.value }) },
  async onWechatBlur() {
    const value = String(this.data.wechatDraft !== undefined ? this.data.wechatDraft : this.data.wechatId).trim().slice(0, 64)
    if (value === this.data.wechatId) return
    // 与服务端同口径的格式校验：合法微信号（6-20位、字母开头，可含数字/下划线/减号）或 11 位手机号；
    // 校验不过不发请求，输入框保留已填内容等用户改
    if (value && !/^[A-Za-z][-_A-Za-z0-9]{5,19}$/.test(value) && !/^1[3-9]\d{9}$/.test(value)) {
      wx.showToast({ title: '微信号需6-20位，字母开头，可含数字、下划线、减号', icon: 'none' })
      return
    }
    try {
      await request.put('/user/info', { wechatId: value }, true)
      this._applyProfile({ wechatId: value })
      this.setData({ wechatId: value, wechatDraft: value })
      wx.showToast({ title: value ? '微信号已保存' : '微信号已清空', icon: 'none' })
    } catch (e) {
      wx.showToast({ title: e.message || '保存失败', icon: 'none' })
    }
  },

  // ===== 个人简介 =====
  openSignatureEdit() {
    this.setData({ showSheet: 'signature', signatureDraft: this.data.signature })
  },
  onSignatureInput(e) { this.setData({ signatureDraft: e.detail.value }) },
  saveSignature() {
    const value = this.data.signatureDraft.trim().slice(0, 80)
    const ext = wx.getStorageSync(PROFILE_EXT_KEY) || {}
    ext.signature = value
    wx.setStorageSync(PROFILE_EXT_KEY, ext)
    this.setData({ signature: value, showSheet: '' })
    wx.showToast({ title: '简介已保存', icon: 'success' })
  },

  // ===== 上传自定义头像（头像右下角铅笔角标） =====
  onUploadAvatar() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: async (res) => {
        const path = res.tempFiles[0].tempFilePath
        wx.showLoading({ title: '上传中...', mask: true })
        try {
          let avatarUrl = path
          avatarUrl = (await wechat.uploadImages([path]))[0] || path
          await request.put('/user/info', { avatarUrl }, true)
          this._applyProfile({ avatarUrl })
          this.setData({ avatarUrl })
          wx.hideLoading()
          wx.showToast({ title: '头像已更新', icon: 'success' })
        } catch (e) {
          wx.hideLoading()
          wx.showToast({ title: e.message || '上传失败', icon: 'none' })
        }
      }
    })
  },

  // ===== 更换默认头像：自选模式（弹层网格） =====
  onChangeDefaultAvatar() {
    // 路径规则与 getRandomAvatar 保持一致：/assets/avatar2/ + 文件名。
    // 文件名现为纯 ASCII，不再做 encodeURIComponent —— 旧写法会把括号原样留在
    // 路径里，真机解析失败导致头像空白。
    const list = avatar.DEFAULT_AVATARS.map((name) => '/assets/avatar2/' + name)
    const current = avatar.normalizeLegacyAvatar(this.data.avatarUrl)
    const currentAvatarIndex = list.indexOf(current)
    this.setData({
      showSheet: 'avatar',
      avatarList: list,
      currentAvatarIndex,
      pickedIndex: currentAvatarIndex > -1 ? currentAvatarIndex : -1
    })
  },

  pickAvatar(e) {
    this.setData({ pickedIndex: Number(e.currentTarget.dataset.index) })
  },

  async confirmAvatar() {
    const index = this.data.pickedIndex
    if (index < 0 || this.data.savingAvatar) return
    const avatarUrl = this.data.avatarList[index]
    this.setData({ savingAvatar: true })
    wx.showLoading({ title: '更换中...', mask: true })
    try {
      await request.put('/user/info', { avatarUrl }, true)
      this._applyProfile({ avatarUrl })
      this.setData({ avatarUrl, showSheet: '', savingAvatar: false })
      wx.hideLoading()
      wx.showToast({ title: '已更换头像', icon: 'success' })
    } catch (e) {
      this.setData({ savingAvatar: false })
      wx.hideLoading()
      wx.showToast({ title: e.message || '更换失败', icon: 'none' })
    }
  },

  // ===== 账号安全：微信手机号授权绑定 =====
  async onGetPhoneNumber(e) {
    const detail = e.detail || {}
    if (!detail.code || (detail.errMsg && detail.errMsg.indexOf('deny') > -1)) {
      if (detail.errMsg && detail.errMsg.indexOf('deny') === -1) wx.showToast({ title: '未获取到手机号', icon: 'none' })
      return
    }
    wx.showLoading({ title: '绑定中...', mask: true })
    try {
      const result = await api.bindPhone(detail.code)
      const phone = (result && result.phone) || ''
      this.setData({ phoneMasked: maskPhone(phone) })
      this._applyProfile({ phone })
      wx.hideLoading()
      wx.showToast({ title: '绑定成功', icon: 'success' })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: err.message || '绑定失败', icon: 'none' })
    }
  },

  closeSheet() { this.setData({ showSheet: '' }) },

  _applyProfile(patch) {
    const app = getApp()
    app.globalData.userInfo = Object.assign({}, app.globalData.userInfo, patch)
    wx.setStorageSync('userInfo', app.globalData.userInfo)
  }
})
