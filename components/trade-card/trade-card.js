const api = require('../../utils/api')

// 无图时的封面底色：用户要求（2026-11-08）配色更多样，且每次刷新都自动换色。
// 在 observer 里随机取色 —— 单次渲染内稳定，重新拉列表（下拉刷新/切页回来）即换色。
const COVER_STYLES = [
  'linear-gradient(160deg, #c3a1e2 0%, #a87fd0 100%)', // 紫
  'linear-gradient(160deg, #93dcb4 0%, #6cc79a 100%)', // 绿
  'linear-gradient(160deg, #9ec6f2 0%, #6da6e8 100%)', // 蓝
  'linear-gradient(160deg, #f6bd8d 0%, #ef9f5c 100%)', // 橙
  'linear-gradient(160deg, #f2a8bd 0%, #e882a2 100%)', // 粉
  'linear-gradient(160deg, #8fd8d2 0%, #57c1b9 100%)', // 青
  'linear-gradient(160deg, #a9b0ea 0%, #7f88dd 100%)', // 蓝紫
  'linear-gradient(160deg, #f2d98d 0%, #eac268 100%)', // 杏黄
]

const DEFAULT_AVATAR = '/assets/icons/avatar.png'

function confirmAction(title, content) {
  return new Promise((resolve) => {
    wx.showModal({
      title,
      content,
      confirmText: '确认',
      cancelText: '取消',
      success: (res) => resolve(!!res.confirm),
      fail: () => resolve(false),
    })
  })
}

// 价格展示：8.8 → 8.8元，10.00 → 10元；面议留给调用方按 hasPrice 分支
function formatPrice(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return ''
  return (Math.round(n * 100) / 100).toString() + '元'
}

Component({
  properties: {
    post: { type: Object, value: null },
  },

  data: {
    coverImage: '',
    coverText: '',
    title: '',
    typeLabel: '出售',
    isBuy: false,
    hasPrice: false,
    priceText: '面议',
    place: '',
    nick: '校园同学',
    avatar: DEFAULT_AVATAR,
    coverStyle: COVER_STYLES[0],
    canManage: false,
  },

  observers: {
    post(post) {
      if (!post || !post.id) return
      // 封面/标题只取描述的第一行（对齐「第一行默认为标题」规则），首行空行跳过。
      // 优先从 content 取：旧帖的 title 是 content 前 30 字的扁平截取（换行被吞掉），
      // 用 title 会把多行内容当一行展示
      const firstLine = String(post.content || post.title || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean) || '校园交易'
      const priceText = formatPrice(post.price)
      const app = (() => { try { return getApp() } catch (e) { return null } })()
      const me = (app && app.globalData && app.globalData.userInfo) || wx.getStorageSync('userInfo') || {}
      const isAdmin = ['super_admin', 'content_admin'].indexOf(me.role) > -1
      this.setData({
        coverImage: (post.images || [])[0] || '',
        coverText: firstLine,
        title: firstLine,
        typeLabel: post.tradeType === '求购' ? '求购' : '出售',
        isBuy: post.tradeType === '求购',
        hasPrice: !!priceText,
        priceText: priceText || '面议',
        place: post.campus || '',
        nick: post.nickName || '校园同学',
        avatar: post.avatarUrl || DEFAULT_AVATAR,
        coverStyle: COVER_STYLES[Math.floor(Math.random() * COVER_STYLES.length)],
        canManage: isAdmin || Number(me.id) === Number(post.userId),
      })
    },
  },

  methods: {
    onTap() {
      const post = this.data.post || {}
      if (!post.id) return
      wx.navigateTo({ url: '/pkg-post/pages/post-detail/index?id=' + post.id })
    },

    // 首图挂了退回文字色块，避免封面区留白
    onCoverError() {
      this.setData({ coverImage: '' })
    },

    onMenu() {
      const post = this.data.post || {}
      if (!post.id) return
      const userInfo = ((getApp().globalData || {}).userInfo) || wx.getStorageSync('userInfo') || {}
      const isAuthor = Number(userInfo.id) === Number(post.userId)
      const isAdmin = ['super_admin', 'content_admin'].indexOf(userInfo.role) > -1
      const soldOption = post.tradeSold ? '取消已售出' : '标记已售出'
      const itemList = isAuthor || isAdmin ? [soldOption, '删除', '隐藏'] : ['隐藏', '举报内容']
      wx.showActionSheet({
        itemList,
        success: async (res) => {
          const selected = itemList[res.tapIndex]
          if (selected === soldOption) await this.toggleSold()
          else if (selected === '删除') await this.deletePost()
          else if (selected === '隐藏') await this.hidePost()
          else if (selected === '举报内容') await this.reportPost()
        },
      })
    },

    async toggleSold() {
      const post = this.data.post || {}
      const sold = !post.tradeSold
      try {
        const res = await api.markPostSold(post.id, sold)
        this.setData({ 'post.tradeSold': !!(res && res.tradeSold) })
        wx.showToast({ title: sold ? '已标记为已售出' : '已取消已售出标记', icon: 'success' })
      } catch (err) {
        wx.showToast({ title: err.message || '操作失败', icon: 'none' })
      }
    },

    async deletePost() {
      const post = this.data.post || {}
      if (!await confirmAction('删除交易', '删除后无法恢复，确认删除这条交易吗？')) return
      try {
        await api.deletePost(post.id)
        this.triggerEvent('remove', { postId: post.id })
        wx.showToast({ title: '已删除', icon: 'success' })
      } catch (err) {
        wx.showToast({ title: err.message || '删除失败', icon: 'none' })
      }
    },

    async hidePost() {
      const post = this.data.post || {}
      if (!await confirmAction('隐藏交易', '隐藏后这条交易不再对你展示，可在「我的→我删除的→隐藏」中恢复，确认隐藏吗？')) return
      try {
        await api.markPostNotInterested(post.id, true)
        this.triggerEvent('close', { postId: post.id })
        wx.showToast({ title: '已隐藏', icon: 'success' })
      } catch (err) {
        wx.showToast({ title: err.message || '隐藏失败', icon: 'none' })
      }
    },

    async reportPost() {
      const post = this.data.post || {}
      if (!await confirmAction('举报内容', '确认提交举报吗？管理员将收到帖子编号、举报人和提交时间。')) return
      try {
        await api.reportPost(post.id)
        wx.showToast({ title: '举报已提交', icon: 'success' })
      } catch (err) {
        wx.showToast({ title: err.message || '举报失败', icon: 'none' })
      }
    },
  },
})
