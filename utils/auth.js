const request = require('./request')
const levelUp = require('./level-up')
const loginExpiry = require('./login-expiry')
const syncQueue = require('./syncQueue')
const avatar = require('./avatar')
const tokenUtil = require('./token')

function getAppSafe() {
  try {
    return getApp()
  } catch (e) {
    return null
  }
}

/**
 * 本地「已登录」判定 = 有 token 且 token 自身未过期。
 *
 * ⚠️ 只判 `globalData.token` 是不是非空字符串是不够的：服务端 JWT 有有效期，
 * 过期后所有鉴权接口都返回 401，但守卫仍会放行，用户就卡在「页面能进、数据全空」
 * 的僵尸态里（典型表现：点「绑定并同步」只弹一句「未登录」）。
 * 这里一旦发现 token 已过期，就地清理登录态，让守卫立刻按未登录处理。
 */
function isLoggedIn() {
  const app = getAppSafe()
  const token = (app && app.globalData.token) || ''
  if (!token) return false
  if (!tokenUtil.isTokenExpired(token)) return true
  logout()
  return false
}

function requireLogin(message) {
  if (isLoggedIn()) return true
  wx.showModal({
    title: '提示',
    content: message || '请先登录后再操作',
    confirmText: '去登录',
    cancelText: '取消',
    success(res) {
      if (res.confirm) wx.navigateTo({ url: '/pages/login/index' })
    }
  })
  return false
}

// 页面级登录守卫：功能页入口统一拦截未登录用户。
// 已登录直接放行（返回 true），不影响正常使用；
// 未登录弹窗引导去登录，取消则退回上一页，避免停留在不可用的功能页。
function guardPage(message) {
  if (isLoggedIn()) return true
  wx.showModal({
    title: '提示',
    content: message || '该功能需要登录后使用',
    confirmText: '去登录',
    cancelText: '返回',
    success(res) {
      if (res.confirm) {
        wx.navigateTo({ url: '/pages/login/index' })
      } else {
        wx.navigateBack({
          fail: () => wx.switchTab({ url: '/pages/index/index' })
        })
      }
    }
  })
  return false
}

function getMissingProfileFields() {
  const app = getAppSafe()
  const user = (app && app.globalData.userInfo) || wx.getStorageSync('userInfo') || {}
  // 性别已从「个人信息完善」移除（2026-11-06），不再作为必填引导项；
  // 用户历史设置的性别值保留，仅供一周CP 等功能内部使用
  const required = [
    { key: 'avatarUrl', label: '头像' },
    { key: 'nickName', label: '昵称' },
    { key: 'campus', label: '校区' },
    { key: 'phone', label: '手机号' }
  ]
  return required.filter((item) => !user[item.key])
}

function requirePublishReady() {
  if (!requireLogin('发帖需要先登录')) return false
  const missing = getMissingProfileFields()
  if (!missing.length) return true
  const fieldKeyMap = { avatarUrl: 'avatar', nickName: 'nickname', campus: 'campus', gender: 'gender', phone: 'phone' }
  const focus = missing.map((item) => fieldKeyMap[item.key] || item.key).join(',')
  wx.showModal({
    title: '请完善个人信息',
    content: '发帖前需先补充：' + missing.map((item) => item.label).join('、'),
    confirmText: '去完善',
    success(res) {
      if (res.confirm) {
        // 直接进入完善资料弹窗，并携带缺失字段列表：设置页会自动弹窗并高亮待补项
        wx.navigateTo({ url: '/pkg-user/pages/account-settings/index?profile=1&focus=' + focus })
      }
    }
  })
  return false
}

// ===== 接单门槛：学生认证（2026-11-27 收敛为「唯一口径」）=====
// 学生认证 = 教务绑定（jw_credential）或 证件审核通过（student_verify_request.status=1）。
// 统一问 /user/student-verify，与 accept 接口同口径。
// 不再用本地 is_verified 直通：那是旧骑手认证的标记，这批用户大多没认证。
// 联系方式（微信号或手机号）不在这里判断：本地字段不一定最新，由服务端 accept 兜底并给出准确文案。
function getStudentVerifyState() {
  return request
    .get('/user/student-verify', {}, true, { silent: true })
    .then((d) => !!(d && d.verified))
    .catch(() => false)
}

// 教务绑定状态（课表页用它决定是否弹「去同步」引导，不是接单门槛）
function getJwBound() {
  return request
    .get('/schedule/bind', {}, true, { silent: true })
    .then((d) => !!(d && d.bound))
    .catch(() => false)
}

