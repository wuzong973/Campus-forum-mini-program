const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const wechat = require('../../../utils/wechat')
const image = require('../../../utils/image')

const TITLE_MAX = 20
const DESC_MAX = 200
const NAME_MAX = 16
// 每件作品可上传 3-6 张图片（至少 3 张、最多 6 张），第一张默认作为封面（与服务端 contestController 同口径）
const ENTRY_IMAGES_MIN = 3
const ENTRY_IMAGES_MAX = 6
const AGREE_TEXT = '我承诺作品为本人原创、拍摄于校园内，不侵犯他人肖像权与著作权，并同意活动规则'
// 个人联系方式校验（与 server/controllers/contestController.js 同规则）
const PHONE_RE = /^1[3-9]\d{9}$/
// 微信号：6-20 位、字母开头，可含数字 / 下划线 / 减号（与编辑资料页、服务端同口径）
const WECHAT_RE = /^[A-Za-z][-_A-Za-z0-9]{5,19}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// 2026-12-17：学号已去掉、邮箱改选填，只保留真实姓名 / 微信号或手机号 / 邮箱
const EMPTY_CONTACT = { realName: '', phone: '', email: '' }

function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

function decorateEntry(row) {
  return Object.assign({}, row, {
    statusClass: Number(row.status) === 1 ? 'approved' : (Number(row.status) === 2 ? 'removed' : 'deleted')
  })
}

// 返回错误文案；合法返回 ''。真实姓名 / 微信号或手机号必填，邮箱选填（填了才校验格式）
function contactErrorOf(contact) {
  const c = contact || {}
  const realName = String(c.realName || '').trim()
  const phone = String(c.phone || '').trim()
  const email = String(c.email || '').trim()
  if (!realName) return '请填写真实姓名'
  if (realName.length < 2 || realName.length > 32) return '姓名需为 2-32 个字'
  if (!phone) return '请填写微信号或手机号'
  if (!PHONE_RE.test(phone) && !WECHAT_RE.test(phone)) return '微信号或手机号格式不正确（手机号 11 位，或微信号 6-20 位字母开头）'
  if (email && (email.length > 128 || !EMAIL_RE.test(email))) return '邮箱格式不正确'
  return ''
}

