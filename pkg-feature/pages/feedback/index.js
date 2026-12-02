const auth = require('../../../utils/auth')
const request = require('../../../utils/request')
const wechat = require('../../../utils/wechat')
const format = require('../../../utils/format')
const qr = require('../../../utils/qr')
const anonymousIdentity = require('../../../utils/anonymousIdentity')
const { runPullDownRefresh } = require('../../../utils/refresh')

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    feedbacks: [],
    page: 1,
    hasMore: true,
    loading: false,
    scrollTop: 0,
    // 状态 tabs（图八版式）：全部 / 待解决 / 已解决；待解决 = 未被管理员标记已解决
    statusTabs: [
      { key: 'all', label: '全部' },
      { key: 'pending', label: '待解决' },
      { key: 'resolved', label: '已解决' }
    ],
    statusFilter: 'all',
    // 展开查看回复与评论的意见 id（点卡片切换，图八版式默认收起）
    openFeedbackId: null,
    // 撰写态（图一版式）：整页表单，代替旧的底部弹层表单
    composing: false,
    composeAnonymous: false,
    feedbackType: '功能建议',
    feedbackContent: '',
    contact: '',
    images: [],
    submitting: false,
    isAdmin: false,
    currentUserId: 0,
    editingId: null,
    expandedId: null,
    replyDraft: '',
    editingReplyId: null,
    replySubmitting: false,
    // 用户评论编辑器：commentEditorId 为正在评论的意见 id
    commentEditorId: null,
    commentReplyTo: 0,
    commentTargetNick: '',
    commentDraft: '',
    commentImages: [],
    commentAnonymous: false,
    commentSubmitting: false,
    // 评论面板（与帖子详情页同款两态：常态灰胶囊 → 点开面板）
    composerOpen: false,
    composerKeyboardHeight: 0,
    composerEmojiOpen: false,
    commentFocus: false,
    // 表情面板：与帖子详情页同一组（顺序、数量一致）
    emojis: [
      '😀', '😂', '😍', '🥰', '😎', '😭', '👍', '👏', '🙏', '🔥',
      '❤️', '🎉', '🤔', '😋', '😴', '💪', '🌟', '📚', '🏃', '☕'
    ]
  },

  onLoad() {
    const app = getApp()
    const userInfo = (app.globalData || {}).userInfo || wx.getStorageSync('userInfo') || {}
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight,
      navBarHeight: app.globalData.navBarHeight,
      isAdmin: ['super_admin', 'content_admin'].indexOf(userInfo.role) > -1,
      currentUserId: Number(userInfo.id || 0)
    })
    this.loadFeedbacks(true)
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadFeedbacks(true))
  },

  onReachBottom() { this.loadFeedbacks(false) },

  onScroll(e) { this.currentScrollTop = (e.detail && e.detail.scrollTop) || 0 },

  loadFeedbacks(reset) {
    if (this.data.loading || (!reset && !this.data.hasMore)) return Promise.resolve()
    const page = reset ? 1 : this.data.page
    this.setData({ loading: true })
    const query = { page, pageSize: 20 }
    if (this.data.statusFilter !== 'all') query.status = this.data.statusFilter
    return request.get('/feedback', query, false, { silent: true })
      .then((data) => {
        const list = (data.list || []).map((item) => this.formatFeedback(item))
        this.setData({
          feedbacks: reset ? list : this.data.feedbacks.concat(list),
          page: page + 1,
          hasMore: !!data.hasMore,
          loading: false
        })
      })
      .catch(() => this.setData({ loading: false }))
  },

  // 状态 tab 切换：重置列表并按状态重新拉取
  onStatusTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.statusFilter) return
    wx.vibrateShort({ type: 'light' })
    this.setData({ statusFilter: key, openFeedbackId: null, page: 1, feedbacks: [], hasMore: true })
    this.loadFeedbacks(true)
  },

  // 点卡片：展开/收起管理员回复与用户评论（图八版式默认收起）
  onCardTap(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (!id) return
    wx.vibrateShort({ type: 'light' })
    // 统一存数字：WXML 里用 === 与 feedback.id（数值）严格比较
    this.setData({ openFeedbackId: Number(this.data.openFeedbackId) === id ? null : id })
  },

  formatComment(comment) {
    return {
      id: comment.id,
      userId: comment.userId,
      nickName: comment.nickName || '校园同学',
      avatarUrl: comment.avatarUrl || '/assets/icons/avatar.png',
      // 头衔芯片与匿名标记：服务端已按「头衔显示」开关门控，这里原样透传（缺字段则不渲染）
      authorLevel: comment.authorLevel || null,
      isAnonymous: !!comment.isAnonymous,
      replyToNick: comment.replyToNick || '',
      content: comment.content || '',
      images: Array.isArray(comment.images) ? comment.images : [],
      timeText: format.formatRelativeTime(comment.createdAt) || '刚刚'
    }
  },

  formatFeedback(item) {
    return Object.assign({}, item, {
      avatarUrl: item.avatarUrl || '/assets/icons/avatar.png',
      nickName: item.nickName || '校园同学',
      images: Array.isArray(item.images) ? item.images : [],
      timeText: format.formatRelativeTime(item.createdAt) || '刚刚',
      // resolved 仅由管理员显式「已解决」产生；管理员回复后未标记前为已回复
      statusText: item.status === 'resolved' ? '已解决' : item.status === 'replied' ? '已回复' : item.status === 'processing' ? '处理中' : item.status === 'closed' ? '已关闭' : '待回复',
      reply: item.reply || '',
      replyNickName: item.replyNickName || '管理员',
      replyAvatarUrl: item.replyAvatarUrl || '/assets/icons/avatar.png',
      replyTimeText: item.replyAt ? (format.formatRelativeTime(item.replyAt) || '') : '',
      comments: (item.comments || []).map((comment) => this.formatComment(comment)),
      commentCount: item.commentCount || (item.comments ? item.comments.length : 0),
      // 自己的意见（编辑+删除）或管理员（删除他人意见）才显示右上角菜单
      canManage: this.data.isAdmin || Number(item.userId) === Number(this.data.currentUserId),
      // 回复者本人才显示回复的编辑/删除入口
      canManageReply: this.data.isAdmin && Number(item.replyUserId) === Number(this.data.currentUserId)
    })
  },

  // ===== 意见右上角「···」菜单：已解决（管理员）/ 编辑 / 删除 =====

  onCardMore(e) {
    const id = e.currentTarget.dataset.id
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(id))
    if (!feedback) return
    const isOwn = Number(feedback.userId) === Number(this.data.currentUserId)
    const itemList = []
    const actions = []
    if (this.data.isAdmin) {
      itemList.push(feedback.status === 'resolved' ? '取消已解决' : '已解决')
      actions.push('resolved')
    }
    if (isOwn) {
      itemList.push('编辑')
      actions.push('edit')
    }
    itemList.push('删除')
    actions.push('delete')
    wx.showActionSheet({
      itemList,
      success: (res) => {
        const action = actions[res.tapIndex]
        if (action === 'resolved') {
          this.toggleResolved(feedback)
        } else if (action === 'edit') {
          this.openEdit(feedback)
        } else if (action === 'delete') {
          this.deleteFeedback(feedback)
        }
      }
    })
  },

  // 管理员标记已解决/取消解决，卡片右上角徽标随之切换
  toggleResolved(feedback) {
    const target = feedback.status === 'resolved' ? 'pending' : 'resolved'
    const apply = () => {
      const feedbacks = this.data.feedbacks.map((item) => (
        String(item.id) === String(feedback.id)
          ? this.formatFeedback(Object.assign({}, item, { status: target }))
          : item
      ))
      this.setData({ feedbacks })
      wx.showToast({ title: target === 'resolved' ? '已标记为已解决' : '已取消解决', icon: 'success' })
    }
    request.put('/feedback/' + feedback.id + '/status', { status: target }, true, { showLoading: '处理中...' })
      .then(() => {
        apply()
        // 当前 tab 是按状态筛的：状态被改到 tab 之外时整页刷新，让卡片离开当前列表
        if (this.data.statusFilter !== 'all') this.loadFeedbacks(true)
      })
      .catch((error) => wx.showToast({ title: error.message || '操作失败，请稍后重试', icon: 'none' }))
  },

  openEdit(feedback) {
    this.setData({
      composing: true,
      editingId: feedback.id,
      feedbackType: feedback.type || '功能建议',
      feedbackContent: feedback.content || '',
      images: (feedback.images || []).slice()
    })
  },

  deleteFeedback(feedback) {
    wx.showModal({
      title: '删除意见',
      content: '删除后将从意见墙移除，确认删除这条意见吗？',
      confirmColor: '#e64340',
      success: (res) => {
        if (!res.confirm) return
        request.del('/feedback/' + feedback.id, {}, true).then(() => {
          this.setData({ feedbacks: this.data.feedbacks.filter((item) => String(item.id) !== String(feedback.id)) })
          wx.showToast({ title: '已删除', icon: 'success' })
        }).catch((error) => {
          wx.showToast({ title: error.message || '删除失败，请稍后重试', icon: 'none' })
        })
      }
    })
  },

  // ===== 评论与回复：点击意见卡评论，点击评论/管理员回复进行回复 =====

  openCommentEditor(feedbackId, replyTo, targetNick) {
    this.setData({
      commentEditorId: feedbackId,
      commentReplyTo: replyTo || 0,
      commentTargetNick: targetNick || '',
      commentDraft: '',
      commentImages: [],
      commentAnonymous: false,
      composerEmojiOpen: false,
      expandedId: null,
      editingReplyId: null,
      replyDraft: ''
    })
    this.openComposer()
  },

  // ===== 评论面板：与帖子详情页同款（灰胶囊 → 面板，键盘高度自适应）=====
  openComposer() {
    if (this._composerCloseTimer) {
      clearTimeout(this._composerCloseTimer)
      this._composerCloseTimer = null
    }
    if (this.data.composerOpen) {
      if (!this.data.commentFocus) this.setData({ commentFocus: true })
      return
    }
    this.setData({ composerOpen: true, composerKeyboardHeight: 0 })
    // 首帧 textarea 未挂载，置 focus 拉不起键盘，等一帧
    if (this._composerFocusTimer) clearTimeout(this._composerFocusTimer)
    this._composerFocusTimer = setTimeout(() => {
      this._composerFocusTimer = null
      this.setData({ commentFocus: true })
    }, 60)
  },

  closeComposer() {
    if (this._composerFocusTimer) {
      clearTimeout(this._composerFocusTimer)
      this._composerFocusTimer = null
    }
    this.setData({ commentFocus: false })
    if (wx.hideKeyboard) wx.hideKeyboard({ complete() {} })
    if (this._composerCloseTimer) clearTimeout(this._composerCloseTimer)
    this._composerCloseTimer = setTimeout(() => {
      this._composerCloseTimer = null
      this.setData({
        composerOpen: false,
        composerKeyboardHeight: 0,
        // 收起面板即退出评论/回复态（底栏占位还原成「说点什么...」）
        commentEditorId: null,
        commentReplyTo: 0,
        commentTargetNick: '',
        commentDraft: '',
        commentImages: [],
        commentAnonymous: false,
        composerEmojiOpen: false
      })
    }, 60)
  },

  onComposerKeyboard(e) {
    const raw = Number((e && e.detail && e.detail.height) || 0) || 0
    // 收起键盘可能回调 0/负值/异常大值：夹到 [0,600]，否则面板被顶出屏幕
    this.setData({ composerKeyboardHeight: raw > 0 && raw < 600 ? raw : 0 })
  },

  onComposerFocus() {
    if (!this.data.commentFocus) this.setData({ commentFocus: true })
  },

  onComposerBlur() {
    this.setData({ commentFocus: false })
  },

  // 点击意见卡片：已改为展开/收起（onCardTap）；评论入口统一走底部「💬 N」（onCommentEntry）

  // 底部「💬 N」入口：与点击卡片同义
  onCommentEntry(e) {
    const id = e.currentTarget.dataset.id
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(id))
    if (!feedback) return
    if (!auth.requireLogin('评论前请先登录')) return
    this.openCommentEditor(id, 0, '')
  },

  // 点击某条用户评论：回复该评论
  onCommentTap(e) {
    const { fid, cid, nick } = e.currentTarget.dataset
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(fid))
    if (!feedback) return
    if (!auth.requireLogin('回复前请先登录')) return
    this.openCommentEditor(fid, Number(cid) || 0, nick || '')
  },

  // 点击管理员回复框：回复管理员
  onReplyBoxTap(e) {
    const id = e.currentTarget.dataset.id
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(id))
    if (!feedback || !feedback.reply) return
    if (!auth.requireLogin('回复前请先登录')) return
    this.openCommentEditor(id, 0, feedback.replyNickName || '管理员')
  },

  // 管理员右下角「回复」按钮：展开管理员回复框（已有回复时转为编辑自己的回复）
  onAdminReplyTap(e) {
    const id = e.currentTarget.dataset.id
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(id))
    if (!feedback) return
    if (feedback.reply) {
      if (feedback.canManageReply) {
        this.openReplyEdit(feedback)
      } else {
        wx.showToast({ title: '该意见已由其他管理员回复', icon: 'none' })
      }
      return
    }
    this.setData({
      expandedId: id,
      editingReplyId: null,
      replyDraft: '',
      // 管理员回复时顺手展开卡片，回复框与上下文同屏
      openFeedbackId: Number(id) || 0,
      commentEditorId: null,
      commentReplyTo: 0,
      commentTargetNick: '',
      commentDraft: '',
      commentImages: [],
      commentAnonymous: false,
      composerEmojiOpen: false
    })
  },

  onCommentInput(e) { this.setData({ commentDraft: e.detail.value }) },

  // ===== 评论面板工具条：图片 / 相机 / 表情（与帖子详情页同款；意见评论不做「分身」）=====

  // data-source：图库按钮只开相册、相机按钮只开拍摄，与帖子详情页的两个独立入口一致
  onPickCommentImage(e) {
    if (!auth.requireLogin('评论前请先登录')) return
    const source = (e && e.currentTarget && e.currentTarget.dataset.source) || ''
    const left = 3 - this.data.commentImages.length
    if (left <= 0) {
      wx.showToast({ title: '最多上传3张图片', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: left,
      mediaType: ['image'],
      sourceType: source === 'album' || source === 'camera' ? [source] : ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((file) => file.tempFilePath).filter(Boolean)
        if (!paths.length) return
        wx.showLoading({ title: '上传中...', mask: true })
        wechat.uploadImages(paths).then((urls) => {
          wx.hideLoading()
          const uploaded = (urls || []).filter(Boolean)
          if (!uploaded.length) {
            wx.showToast({ title: '图片上传失败，请重试', icon: 'none' })
            return
          }
          this.setData({
            commentImages: this.data.commentImages.concat(uploaded).slice(0, 3),
            composerEmojiOpen: false
          })
        }).catch(() => {
          wx.hideLoading()
          wx.showToast({ title: '图片上传失败，请重试', icon: 'none' })
        })
      }
    })
  },

  onRemoveCommentImage(e) {
    const index = Number(e.currentTarget.dataset.index) || 0
    const commentImages = this.data.commentImages.slice()
    commentImages.splice(index, 1)
    this.setData({ commentImages })
  },

  toggleComposerEmoji() {
    if (!auth.requireLogin('评论前请先登录')) return
    const open = !this.data.composerEmojiOpen
    // 开表情必须收键盘，且键盘高度直接归零：keyboardheightchange 不保证回调
    this.setData({
      composerEmojiOpen: open,
      commentFocus: !open,
      composerKeyboardHeight: open ? 0 : this.data.composerKeyboardHeight
    })
    if (open && wx.hideKeyboard) wx.hideKeyboard({ complete() {} })
  },

  onEmojiTap(e) {
    const emoji = e.currentTarget.dataset.emoji || ''
    if (!emoji) return
    this.setData({ commentDraft: (this.data.commentDraft || '') + emoji })
  },

  onPreviewCommentImage(e) {
    const current = e.currentTarget.dataset.url
    const urls = (e.currentTarget.dataset.urls || []).filter((url) => typeof url === 'string' && url)
    if (current && urls.length) wx.previewImage({ current, urls, showmenu: true })
  },

  // ===== 分身开关：开启后本次发布以分身身份展示（论坛 / 评价评论同款规范）=====
  // 切分身不收键盘（2026-11-18 录屏）：textarea 已开 hold-keyboard，这里再把焦点兜回去
  onToggleAnonymous() {
    if (!auth.requireLogin('评论前请先登录')) return
    this.setData({ commentAnonymous: !this.data.commentAnonymous, commentFocus: true })
  },

  // 同一意见内复用同一个分身身份：本地按意见 id 缓存（第一次用哪个，之后都是哪个），
  // 服务端还会按存档兜底（换设备时以服务端存档为准），与帖子 / 评价评论同款。
  loadFeedbackPersonaMap() {
    try { return wx.getStorageSync('anon_feedback_personas') || {} } catch (e) { return {} }
  },

  getOrCreateFeedbackPersona() {
    const key = String(this.data.commentEditorId || '')
    const map = this.loadFeedbackPersonaMap()
    const existing = map[key]
    if (existing && existing.nickName && existing.avatarUrl) return existing
    const persona = anonymousIdentity.generate()
    map[key] = persona
    try { wx.setStorageSync('anon_feedback_personas', map) } catch (e) {}
    return persona
  },

  saveFeedbackPersona(persona) {
    if (!persona || !persona.nickName || !persona.avatarUrl) return
    const key = String(this.data.commentEditorId || '')
    const map = this.loadFeedbackPersonaMap()
    map[key] = persona
    try { wx.setStorageSync('anon_feedback_personas', map) } catch (e) {}
  },

  closeCommentEditor() {
    this.closeComposer()
    this.setData({ commentEditorId: null, commentReplyTo: 0, commentTargetNick: '', commentDraft: '', commentImages: [], commentAnonymous: false, composerEmojiOpen: false })
  },

  submitComment() {
    const feedbackId = this.data.commentEditorId
    const content = this.data.commentDraft.trim()
    const images = (this.data.commentImages || []).slice()
    if (!feedbackId) {
      wx.showToast({ title: '请先点选一条意见再评论', icon: 'none' })
      return
    }
    // 与论坛评论一致：可以只发图不写字
    if (!content && !images.length) {
      wx.showToast({ title: '说点什么再发送吧', icon: 'none' })
      return
    }
    if (this.data.commentSubmitting) return
    this.setData({ commentSubmitting: true })
    const replyTo = this.data.commentReplyTo || 0
    // 分身开启时取（或生成）本意见的固定分身身份：第一次用哪个，之后都是哪个
    const anonymous = this.data.commentAnonymous ? this.getOrCreateFeedbackPersona() : null
    // 回复评论时昵称由服务端校准；回复管理员回复时带上目标昵称
    const payload = {
      content,
      images,
      replyTo,
      replyToNick: replyTo ? '' : (this.data.commentTargetNick || ''),
      anonymousIdentity: anonymous
    }
    const finish = (comment) => {
      // 服务端按意见存档复用分身身份：返回的身份与本地缓存不一致时（如换设备），以服务端为准
      const effectivePersona = (comment && comment.anonymousIdentity) || anonymous
      if (effectivePersona && anonymous) this.saveFeedbackPersona(effectivePersona)
      const formatted = this.formatComment(comment)
      const feedbacks = this.data.feedbacks.map((item) => {
        if (String(item.id) !== String(feedbackId)) return item
        const patch = { comments: (item.comments || []).concat([formatted]), commentCount: (item.commentCount || 0) + 1 }
        // 管理员在评论区回复 = 已回复（与「回复」按钮同口径）：否则卡片一直显示「待回复」
        if (this.data.isAdmin && item.status !== 'resolved' && item.status !== 'closed') patch.status = 'replied'
        return this.formatFeedback(Object.assign({}, item, patch))
      })
      this.setData({ feedbacks, commentReplyTo: 0, commentTargetNick: '', commentDraft: '', commentImages: [], composerEmojiOpen: false, commentSubmitting: false, openFeedbackId: Number(feedbackId) || 0 })
      wx.showToast({ title: '评论已发布', icon: 'success' })
    }
    request.post('/feedback/' + feedbackId + '/comments', payload, true, { showLoading: '发布中...' })
      .then(finish)
      .catch((error) => {
        this.setData({ commentSubmitting: false })
        wx.showToast({ title: error.message || '评论失败，请稍后重试', icon: 'none' })
      })
  },

  // 长按删除评论：本人或管理员
  onCommentLongPress(e) {
    const { fid, cid } = e.currentTarget.dataset
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(fid))
    const comment = feedback && (feedback.comments || []).find((item) => String(item.id) === String(cid))
    if (!comment) return
    const canDelete = this.data.isAdmin || Number(comment.userId) === Number(this.data.currentUserId)
    if (!canDelete) return
    wx.showActionSheet({
      itemList: ['删除评论'],
      success: (res) => { if (res.tapIndex === 0) this.deleteComment(feedback, comment) }
    })
  },

  deleteComment(feedback, comment) {
    wx.showModal({
      title: '删除评论',
      content: '删除后所有用户将不再看到这条评论，确认删除吗？',
      confirmColor: '#e64340',
      success: (res) => {
        if (!res.confirm) return
        const finish = () => {
          const feedbacks = this.data.feedbacks.map((item) => (
            String(item.id) === String(feedback.id)
              ? this.formatFeedback(Object.assign({}, item, {
                  comments: (item.comments || []).filter((c) => String(c.id) !== String(comment.id)),
                  commentCount: Math.max(0, (item.commentCount || 0) - 1)
                }))
              : item
          ))
          this.setData({ feedbacks })
          wx.showToast({ title: '评论已删除', icon: 'success' })
        }
        request.del('/feedback/comments/' + comment.id, {}, true).then(finish).catch((error) => {
          wx.showToast({ title: error.message || '删除失败，请稍后重试', icon: 'none' })
        })
      }
    })
  },

  // ===== 管理员对自己回复的编辑 / 删除 =====

  onReplyMore(e) {
    const id = e.currentTarget.dataset.id
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(id))
    if (!feedback || !feedback.reply) return
    wx.showActionSheet({
      itemList: ['编辑回复', '删除回复'],
      success: (res) => {
        if (res.tapIndex === 0) this.openReplyEdit(feedback)
        else this.deleteReply(feedback)
      }
    })
  },

  openReplyEdit(feedback) {
    this.setData({
      expandedId: feedback.id,
      editingReplyId: feedback.id,
      replyDraft: feedback.reply || ''
    })
  },

  deleteReply(feedback) {
    wx.showModal({
      title: '删除回复',
      content: '删除后未解决的意见将回到「待回复」状态，确认删除这条回复吗？',
      confirmColor: '#e64340',
      success: (res) => {
        if (!res.confirm) return
        const finish = () => {
          const feedbacks = this.data.feedbacks.map((item) => (
            String(item.id) === String(feedback.id)
              ? this.formatFeedback(Object.assign({}, item, { reply: '', replyUserId: 0, replyNickName: '', replyAt: null, status: 'pending' }))
              : item
          ))
          this.setData({ feedbacks, expandedId: null, editingReplyId: null, replyDraft: '' })
          wx.showToast({ title: '回复已删除', icon: 'success' })
        }
        request.del('/feedback/' + feedback.id + '/reply', {}, true).then(finish).catch((error) => {
          wx.showToast({ title: error.message || '删除失败，请稍后重试', icon: 'none' })
        })
      }
    })
  },

  onReplyInput(e) { this.setData({ replyDraft: e.detail.value }) },

  cancelReply() {
    this.setData({ expandedId: null, editingReplyId: null, replyDraft: '' })
  },

  submitReply() {
    const feedbackId = this.data.expandedId
    const content = this.data.replyDraft.trim()
    if (!feedbackId) return
    if (content.length < 2) {
      wx.showToast({ title: '回复内容至少 2 个字', icon: 'none' })
      return
    }
    if (this.data.replySubmitting) return
    this.setData({ replySubmitting: true })
    const isEdit = !!this.data.editingReplyId
    const finish = (result) => {
      const feedbacks = this.data.feedbacks.map((item) => (
        String(item.id) === String(feedbackId)
          ? this.formatFeedback(Object.assign({}, item, {
              reply: result.reply,
              replyNickName: isEdit ? item.replyNickName : result.replyNickName,
              replyAt: result.replyAt,
              // 回复后状态置为已回复；「已解决」仅由管理员显式标记
              status: item.status === 'resolved' ? 'resolved' : 'replied'
            }))
          : item
      ))
      this.setData({ feedbacks, expandedId: null, replyDraft: '', editingReplyId: null, replySubmitting: false })
      wx.showToast({ title: isEdit ? '回复已更新' : '回复已发布', icon: 'success' })
    }
    const req = isEdit
      ? request.put('/feedback/' + feedbackId + '/reply', { content }, true, { showLoading: '保存中...' })
      : request.post('/feedback/' + feedbackId + '/reply', { content }, true, { showLoading: '发布中...' })
    req.then(finish).catch((error) => {
      this.setData({ replySubmitting: false })
      wx.showToast({ title: error.message || (isEdit ? '保存失败，请稍后重试' : '回复失败，请稍后重试'), icon: 'none' })
    })
  },

  // ===== 撰写态（图一版式）：整页表单，代替旧的底部弹层 =====

  openForm() {
    if (!auth.requireLogin('填写意见前请先登录')) return
    this.setData({ composing: true, editingId: null, feedbackType: '功能建议', feedbackContent: '', images: [], contact: '', composeAnonymous: false })
  },

  closeCompose() {
    this.setData({ composing: false, editingId: null, feedbackContent: '', images: [], contact: '', composeAnonymous: false })
  },

  goBack() {
    if (!this.data.composing) { wx.navigateBack(); return }
    // 撰写态返回 = 关闭撰写页；有未发布内容先拦一道
    if ((this.data.feedbackContent || '').trim() || this.data.images.length) {
      wx.showModal({
        title: '放弃发布',
        content: '内容还没发布，返回后将丢失。确定返回吗？',
        confirmText: '放弃并返回',
        cancelText: '继续编辑',
        success: (res) => { if (res.confirm) this.closeCompose() }
      })
      return
    }
    this.closeCompose()
  },

  onContentInput(e) { this.setData({ feedbackContent: e.detail.value }) },

  // 联系方式（仅管理员可见）：点行弹可输入确认框，替代原输入框。
  // 占位文案必须一行放得下（showModal 输入框宽度有限，长文案会换行截断）
  onContactRowTap() {
    wx.showModal({
      title: '联系方式',
      editable: true,
      placeholderText: '手机号或邮箱（选填）',
      content: this.data.contact || '',
      success: (res) => {
        if (!res.confirm) return
        this.setData({ contact: String(res.content || '').trim().slice(0, 128) })
      }
    })
  },

  // 分身发布：身份与评论分身同素材池；同一用户的分身意见固定沿用同一身份
  onComposeAnonymousToggle(e) { this.setData({ composeAnonymous: !!(e && e.detail && e.detail.value) }) },

  getOrCreatePublishPersona() {
    try {
      const cached = wx.getStorageSync('anon_feedback_publish_persona')
      if (cached && cached.nickName && cached.avatarUrl) return cached
    } catch (e) { /* 忽略 */ }
    const persona = anonymousIdentity.generate()
    try { wx.setStorageSync('anon_feedback_publish_persona', persona) } catch (e) { /* 忽略 */ }
    return persona
  },

  onChooseImage() {
    const remain = 4 - this.data.images.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => this.setData({ images: this.data.images.concat(res.tempFiles.map((file) => file.tempFilePath)) })
    })
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    this.setData({ images: this.data.images.filter((_, itemIndex) => itemIndex !== index) })
  },

  onPreviewDraftImage(e) {
    const current = e.currentTarget.dataset.url
    if (current && this.data.images.length) wx.previewImage({ current, urls: this.data.images, showmenu: true })
  },

  onPreviewImage(e) {
    const current = e.currentTarget.dataset.url
    const feedback = this.data.feedbacks.find((item) => String(item.id) === String(e.currentTarget.dataset.id))
    const urls = (feedback && feedback.images) || []
    if (current && urls.length) wx.previewImage({ current, urls, showmenu: true })
  },

  // 长按反馈图片：统一二维码识别菜单（识别 / 预览）
  onImageQrScan(e) {
    const { url, urls } = e.currentTarget.dataset
    qr.recognize(url, urls)
  },

  submitFeedback() {
    if (this.data.submitting) return
    const content = this.data.feedbackContent.trim()
    if (content.length < 10) {
      wx.showToast({ title: '意见内容至少 10 个字', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    if (this.data.editingId) {
      this.updateFeedback(content)
      return
    }
    const payload = (images) => ({
      type: this.data.feedbackType,
      content,
      contact: this.data.contact.trim(),
      images,
      // 分身发布：开关开启时带上分身身份（服务端与评论分身同口径校验）
      anonymousIdentity: this.data.composeAnonymous ? this.getOrCreatePublishPersona() : null
    })
    wechat.uploadImages(this.data.images)
      .then((images) => request.post('/feedback', payload(images), true, { showLoading: '发布中...' }))
      .then(() => {
        this.closeCompose()
        wx.showToast({ title: '意见已公开发布', icon: 'success' })
        this.loadFeedbacks(true)
      })
      .catch((error) => {
        this.setData({ submitting: false })
        wx.showToast({ title: error.message || '发布失败，请稍后重试', icon: 'none' })
      })
  },

  // 编辑保存：已有 https 图片直接复用，仅上传新选的本地图；联系方式/分身身份不在编辑时改动
  updateFeedback(content) {
    const remoteUrls = []
    const localPaths = []
    this.data.images.forEach((url) => { (/^https:\/\//.test(url) ? remoteUrls : localPaths).push(url) })
    const uploadDone = localPaths.length ? wechat.uploadImages(localPaths) : Promise.resolve([])
    uploadDone
      .then((uploaded) => {
        const images = remoteUrls.concat(uploaded)
        return request.put('/feedback/' + this.data.editingId, {
          type: this.data.feedbackType,
          content,
          images
        }, true, { showLoading: '保存中...' }).then(() => images)
      })
      .then(() => {
        this.closeCompose()
        wx.showToast({ title: '意见已更新', icon: 'success' })
        this.loadFeedbacks(true)
      })
      .catch((error) => {
        this.setData({ submitting: false })
        wx.showToast({ title: error.message || '保存失败，请稍后重试', icon: 'none' })
      })
  },

  noop() {},
  goBack() { wx.navigateBack() }
})
