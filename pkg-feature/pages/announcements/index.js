const api = require('../../../utils/api')
const request = require('../../../utils/request')
const qr = require('../../../utils/qr')

// 后台「配置 → 更新说明」没配置（或接口失败/离线）时的兜底卡片，保证页面不空
const FALLBACK_NOTICES = [
  { id: 'fb-0', version: '最新更新', title: '个人中心入口调整', content: '消息、认证、意见和系统设置已按新分组整理，原有钱包、订单和互动记录保留在更多功能中。', images: [], sortOrder: 0 },
  { id: 'fb-1', version: '骑手服务', title: '骑手认证流程简化', content: '骑手认证仅保留校园认证资料与联系手机号绑定，审核通过后即可接单。', images: [], sortOrder: 0 },
  { id: 'fb-2', version: '社区', title: '意见(必回)已公开', content: '所有登录用户均可发布意见，提交内容会展示在意见墙，方便大家共同查看处理进展。', images: [], sortOrder: 0 }
]

// 后台一条版本说明 → 一张卡片：标签=发布日期，标题=版本号，正文=逐行编号的说明
// （编号与更新弹窗同一套口径：弹窗用 wx:for 的 index+1，这里 WXML 不能算下标，先在 JS 里拼好）
function toCard(item, index) {
  const notes = Array.isArray(item.notes) ? item.notes.filter(Boolean) : []
  const images = Array.isArray(item.images) ? item.images.filter(Boolean) : []
  const raw = String(item.version || '').trim()
  return {
    // 后台允许两条同名版本号，wx:key 不能用内容做键；兜底卡片没有真实 id
    id: item.id || ('fb-' + index),
    noticeId: Number(item.id) || 0,
    sortOrder: Number(item.sortOrder) || 0,
    version: item.releasedAt || '最新',
    title: raw ? 'v' + raw.replace(/^v+/i, '') : '更新说明',
    content: notes.length
      ? notes.map((line, i) => (i + 1) + '. ' + line).join('\n')
      : '本次更新暂无更多说明，主要为体验优化与问题修复。',
    images
  }
}

Page({
  data: {
    notices: FALLBACK_NOTICES,
    isAdmin: false
  },

  onLoad() {
    const app = getApp()
    const userInfo = (app.globalData || {}).userInfo || wx.getStorageSync('userInfo') || {}
    // 与后端一致：内容配置的写权限是 config.manage → super_admin / content_admin / operator
    this.setData({ isAdmin: ['super_admin', 'content_admin', 'operator'].indexOf(userInfo.role) > -1 })
    return this.loadNotices()
  },

  loadNotices() {
    return api.getAppVersionNotes().then((list) => {
      const notices = (list || []).map(toCard)
      // 历史公告全部保留：后台发新公告是新增一条，这里按后端顺序（排序 → 新到旧）全量渲染
      if (notices.length) this.setData({ notices })
    })
  },

  // 点图看大图
  onPreviewImage(e) {
    const { url, urls } = e.currentTarget.dataset
    if (!url) return
    wx.previewImage({ current: url, urls: (urls && urls.length) ? urls : [url], showmenu: true })
  },

  // 长按：识别二维码 / 预览大图 / 保存图片
  onImageLongPress(e) {
    const { url, urls } = e.currentTarget.dataset
    qr.recognize(url, urls, { save: true })
  },

  // ===== 管理员「···」：排序 / 修改 / 删除（入口仅管理员可见）=====
  onNoticeMore(e) {
    const index = Number(e.currentTarget.dataset.index)
    const item = this.data.notices[index]
    if (!item || !item.noticeId) return
    wx.showActionSheet({
      itemList: ['置顶', '上移', '下移', '修改', '删除'],
      success: (res) => {
        if (res.tapIndex === 0) this.pinNotice(index)
        else if (res.tapIndex === 1) this.moveNotice(index, -1)
        else if (res.tapIndex === 2) this.moveNotice(index, 1)
        else if (res.tapIndex === 3) this.editNotice(item)
        else this.deleteNotice(item)
      },
      fail: () => {}
    })
  },

  // 把「当前顺序」整体落库：按 0..n-1 重写 sort_order，只提交真正变化的那些。
  // 为什么整体重排而不是交换两个值：后台的 sort_order 常常全是 0（或重复），
  // 交换等于没动；整体重排一次就把重复值理顺，后续上移/下移/置顶都稳定。
  async applyOrder(ordered, tip) {
    const changed = ordered
      .map((item, index) => ({ item, sort: index }))
      .filter(({ item, sort }) => Number(item.sortOrder) !== sort)
    if (!changed.length) {
      wx.showToast({ title: '顺序未变', icon: 'none' })
      return
    }
    wx.showLoading({ title: '保存中', mask: true })
    try {
      for (const { item, sort } of changed) {
        await request.put('/admin/content/' + item.noticeId, { sortOrder: sort }, true)
      }
      wx.hideLoading()
      await this.loadNotices()
      wx.showToast({ title: tip || '排序已更新', icon: 'success' })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '排序失败', icon: 'none' })
    }
  },

  // 置顶：把这条提到第一位，其余保持原相对顺序
  async pinNotice(index) {
    const list = this.data.notices
    const item = list[index]
    if (!item || !item.noticeId) return
    if (index === 0) {
      wx.showToast({ title: '已经是第一条了', icon: 'none' })
      return
    }
    const ordered = [item].concat(list.filter((_, i) => i !== index))
    await this.applyOrder(ordered, '已置顶')
  },

  // 上移/下移：与相邻一条交换位置，再整体落库
  async moveNotice(index, dir) {
    const list = this.data.notices
    const target = index + dir
    if (target < 0 || target >= list.length) {
      wx.showToast({ title: dir < 0 ? '已经是最前面了' : '已经是最后一条了', icon: 'none' })
      return
    }
    const ordered = list.slice()
    const tmp = ordered[index]
    ordered[index] = ordered[target]
    ordered[target] = tmp
    await this.applyOrder(ordered, dir < 0 ? '已上移' : '已下移')
  },

  editNotice(item) {
    wx.navigateTo({ url: '/pkg-admin/admin/edit/index?scope=content&type=app_version_notes&id=' + item.noticeId })
  },

  deleteNotice(item) {
    wx.showModal({
      title: '删除公告',
      content: '删除后该条更新公告将从列表与更新弹窗中移除，且无法恢复。',
      confirmColor: '#e64340',
      success: async (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '删除中', mask: true })
        try {
          await request.del('/admin/content/' + item.noticeId, {}, true)
          wx.hideLoading()
          // 本地先摘掉，再拉一次保证与后端一致（删除后可能触发排序重排）
          this.setData({ notices: this.data.notices.filter((n) => n.noticeId !== item.noticeId) })
          this.loadNotices()
          wx.showToast({ title: '已删除', icon: 'success' })
        } catch (err) {
          wx.hideLoading()
          wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' })
        }
      }
    })
  }
})