function requireStudentReady() {
  if (!requireLogin('接单需要先登录')) return Promise.resolve(false)
  return getStudentVerifyState().then((verified) => {
    if (verified) {
      // 认证状态刚确认，回写本地标记，供「我的」页等只读展示使用
      const app = getAppSafe()
      if (app) {
        app.globalData.userInfo = Object.assign({}, app.globalData.userInfo, { is_verified: 1 })
        try { wx.setStorageSync('userInfo', Object.assign({}, wx.getStorageSync('userInfo') || {}, { is_verified: 1 })) } catch (e) {}
      }
      return true
    }
    wx.showModal({
      title: '接单需要先完成学生认证',
      content: '用学号和教务密码验证，或上传证件等待审核，通过后即可接单。课表、发帖、聊天等功能无需认证。',
      cancelText: '取消',
      confirmText: '去认证',
      success(res) {
        if (res.confirm) wx.navigateTo({ url: '/pkg-user/pages/student-verify/index' })
      }
    })
    return false
  })
}

// ===== 接单前联系方式预检（引导而非硬门槛）=====
// 服务端 accept 时会兜底校验「微信号或手机号至少一项」（errandController.accept）。
// 这里只在本地两者都为空时提前弹窗引导去资料页填写，省一次注定失败的请求；
// 本地字段可能过期，所以本地有任一项就直接放行，最终以服务端为准。
function hasContactInfoLocal() {
  const app = getAppSafe()
  const user = (app && app.globalData.userInfo) || wx.getStorageSync('userInfo') || {}
  return !!(String(user.phone || '').trim() || String(user.wechatId || user.wechat_id || '').trim())
}

// 返回 Promise<boolean>：本地没有任何联系方式时弹窗引导，确认后跳编辑资料页
function requireContactReady() {
  if (hasContactInfoLocal()) return Promise.resolve(true)
  return new Promise((resolve) => {
    wx.showModal({
      title: '先填写联系方式',
      content: '接单前需要留一个微信号或手机号，方便发单人联系你。去「我的-编辑资料」填写？',
      cancelText: '暂不',
      confirmText: '去填写',
      success(res) {
        if (res.confirm) wx.navigateTo({ url: '/pkg-user/pages/profile-edit/index' })
        resolve(false)
      }
    })
  })
}

// ===== 校园功能统一访问控制（校园活动 / 广轻群聊 / 社团&组织 / 校园评价） =====
// 规则（2026-11-05 调整）：功能区与帖子区对所有已登录用户开放，不再要求教务绑定或认证；
// 认证只作为「接单」的门槛（见 requireStudentReady）。
// 保留函数名与调用方式，四个功能页与首页宫格的既有调用无需改动。
function requireFeatureAccess(featureName, options) {
  const autoBack = !options || options.autoBack !== false
  const name = featureName || '该功能'
  const leaveIfCancelled = () => {
    if (!autoBack) return
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) })
  }
  return new Promise((resolve) => {
    if (isLoggedIn()) {
      resolve(true)
      return
    }
    wx.showModal({
      title: '提示',
      content: '使用「' + name + '」需要先登录',
      confirmText: '去登录',
      cancelText: '返回',
      success(res) {
        if (res.confirm) wx.navigateTo({ url: '/pages/login/index' })
        else leaveIfCancelled()
        resolve(false)
      }
    })
  })
}

