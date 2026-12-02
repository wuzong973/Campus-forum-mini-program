// 兼容旧版分享卡片/播报短链：/pages/post-detail/index?id=xxx → pkg-post 分包详情页
const { redirectLegacy } = require('../../utils/legacy-redirect')

Page({
  onLoad(options) {
    redirectLegacy(options, '/pkg-post/pages/post-detail/index')
  }
})
