const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const format = require('../../../utils/format')
const wechat = require('../../../utils/wechat')
const qr = require('../../../utils/qr')
const anonymousIdentity = require('../../../utils/anonymousIdentity')
// 发送评论时申请「评论通知」订阅授权（与帖子详情/首页评论共用 postPublish 触发组）
const subscribe = require('../../../utils/subscribe')
// 评论乐观上屏的头衔：与帖子详情同口径取本地缓存的头衔（服务端返回后以真实字段为准）
const titleMeta = require('../../../utils/title-meta')

// 评论最多 3 个附件（图片；与帖子详情评论面板同一套媒体位置）
const COMMENT_MEDIA_MAX = 3

function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

// 快捷投票档位：1 票 / 5 票 / 全部剩余（按今日剩余票数动态生成）
function buildQuickOptions(remaining) {
  if (remaining === null || remaining === undefined) return [1]
  const list = []
  if (remaining >= 1) list.push(1)
  if (remaining >= 5) list.push(5)
  if (remaining > 5) list.push(remaining)
  return list
}

function phaseText(contest) {
  if (!contest) return ''
  if (Number(contest.status) !== 1) return contest.settled ? '已结束 · 获奖公示' : '活动已结束'
  if (contest.voteOpen) return '投票进行中'
  if (contest.entryOpen) return '投稿进行中'
  return '活动进行中'
}

function trimReason(reason, fallback) {
  const text = String(reason || '').trim()
  return text.length >= 2 ? text.slice(0, 500) : fallback
}

