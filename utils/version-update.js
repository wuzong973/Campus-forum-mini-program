const request = require('./request')

const APP_VERSION_API = '/config/app-version'
const DISMISSED_STORAGE_KEY = 'app_update_dismissed'
// 「更新说明」已读指纹：与「待重启」的 dismissed 分开存 —— 两者触发条件不同，
// 共用一份会导致「关掉说明弹窗 → 重启弹窗也被吞」。
const NOTES_SEEN_STORAGE_KEY = 'app_notes_seen'
const SEMVER_RE = /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/
let checking = false
let notesPrompted = false
let onNeedUpdate = null
let updateManager = null
let packageUpdateReady = false
// 「待重启」弹窗正开着时不要叠一个说明弹窗；关闭/重启后复位
let restartPromptActive = false
// 说明检查会随「每个页面 onShow」触发，加 15s 内存缓存避免翻页翻出几十个请求；
// 后台保存「更新说明」后会主动 clearVersionInfoCache()，运营改完回首页能立刻看到
const INFO_CACHE_MS = 15 * 1000
let infoCache = null

function readStorage(key, fallback) {
  try { return wx.getStorageSync(key) || fallback } catch (e) { return fallback }
}

function writeStorage(key, value) {
  try { wx.setStorageSync(key, value) } catch (e) {}
}

function isLoggedIn() {
  try {
    const token = wx.getStorageSync('token')
    const userInfo = wx.getStorageSync('userInfo')
    return !!(token && userInfo && userInfo.id)
  } catch (e) { return false }
}

function getLocalVersion() {
  try {
    const info = typeof wx.getAccountInfoSync === 'function'
      ? wx.getAccountInfoSync().miniProgram
      : {}
    return String(info.version || '').trim()
  } catch (e) { return '' }
}

function normalizeVersion(value) {
  const version = String(value || '').trim()
  return SEMVER_RE.test(version) ? version : ''
}

function compareVersion(left, right) {
  const normalize = (part) => Number(part || 0) || 0
  const a = String(left || '').split('-')[0].split('.')
  const b = String(right || '').split('-')[0].split('.')
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const diff = normalize(a[i]) - normalize(b[i])
    if (diff) return diff > 0 ? 1 : -1
  }
  return 0
}

function getRemoteVersion() {
  return getVersionInfo().then((info) => info.version)
}

// 服务端版本信息：版本号 + 发布日期 + 更新说明（后台「版本更新说明」维护）。
// 说明拉取失败不影响版本号本身，端上按空列表渲染。
function getVersionInfo() {
  return request.get(APP_VERSION_API, {}, true, { silent: true, retries: 0 }).then((data) => {
    const source = typeof data === 'string' ? { version: data } : (data || {})
    const version = normalizeVersion(source.version)
    if (!version) throw new Error('版本号无效')
    const notes = Array.isArray(source.notes)
      ? source.notes.map((line) => String(line).trim()).filter(Boolean)
      : []
    // 公告配图（后台「公告图片」，最多 3 张）：只认 https，弹窗里直接展示
    const images = Array.isArray(source.images)
      ? source.images.map((u) => String(u || '').trim()).filter((u) => /^https:\/\//i.test(u)).slice(0, 3)
      : []
    return { version, releasedAt: String(source.releasedAt || '').trim(), notes, images }
  })
}

function shouldPromptForVersion(latestVersion) {
  const dismissed = readStorage(DISMISSED_STORAGE_KEY, {})
  return !(dismissed && dismissed.version === latestVersion && dismissed.localVersion === getLocalVersion())
}

function markVersionDismissed(latestVersion) {
  restartPromptActive = false
  writeStorage(DISMISSED_STORAGE_KEY, {
    version: latestVersion,
    localVersion: getLocalVersion(),
    dismissedAt: Date.now()
  })
}

// 版本信息的内存缓存（只给「随页面触发的说明检查」用；「关于」页的手动查看必须实时）
function getVersionInfoCached() {
  if (infoCache && Date.now() - infoCache.at < INFO_CACHE_MS) return Promise.resolve(infoCache.info)
  return getVersionInfo().then((info) => {
    infoCache = { at: Date.now(), info }
    return info
  })
}

function clearVersionInfoCache() {
  infoCache = null
}

// 「更新说明」指纹：文字 + 配图 + 发布日期。运营改一个字或换一张图，指纹就变 ——
// 弹窗据此重新弹一次；不改内容则永不重复打扰。
// 用 djb2 折成短串，避免把整段文案（最多 2000 字 + 3 个图片地址）塞进本地存储。
function notesFingerprint(info) {
  const text = String((info && info.releasedAt) || '')
    + '|' + (((info && info.notes) || []).join('\n'))
    + '|' + (((info && info.images) || []).join(','))
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) & 0x7fffffff
  }
  return String(hash)
}

function hasSeenNotes(fingerprint) {
  return String(readStorage(NOTES_SEEN_STORAGE_KEY, '')) === String(fingerprint)
}

