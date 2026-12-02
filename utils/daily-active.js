// ===== 每日登录打卡 =====
// 「每日登录 +2」此前只在 phoneLogin 里发放，而老用户本地 token 长期有效、
// 根本不会再进登录页，于是每天都显示 0/1。这里在每次启动/回前台时补一次打卡，
// 本地按自然日节流；打卡获得经验时弹「每日登录 经验+2」（当日已领则静默）。
const request = require('./request')
const expToast = require('./exp-toast')

const STORAGE_KEY = 'dailyActiveDate'

function getAppSafe() {
  try {
    return getApp()
  } catch (e) {
    return null
  }
}

function today() {
  const d = new Date()
  const pad = (n) => (n < 10 ? '0' + n : String(n))
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

// 返回 Promise<boolean>：本次是否真的发出了打卡请求
function ping(force) {
  const app = getAppSafe()
  if (!app || !app.globalData.token) return Promise.resolve(false)
  const day = today()
  if (!force && wx.getStorageSync(STORAGE_KEY) === day) return Promise.resolve(false)
  wx.setStorageSync(STORAGE_KEY, day)
  return request
    .post('/user/daily-active', {}, true, { silent: true })
    .then((res) => {
      const data = (res && res.data) || res || {}
      if (data.awarded) expToast.showExpToast(data)
      return true
    })
    // 失败（离线、401、服务端异常）清空标记，下次回前台重试；
    // 即使一次都没成功，也不会超发 —— 上限在服务端
    .catch(() => {
      wx.setStorageSync(STORAGE_KEY, '')
      return false
    })
}

module.exports = { ping, today }
