// 校园交易页：原「二手闲置」分类的专属落地页（自首页分类 tab 收拢而来）。
// 数据仍是 forum_post（category=校园交易），但展示改用双列瀑布流的 trade-card：
// 卡片内部的删除/隐藏由组件自处理，父页只需在事件里把条目从列表摘掉。
const api = require('../../../utils/api')

const CATEGORY = '校园交易'
// 双列后一屏约 5 行，10 条只够两屏；翻页门槛随之抬高
const PAGE_SIZE = 20

Page({
  data: {
    posts: [],
    loading: false,
    hasMore: true,
    page: 1
  },

  onLoad() {
    this.loadPosts(true)
  },

  onShow() {
    // 从「发布交易」返回时刷新列表（发布成功会写 trade_need_refresh 标记）
    const flag = wx.getStorageSync('trade_need_refresh')
    if (flag) {
      wx.removeStorageSync('trade_need_refresh')
      this.loadPosts(true)
    }
  },

  onPullDownRefresh() {
    this.loadPosts(true).then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    this.loadPosts(false)
  },

  loadPosts(reset) {
    if (this.data.loading) return Promise.resolve()
    if (!reset && !this.data.hasMore) return Promise.resolve()
    const page = reset ? 1 : this.data.page
    this.setData({ loading: true })
    return api.getPostList({ page, pageSize: PAGE_SIZE, category: CATEGORY }).then((res) => {
      const list = (res && res.list) || []
      this.setData({
        posts: reset ? list : this.data.posts.concat(list),
        page: page + 1,
        hasMore: !!(res && res.hasMore),
        loading: false
      })
    }).catch(() => {
      this.setData({ loading: false, hasMore: false })
      wx.showToast({ title: '加载失败，请重试', icon: 'none' })
    })
  },

  // 删除/隐藏后把条目就地摘掉（post-card 触发）
  onPostRemove(e) {
    const postId = e.detail && e.detail.postId
    this.setData({ posts: this.data.posts.filter((item) => item.id !== postId) })
  },

  onPostClose(e) {
    this.onPostRemove(e)
  },

  goPublish() {
    // 独立「发布交易」表单：类型固定校园交易，不再复用发布帖子页
    wx.navigateTo({ url: '/pkg-feature/pages/trade/publish/index' })
  }
})
