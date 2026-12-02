// 旧版路径转发壳：帖子详情/发帖/热榜在 2026-11 搬进了 pkg-post 分包，
// 但历史分享卡片、已发出的播报短链、订阅消息里仍写着主包旧路径。
// 主包保留同名页面，只做一次 redirectTo（替换当前页，返回栈里不留壳），
// 失败兜底回首页 —— 避免旧卡片点开白屏。
function redirectLegacy(options, target) {
  const query = Object.keys(options || {})
    .filter((key) => options[key] !== undefined && options[key] !== '')
    .map((key) => key + '=' + encodeURIComponent(options[key]))
    .join('&')
  wx.redirectTo({
    url: target + (query ? '?' + query : ''),
    fail: () => wx.switchTab({ url: '/pages/index/index' })
  })
}

module.exports = { redirectLegacy }