function markNotesSeen(fingerprint) {
  writeStorage(NOTES_SEEN_STORAGE_KEY, String(fingerprint || ''))
}

function emitUpdate(info) {
  if (typeof onNeedUpdate !== 'function') return false
  if (!shouldPromptForVersion(info.latestVersion)) return false
  restartPromptActive = true
  onNeedUpdate(info)
  return true
}

function handlePackageReady() {
  packageUpdateReady = true
  tryNotify()
}

function ensureManager() {
  if (updateManager) return updateManager
  if (typeof wx.getUpdateManager !== 'function') return null
  updateManager = wx.getUpdateManager()
  updateManager.onUpdateReady(handlePackageReady)
  updateManager.onUpdateFailed(() => {
    wx.showToast({ title: '新版本下载失败，请稍后重试', icon: 'none' })
  })
  return updateManager
}

function tryNotify() {
  const localVersion = getLocalVersion()
  return getVersionInfo().then((info) => {
    // “已准备就绪”必须等微信下载完更新包。远端版本号仅用于展示；
    // 若服务端版本配置滞后，仍以微信官方 ready 状态为准。
    if (!packageUpdateReady) return false
    const displayVersion = localVersion && compareVersion(info.version, localVersion) > 0
      ? info.version
      : 'package'
    return emitUpdate(Object.assign({ source: 'package', latestVersion: displayVersion, localVersion }, info, { mode: 'restart' }))
  }).catch(() => {
    // 服务端版本信息暂不可用时，微信 onUpdateReady 本身已经证明新包可用。
    if (!packageUpdateReady) return false
    return emitUpdate({ source: 'package', latestVersion: 'package', localVersion, releasedAt: '', notes: [], mode: 'restart' })
  })
}

// 主动查看「更新说明」：不依赖微信更新包状态，供「关于」等入口随时弹出海报弹窗。
// 拉取失败时退回本地版本号，说明为空 —— 弹窗仍能展示，只是列表为空。
function fetchVersionNotes() {
  const localVersion = getLocalVersion()
  return getVersionInfo().then((info) => Object.assign({ localVersion, mode: 'notice' }, info)).catch(() => ({
    version: localVersion, releasedAt: '', notes: [], localVersion, mode: 'notice'
  }))
}

// 「更新说明」变更提示：与「新包待重启」解耦 —— 后台只改了说明文案、没发新包时，
// 微信的 onUpdateReady 永远不会触发，用户也就永远看不到新文案（2026-11-24 用户反馈）。
//
// 触发时机：**每个页面 onShow**（由 <update-dialog auto /> 自己调用，页面零逻辑）。
// 去重：内容指纹（说明 + 发布日期）与上次「看过」的一致就不弹，改一个字就重新弹。
function checkNotesUpdate(callback) {
  if (typeof callback !== 'function') return Promise.resolve(false)
  if (notesPrompted || restartPromptActive || !isLoggedIn()) return Promise.resolve(false)
  return getVersionInfoCached().then((info) => {
    // 没有任何说明时不弹；只有标点/空白（运营占位用的「。」）同样视为空 ——
    // 否则一条占位文案会让所有用户弹出一个只有句号的弹窗。
    const meaningful = info.notes.join('').replace(/[\s。，、．.,;；:：!！?？~～\-—_]/g, '')
    if (!meaningful) return false
    const key = notesFingerprint(info)
    if (hasSeenNotes(key)) return false
    notesPrompted = true
    callback(Object.assign({ localVersion: getLocalVersion(), mode: 'notice', notesKey: key }, info))
    return true
  }).catch(() => false)
}

function checkForUpdate(callback) {
  if (typeof callback === 'function') onNeedUpdate = callback
  if (checking || !isLoggedIn()) return Promise.resolve(false)

  const manager = ensureManager()
  if (!manager) return Promise.resolve(false)

  checking = true
  return tryNotify().then((shown) => {
    checking = false
    return shown
  }).catch(() => {
    checking = false
    return false
  })
}

function restart() {
  restartPromptActive = false
  const manager = ensureManager()
  // applyUpdate 是微信官方更新重启 API；只有更新包 ready 后才会被调用。
  if (manager && typeof manager.applyUpdate === 'function') {
    manager.applyUpdate()
    return
  }
  wx.showToast({ title: '当前微信版本不支持自动重启', icon: 'none' })
}

module.exports = {
  APP_VERSION_API,
  DISMISSED_STORAGE_KEY,
  NOTES_SEEN_STORAGE_KEY,
  isLoggedIn,
  getLocalVersion,
  normalizeVersion,
  compareVersion,
  getRemoteVersion,
  getVersionInfo,
  fetchVersionNotes,
  notesFingerprint,
  hasSeenNotes,
  markNotesSeen,
  checkNotesUpdate,
  getVersionInfoCached,
  clearVersionInfoCache,
  shouldPromptForVersion,
  markVersionDismissed,
  ensureManager,
  checkForUpdate,
  restart
}
