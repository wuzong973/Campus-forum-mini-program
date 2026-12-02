// 兼容旧版分享卡片：/pages/hot-rank/index?... → pkg-post 分包热榜页
const { redirectLegacy } = require('../../utils/legacy-redirect')

Page({
  onLoad(options) {
    redirectLegacy(options, '/pkg-post/pages/hot-rank/index')
  }
})