function saveUser(user) {
  const app = getAppSafe()
  if (!app) return
  if (user.token) {
    app.globalData.token = user.token
    wx.setStorageSync('token', user.token)
  }
  const current = app.globalData.userInfo || wx.getStorageSync('userInfo') || {}
  const sameUser = user && user.id && String(current.id) === String(user.id)
  // 佩戴态沿用旧值的前提：同一账号，且新响应没有明确给出该字段（null = 已清空，必须采纳）
  const pickWear = (next, prev) => (next !== undefined ? next : (sameUser && prev !== undefined ? prev : null))
  const defaultProfile = avatar.getDefaultProfile()
  const currentAvatar = sameUser && avatar.isStoredAvatar(current.avatarUrl) ? current.avatarUrl : ''
  const rawServerAvatar = avatar.normalizeLegacyAvatar(user.avatarUrl || user.avatar_url)
  const serverAvatar = avatar.isStoredAvatar(rawServerAvatar) ? rawServerAvatar : ''
  const avatarUrl = serverAvatar || currentAvatar || defaultProfile.avatarUrl
  const serverNickName = user.nickName || user.nick_name || ''
  const nickName = !avatar.isDefaultName(serverNickName)
    ? serverNickName
    : (sameUser && !avatar.isDefaultName(current.nickName)
      ? current.nickName
      : defaultProfile.nickName)
  const info = {
    id: user.id,
    nickName,
    avatarUrl,
    studentId: user.studentId || user.student_id || '',
    gender: user.gender,
    campus: user.campus,
    phone: user.phone,
    // 用户级微信号（接单前「微信号或手机号」校验的数据源之一）：
    // 部分局部更新的响应体不含该字段，用 || 链兜住旧值，避免被清空
    wechatId: user.wechatId || user.wechat_id || current.wechatId || current.wechat_id || '',
    // 头衔经验：等级/头衔由服务端按总经验派生；部分局部响应不带，兜旧值
    level: user.level || current.level || 1,
    levelTitle: user.levelTitle || current.levelTitle || '',
    // 头衔佩戴态：必须缓存（否则「我的」页只能按等级兜底，曾把 9 级显示成 17 级头衔）。
    // 用 !== undefined 判定：服务端返回 null = 已清空佩戴，不能被旧值兜回来；换账号丢弃旧值。
    displayTitleLevel: pickWear(user.displayTitleLevel, current.displayTitleLevel),
    displayTitleColor: pickWear(user.displayTitleColor, current.displayTitleColor),
    // 头衔显示开关：关闭后其他用户看不到头衔（本人视角不受影响）；旧缓存/旧响应缺省按显示
    titleVisible: user.titleVisible !== undefined ? Number(user.titleVisible) : (current.titleVisible !== undefined ? Number(current.titleVisible) : 1),
    exp: Number(user.exp) || Number(current.exp) || 0,
    school: user.school || '广东轻工职业技术大学',
    isVerified: user.isVerified || user.is_verified,
    // 保留已有 role：某些局部更新的响应体不含 role，若无条件写成 'user'，
    // 管理员会在改完昵称/头像后被悄悄降级，管理端入口（如评论「删除」）随之消失
    role: user.role || current.role || 'user'
  }
  app.globalData.userInfo = info
  wx.setStorageSync('userInfo', info)
  // 服务端等级变大时抛一次「提升」事件（弹窗组件订阅后立即展示）
  levelUp.note(info.level, info.displayTitleColor)
  // 服务端缺少有效头像/昵称时（新用户或历史脏数据），把本地展示用的头像昵称回传服务器，
  // 保证私信、帖子等场景其他用户能看到真实头像，而不是默认图标
  if (user.id && (!serverAvatar || avatar.isDefaultName(serverNickName))) {
    // 去重标记必须持久化：此前存在内存对象上，重启小程序即失效并重复上报，
    // 一旦某次上报失败（静默 catch）就再也不会重试，服务端头像永久为空。
    const syncKey = 'profile_synced_' + user.id
    const alreadySynced = wx.getStorageSync(syncKey)
    if (!alreadySynced && avatar.isStoredAvatar(avatarUrl)) {
      const payload = {
        avatarUrl: avatar.isDefaultName(serverNickName) ? avatarUrl : avatarUrl
      }
      if (avatar.isDefaultName(serverNickName)) payload.nickName = nickName
      syncProfile(payload)
        .then(() => wx.setStorageSync(syncKey, true))
        .catch((error) => {
          // 不静默吞掉：保留可重试状态，下次登录/启动会再次补报
          console.warn('[profile-sync] 资料补报失败，将在下次登录重试:', error && error.message)
        })
    }
  }
  // 登录成功后记录活跃时间，启动 180 天时效计时
  loginExpiry.recordActiveTime()
  return info
}

function logout() {
  const app = getAppSafe()
  if (app) {
    // 先断开 WebSocket / 清未读徽标，再清身份，避免旧 socket 以旧身份继续收消息
    if (typeof app.onLogout === 'function') app.onLogout()
    app.globalData.token = ''
    app.globalData.userInfo = null
  }
  wx.removeStorageSync('token')
  wx.removeStorageSync('userInfo')
  wx.removeStorageSync('pm_unread_total')
  // 退出登录后立即恢复功能访问拦截（清除"已通过"短缓存）
  featureAccessOkUntil = 0
}

function syncProfile(fields) {
  if (!isLoggedIn()) {
    saveUser({ ...getAppSafe().globalData.userInfo, ...fields })
    return Promise.resolve({ queued: false, offline: true })
  }
  const payload = {
    nickName: fields.nickName,
    avatarUrl: fields.avatarUrl,
    gender: fields.gender,
    campus: fields.campus
  }
  Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key])
  return request.put('/user/info', payload, true, { retryable: true, idempotencyKey: `profile_${Date.now()}` }).then(() => {
    saveUser({ ...getAppSafe().globalData.userInfo, ...fields })
    return { queued: false }
  }).catch((error) => {
    if (!error.isNetwork) throw error
    // 网络异常时入队重试；queued=true 表示"尚未真正落库"，
    // 调用方不应据此认为服务端资料已补齐
    syncQueue.queueProfile(payload)
    saveUser({ ...getAppSafe().globalData.userInfo, ...fields })
    return { queued: true }
  })
}

module.exports = { isLoggedIn, requireLogin, guardPage, requirePublishReady, requireStudentReady, requireContactReady, getMissingProfileFields, saveUser, logout, syncProfile, getJwBound, getStudentVerifyState, requireFeatureAccess }
