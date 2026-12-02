const express = require('express')
const router = express.Router()
const postController = require('../controllers/postController')
const { auth, optionalAuth, requireAdmin } = require('../middleware/auth')
const contentSecurity = require('../middleware/contentSecurity')

router.get('/list', optionalAuth, postController.list)
router.get('/search', optionalAuth, postController.search)
router.get('/hot', optionalAuth, postController.hot)
router.get('/hot-rank', optionalAuth, postController.hotRank)
router.get('/hidden', auth, postController.hiddenList)
router.delete('/hidden/:postId', auth, postController.unhide)
// 蹲贴列表必须注册在 '/:id' 之前，否则 '/post/follow' 会被当成帖子 id 命中详情路由
router.get('/follow/list', auth, postController.followedList)
// 分享海报用的小程序码（同上：必须注册在 '/:id' 之前）
router.get('/wxacode/:id', optionalAuth, require('../controllers/wxacodeController').postWxacode)
router.get('/:id', optionalAuth, postController.detail)
router.post('/', auth, contentSecurity, postController.create)
router.post('/:id/vote', auth, postController.vote)
router.delete('/:id', auth, postController.remove)
router.post('/:id/not-interested', auth, postController.hideAsNotInterested)
router.post('/:id/review-note', auth, requireAdmin('content.manage'), postController.updateReviewNote)
router.post('/:id/like', auth, postController.like)
// 校园交易「标记已售出」：仅帖主（或内容管理员），可重复调用切换
router.post('/:id/trade-sold', auth, postController.markTradeSold)
router.post('/:id/favorite', auth, postController.favorite)
router.post('/:id/follow', auth, postController.follow)

module.exports = router
