const express = require('express')
const router = express.Router()
const idempotency = require('../middleware/idempotency')
const userController = require('../controllers/userController')
const uploadController = require('../controllers/uploadController')
const { auth, optionalAuth } = require('../middleware/auth')
const contentSecurity = require('../middleware/contentSecurity')

router.post('/phone-login', userController.phoneLogin)
// 游客静默登录（摄影大赛投票 / 参赛免登录）：仅凭 wx.login code 换 openid 获取基础身份
router.post('/guest-login', userController.guestLogin)
router.post('/content-check', auth, contentSecurity, userController.contentCheck)
router.get('/info', auth, userController.getInfo)
// 头衔经验明细（仅本人）：等级进度 + 今日各动作已获次数（主页可展开面板用）
router.get('/exp-detail', auth, userController.getExpDetail)
// 每日登录打卡：前端按自然日节流，服务端靠 exp_daily 去重
router.post('/daily-active', auth, userController.dailyActive)
router.get('/my-deleted-posts', auth, userController.getMyDeletedPosts)
// Keep compatibility with clients that shipped the underscore variant.
router.get('/my-deleted_posts', auth, userController.getMyDeletedPosts)
router.get('/profile/:id', optionalAuth, userController.getProfile)
router.get('/profile/:id/posts', optionalAuth, userController.getProfilePosts)
router.put('/info', auth, idempotency, contentSecurity, userController.updateInfo)
router.post('/phone', auth, userController.updatePhone)
router.get('/deletion-request', auth, userController.getDeletionRequest)
router.post('/deletion-request', auth, idempotency, userController.requestDeletion)
router.delete('/deletion-request', auth, userController.cancelDeletion)
router.post('/upload/image', auth, uploadController.uploadMiddleware, uploadController.uploadImage)
router.post('/upload/video', auth, uploadController.videoDailyQuota, uploadController.uploadVideoMiddleware, uploadController.uploadVideo)
router.post('/upload/audio', auth, uploadController.audioDailyQuota, uploadController.uploadAudioMiddleware, uploadController.uploadAudio)
router.get('/interactions/stats', auth, userController.getInteractionStats)
router.get('/interactions/:type', auth, userController.getInteractionList)
// 头衔兑换码核销（2026-11-25）：只做「输入兑换」，生成能力仅存在于 /admin/title-codes
router.post('/title-redeem', auth, userController.redeemTitleCode)
// 骑手认证接口已随「仅学生认证作为接单门槛」改造下线（2026-11）：
// 学生认证 = 绑定教务系统（jw_credential）或证件人工审核通过（student_verify_request），
// 接单门槛见 errandController.accept
const studentVerifyController = require('../controllers/studentVerifyController')
router.get('/student-verify', auth, studentVerifyController.status)
router.post('/student-verify', auth, contentSecurity, studentVerifyController.apply)

module.exports = router
