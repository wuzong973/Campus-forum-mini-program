// ===== 经验获得提示 =====
// 服务端发放经验成功时响应带 expAward（{ action, label, expGained, todayCount }），
// 统一弹「今日第N次XX 经验+Y」；无 expAward 返回 false 走原提示（上限→「点赞成功」）。
const SHORT_LABELS = {
  comment_create: '评论',
  post_create: '发帖',
  post_like: '点赞',
  comment_like: '点赞评论',
  daily_login: '每日登录',
}

function showExpToast(expAward) {
  if (!expAward) return false
  if (!Number(expAward.expGained)) return false
  const label = SHORT_LABELS[expAward.action] || expAward.label || '操作'
  // 每日登录：一天只有一次，直接报动作名
  if (expAward.action === 'daily_login') {
    wx.showToast({ title: '每日登录 经验+' + expAward.expGained, icon: 'none' })
    return true
  }
  const count = Number(expAward.todayCount) || 1
  wx.showToast({ title: '今日第' + count + '次' + label + ' 经验+' + expAward.expGained, icon: 'none' })
  return true
}

module.exports = { showExpToast }
