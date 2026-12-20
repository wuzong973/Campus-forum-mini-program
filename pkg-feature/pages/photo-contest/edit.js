const api = require('../../../utils/api')
const auth = require('../../../utils/auth')

// 与投稿页 / 服务端同口径：标题最多 20 字，说明最多 200 字
const TITLE_MAX = 20
const DESC_MAX = 200

Page({
  data: {
    loading: true,
    entryId: 0,
    imageUrl: '',
    title: '',
    description: '',
    saving: false,
    TITLE_MAX,
    DESC_MAX
  },

  onLoad(options) {
    const id = parseInt(options && options.id, 10)
    if (!id) {
      wx.showToast({ title: '参数错误', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 1200)
      return
    }
    if (!auth.isLoggedIn()) {
      auth.requireLogin('编辑作品前请先登录')
      return
    }
    this.setData({ entryId: id })
    this.loadEntry(id)
  },

  loadEntry(id) {
    return api.getContestEntry(id).then((res) => {
      const entry = (res && res.entry) || null
      if (!entry) {
        this.setData({ loading: false })
        wx.showToast({ title: '作品不存在或已下架', icon: 'none' })
        return
      }
      if (!entry.isMine) {
        this.setData({ loading: false })
        wx.showToast({ title: '只能编辑自己的作品', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 1200)
        return
      }
      this.setData({
        loading: false,
        imageUrl: entry.imageUrl || '',
        title: entry.title || '',
        description: entry.description || ''
      })
    }).catch(() => {
      this.setData({ loading: false })
      wx.showToast({ title: '加载失败，请重试', icon: 'none' })
    })
  },

  onTitleInput(e) {
    this.setData({ title: e.detail.value })
  },

  onDescInput(e) {
    this.setData({ description: e.detail.value })
  },

  onCancel() {
    if (this.data.saving) return
    wx.navigateBack()
  },

  onSave() {
    if (this.data.saving) return
    const title = String(this.data.title || '').trim()
    const description = String(this.data.description || '').trim()
    if (!title) { wx.showToast({ title: '请填写作品标题', icon: 'none' }); return }
    if (title.length > TITLE_MAX) { wx.showToast({ title: '标题不能超过' + TITLE_MAX + '个字', icon: 'none' }); return }
    if (description.length > DESC_MAX) { wx.showToast({ title: '说明不能超过' + DESC_MAX + '个字', icon: 'none' }); return }
    this.setData({ saving: true })
    api.updateContestEntry(this.data.entryId, { title, description }).then(() => {
      this.setData({ saving: false })
      wx.showToast({ title: '已保存', icon: 'success' })
      setTimeout(() => { wx.navigateBack() }, 500)
    }).catch((err) => {
      this.setData({ saving: false })
      wx.showToast({ title: (err && err.message) || '保存失败，请重试', icon: 'none' })
    })
  }
})