Page({
  data: {
    needLogin: false,
    loading: true,
    // 多期次（2026-12-17）：当前参加的期次 id（0 = 由服务端取当前进行中的期次）
    contestId: 0,
    contest: null,
    me: null,
    noText: '',
    displayName: '',
    agreed: false,
    joining: false,
    // 作品图片列表（3-6 张，第一张默认封面）：path=本地压缩图，url=已上传远程地址（失败重试可复用）
    imageList: [],
    submitting: false,
    title: '',
    description: '',
    titleMax: TITLE_MAX,
    descMax: DESC_MAX,
    agreeText: AGREE_TEXT,
    deletingId: 0,
    // 个人联系方式（真实姓名 / 微信号或手机号必填，邮箱选填）：仅本人与管理员可见，不在前台公开展示
    contact: Object.assign({}, EMPTY_CONTACT),
    contactComplete: false,
    contactSaving: false,
    // 联系方式是否用小程序已有资料（学号 / 手机号 / 微信号）做过预填
    contactPrefilled: false,
    // 刚领完参赛号：引导卡标题显示「领号成功」，并自动滚到下一步
    justJoined: false,
    // 投稿成功弹窗：直接引导「查看我的作品 / 生成拉票海报」
    successVisible: false,
    successEntryId: 0
  },

  onLoad(options) {
    this.setData({ contestId: Number(options && options.contestId) || 0 })
  },

  onShow() {
    if (auth.isLoggedIn()) {
      this.setData({ needLogin: false })
      this.loadMy()
      return
    }
    // 参赛无需登录：进入页面静默获取游客身份（不弹登录页、不需手机号授权），成功后再加载参赛状态
    this.setData({ needLogin: false, loading: true })
    wechat.ensureLogin().then(() => {
      this.loadMy()
    }).catch(() => {
      this.setData({ needLogin: true, loading: false })
    })
  },

  // 静默获取身份失败（弱网等）后的重试入口
  retryEnter() {
    this.onShow()
  },

  loadMy() {
    return api.getMyContest(this.data.contestId).then((res) => {
      const contest = (res && res.contest) || null
      const resolvedCid = Number(contest && contest.id) || this.data.contestId
      const me = (res && res.me) || null
      const app = getApp()
      const userInfo = (app && app.globalData && app.globalData.userInfo) || {}
      let displayName = this.data.displayName
      if (!displayName) {
        displayName = me && me.joined ? (me.displayName || '') : (userInfo.nickName || '')
      }
      const patch = {
        loading: false,
        needLogin: false,
        contestId: resolvedCid,
        contest,
        me: me ? Object.assign({}, me, {
          entries: (me.entries || []).map(decorateEntry)
        }) : null,
        noText: me && me.joined ? padNo(me.entryNo) : '',
        displayName
      }
      if (me && me.joined) {
        // 已参加：联系方式以服务端已保存的为准回填（未填过是空串，提示补填后才能提交作品）
        // 服务端为空的手机号先用小程序里已有的手机号 / 微信号预填，用户只需补真实姓名
        const c = me.contact || {}
        const savedPhone = String(c.phone || '').trim()
        const prefillPhone = savedPhone || String(userInfo.phone || userInfo.wechatId || '').trim()
        patch.contact = {
          realName: c.realName || '',
          phone: prefillPhone,
          email: c.email || ''
        }
        patch.contactPrefilled = !c.complete && !savedPhone && !!prefillPhone
        patch.contactComplete = !!c.complete
      }
      this.setData(patch)
    }).catch(() => { this.setData({ loading: false }) })
  },

  // ===== 个人联系方式（参加时与已参加后的表单共用）=====
  onContactInput(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ ['contact.' + key]: e.detail.value })
  },

  contactPayload() {
    const c = this.data.contact || {}
    return {
      realName: String(c.realName || '').trim(),
      phone: String(c.phone || '').trim(),
      email: String(c.email || '').trim()
    }
  },

  saveContact() {
    if (this.data.contactSaving) return
    if (!auth.isLoggedIn()) {
      wechat.ensureLogin().then(() => this.saveContact()).catch(() => wx.showToast({ title: '网络异常，请重试', icon: 'none' }))
      return
    }
    const error = contactErrorOf(this.data.contact)
    if (error) { wx.showToast({ title: error, icon: 'none' }); return }
    this.setData({ contactSaving: true })
    api.saveContestContact(this.contactPayload(), this.data.contestId).then(() => {
      this.setData({ contactSaving: false, contactComplete: true, contactPrefilled: false })
      wx.showToast({ title: '联系方式已保存', icon: 'success' })
      this.loadMy()
    }).catch((err) => {
      this.setData({ contactSaving: false })
      wx.showToast({ title: (err && err.message) || '保存失败，请重试', icon: 'none' })
    })
  },

  // ===== 参加登记（领取参赛号） =====
  onNameInput(e) {
    this.setData({ displayName: e.detail.value })
  },

  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },

  onJoin() {
    if (this.data.joining) return
    if (!auth.isLoggedIn()) {
      wechat.ensureLogin().then(() => this.onJoin()).catch(() => wx.showToast({ title: '网络异常，请重试', icon: 'none' }))
      return
    }
    const name = String(this.data.displayName || '').trim()
    if (!name) { wx.showToast({ title: '请填写展示昵称', icon: 'none' }); return }
    if (name.length > NAME_MAX) { wx.showToast({ title: '昵称不能超过' + NAME_MAX + '个字', icon: 'none' }); return }
    // 领取参赛号不设联系方式门槛：先填昵称领号，投稿前再到「个人联系方式」卡补全并保存
    if (!this.data.agreed) { wx.showToast({ title: '请先阅读并同意参赛规则', icon: 'none' }); return }
    this.setData({ joining: true })
    api.joinContest(name, null, this.data.contestId).then((res) => {
      const p = (res && res.participant) || {}
      this.setData({ joining: false, justJoined: true })
      wx.showToast({ title: '参赛号 No.' + padNo(p.entryNo), icon: 'none' })
      // 领号成功：刷新为「已参加」视图（展示下一步引导卡），并滚到当前该做的那一步
      this.loadMy().then(() => {
        setTimeout(() => {
          const selector = this.data.contactComplete ? '#uploadCard' : '#contactCard'
          try { wx.pageScrollTo({ selector, offsetTop: -16, duration: 250 }) } catch (e) { /* 低版本无 selector 时忽略 */ }
        }, 300)
      })
    }).catch((err) => {
      this.setData({ joining: false })
      wx.showToast({ title: (err && err.message) || '参加失败，请重试', icon: 'none' })
    })
  },

  // ===== 选图（3-6 张，第一张默认封面） / 提交作品 =====
  onPickImage() {
    if (this.data.submitting) return
    const remain = ENTRY_IMAGES_MAX - (this.data.imageList || []).length
    if (remain <= 0) {
      wx.showToast({ title: '最多上传 ' + ENTRY_IMAGES_MAX + ' 张图片', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: async (res) => {
        const files = (res.tempFiles || []).filter((file) => file && file.tempFilePath)
        if (!files.length) return
        const list = (this.data.imageList || []).slice()
        for (let i = 0; i < files.length; i += 1) {
          if (list.length >= ENTRY_IMAGES_MAX) break
          const compressed = await image.compressImage(files[i].tempFilePath, 80)
          list.push({ key: Date.now() + '-' + list.length, path: compressed, url: '' })
        }
        this.setData({ imageList: list })
      }
    })
  },

  // 点击已选缩略图：原生预览（全站 previewImage 必须带 showmenu: true）
  onPreviewPickedImage(e) {
    const index = Number(e.currentTarget.dataset.index) || 0
    const urls = (this.data.imageList || []).map((item) => item.path).filter(Boolean)
    if (!urls.length) return
    wx.previewImage({ current: urls[index] || urls[0], urls, showmenu: true })
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0) return
    const list = (this.data.imageList || []).slice()
    if (index >= list.length) return
    list.splice(index, 1)
    this.setData({ imageList: list })
  },

  onTitleInput(e) { this.setData({ title: e.detail.value }) },
  onDescInput(e) { this.setData({ description: e.detail.value }) },

  onSubmit() {
    if (this.data.submitting) return
    if (!auth.isLoggedIn()) {
      wechat.ensureLogin().then(() => this.onSubmit()).catch(() => wx.showToast({ title: '网络异常，请重试', icon: 'none' }))
      return
    }
    if (!this.data.contactComplete) {
      // 四项都填好了、只是没点「保存联系方式」：提交时顺带保存并继续，不再拦用户
      // 有缺项或格式不对：提示具体原因并滚动到联系方式卡
      const localError = contactErrorOf(this.data.contact)
      if (localError) {
        wx.showToast({ title: '请先填写并保存个人联系方式：' + localError, icon: 'none' })
        // 引导滚动到「个人联系方式」卡，避免用户在长页面里找不到该填哪里
        try { wx.pageScrollTo({ selector: '#contactCard', offsetTop: -16, duration: 250 }) } catch (e) { /* 低版本无 selector 时忽略 */ }
        return
      }
    }
    const title = String(this.data.title || '').trim()
    const description = String(this.data.description || '').trim()
    const pickedCount = (this.data.imageList || []).length
    if (pickedCount < ENTRY_IMAGES_MIN) {
      wx.showToast({ title: '请至少选择 ' + ENTRY_IMAGES_MIN + ' 张作品图片', icon: 'none' })
      return
    }
    if (!title) { wx.showToast({ title: '请填写作品标题', icon: 'none' }); return }
    if (title.length > TITLE_MAX) { wx.showToast({ title: '标题不能超过' + TITLE_MAX + '个字', icon: 'none' }); return }
    if (description.length > DESC_MAX) { wx.showToast({ title: '说明不能超过' + DESC_MAX + '个字', icon: 'none' }); return }
    this.setData({ submitting: true })
    wx.showLoading({ title: '提交中…', mask: true })
    // 联系方式已填好但还没保存：提交时顺带保存，避免「填了没点保存」白忙一场
    const contactStep = this.data.contactComplete
      ? Promise.resolve()
      : api.saveContestContact(this.contactPayload(), this.data.contestId).then(() => { this.setData({ contactComplete: true, contactPrefilled: false }) })
    // 图片已经上传过（上次提交失败重试）就直接复用 URL，不重复占用存储；新选的图片一次批量上传
    const uploadStep = () => {
      const list = (this.data.imageList || []).slice()
      const needIndexes = []
      list.forEach((item, idx) => { if (!item.url) needIndexes.push(idx) })
      if (!needIndexes.length) return Promise.resolve(list.map((item) => item.url))
      return wechat.uploadImages(needIndexes.map((idx) => list[idx].path)).then((urls) => {
        needIndexes.forEach((idx, i) => { list[idx] = Object.assign({}, list[idx], { url: urls[i] || '' }) })
        this.setData({ imageList: list })
        return list.map((item) => item.url)
      })
    }
    contactStep.then(() => uploadStep()).then((urls) => {
      const validUrls = (urls || []).filter(Boolean)
      if (!validUrls.length || validUrls.length !== (urls || []).length) throw new Error('图片上传失败，请重试')
      // imageUrls 为完整图片列表（第一张为封面）；imageUrl 同步第一张，兼容旧服务端
      return api.submitContestEntry({ title, description, imageUrl: validUrls[0], imageUrls: validUrls, contestId: this.data.contestId || undefined })
    }).then((res) => {
      wx.hideLoading()
      const entry = (res && res.entry) || {}
      this.setData({
        submitting: false,
        imageList: [],
        title: '',
        description: '',
        justJoined: false,
        successEntryId: Number(entry.id) || 0,
        successVisible: true
      })
      this.loadMy()
    }).catch((err) => {
      wx.hideLoading()
      this.setData({ submitting: false })
      // 联系方式自动保存失败：把用户带回联系方式卡修改
      if (!this.data.contactComplete) {
        try { wx.pageScrollTo({ selector: '#contactCard', offsetTop: -16, duration: 250 }) } catch (e) { /* 忽略 */ }
      }
      wx.showToast({ title: (err && err.message) || '提交失败，请重试', icon: 'none' })
    })
  },

  // ===== 投稿成功弹窗：查看我的作品 / 生成拉票海报 =====
  noop() {},

  onSuccessClose() {
    if (!this.data.successVisible) return
    this.setData({ successVisible: false })
  },

  onSuccessView() {
    const id = this.data.successEntryId
    if (!id) return
    this.setData({ successVisible: false })
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + id })
  },

  onSuccessPoster() {
    const id = this.data.successEntryId
    if (!id) return
    this.setData({ successVisible: false })
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/poster?id=' + id })
  },

  // 领号成功引导：跳到联系方式卡 / 作品上传卡
  onGuideContact() {
    try { wx.pageScrollTo({ selector: '#contactCard', offsetTop: -16, duration: 250 }) } catch (e) { /* 低版本无 selector 时忽略 */ }
  },

  onGuideUpload() {
    try { wx.pageScrollTo({ selector: '#uploadCard', offsetTop: -16, duration: 250 }) } catch (e) { /* 低版本无 selector 时忽略 */ }
  },

  // ===== 我的作品：查看详情 / 编辑（标题与说明）/ 生成拉票海报 =====
  onViewEntry(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + id })
  },

  onEditEntry(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/edit?id=' + id })
  },

  onPosterEntry(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/poster?id=' + id })
  },

  // ===== 我的作品：删除（软删，删除后释放名额，可重新上传；被下架作品也可删除后重新上传） =====
  onDeleteEntry(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.deletingId) return
    const entries = (this.data.me && this.data.me.entries) || []
    const entry = entries.find((item) => Number(item.id) === id)
    const votes = Number(entry && entry.voteCount) || 0
    const removed = !!(entry && Number(entry.status) === 2)
    // 重新上传是一件新作品：参赛号不变，但已有票数会清零，必须明确告诉用户
    let content
    if (votes > 0) {
      content = '该作品当前已有 ' + votes + ' 票，删除后票数将清零，重新上传的新作品从 0 票开始。确定删除吗？'
    } else if (removed) {
      content = '删除后不可恢复，删除后将释放名额，可重新上传新作品。确定删除该下架作品吗？'
    } else {
      content = '删除后不可恢复，删除后将释放名额，可重新上传作品。确定删除吗？'
    }
    wx.showModal({
      title: '删除作品',
      content,
      confirmText: '删除',
      confirmColor: '#e64340',
      success: (res) => {
        if (res.confirm) this.doDelete(id)
      }
    })
  },

  doDelete(id) {
    this.setData({ deletingId: id })
    api.removeContestEntry(id).then(() => {
      this.setData({ deletingId: 0 })
      wx.showToast({ title: '已删除', icon: 'success' })
      this.loadMy()
    }).catch((err) => {
      this.setData({ deletingId: 0 })
      wx.showToast({ title: (err && err.message) || '删除失败，请重试', icon: 'none' })
    })
  }
})
