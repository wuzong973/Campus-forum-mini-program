const api = require('../../utils/api')
const auth = require('../../utils/auth')
const { runPullDownRefresh } = require('../../utils/refresh')

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    activeTopic: 0,
    activeSubTab: 0,
    activeDeletedTab: 0,
    posts: [],
    squattedPosts: [],
    squattedLoaded: false,
    deletedPosts: [],
    deletedLoaded: false,
    hiddenPosts: [],
    hiddenLoaded: false,
    loading: true
  },

  onLoad() {
    const app = getApp()
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight || 20,
      navBarHeight: app.globalData.navBarHeight || 44
    })
  },

  onShow() {
    if (!auth.isLoggedIn()) {
      wx.showModal({
        title: '提示',
        content: '请先登录',
        confirmText: '去登录',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/login/index' })
          else wx.navigateBack()
        }
      })
      return
    }
    if (this.data.activeTopic === 1) this.loadDeletedView()
    else if (this.data.activeSubTab === 1) this.loadSquattedPosts()
    else this.loadPosts()
  },

  loadCurrentView() {
    if (this.data.activeTopic === 1) this.loadDeletedView()
    else if (this.data.activeSubTab === 1) this.loadSquattedPosts()
    else this.loadPosts()
  },

  // 「我删除的」下分 隐藏/删除 两个子列表
  loadDeletedView() {
    if (this.data.activeDeletedTab === 0) this.loadHiddenPosts()
    else this.loadDeletedPosts()
  },

  loadPosts(append) {
    if (append && (this._postsLoading || this._postsHasMore === false)) return
    const userId = Number((getApp().globalData.userInfo || {}).id || 0)
    if (!userId) {
      this.setData({ posts: [], loading: false })
      return
    }
    const page = append ? (this._postsPage || 1) + 1 : 1
    this._postsLoading = true
    this.setData(append ? {} : { loading: true, posts: [] })
    api.getUserPosts(userId, page).then((posts) => {
      this._postsPage = page
      this._postsHasMore = !!posts.hasMore
      this.setData({
        posts: append ? this.data.posts.concat(posts) : posts,
        loading: false
      })
    }).catch(() => {
      this.setData({ loading: false })
    }).then(() => { this._postsLoading = false })
  },

  onReachBottom() {
    // 仅「我的帖子」标签分页；蹲贴/删除/隐藏子列表为全量接口
    if (this.data.activeTopic === 0 && this.data.activeSubTab === 0) this.loadPosts(true)
  },

  loadDeletedPosts() {
    this.setData({ loading: true })
    const userId = Number((getApp().globalData.userInfo || {}).id || 0)
    const storageKey = 'my_deleted_posts_' + userId
    const localPosts = wx.getStorageSync(storageKey) || []
    api.getMyDeletedPosts().then((deletedPosts) => {
      const merged = (deletedPosts || []).concat(localPosts).filter((post, index, list) => list.findIndex((item) => item.id === post.id) === index)
      this.setData({ deletedPosts: merged, deletedLoaded: true, loading: false })
    }).catch(() => {
      this.setData({ deletedPosts: localPosts, deletedLoaded: true, loading: false })
    })
  },

  loadHiddenPosts() {
    this.setData({ loading: true })
    // 服务端返回原始行（蛇形命名），过 mapPost 让卡片拿到与首页一致的完整字段
    api.getMyHiddenPosts().then((hiddenPosts) => {
      this.setData({ hiddenPosts: (hiddenPosts || []).map(api.mapPost), hiddenLoaded: true, loading: false })
    }).catch(() => {
      this.setData({ hiddenLoaded: true, loading: false })
    })
  },

  onUnhidePost(e) {
    const postId = Number(e.currentTarget.dataset.id)
    if (!postId) return
    api.unhidePost(postId).then(() => {
      this.setData({ hiddenPosts: this.data.hiddenPosts.filter((post) => post.id !== postId) })
      wx.showToast({ title: '已取消隐藏', icon: 'success' })
    }).catch((err) => {
      wx.showToast({ title: err.message || '操作失败', icon: 'none' })
    })
  },

  loadSquattedPosts() {
    this.setData({ loading: true })
    // 「我蹲的贴」取真实蹲贴数据（forum_post_follow）。此前误用收藏接口
    // getMyInteractionList('favorited')，导致收藏过的帖子被当成蹲贴展示。
    // 服务端返回原始行（蛇形命名），过一遍 mapPost 让卡片拿到与首页一致的完整字段
    api.getFollowedPosts('mine').then((res) => {
      const squattedPosts = ((res && res.list) || []).map(api.mapPost)
      this.setData({ squattedPosts, squattedLoaded: true, loading: false })
    }).catch(() => {
      this.setData({ squattedLoaded: true, loading: false })
    })
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadCurrentView())
  },

  onPostRemove(e) {
    const postId = (e.detail || {}).postId
    const removed = this.data.posts.find((post) => post.id === postId)
    if (!removed) return
    this.setData({
      posts: this.data.posts.filter((post) => post.id !== postId),
      deletedPosts: [{ ...removed, isDeleted: true }].concat(this.data.deletedPosts),
      deletedLoaded: true
    })
    const userId = Number((getApp().globalData.userInfo || {}).id || 0)
    const storageKey = 'my_deleted_posts_' + userId
    const stored = wx.getStorageSync(storageKey) || []
    wx.setStorageSync(storageKey, [{ ...removed, isDeleted: true }].concat(stored.filter((post) => post.id !== postId)))
  },

  onTopicTab(e) {
    const activeTopic = Number(e.currentTarget.dataset.index)
    if (activeTopic === this.data.activeTopic) return
    this.setData({ activeTopic })
    if (activeTopic === 1) {
      if (this.data.activeDeletedTab === 0 && !this.data.hiddenLoaded) this.loadHiddenPosts()
      else if (this.data.activeDeletedTab === 1 && !this.data.deletedLoaded) this.loadDeletedPosts()
    }
  },

  onDeletedTab(e) {
    const activeDeletedTab = Number(e.currentTarget.dataset.index)
    if (activeDeletedTab === this.data.activeDeletedTab) return
    this.setData({ activeDeletedTab })
    if (activeDeletedTab === 0 && !this.data.hiddenLoaded) this.loadHiddenPosts()
    else if (activeDeletedTab === 1 && !this.data.deletedLoaded) this.loadDeletedPosts()
  },

  onSubTab(e) {
    const activeSubTab = Number(e.currentTarget.dataset.index)
    if (activeSubTab === this.data.activeSubTab) return
    this.setData({ activeSubTab })
    if (activeSubTab === 1 && !this.data.squattedLoaded) this.loadSquattedPosts()
  },

  onSquattedRemove(e) {
    const postId = (e.detail || {}).postId
    this.setData({ squattedPosts: this.data.squattedPosts.filter((post) => post.id !== postId) })
  },

  goBack() { wx.navigateBack() },

  goPublish() {
    if (!auth.requirePublishReady()) return
    wx.navigateTo({ url: '/pkg-post/pages/post-publish/index' })
  }
})
