const express = require('express')
const router = express.Router()
const contestController = require('../controllers/contestController')
const contestCommentController = require('../controllers/contestCommentController')
const wxacodeController = require('../controllers/wxacodeController')
const { auth, optionalAuth } = require('../middleware/auth')
const contentSecurity = require('../middleware/contentSecurity')
const rateLimit = require('../middleware/rateLimit')

// 投票频率限制：每人每分钟最多 60 次请求（每日票数由事务内额度原子扣减兜底）
const voteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyPrefix: 'contest_vote:',
  message: '投票太频繁，请稍后再试'
})

// 作品点赞 / 收藏：每人每分钟最多 120 次
const markLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  keyPrefix: 'contest_mark:',
  message: '操作太频繁，请稍后再试'
})

// 评论频率限制：每人每分钟最多 20 条（内容安全已在 contentSecurity 中间件校验）
const commentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyPrefix: 'contest_comment:',
  message: '评论太频繁，请稍后再试'
})

// 公开（登录用户附带 isMine / 我的投票 / 今日剩余票数）
// 多期次（2026-12-17）：未显式带 contestId 时 attachContest 解析为当前默认期次（进行中优先，其次最新一期）
router.get('/editions', optionalAuth, contestController.editions)
router.get('/overview', optionalAuth, contestController.attachContest, contestController.overview)
router.get('/entries', optionalAuth, contestController.attachContest, contestController.listEntries)
// 作品相关路由按期次归属定位（旧链接 / 海报扫码打开往期作品也能命中）
router.get('/entry/:id', optionalAuth, contestController.attachEntryContest, contestController.entryDetail)
router.get('/awards', optionalAuth, contestController.attachContest, contestController.awards)
// 作品投票海报用小程序码（扫码直达该作品详情页 scene=id=<entryId>）
router.get('/entry/:id/wxacode', optionalAuth, wxacodeController.entryWxacode)

// 评论区（论坛同款：顶层评论 + 回复 + 点赞）
router.get('/entry/:id/comments', optionalAuth, contestCommentController.listComments)
router.post('/entry/:id/comments', auth, commentLimiter, contentSecurity, contestCommentController.createComment)
router.post('/comment/:id/like', auth, contestCommentController.likeComment)
router.put('/comment/:id', auth, contentSecurity, contestCommentController.updateComment)
router.delete('/comment/:id', auth, contestCommentController.removeComment)

// 需登录：参加领取参赛号 / 提交作品 / 投票 / 删除自己的作品 / 我的参赛
router.post('/join', auth, contestController.attachContest, contestController.join)
router.put('/contact', auth, contestController.attachContest, contestController.saveContact)
router.post('/entry', auth, contentSecurity, contestController.attachContest, contestController.submitEntry)
// 作者编辑自己的作品：仅标题、说明（图片不可更改）
router.put('/entry/:id', auth, contentSecurity, contestController.attachEntryContest, contestController.updateEntry)
router.post('/entry/:id/vote', auth, voteLimiter, contestController.attachEntryContest, contestController.vote)
// 作品点赞 / 收藏（底部栏赞、收藏、评论三动作；频率限制 120 次/分钟）
router.post('/entry/:id/like', auth, markLimiter, contestController.likeEntry)
router.post('/entry/:id/favorite', auth, markLimiter, contestController.favoriteEntry)
router.delete('/entry/:id', auth, contestController.attachEntryContest, contestController.removeEntry)
router.get('/my/votes', auth, contestController.attachContest, contestController.myVotes)
router.get('/my', auth, contestController.attachContest, contestController.my)

module.exports = router
