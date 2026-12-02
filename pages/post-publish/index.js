// 兼容旧版分享卡片：/pages/post-publish/index?... → pkg-post 分包发帖页
const { redirectLegacy } = require('../../utils/legacy-redirect')

Page({
  onLoad(options) {
    redirectLegacy(options, '/pkg-post/pages/post-publish/index')
  }
})