Page({
  data: {
    loading: true,
    entry: null,
    contest: null,
    // 多图作品当前预览到第几张（0 起，第一张为封面）
    coverIndex: 0,
    phaseText: '',
    myVotes: 0,
    // 当前排名（实时名次：票数高于本作品的有效作品数 + 1，同票并列；0 = 未获取）
    liveRank: 0,
    remainingToday: null,
    dailyLimit: 10,
    voteOpen: false,
    quickOptions: [1],
    voting: false,
    noText: '',
    canComment: true,
    currentUserId: 0,
    // ===== 评论区（与 pkg-post/pages/post-detail 同名同结构：内联评论区 + 底部栏 + 评论面板）=====
    rawComments: [],
    comments: [],
    // 评论定位高亮（通知跳入 / 发布成功定位）：共享模板 templates/comment-shared.wxml 与帖子详情同款
    commentHighlight: '',
    // 编辑评论弹窗（共享模板 commentComposer 内的 modal，契约与帖子详情一致）
    showEditModal: false,
    editContent: '',
    editCommentId: 0,
    commentTotal: 0,
    // 作品评论区默认按赞数排序（与首页帖子详情默认按时间不同）
    commentSort: 'hot',
    commentHasMore: false,
    commentsLoadingMore: false,
    expandedReplyIds: {},
    // 评论面板（图二：把手 + 已选图片预览 + 表情行 + 多行输入 + 相册/相机/表情/分身/字数/发送）
    composerOpen: false,
    composerEmojiOpen: false,
    composerKeyboardHeight: 0,
    commentText: '',
    commentMedia: [],
    commentAnonymous: false,
    commentFocus: false,
    replyTo: null,
    replyToNick: '',
    submittingComment: false,
    emojis: [
      '😀', '😂', '😍', '🥰', '😎', '😭', '👍', '👏', '🙏', '🔥',
      '❤️', '🎉', '🤔', '😋', '😴', '💪', '🌟', '📚', '🏃', '☕'
    ],
    // 底部栏赞 / 收藏切换请求中
    markBusy: false,
    // 投票成功动效弹层：投票成功，作者人气 +X（含今日剩余票）
    votePopVisible: false,
    votePopVotes: 0,
    votePopRemain: -1
  },

  onLoad(options) {
    let entryId = Number(options && options.id) || 0
    // 兼容小程序码 scene=id%3D123 进入
    if (!entryId && options && options.scene) {
      let scene = ''
      try { scene = decodeURIComponent(String(options.scene)) } catch (e) { scene = String(options.scene) }
      const m = scene.match(/(?:^|&)id=(\d+)/)
      if (m) entryId = Number(m[1]) || 0
    }
    this.entryId = entryId
    // 评论定位锚点：消息通知（评论 / 回复）跳入时携带 commentId，评论加载后滚动 + 高亮该条评论/回复
    // 与帖子详情同口径：带锚点时切到「时间」排序，保证目标评论在前几页能被扫描到
    this._pendingCommentAnchor = Number(options && options.commentId) || 0
    if (this._pendingCommentAnchor && this.data.commentSort !== 'time') {
      this.setData({ commentSort: 'time' })
    }
    if (!this.entryId) {
      this.setData({ loading: false })
      return
    }
    this.loadDetail()
  },

  onShow() {
    // 从登录页返回后刷新登录态相关字段（我的票数 / 剩余票数 / 评论区可回复）
    if (this.data.loading === false && this.data.entry) this.loadDetail()
  },

  onPullDownRefresh() {
    this.loadDetail().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  onHide() {
    this.clearVotePop()
  },

  onUnload() {
    this.clearVotePop()
    if (this._highlightTimer) { clearTimeout(this._highlightTimer); this._highlightTimer = null }
  },

  // 投票成功动效弹层：弹出「投票成功，作者人气 +X」，1.6s 后自动收起
  showVotePop(votes, remaining) {
    if (this._votePopTimer) clearTimeout(this._votePopTimer)
    const remain = Number(remaining)
    this.setData({
      votePopVisible: true,
      votePopVotes: Number(votes) || 1,
      votePopRemain: Number.isFinite(remain) ? remain : -1
    })
    this._votePopTimer = setTimeout(() => {
      this._votePopTimer = null
      this.setData({ votePopVisible: false })
    }, 1600)
  },

  clearVotePop() {
    if (this._votePopTimer) { clearTimeout(this._votePopTimer); this._votePopTimer = null }
    if (this.data.votePopVisible) this.setData({ votePopVisible: false })
  },

  onReachBottom() {
    this.loadMoreComments()
  },

  loadDetail() {
    return api.getContestEntry(this.entryId).then((res) => {
      const entry = (res && res.entry) || null
      const contest = (res && res.contest) || null
      if (!entry) {
        this.setData({ loading: false, entry: null })
        return
      }
      const author = entry.author || {}
      const name = author.nickName || author.displayName || '参赛选手'
      const remaining = res.remainingToday === undefined ? null : res.remainingToday
      const userInfo = ((getApp().globalData || {}).userInfo) || {}
      // 作品图片列表（1-6 张，第一张为封面）：旧数据回退单张 imageUrl
      const imageUrls = (Array.isArray(entry.imageUrls) && entry.imageUrls.length
        ? entry.imageUrls
        : (entry.imageUrl ? [entry.imageUrl] : [])).slice(0, 6)
      this.setData({
        loading: false,
        currentUserId: Number(userInfo.id || 0),
        // 2026-12-17：活动结束后评论区不再关闭，仍可继续评论 / 回复
        canComment: true,
        coverIndex: 0,
        entry: Object.assign({}, entry, {
          noText: padNo(entry.entryNo),
          authorChar: name.slice(0, 1),
          userId: Number(entry.userId || entry.user_id || author.userId || 0),
          imageUrls,
          imageUrl: imageUrls[0] || entry.imageUrl || '',
          author: Object.assign({}, author, { nickName: name })
        }),
        noText: padNo(entry.entryNo),
        contest,
        phaseText: phaseText(contest),
        myVotes: Number(res.myVotes) || 0,
        liveRank: Number(res.liveRank) || 0,
        remainingToday: remaining,
        dailyLimit: (contest && contest.dailyVoteLimit) || 10,
        voteOpen: !!(contest && contest.voteOpen),
        quickOptions: buildQuickOptions(remaining)
      })
      return this.loadComments(1, false)
    }).catch((err) => {
      this.setData({ loading: false })
      wx.showToast({ title: (err && err.message) || '作品加载失败', icon: 'none' })
    })
  },

  // 点击大图：原生预览全部图片（多图可左右滑动查看其余图片；showmenu 必须开启）
  onPreview(e) {
    const entry = this.data.entry
    if (!entry) return
    const urls = Array.isArray(entry.imageUrls) && entry.imageUrls.length
      ? entry.imageUrls
      : (entry.imageUrl ? [entry.imageUrl] : [])
    if (!urls.length) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index)
    const current = Number.isInteger(idx) && idx >= 0 && idx < urls.length
      ? urls[idx]
      : (urls[this.data.coverIndex || 0] || urls[0])
    wx.previewImage({ urls, current, showmenu: true })
  },

  // 多图作品左右滑动：同步当前页码（右上/右下角「1/6」指示）
  onCoverChange(e) {
    const index = Number(e && e.detail && e.detail.current) || 0
    if (index !== this.data.coverIndex) this.setData({ coverIndex: index })
  },

  // ===== 投票 =====
  // 未登录也可投票：不弹登录页，静默获取游客身份（wx.login code 换基础账号）后继续
  onVote(e) {
    const votes = Number(e.currentTarget.dataset.votes) || 1
    const entry = this.data.entry
    if (!entry || entry.isMine || this.data.voting) return
    if (!this.data.voteOpen) { wx.showToast({ title: '当前不在投票时间内', icon: 'none' }); return }
    if (auth.isLoggedIn()) { this.confirmVote(votes); return }
    this.setData({ voting: true })
    wechat.ensureLogin().then(() => this.loadDetail()).then(() => {
      this.setData({ voting: false })
      const fresh = this.data.entry
      if (!fresh) return
      if (fresh.isMine) { wx.showToast({ title: '不能给自己的作品投票', icon: 'none' }); return }
      if (this.data.remainingToday === 0) { wx.showToast({ title: '今日票数已用完，明天 0 点刷新后可继续投票', icon: 'none' }); return }
      this.confirmVote(votes)
    }).catch(() => {
      this.setData({ voting: false })
      wx.showToast({ title: '网络异常，请重试', icon: 'none' })
    })
  },

  // 多票 / 一次投完剩余票：二次确认（票投出后不可撤回）；1 票直接投
  confirmVote(votes) {
    if (votes > 1) {
      wx.showModal({
        title: '确认投票',
        content: '将给该作品投出 ' + votes + ' 票，投出后不可撤回，确定吗？',
        confirmText: '确认投票',
        success: (res) => { if (res.confirm) this.doVote(votes) }
      })
      return
    }
    this.doVote(votes)
  },

  doVote(votes) {
    const entry = this.data.entry
    if (!entry || entry.isMine || this.data.voting) return
    this.setData({ voting: true })
    api.voteContestEntry(entry.id, votes).then((res) => {
      const remaining = res.remainingToday
      this.setData({
        voting: false,
        entry: Object.assign({}, entry, {
          voteCount: res.voteCount,
          myVotes: (Number(entry.myVotes) || 0) + votes
        }),
        myVotes: this.data.myVotes + votes,
        remainingToday: remaining,
        quickOptions: buildQuickOptions(remaining)
      })
      // 票数变化后实时排名可能变化：静默重拉一次只同步 liveRank（不重刷评论区）
      api.getContestEntry(entry.id).then((r) => {
        if (!this.data.entry) return
        const rank = Number(r && r.liveRank) || 0
        if (rank && rank !== this.data.liveRank) this.setData({ liveRank: rank })
      }).catch(() => {})
      // 动态反馈：弹出「投票成功，作者人气 +X」，同时带上今日剩余票数
      wx.vibrateShort({ type: 'light' })
      this.showVotePop(votes, remaining)
    }).catch((err) => {
      this.setData({ voting: false })
      wx.showToast({ title: (err && err.message) || '投票失败，请重试', icon: 'none' })
      this.loadDetail()
    })
  },

  // ===== 今日票用完后引导：看投过的作品 / 回作品广场继续逛 =====
  onGoMyVotes() {
    if (!auth.isLoggedIn()) { auth.requireLogin('查看投票记录前请先登录'); return }
    const cid = Number(this.data.contest && this.data.contest.id) || 0
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/my-votes' + (cid ? '?contestId=' + cid : '') })
  },

  onBackPlaza() {
    wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/index' })
  },

  // ===== 底部栏：作品点赞 / 收藏（点赞图标态独立切换；底部点赞数字按需求展示当前投票数，与顶部「当前票数」同源同步）=====
  onLikeEntry() {
    if (!auth.isLoggedIn()) { auth.requireLogin('点赞前请先登录'); return }
    const entry = this.data.entry
    if (!entry || this.data.markBusy) return
    this.setData({ markBusy: true })
    api.likeContestEntry(entry.id).then((res) => {
      this.setData({
        markBusy: false,
        entry: Object.assign({}, this.data.entry, {
          liked: !!(res && res.liked),
          likeCount: Number(res && res.likeCount) || 0
        })
      })
      wx.showToast({ title: res && res.liked ? '已点赞' : '已取消点赞', icon: 'none' })
    }).catch((err) => {
      this.setData({ markBusy: false })
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' })
    })
  },

  onFavoriteEntry() {
    if (!auth.isLoggedIn()) { auth.requireLogin('收藏前请先登录'); return }
    const entry = this.data.entry
    if (!entry || this.data.markBusy) return
    this.setData({ markBusy: true })
    api.favoriteContestEntry(entry.id).then((res) => {
      this.setData({
        markBusy: false,
        entry: Object.assign({}, this.data.entry, {
          favorited: !!(res && res.favorited),
          favoriteCount: Number(res && res.favoriteCount) || 0
        })
      })
      wx.showToast({ title: res && res.favorited ? '已收藏' : '已取消收藏', icon: 'none' })
    }).catch((err) => {
      this.setData({ markBusy: false })
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' })
    })
  },

  // ===================== 评论区（逐段复刻 post-detail 评论区）=====================
  normalizeComment(comment) {
    const c = comment || {}
    const images = Array.isArray(c.images) ? c.images : []
    return {
      id: Number(c.id),
      userId: Number(c.userId || c.user_id || 0),
      nickName: c.nickName || c.nick_name || '用户',
      avatarUrl: c.avatarUrl || c.avatar_url || '/assets/icons/avatar.png',
      isAnonymous: !!c.isAnonymous,
      content: String(c.content || ''),
      images,
      // 共享评论模板（以帖子详情为准）按 images/videos 两个数组渲染，作品评论仅支持图片
      videos: [],
      parentId: Number(c.parentId || c.parent_id || 0),
      parentNickName: c.parentNickName || c.replyToNick || '',
      timeText: format.formatRelativeTime(c.createdAt || c.created_at) || '刚刚',
      createdAt: c.createdAt || c.created_at || '',
      likeCount: Number(c.likeCount || c.like_count || 0),
      isLiked: c.isLiked !== undefined ? !!c.isLiked : !!c.liked,
      isMine: !!c.isMine,
      isAuthor: !!c.isAuthor,
      // 是否允许被匿名私信（未知 undefined 不拦截，false 禁止）：头像点击打开 avatar-sheet 时透传
      allowAnonymousPm: (() => {
        const raw = c.allowAnonymousPm !== undefined ? c.allowAnonymousPm : c.allow_anonymous_pm
        return raw === undefined || raw === null ? undefined : !!raw
      })(),
      // 头衔 / 认证标签：照搬首页帖子评论口径（服务端 author_level / cert_label；匿名评论清掉认证）
      authorLevel: c.authorLevel || c.author_level || null,
      certLabel: (c.isAnonymous || c.is_anonymous) ? '' : (c.certLabel || c.cert_label || '')
    }
  },

  // 把某条评论/回复标成「作者」（与帖子详情同口径：只看真实用户 id，分身不影响归属）
  decorateAuthor(threads) {
    const authorId = Number((this.data.entry && (this.data.entry.userId || this.data.entry.author && this.data.entry.author.userId)) || 0)
    const mark = (item) => Object.assign({}, item, {
      isAuthor: authorId > 0 ? Number(item.userId) === authorId : !!item.isAuthor
    })
    return threads.map((thread) => Object.assign({}, mark(thread), {
      replies: (thread.replies || []).map(mark)
    }))
  },

  sortComments(comments, sort) {
    return comments.slice().sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime() || 0
      const timeB = new Date(b.createdAt || 0).getTime() || 0
      if (sort === 'time') return timeB - timeA || Number(b.id || 0) - Number(a.id || 0)
      return (b.likeCount || 0) - (a.likeCount || 0) || timeA - timeB
    })
  },

  // 把指定 id 的条目移到数组首位（乐观更新置顶用，与帖子详情同口径）
  moveToTopById(list, id) {
    const index = list.findIndex((item) => Number(item.id) === Number(id))
    if (index <= 0) return list
    const copy = list.slice()
    const item = copy.splice(index, 1)[0]
    copy.unshift(item)
    return copy
  },

  // 沿父评论链向上找根评论 id（回复置顶 / 展开所属线程时需要根 id）
  findCommentRootId(id) {
    const byId = {}
    ;(this.data.rawComments || []).forEach((comment) => { byId[comment.id] = comment })
    let current = byId[id]
    const visited = {}
    while (current && current.parentId && byId[current.parentId] && !visited[current.id]) {
      visited[current.id] = true
      current = byId[current.parentId]
    }
    return current ? current.id : id
  },

  // 用当前 rawComments + 排序 + 展开状态重建渲染线程；pin 仅用于乐观更新时把新顶层评论临时置顶
  syncCommentThreads(pin = null) {
    this.setData({
      comments: this.buildCommentThreads(this.data.rawComments, this.data.commentSort, this.data.expandedReplyIds, pin)
    })
  },

  // 与 post-detail buildCommentThreads 同一套层级/回复前缀/收起展开规则 + pin 置顶参数
  buildCommentThreads(rawComments, sort = this.data.commentSort, expandedReplyIds = this.data.expandedReplyIds, pin = null) {
    const commentsById = {}
    const threadsById = {}
    const roots = []
    rawComments.forEach((comment) => { commentsById[comment.id] = Object.assign({}, comment) })
    Object.keys(commentsById).forEach((id) => {
      const comment = commentsById[id]
      const parent = comment.parentId ? commentsById[comment.parentId] : null
      comment.replyToNick = parent && parent.parentId ? parent.nickName : ''
    })
    const findRoot = (comment) => {
      let current = comment
      const visited = {}
      while (current.parentId && commentsById[current.parentId] && !visited[current.id]) {
        visited[current.id] = true
        current = commentsById[current.parentId]
      }
      return current
    }
    Object.keys(commentsById).forEach((id) => {
      const comment = commentsById[id]
      const root = findRoot(comment)
      if (root.id === comment.id) {
        threadsById[comment.id] = Object.assign({}, comment, { replies: [] })
        roots.push(threadsById[comment.id])
      }
    })
    Object.keys(commentsById).forEach((id) => {
      const comment = commentsById[id]
      const root = findRoot(comment)
      if (root.id !== comment.id && threadsById[root.id]) threadsById[root.id].replies.push(comment)
    })
    // pin：新发布的顶层评论先置顶展示在第一个；后续重建（不含 pin）回到它原本的排序位置
    let sortedRoots = this.sortComments(roots, sort)
    if (pin && pin.rootId) sortedRoots = this.moveToTopById(sortedRoots, pin.rootId)
    const threads = sortedRoots.map((thread) => {
      const replies = thread.replies.slice().sort((a, b) => {
        const timeA = new Date(a.createdAt || 0).getTime() || 0
        const timeB = new Date(b.createdAt || 0).getTime() || 0
        return timeA - timeB || Number(a.id || 0) - Number(b.id || 0)
      })
      const expanded = !!(expandedReplyIds || {})[thread.id]
      return Object.assign({}, thread, {
        replies,
        recentReplies: replies.slice(0, 3),
        expanded,
        hasHiddenReplies: replies.length > 3,
        hiddenReplyCount: Math.max(0, replies.length - 3)
      })
    })
    return this.decorateAuthor(threads)
  },

  syncEntryCommentCount(total) {
    const entry = this.data.entry
    if (entry && Number(entry.commentCount) !== Number(total)) {
      this.setData({ entry: Object.assign({}, entry, { commentCount: Number(total) || 0 }) })
    }
  },

  // 评论区列表：按顶层评论分页，回复随顶层一起下发后拍平再由 buildCommentThreads 归组
  loadComments(page = 1, append = false) {
    const entryId = this.entryId
    if (!entryId) return Promise.resolve()
    if (!append) {
      this._commentsPage1Done = false
      this._anchorPagesScanned = 1
      this._hiddenCommentCount = 0
    }
    if (append) this.setData({ commentsLoadingMore: true })
    const targetPage = page || 1
    return api.getContestComments(entryId, { page: targetPage, pageSize: 10, sort: this.data.commentSort }).then((res) => {
      const flat = []
      ;((res && res.list) || []).forEach((root) => {
        flat.push(root)
        ;(root.replies || []).forEach((reply) => { flat.push(reply) })
      })
      const all = flat.map((c) => this.normalizeComment(c))
      // 与帖子详情页同口径：过滤本机隐藏的评论 / 已拉黑用户的评论（连同其下级回复一并隐藏）
      const hiddenCommentIds = (wx.getStorageSync('hidden_contest_comment_ids') || []).map(Number)
      const blockedUserIds = (wx.getStorageSync('blocked_user_ids') || []).map(Number)
      const list = this.filterVisibleComments(all, hiddenCommentIds, blockedUserIds)
      this._hiddenCommentCount = (this._hiddenCommentCount || 0) + (all.length - list.length)
      const raw = append ? (this.data.rawComments || []).concat(list) : list
      const total = Math.max(0, (Number(res && res.total) || 0) - (this._hiddenCommentCount || 0))
      this._commentPage = targetPage
      this.setData({
        rawComments: raw,
        comments: this.buildCommentThreads(raw, this.data.commentSort),
        commentTotal: total,
        commentHasMore: !!(res && res.hasMore),
        commentsLoadingMore: false
      })
      if (append) this._anchorPagesScanned = targetPage
      else this._commentsPage1Done = true
      this.syncEntryCommentCount(total)
      this.applyPendingCommentAnchor()
    }).catch(() => {
      this.setData({ commentsLoadingMore: false })
      wx.showToast({ title: '评论加载失败，请重试', icon: 'none' })
    })
  },

  loadMoreComments() {
    if (!this.data.commentHasMore || this.data.commentsLoadingMore) return
    this.loadComments((this._commentPage || 1) + 1, true)
  },

  // ===== 评论定位（通知跳入 / 发布成功）：滚动到目标评论并高亮约 2.4s（与帖子详情同口径） =====
  // 目标评论还没出现在已加载的页里时自动向后翻页扫描（上限 15 页），找到后滚动 + 高亮
  applyPendingCommentAnchor() {
    const targetId = this._pendingCommentAnchor
    if (!targetId) return
    if (!this.data.entry) return
    // 第 1 页还没落地：不解析、不翻页，避免与 loadDetail 的首次加载互相覆盖
    if (!this._commentsPage1Done) return
    const anchor = this.resolveCommentAnchor(this.data.comments || [], targetId)
    if (anchor) {
      this._pendingCommentAnchor = 0
      this._anchorPagesScanned = 0
      this.scrollCommentIntoView(anchor)
      return
    }
    this._anchorPagesScanned = this._anchorPagesScanned || 1
    if (this.data.commentHasMore && !this.data.commentsLoadingMore && this._anchorPagesScanned < 15) {
      this.loadMoreComments()
    } else if (!this.data.commentHasMore || this._anchorPagesScanned >= 15) {
      this._pendingCommentAnchor = 0
    }
  },

  // 目标节点 id 必须按「渲染后的线程」判定：回复在父评论未加载时会被提成根线程，
  // 那时它在 DOM 里的 id 是 comment-xxx 而不是 reply-xxx；回复被折叠时先展开所属线程
  resolveCommentAnchor(comments, targetId) {
    const id = Number(targetId)
    if (!id) return ''
    const roots = comments || []
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]
      if (Number(root.id) === id) return 'comment-' + id
      const replies = root.replies || []
      for (let j = 0; j < replies.length; j++) {
        if (Number(replies[j].id) !== id) continue
        if (!root.expanded) {
          const expandedReplyIds = Object.assign({}, this.data.expandedReplyIds)
          expandedReplyIds[root.id] = true
          this.setData({ expandedReplyIds })
          this.syncCommentThreads()
        }
        return 'reply-' + id
      }
    }
    return ''
  },

  // 作品详情页是页面滚动（非 scroll-view scroll-into-view）：用节点位置滚进视口，再播放高亮
  // 评论/回复节点渲染稍有延迟时自动重试最多 3 次，避免首次查询不到节点导致「既没滚动也没高亮」
  scrollCommentIntoView(anchor) {
    if (!anchor) return
    const tryScroll = (attempt) => {
      if (typeof wx.createSelectorQuery !== 'function') {
        this.pulseCommentHighlight(anchor)
        return
      }
      const query = wx.createSelectorQuery()
      query.select('#' + anchor).boundingClientRect()
      query.selectViewport().scrollOffset()
      query.exec((res) => {
        const rect = res && res[0]
        const viewport = res && res[1]
        if (!rect) {
          if ((attempt || 0) < 3) {
            setTimeout(() => tryScroll((attempt || 0) + 1), 120)
            return
          }
          this.pulseCommentHighlight(anchor)
          return
        }
        const top = Math.max(0, (viewport ? Number(viewport.scrollTop) || 0 : 0) + rect.top - 120)
        wx.pageScrollTo({ scrollTop: top, duration: 260 })
        // 滚动到位后立即高亮（琥珀色 .anchored，约 2.4s 后淡出）
        this.pulseCommentHighlight(anchor)
      })
    }
    wx.nextTick(() => tryScroll(0))
  },

  // 定位高亮：开启共享模板里的 .anchored 琥珀色底，约 2.4s 后淡出；连续定位可打断上一次计时
  pulseCommentHighlight(anchor) {
    if (!anchor) return
    if (this._highlightTimer) clearTimeout(this._highlightTimer)
    this.setData({ commentHighlight: anchor })
    this._highlightTimer = setTimeout(() => {
      this._highlightTimer = null
      if (this.data.commentHighlight === anchor) this.setData({ commentHighlight: '' })
    }, 2400)
  },

  onCommentSort(e) {
    const sort = e.currentTarget.dataset.sort
    if (!sort || sort === this.data.commentSort) return
    this.setData({ commentSort: sort })
    this.loadComments(1, false)
  },

  updateComment(commentId, updater) {
    const raw = this.data.rawComments || []
    if (!raw.some((c) => Number(c.id) === Number(commentId))) return false
    const rawComments = raw.map((c) => (Number(c.id) === Number(commentId) ? updater(c) : c))
    this.setData({ rawComments, comments: this.buildCommentThreads(rawComments, this.data.commentSort) })
    return true
  },

  patchCommentLike(commentId, updater) {
    return this.updateComment(commentId, updater)
  },

  toggleCommentReplies(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const comments = this.data.comments
    const index = comments.findIndex((c) => Number(c.id) === Number(id))
    if (index < 0) return
    const expanded = !comments[index].expanded
    this.setData({
      ['comments[' + index + '].expanded']: expanded,
      ['expandedReplyIds.' + id]: expanded
    })
  },

  onLikeComment(e) {
    if (!auth.requireLogin('点赞需要先登录')) return
    const commentId = e.currentTarget.dataset.id
    if (!commentId) return
    let likedNow = false
    const toggle = (comment) => {
      likedNow = !comment.isLiked
      return Object.assign({}, comment, {
        isLiked: likedNow,
        likeCount: Math.max(0, (comment.likeCount || 0) + (likedNow ? 1 : -1))
      })
    }
    if (!this.patchCommentLike(commentId, toggle)) return
    const optimisticLiked = likedNow
    api.likeContestComment(commentId).then((res) => {
      if (optimisticLiked && res && res.liked !== false) {
        wx.showToast({ title: '点赞成功', icon: 'success' })
      }
    }).catch(() => {
      // 服务端失败：再次取反即回滚
      this.patchCommentLike(commentId, toggle)
    })
  },

  onPreviewCommentImage(e) {
    const ds = e.currentTarget.dataset
    const current = ds.url
    // 共享模板 data-urls 传的是数组（与帖子详情一致），兼容旧字符串
    const urls = Array.isArray(ds.urls)
      ? ds.urls.filter((url) => typeof url === 'string' && url)
      : String(ds.urls || '').split(',').filter(Boolean)
    if (current && urls.length) wx.previewImage({ current, urls, showmenu: true })
  },

  onImageQrScan(e) {
    const ds = e.currentTarget.dataset
    if (!ds.url) return
    const urls = Array.isArray(ds.urls) ? ds.urls : String(ds.urls || '').split(',').filter(Boolean)
    qr.recognize(ds.url, urls)
  },

  // 点击评论区的视频（作品评论暂不支持视频，模板保留绑定）：仅收起键盘
  onCommentVideoTap() {
    this.blurCommentInput()
  },

  // 点击作品作者头像 / 昵称：与帖子详情页帖主头像同一套 avatar-sheet（个人主页 + 私信）
  onAuthorAvatarTap() {
    const entry = this.data.entry || {}
    const author = entry.author || {}
    const userId = Number(entry.userId || entry.user_id || author.userId || 0)
    if (!userId) return
    const sheet = this.selectComponent('#avatarSheet')
    if (!sheet) return
    sheet.open({
      userId,
      nick: author.nickName || author.displayName || '参赛选手',
      avatar: author.avatarUrl || '/assets/icons/avatar.png',
      certLabel: author.certLabel || '',
      isOwner: false,
      mode: 'normal',
      allowAnonymousPm: author.allowAnonymousPm !== undefined
        ? author.allowAnonymousPm
        : entry.allowAnonymousPm,
      fromPostId: 0
    })
  },

  // 点击评论 / 回复头像：与首页帖子详情同一套 avatar-sheet（个人主页 + 私信；分身用户只给私信）
  onCommentAvatarTap(e) {
    const ds = e.currentTarget.dataset
    if (!ds.userid) return
    const sheet = this.selectComponent('#avatarSheet')
    if (!sheet) return
    sheet.open({
      userId: ds.userid,
      nick: ds.nick,
      avatar: ds.avatar,
      certLabel: ds.cert,
      isOwner: ds.isowner,
      mode: ds.anonymous ? 'anon' : 'normal',
      allowAnonymousPm: ds.allowpm,
      fromPostId: 0
    })
  },

  // ===== 评论右上角「···」菜单：与帖子详情页（pkg-post/pages/post-detail）完全同款 =====
  // 菜单项与顺序：他人评论 = 隐藏 / 举报 / 拉黑，管理员或作品作者额外多一项「删除」；自己的评论只有「隐藏」
  // （自己的评论在正文下方已有「编辑 / 删除」入口，菜单里不重复提供举报 / 拉黑 / 删除）
  currentUserInfo() {
    const app = getApp()
    return ((app && app.globalData) || {}).userInfo || wx.getStorageSync('userInfo') || {}
  },

  // 内容管理权限（content.manage）对应角色，与帖子详情页 canManagePostContent 同口径
  canManageContestContent() {
    return ['super_admin', 'content_admin'].indexOf(this.currentUserInfo().role) > -1
  },

  // 是否有权删除「他人的评论」：
  //   · 管理员（content.manage）—— 任意作品下的任意评论；
  //   · 作品作者 —— 自己作品评论区里的任意评论（对应帖子详情的「帖子作者」）。
  // 自己的评论不在菜单里给删除：评论区下方本就有编辑/删除入口，两个入口语义重叠会让人困惑。
  canDeleteOtherComment(isOwner) {
    if (isOwner) return false
    if (this.canManageContestContent()) return true
    const entry = this.data.entry || {}
    const entryAuthorId = Number(entry.userId || (entry.author && entry.author.userId) || 0) || 0
    return !!entryAuthorId && entryAuthorId === Number(this.data.currentUserId)
  },

  onCommentMore(e) {
    const ds = e.currentTarget.dataset
    const commentId = ds.id
    const userId = Number(ds.userid) || 0
    const nick = ds.nick || '该用户'
    // 自己的评论不提供举报 / 拉黑（评论区下方已有编辑/删除入口）
    const isOwner = Number(userId) === Number(this.data.currentUserId)
    const base = isOwner ? ['隐藏'] : ['隐藏', '举报', '拉黑']
    // 「删除」针对的是「他人的评论」：管理员可删任意作品下的，作品作者可删自己作品评论区里的
    const itemList = this.canDeleteOtherComment(isOwner) ? ['删除'].concat(base) : base
    wx.showActionSheet({
      itemList,
      success: (res) => {
        const selected = itemList[res.tapIndex]
        if (selected === '删除') this.deleteCommentAsModerator(commentId)
        else if (selected === '隐藏') this.hideComment(commentId)
        else if (selected === '举报') this.reportComment(commentId)
        else if (selected === '拉黑') this.blockCommentAuthor(userId, nick)
      }
    })
  },

  // 删除他人的评论（管理员 / 作品作者）。与「隐藏」的区别：隐藏只影响本机展示，
  // 删除是落库，所有用户都看不到 —— 确认文案必须写明影响范围。
  async deleteCommentAsModerator(commentId) {
    const target = this.data.rawComments.find((item) => Number(item.id) === Number(commentId))
    if (!target) return
    const isOwner = Number(target.userId) === Number(this.data.currentUserId)
    if (!this.canDeleteOtherComment(isOwner)) return
    const removed = this.collectRemovableComments(this.data.rawComments, [commentId])
    const replyCount = Math.max(0, Object.keys(removed).length - 1)
    const tip = replyCount > 0
      ? '删除后该评论及其 ' + replyCount + ' 条回复将对所有用户不再展示，确认删除吗？'
      : '删除后该评论将对所有用户不再展示，确认删除吗？'
    if (!await this.confirmAction('删除评论', tip)) return
    try {
      await api.deleteContestComment(commentId)
      this.applyCommentRemoval(removed)
      wx.showToast({ title: '已删除该评论', icon: 'success' })
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' })
    }
  },

  // 计算要移除的评论 id 集合：seedIds 本身加上它们的所有下级回复，
  // 避免只删父评论后子回复在 buildCommentThreads 中被提升为根评论
  collectRemovableComments(list, seedIds) {
    const removed = {}
    ;(seedIds || []).forEach((id) => { removed[Number(id)] = true })
    let changed = true
    while (changed) {
      changed = false
      ;(list || []).forEach((comment) => {
        const id = Number(comment.id)
        const parentId = Number(comment.parentId || 0)
        if (parentId && removed[parentId] && !removed[id]) {
          removed[id] = true
          changed = true
        }
      })
    }
    return removed
  },

  // 过滤本地隐藏及已拉黑用户的评论（下级回复一并隐藏）
  filterVisibleComments(list, hiddenCommentIds, blockedUserIds) {
    const hidden = hiddenCommentIds || []
    const blocked = blockedUserIds || []
    if (!hidden.length && !blocked.length) return list
    const seedIds = []
    ;(list || []).forEach((comment) => {
      if (hidden.indexOf(Number(comment.id)) > -1 || blocked.indexOf(Number(comment.userId)) > -1) {
        seedIds.push(comment.id)
      }
    })
    if (!seedIds.length) return list
    const removed = this.collectRemovableComments(list, seedIds)
    return (list || []).filter((comment) => !removed[Number(comment.id)])
  },

  // 从当前列表移除指定评论并同步计数；persistHiddenId 传入时写入本地隐藏记录，刷新后仍生效
  // 作品评论用独立键 hidden_contest_comment_ids：避免与帖子评论 id 撞号（两套表自增 id 会重叠）
  applyCommentRemoval(removed, persistHiddenId) {
    const rawComments = this.data.rawComments.filter((comment) => !removed[Number(comment.id)])
    const removedCount = this.data.rawComments.length - rawComments.length
    if (persistHiddenId !== undefined && persistHiddenId !== null) {
      const hiddenIds = (wx.getStorageSync('hidden_contest_comment_ids') || []).map(Number)
      if (hiddenIds.indexOf(Number(persistHiddenId)) === -1) {
        hiddenIds.push(Number(persistHiddenId))
        if (hiddenIds.length > 500) hiddenIds.splice(0, hiddenIds.length - 500)
        wx.setStorageSync('hidden_contest_comment_ids', hiddenIds)
      }
    }
    const commentTotal = Math.max(0, (Number(this.data.commentTotal) || 0) - removedCount)
    const patch = {
      rawComments,
      comments: this.buildCommentThreads(rawComments, this.data.commentSort, this.data.expandedReplyIds),
      commentTotal
    }
    // 被移除的是当前回复目标时，退回顶层评论态，避免回复指向不存在的评论
    if (this.data.replyTo && removed[Number(this.data.replyTo)]) {
      patch.replyTo = null
      patch.replyToNick = ''
    }
    this.setData(patch)
    this.syncEntryCommentCount(commentTotal)
  },

  async hideComment(commentId) {
    if (!await this.confirmAction('隐藏评论', '隐藏后这条评论将不再展示，确认隐藏吗？')) return
    this.applyCommentRemoval(this.collectRemovableComments(this.data.rawComments, [commentId]), commentId)
    wx.showToast({ title: '已隐藏该评论', icon: 'success' })
  },

  async reportComment(commentId) {
    if (!auth.requireLogin('举报需要先登录')) return
    if (!await this.confirmAction('举报评论', '确认提交举报吗？管理员将收到评论编号、举报人和提交时间。')) return
    try {
      await api.reportContestComment(commentId)
      wx.showToast({ title: '举报已提交', icon: 'success' })
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '举报失败', icon: 'none' })
    }
  },

  async blockCommentAuthor(userId, nick) {
    if (!auth.requireLogin('拉黑需要先登录')) return
    if (!userId) return
    if (!await this.confirmAction('拉黑用户', '将拉黑「' + nick + '」并隐藏其全部评论与私信，确认继续吗？')) return
    try {
      await api.blockUser(Number(userId))
      const blockedIds = (wx.getStorageSync('blocked_user_ids') || []).map(Number)
      if (blockedIds.indexOf(Number(userId)) === -1) {
        blockedIds.push(Number(userId))
        wx.setStorageSync('blocked_user_ids', blockedIds)
      }
      const seedIds = this.data.rawComments
        .filter((comment) => Number(comment.userId) === Number(userId))
        .map((comment) => comment.id)
      this.applyCommentRemoval(this.collectRemovableComments(this.data.rawComments, seedIds))
      wx.showToast({ title: '已拉黑', icon: 'success' })
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' })
    }
  },

  confirmAction(title, content) {
    return new Promise((resolve) => wx.showModal({
      title,
      content,
      confirmColor: '#e64340',
      success: (res) => resolve(!!res.confirm),
      fail: () => resolve(false)
    }))
  },

  // 编辑自己的评论（仅文字）：弹窗结构与交互走共享模板 commentComposer 的 modal（与帖子详情一致）
  onEditComment(e) {
    const id = Number(e.currentTarget.dataset.id)
    const content = String(e.currentTarget.dataset.content || '')
    if (!id) return
    this.setData({ showEditModal: true, editCommentId: id, editContent: content })
  },

  onEditContentInput(e) {
    this.setData({ editContent: e.detail.value })
  },

  onCloseEditModal() {
    this.setData({ showEditModal: false, editCommentId: 0, editContent: '' })
  },

  onConfirmEdit() {
    const content = String(this.data.editContent || '').trim()
    if (!content) { wx.showToast({ title: '内容不能为空', icon: 'none' }); return }
    if (content.length > 500) { wx.showToast({ title: '评论不能超过500字', icon: 'none' }); return }
    const commentId = Number(this.data.editCommentId)
    if (!commentId) return
    api.updateContestComment(commentId, content).then(() => {
      // 本地回写已加载评论，避免整页重新拉取导致排序跳动
      this.updateComment(commentId, (comment) => Object.assign({}, comment, { content }))
      this.onCloseEditModal()
      wx.showToast({ title: '编辑成功', icon: 'success' })
    }).catch((err) => wx.showToast({ title: (err && err.message) || '编辑失败', icon: 'none' }))
  },

  onDeleteComment(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    // 服务端删除会连带删掉下级回复，本地也要一并移除，否则会残留「已被删除的回复」（与帖子详情同款）
    const removed = this.collectRemovableComments(this.data.rawComments, [id])
    const replyCount = Math.max(0, Object.keys(removed).length - 1)
    wx.showModal({
      title: '确认删除',
      content: replyCount > 0
        ? '确定要删除这条评论吗？其下的 ' + replyCount + ' 条回复会一并删除。'
        : '确定要删除这条评论吗？',
      success: (res) => {
        if (!res.confirm) return
        api.deleteContestComment(id).then(() => {
          this.applyCommentRemoval(removed)
          wx.showToast({ title: '删除成功', icon: 'success' })
        }).catch((err) => wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' }))
      }
    })
  },

  // 点评论/回复主体：进入回复态并展开评论面板（活动结束后也允许回复）
  onReplyComment(e) {
    if (!auth.requireLogin('回复需要先登录')) return
    const id = e.currentTarget.dataset.id
    const nick = e.currentTarget.dataset.nick
    if (!id) return
    this.setData({ replyTo: id, replyToNick: nick || '' })
    this.openComposer()
  },

  // ===== 评论面板（图二：与 post-detail composer 完全同款结构/方法名）=====
  openComposer() {
    if (this._composerCloseTimer) {
      clearTimeout(this._composerCloseTimer)
      this._composerCloseTimer = null
    }
    if (this.data.composerOpen) {
      if (!this.data.commentFocus) this.setData({ commentFocus: true })
      return
    }
    this.setData({ composerOpen: true, composerEmojiOpen: false, composerKeyboardHeight: 0 })
    if (this._composerFocusTimer) clearTimeout(this._composerFocusTimer)
    this._composerFocusTimer = setTimeout(() => {
      this._composerFocusTimer = null
      this.setData({ commentFocus: true })
    }, 60)
  },

  closeComposer() {
    if (this._composerFocusTimer) {
      clearTimeout(this._composerFocusTimer)
      this._composerFocusTimer = null
    }
    const keepReply = !!(this.data.commentText || this.data.commentMedia.length)
    this.setData({ commentFocus: false })
    if (wx.hideKeyboard) wx.hideKeyboard({ complete() {} })
    if (this._composerCloseTimer) clearTimeout(this._composerCloseTimer)
    this._composerCloseTimer = setTimeout(() => {
      this._composerCloseTimer = null
      this.setData({
        composerOpen: false,
        composerKeyboardHeight: 0,
        replyTo: keepReply ? this.data.replyTo : null,
        replyToNick: keepReply ? this.data.replyToNick : ''
      })
    }, 60)
  },

  onComposerKeyboard(e) {
    const raw = Number((e && e.detail && e.detail.height) || 0) || 0
    this.setData({ composerKeyboardHeight: raw > 0 && raw < 600 ? raw : 0 })
  },

  onComposerBlur() {
    this.setData({ commentFocus: false })
  },

  onComposerFocus() {
    if (!this.data.commentFocus) this.setData({ commentFocus: true })
  },

  toggleComposerEmoji() {
    const open = !this.data.composerEmojiOpen
    this.setData({
      composerEmojiOpen: open,
      commentFocus: !open,
      composerKeyboardHeight: open ? 0 : this.data.composerKeyboardHeight
    })
    if (open && wx.hideKeyboard) wx.hideKeyboard({ complete() {} })
  },

  onCommentInput(e) {
    this.setData({ commentText: e.detail.value })
  },

  toggleCommentAnonymous() {
    this.setData({ commentAnonymous: !this.data.commentAnonymous, commentFocus: true })
  },

  // 同一作品评论区复用同一分身身份（按 entryId 缓存在本地；服务端以请求携带为准）
  getOrCreateCommentPersona(key) {
    const map = (() => { try { return wx.getStorageSync('anon_comment_personas') || {} } catch (e) { return {} } })()
    const existing = map && map[key]
    if (existing && existing.nickName && existing.avatarUrl) return existing
    const persona = anonymousIdentity.generate()
    map[key] = persona
    try { wx.setStorageSync('anon_comment_personas', map) } catch (e) {}
    return persona
  },

  async onSendComment() {
    if (!auth.requireLogin('评论需要先登录')) return
    if (this.data.submittingComment) return
    const text = String(this.data.commentText || '').trim()
    const media = (this.data.commentMedia || []).slice()
    if (!text && !media.length) return
    if (text.length > 500) { wx.showToast({ title: '评论不能超过500字', icon: 'none' }); return }
    // 放在校验之后、任何 await 之前，保证仍在 tap 同步链内（微信硬性要求）
    if (typeof subscribe.requestTriggerByTap === 'function') subscribe.requestTriggerByTap('postPublish')
    const parentId = this.data.replyTo || 0
    const savedReplyTo = this.data.replyTo
    const savedReplyToNick = this.data.replyToNick
    const anonymous = this.data.commentAnonymous ? this.getOrCreateCommentPersona(this.entryId) : null
    const userInfo = ((getApp().globalData || {}).userInfo) || {}
    const nowIso = new Date().toISOString()
    const tempId = -Date.now()
    const localLevel = titleMeta && typeof titleMeta.localAuthorLevel === 'function'
      ? titleMeta.localAuthorLevel(userInfo)
      : null

    // ===== 乐观上屏（与帖子详情同口径）：先展示在第一个，服务端确认后继续置顶展示，刷新后再回到原本排序位置 =====
    const optimisticComment = this.normalizeComment({
      id: tempId,
      user_id: this.data.currentUserId,
      nick_name: anonymous ? anonymous.nickName : (userInfo.nickName || '我'),
      avatar_url: anonymous ? anonymous.avatarUrl : (userInfo.avatarUrl || ''),
      anonymous_identity: anonymous,
      is_anonymous: !!anonymous,
      author_level: localLevel,
      content: text || '[图片]',
      images: media.map((m) => m.path),
      parent_id: parentId,
      parent_nick_name: savedReplyToNick,
      created_at: nowIso
    })
    const rawWithOptimistic = (this.data.rawComments || []).concat([optimisticComment])
    const replyRootId = parentId ? this.findCommentRootId(parentId) : null
    const optimisticExpanded = Object.assign({}, this.data.expandedReplyIds)
    if (replyRootId) optimisticExpanded[replyRootId] = true
    this.setData({
      rawComments: rawWithOptimistic,
      comments: this.buildCommentThreads(rawWithOptimistic, this.data.commentSort, optimisticExpanded, parentId ? null : { rootId: tempId }),
      expandedReplyIds: optimisticExpanded,
      commentTotal: (Number(this.data.commentTotal) || 0) + 1,
      submittingComment: true,
      // 输入区立即复位（失败回退时恢复草稿）
      commentText: '',
      commentMedia: [],
      replyTo: null,
      replyToNick: '',
      composerEmojiOpen: false
    })

    // 失败回退：移除乐观记录、恢复草稿与计数（保持聚焦方便重发）
    const rollback = () => {
      const rawComments = (this.data.rawComments || []).filter((c) => Number(c.id) !== tempId)
      this.setData({
        rawComments,
        comments: this.buildCommentThreads(rawComments, this.data.commentSort, this.data.expandedReplyIds),
        commentTotal: Math.max(0, (Number(this.data.commentTotal) || 0) - 1),
        commentText: text,
        commentMedia: media,
        replyTo: savedReplyTo,
        replyToNick: savedReplyToNick,
        submittingComment: false,
        commentFocus: true
      })
    }

    try {
      let images = []
      if (media.length) {
        const paths = media.map((m) => m.path).filter(Boolean)
        images = await wechat.uploadImages(paths)
        if (images.length !== paths.length || images.some((url) => !/^https?:\/\//i.test(url))) throw new Error('图片上传失败')
      }
      const res = await api.createContestComment(this.entryId, {
        content: text,
        parentId,
        images,
        anonymousIdentity: anonymous
      })
      const created = res && res.comment
      const finalComment = created
        ? this.normalizeComment(created)
        : Object.assign({}, optimisticComment, { id: Date.now() })
      let rawComments = (this.data.rawComments || []).slice()
      const tempIndex = rawComments.findIndex((c) => Number(c.id) === tempId)
      if (tempIndex > -1) rawComments[tempIndex] = finalComment
      else rawComments.push(finalComment)
      // 顶层评论先置顶在第一个（pin），回复按时间落在所属线程末尾（线程已展开）
      const pin = parentId ? null : { rootId: finalComment.id }
      this.setData({
        rawComments,
        comments: this.buildCommentThreads(rawComments, this.data.commentSort, this.data.expandedReplyIds, pin),
        submittingComment: false
      })
      const count = Number(res && res.commentCount)
      if (!Number.isNaN(count) && this.data.entry) {
        this.setData({ entry: Object.assign({}, this.data.entry, { commentCount: count }) })
      }
      wx.showToast({ title: '评论成功', icon: 'success' })
      this.closeComposer()
      const anchor = parentId ? 'reply-' + finalComment.id : 'comment-' + finalComment.id
      // 新评论保持置顶展示在第一个（与帖子详情一致），并滚动 + 高亮定位；
      // 用户下拉刷新 / 重新进入后由 loadComments 按当前排序（默认赞数↓ / 时间）回到它原本的位置
      this.scrollCommentIntoView(anchor)
    } catch (err) {
      rollback()
      wx.showToast({ title: (err && err.message) || '评论失败', icon: 'none' })
    }
  },

  onEmojiTap(e) {
    const emoji = e.currentTarget.dataset.emoji || ''
    this.setData({ commentText: this.data.commentText + emoji })
  },

  // 相册 / 相机两个独立入口（与帖子详情一致）：图片最多 3 张
  onChooseCommentMedia(e) {
    if (!auth.requireLogin('评论需要先登录')) return
    const remain = COMMENT_MEDIA_MAX - this.data.commentMedia.length
    if (remain <= 0) { wx.showToast({ title: '评论最多 ' + COMMENT_MEDIA_MAX + ' 张图片', icon: 'none' }); return }
    const source = (e && e.currentTarget && e.currentTarget.dataset.source) || ''
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: source === 'album' || source === 'camera' ? [source] : ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const items = (res.tempFiles || []).map((file) => ({ type: 'image', path: file.tempFilePath })).filter((m) => m.path)
        if (!items.length) return
        this.setData({ commentMedia: this.data.commentMedia.concat(items).slice(0, COMMENT_MEDIA_MAX) })
      }
    })
  },

  onRemoveCommentMedia(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (Number.isNaN(index)) return
    const commentMedia = this.data.commentMedia.slice()
    commentMedia.splice(index, 1)
    this.setData({ commentMedia })
  },

  blurCommentInput() {
    this.setData({ commentFocus: false })
    if (wx.hideKeyboard) wx.hideKeyboard({ complete() {} })
  },

  onPreviewComposerMedia(e) {
    this.blurCommentInput()
    const index = Number(e.currentTarget.dataset.index) || 0
    const list = this.data.commentMedia || []
    const item = list[index]
    if (!item || !item.path) return
    const urls = list.filter((m) => m && m.type === 'image' && m.path).map((m) => m.path)
    if (urls.length) wx.previewImage({ current: item.path, urls, showmenu: true })
  },

  noop() {},

  // ===== 举报作品 =====
  promptReport(title, fallbackReason, submit) {
    if (!auth.isLoggedIn()) { auth.requireLogin('举报前请先登录'); return }
    wx.showModal({
      title,
      editable: true,
      placeholderText: '请填写举报原因（至少2个字）',
      confirmText: '提交举报',
      success: (res) => {
        if (!res.confirm) return
        const reason = trimReason(res.content, fallbackReason)
        submit(reason)
      }
    })
  },

  onReportEntry() {
    const entry = this.data.entry
    if (!entry) return
    this.promptReport('举报作品', '用户举报：摄影作品可能违反活动规则', (reason) => {
      api.reportContestEntry(entry.id, reason).then(() => {
        wx.showToast({ title: '举报已提交', icon: 'success' })
      }).catch((err) => wx.showToast({ title: (err && err.message) || '举报失败，请重试', icon: 'none' }))
    })
  },

  // 图片右上角「···」：仅作者可见，可编辑作品（标题 / 说明，图片不可换）/ 分享至朋友（生成投票海报）/ 删除作品
  onEntryMoreTap() {
    const entry = this.data.entry
    if (!entry || !entry.isMine) return
    wx.showActionSheet({
      itemList: ['编辑', '分享至朋友', '删除'],
      success: (res) => {
        if (res.tapIndex === 0) this.goEntryEdit()
        else if (res.tapIndex === 1) this.goEntryPoster()
        else if (res.tapIndex === 2) this.onDeleteMine()
      }
    })
  },

  goEntryEdit() {
    const entry = this.data.entry
    if (!entry) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/edit?id=' + entry.id })
  },

  goEntryPoster() {
    const entry = this.data.entry
    if (!entry) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/poster?id=' + entry.id })
  },

  // 参赛者本人删除自己的作品（软删后释放名额，可重新上传）；已有票数时明确提示票数清零
  onDeleteMine() {
    const entry = this.data.entry
    if (!entry || !entry.isMine) return
    const votes = Number(entry.voteCount) || 0
    wx.showModal({
      title: '删除作品',
      content: votes > 0
        ? '该作品当前已有 ' + votes + ' 票，删除后票数将清零，重新上传的新作品从 0 票开始。确定删除吗？'
        : '删除后不可恢复，删除后将释放名额，可重新上传作品。确定删除吗？',
      confirmText: '删除',
      confirmColor: '#e64340',
      success: (res) => {
        if (!res.confirm) return
        api.removeContestEntry(entry.id).then(() => {
          wx.showToast({ title: '已删除', icon: 'success' })
          setTimeout(() => { wx.navigateBack() }, 600)
        }).catch((err) => {
          wx.showToast({ title: (err && err.message) || '删除失败，请重试', icon: 'none' })
        })
      }
    })
  },

  onShareAppMessage() {
    const entry = this.data.entry
    if (!entry) {
      return { title: '校园摄影大赛 · 为你喜欢的作品投一票', path: '/pkg-feature/pages/photo-contest/index' }
    }
    // 分享标题带票数 / 名次邀请语：作者分享是拉票，访客分享是「帮 TA 拉票」
    const votes = Number(entry.voteCount) || 0
    const no = 'No.' + this.data.noText + '《' + (entry.title || '校园摄影作品') + '》'
    const title = entry.isMine
      ? '我参加了校园摄影大赛，快来为我的作品投一票：' + no + (votes > 0 ? '（当前 ' + votes + ' 票）' : '')
      : '帮 TA 投一票！' + no + (votes > 0 ? '已有 ' + votes + ' 票，就差你一票' : '正在角逐校园摄影大赛')
    return {
      title,
      path: '/pkg-feature/pages/photo-contest/detail?id=' + entry.id,
      imageUrl: entry.imageUrl || undefined
    }
  }
})
