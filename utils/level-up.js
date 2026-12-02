// 等级提升事件：只看「等级变大」；比较后立刻推进 seen，同一次提升只发一次
const SEEN_KEY = 'level_seen'
const PENDING_KEY = 'level_pending'

let listeners = []
let claimedId = null

function emit(payload) {
  listeners.slice().forEach((fn) => {
    try { fn(payload) } catch (e) {}
  })
}

// 记录服务端下发等级：变小只对齐水位（重装/重置），变大才发事件
function note(level, color) {
  const next = Number(level) || 0
  if (!next) return
  const seen = Number(wx.getStorageSync(SEEN_KEY)) || 0
  if (!seen || next < seen) {
    wx.setStorageSync(SEEN_KEY, next)
    return
  }
  if (next === seen) return
  const payload = { id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), from: seen, to: next, color: color || null }
  wx.setStorageSync(SEEN_KEY, next)
  wx.setStorageSync(PENDING_KEY, payload)
  emit(payload)
}

function takePending() {
  const p = wx.getStorageSync(PENDING_KEY)
  if (!p || !p.to) return null
  wx.removeStorageSync(PENDING_KEY)
  return p
}

function onChange(fn) {
  listeners.push(fn)
  return () => { listeners = listeners.filter((item) => item !== fn) }
}

// 同一次提升只让一个弹窗实例认领（页面栈里多个实例都订阅了事件）
function claim(id) {
  if (!id || claimedId === id) return false
  claimedId = id
  return true
}

module.exports = { note, takePending, onChange, claim }
