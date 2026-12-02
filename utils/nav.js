// 页面返回（带兜底）
//
// 2026-11-24 录屏反馈：「订单详情」点左上角「返回」没有任何反应。
// 现场：从微信群里的播报短链（#小程序://帕云校园/xxx）直接点开订单详情。
// 短链/分享卡片/订阅消息都是「直达某个页面」的冷启动，页面栈里只有本页，
// 此时 wx.navigateBack() 直接失败（cannot navigate back at first page），
// 表现就是按钮点了没动静 —— 它不是渲染问题，也不是点击没命中。
//
// 结论：凡是可能被外部链接直达的页面，返回按钮都必须有兜底目标。
// 这里统一成「有上一页就回上一页，没有就回指定 tab 页」，避免每页各写一套。

// 页面栈深度：拿不到（理论上不会）按 0 处理，走兜底
function stackSize() {
  try {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : null
    return Array.isArray(pages) ? pages.length : 0
  } catch (e) {
    return 0
  }
}

// 回落到 tab 页：switchTab 只接受 tabBar 页，非 tab 页再降级为 reLaunch
function goFallback(url) {
  const target = url || '/pages/index/index'
  wx.switchTab({ url: target, fail: () => wx.reLaunch({ url: target }) })
}

/**
 * 返回上一页；页面栈里没有上一页时回到 fallbackUrl
 * @param {string} [fallbackUrl] 兜底页面（必须是 tabBar 页，否则按 reLaunch 处理）
 */
function goBack(fallbackUrl) {
  if (stackSize() > 1) {
    // 栈里有上一页：正常回退。fail 兜底覆盖「上一页已被 reLaunch 清掉」等极端情况
    wx.navigateBack({ fail: () => goFallback(fallbackUrl) })
    return
  }
  goFallback(fallbackUrl)
}

module.exports = { goBack }
