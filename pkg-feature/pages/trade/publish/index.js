// 发布交易：校园交易独立发布表单（不复用发布帖子页）。
// 类型固定「校园交易」且不可改；交易字段（出售/求购、价格、联系方式）适配交易场景；
// 落库走同一个 /post 接口（服务端按分类写入 trade_type/price）。
const request = require('../../../../utils/request')
const auth = require('../../../../utils/auth')
const wechat = require('../../../../utils/wechat')
const subscribe = require('../../../../utils/subscribe')
const expToast = require('../../../../utils/exp-toast')

const TRADE_CATEGORY = '校园交易'
// 单次选择上限（微信 chooseMedia 单次最多 9 张）；总张数不设上限，可多次选择追加
const CHOOSE_COUNT = 9
// 上传分批大小：微信同时最多 10 个并发请求，图片较多时分批提交避免超限
const UPLOAD_BATCH = 3

Page({
  data: {
    statusBarHeight: 20,
    submitting: false,
    // 交易类型：出售 / 求购（必选其一）
    tradeTypes: ['出售', '求购'],
    tradeTypeIndex: 0,
    content: '',
    images: [],
    // 价格（元）：选填，留空展示「价格面议」
    price: '',
    // 联系方式（选填）：微信 / 手机号两个输入框平铺，任填一项即可（两个都填也允许）；「使用上次」一键带入
    contactWechat: '',
    contactPhone: '',
    useLastContact: false,
    // 「使用上次」数据源：最近一次发布成功（发帖/交易发布共用）时留的联系方式
    lastContact: null
  },

  onLoad() {
    const app = getApp()
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight || 20,
      lastContact: wx.getStorageSync('last_publish_contact') || null
    })
    if (!auth.requirePublishReady()) { setTimeout(() => wx.navigateBack(), 500) }
  },

  // 「使用上次」开关：开启时把最近一次留的联系方式带入对应输入框，关闭则清空重填
  onUseLastSwitchChange(e) {
    const checked = !!e.detail.value
    if (!checked) {
      this.setData({ useLastContact: false, contactWechat: '', contactPhone: '' })
      return
    }
    const last = this.data.lastContact
    if (!last || !last.contactValue) {
      wx.showToast({ title: '还没有留过联系方式，先发布一次带联系方式的交易', icon: 'none' })
      this.setData({ useLastContact: false })
      return
    }
    const isPhone = last.contactType === '手机号码'
    this.setData({
      useLastContact: true,
      contactWechat: isPhone ? '' : last.contactValue,
      contactPhone: isPhone ? last.contactValue : ''
    })
  },

  noop() {},

  onTradeTypeTap(e) {
    const index = Number(e.currentTarget.dataset.index) || 0
    this.setData({ tradeTypeIndex: index })
  },

  onContentInput(e) { this.setData({ content: e.detail.value }) },

  onPriceInput(e) { this.setData({ price: e.detail.value }) },

  onWechatInput(e) { this.setData({ contactWechat: e.detail.value }) },

  onPhoneInput(e) { this.setData({ contactPhone: e.detail.value }) },

  // 图片：总张数不设上限，可多次选择追加（单次最多 9 张，微信平台限制）
  onChooseImage() {
    wx.chooseMedia({
      count: CHOOSE_COUNT, mediaType: ['image'], sizeType: ['compressed'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean)
        if (!paths.length) return
        this.setData({ images: this.data.images.concat(paths) })
      }
    })
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (index < 0 || index >= this.data.images.length) return
    const images = this.data.images.slice()
    images.splice(index, 1)
    this.setData({ images })
  },

  onPreviewImage(e) {
    const current = e.currentTarget.dataset.src
    if (current) wx.previewImage({ urls: this.data.images, current, showmenu: true })
  },

  async onSubmit() {
    if (this.data.submitting) return
    if (!auth.requirePublishReady()) return
    const content = this.data.content.trim()
    if (!content && !this.data.images.length) { wx.showToast({ title: '请填写交易描述或上传图片', icon: 'none' }); return }
    // 价格校验：必填，0.01 - 99999（价格面议仅旧数据兼容展示，新发布不再允许留空）
    const priceRaw = String(this.data.price || '').trim()
    if (!priceRaw) { wx.showToast({ title: '请输入价格', icon: 'none' }); return }
    const n = Number(priceRaw)
    if (!Number.isFinite(n) || n <= 0 || n > 99999) { wx.showToast({ title: '价格需为 0.01 - 99999 元', icon: 'none' }); return }
    const price = Math.round(n * 100) / 100
    // 联系方式：微信 / 手机号任填一项即可，填了哪个带哪个（都空也允许，服务端 contact 支持数组，按序展示）
    const contactWechat = this.data.contactWechat.trim()
    const contactPhone = this.data.contactPhone.trim()
    // 手机号只在填了时才校验格式：与微信严格二选一无关，避免「只填微信」被手机号规则拦下
    if (contactPhone && !/^1[3-9]\d{9}$/.test(contactPhone)) {
      wx.showToast({ title: '请输入正确的11位手机号', icon: 'none' }); return
    }
    const contacts = []
    if (contactWechat) contacts.push({ name: '联系方式', type: '微信账号', value: contactWechat })
    if (contactPhone) contacts.push({ name: '联系方式', type: '手机号码', value: contactPhone })
    // 新增触发点：提交交易帖等同发帖，走 postPublish 授权组（tap 同步链内调用）
    if (typeof subscribe.requestTriggerByTap === 'function') subscribe.requestTriggerByTap('postPublish')
    this.setData({ submitting: true })
    wx.showLoading({ title: '发布中...', mask: true })
    try {
      if (content) await wechat.checkContent(content)
      let imageUrls = this.data.images
      if (imageUrls.length) {
        // 分批上传：微信同时最多 10 个并发请求，图片张数不限时分批提交更稳妥
        imageUrls = []
        for (let i = 0; i < this.data.images.length; i += UPLOAD_BATCH) {
          imageUrls = imageUrls.concat(await wechat.uploadImages(this.data.images.slice(i, i + UPLOAD_BATCH)))
        }
      }
      const tradeType = this.data.tradeTypes[this.data.tradeTypeIndex] || '出售'
      // 标题取描述第一行（列表/详情/封面只展示第一行，与 trade-card 展示规则一致）
      const firstLine = (content.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '').slice(0, 30)
      const payload = {
        title: firstLine,
        category: TRADE_CATEGORY,
        tradeType,
        price,
        content,
        images: imageUrls,
        contact: contacts.length ? contacts : null
      }
      await request.post('/post', payload, true).then((created) => {
        // 发帖得经验：发放成功时弹「经验+X」，否则维持「发布成功」
        if (!expToast.showExpToast(created && created.expAward)) wx.showToast({ title: '发布成功', icon: 'success' })
      })
      // 记住本次联系方式，供下次发布时「使用上次」开关带入（发帖页同款存储，微信优先保留一条）
      const lastSave = contactWechat
        ? { contactName: '', contactType: '微信账号', contactValue: contactWechat }
        : (contactPhone ? { contactName: '', contactType: '手机号码', contactValue: contactPhone } : null)
      if (lastSave) {
        wx.setStorageSync('last_publish_contact', lastSave)
      }
      // 通知交易页刷新（onShow 消费）
      wx.setStorageSync('trade_need_refresh', Date.now())
      wx.hideLoading()
      setTimeout(() => wx.navigateBack(), 600)
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '发布失败，请重试', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  }
})
