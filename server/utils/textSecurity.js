/**
 * 文本内容安全检测（微信 security.msgSecCheck v2）
 *
 * 背景：2026-11-25 小程序因「社交类目 + UGC 内容」被审核要求补充内容安全能力。
 * 图片侧早在 uploadController 里接了 wxa/img_sec_check（同步检测），但文本侧一直是裸库：
 * 发帖标题/正文、评论、私信都直接落库，命中违规只能靠事后人工删。这里补齐文本入口。
 *
 * 口径与图片检测保持一致：
 *   - 未配置 appId/appSecret：生产环境拒绝（503），开发环境放行；
 *   - 命中违规（errcode 87014）：400「内容含有违规信息」，由调用方原样返回给用户；
 *   - access_token 失效（40001/40014/42001）：强制刷新后重试一次；
 *   - 网络/超时/其它错误：503「服务繁忙」，宁可按失败处理也不放行；
 *   - 配额超限（45009）：记日志后放行 —— 不能让配额问题把全站发帖/私信一起打死。
 *
 * 注意：v2 接口要求 openid（用户在本小程序下的 openid）。开发桩用户 openid 以 dev_ 开头，
 * 不是真实微信用户，微信接口会直接报错，这里跳过检测。
 */
const axios = require('axios')
const wechatConfig = require('../config/wechat')
const { getAccessToken, invalidateAccessToken } = require('./wechatToken')

const API_URL = 'https://api.weixin.qq.com/wxa/msg_sec_check'
// 微信单次上限 2500 字（UTF-8），留余量按 2000 个字符切段
const MAX_CHUNK = 2000
const TIMEOUT = 4000
// scene：1 资料；2 评论；3 论坛；4 社交日志
const SCENE = { PROFILE: 1, COMMENT: 2, FORUM: 3, SOCIAL_LOG: 4 }

function isDisabled() {
  return String(process.env.CONTENT_SECURITY_DISABLED || '') === '1'
}

function isConfigured() {
  const appId = String(wechatConfig.appId || '')
  const appSecret = String(wechatConfig.appSecret || '')
  return !!appId && appId !== 'your_appid' && !!appSecret && appSecret !== 'your_appsecret'
}

function reject(message, status) {
  const error = new Error(message)
  error.status = status || 400
  error.expose = true
  return error
}

// 按码点切段：直接 slice 会把 emoji 的代理对切成两半，微信接口会报内容格式错误
function splitChunks(text) {
  const chars = Array.from(String(text || ''))
  const chunks = []
  for (let i = 0; i < chars.length; i += MAX_CHUNK) {
    chunks.push(chars.slice(i, i + MAX_CHUNK).join(''))
  }
  return chunks.length ? chunks : ['']
}

// 标题 + 正文之类多段内容合并成一次检测（空段丢弃）
function composeText() {
  return Array.prototype.slice.call(arguments)
    .map((part) => String(part == null ? '' : part).trim())
    .filter(Boolean)
    .join('\n')
}

async function requestChunk(content, openid, scene, token) {
  const { data } = await axios.post(
    API_URL + '?access_token=' + encodeURIComponent(token),
    { content, version: 2, scene, openid },
    { timeout: TIMEOUT }
  )
  return data || {}
}

async function checkChunk(chunk, ctx) {
  let token = ctx.token
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let data
    try {
      data = await requestChunk(chunk, ctx.openid, ctx.scene, token)
    } catch (cause) {
      console.error('[TextSecurity] request failed:', (cause.response && cause.response.data) || cause.message)
      throw reject('内容安全服务繁忙，请稍后重试', 503)
    }
    const code = Number((data && data.errcode) || 0)
    if ([40001, 40014, 42001].includes(code) && attempt === 0) {
      invalidateAccessToken(token)
      token = await getAccessToken({ forceRefresh: true })
      ctx.token = token
      continue
    }
    if (code === 87014) throw reject('内容含有违规信息，请修改后重试', 400)
    // 配额/频率超限：放行并留痕，避免把发帖/私信整体打挂
    if (code === 45009) {
      console.warn('[TextSecurity] 接口调用超限，本次放行')
      return
    }
    if (code !== 0) {
      console.error('[TextSecurity] WeChat response:', data)
      throw reject('内容安全服务异常，请稍后重试', 503)
    }
    return
  }
  throw reject('内容安全服务繁忙，请稍后重试', 503)
}

/**
 * 检测一段文本；命中违规或服务不可用时抛错，调用方按 error.status/expose 返回。
 * @param {string} content 待检测文本（标题/正文/评论/私信）
 * @param {object} options { openid, scene, label }
 */
async function checkText(content, options = {}) {
  const text = String(content == null ? '' : content).trim()
  if (!text) return
  if (isDisabled()) return
  if (!isConfigured()) {
    if (process.env.NODE_ENV === 'production') throw reject('内容安全服务未配置', 503)
    return
  }
  const openid = String(options.openid || '').trim()
  // v2 必填 openid；开发桩用户（dev_xxx）不是真实微信用户，跳过
  if (!openid || openid.indexOf('dev_') === 0) return
  const scene = Object.values(SCENE).indexOf(Number(options.scene)) > -1 ? Number(options.scene) : SCENE.FORUM
  const ctx = { openid, scene, token: await getAccessToken() }
  for (const chunk of splitChunks(text)) {
    await checkChunk(chunk, ctx)
  }
}

module.exports = { checkText, composeText, splitChunks, SCENE, MAX_CHUNK }
