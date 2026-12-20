const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const wechat = require('../../../utils/wechat')
// 动效降级开关（低端机 / 设置页关闭），与首页、活动页共用同一个 fx-off class
const motion = require('../../../utils/motion')

const SORT_TABS = [
  { key: 'latest', name: '最新' },
  { key: 'hot', name: '最热' }
]

// 参赛号展示：1 → 001
function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

// 'YYYY-MM-DD HH:mm:ss' → 'MM-DD HH:mm'
function fmtTime(value) {
  const m = String(value || '').match(/^\d{4}-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  return m ? m[1] + '-' + m[2] + ' ' + m[3] + ':' + m[4] : ''
}

// 旧版默认简介兜底：把「上传最多 3 张作品」同步为现行「1 件作品（可删除后重新上传）」口径
function normalizeIntro(text) {
  return String(text || '')
    .replace('上传最多 3 张作品，每张作品独立投票', '上传 1 件作品（可删除后重新上传），作品独立投票')
    .replace('最多上传 3 张作品', '最多上传 1 件作品')
}

function phaseText(contest) {
  if (!contest) return ''
  if (Number(contest.status) !== 1) return contest.settled ? '已结束 · 获奖公示' : '活动已结束'
  if (contest.voteOpen) return contest.entryOpen ? '投稿 · 投票进行中' : '投票进行中'
  if (contest.entryOpen) return '投稿进行中'
  return '活动进行中'
}

// 今日已投占比（0-100），用于状态条 / 未参赛用户的今日票数进度条
function voteUsedPctOf(me, contest) {
  const limit = Number(contest && contest.dailyVoteLimit) || 10
  const used = Math.max(0, Math.min(limit, Number(me && me.usedToday) || 0))
  return limit > 0 ? Math.round(used / limit * 100) : 0
}

// 获奖公示分组：补参赛号补零与头像首字兜底（固定奖项方案：第1名 / 第2名 / 第3名 / 第4—50名 / 第51—100名）
const AWARD_NAMES = { 1: '第一名', 2: '第二名', 3: '第三名', 4: '第4—50名', 5: '第51—100名' }

function decorateAwards(groups) {
  return (groups || []).map((group) => ({
    level: group.level,
    name: group.name || AWARD_NAMES[group.level] || '',
    prize: group.prize || '',
    items: (group.items || []).map((item) => {
      const author = item.author || {}
      const name = author.nickName || '参赛选手'
      return Object.assign({}, item, {
        noText: padNo(item.entryNo),
        author: Object.assign({}, author, { nickName: name })
      })
    })
  })).filter((group) => group.items.length)
}

// 名次标识：实时票数排名且已有票才显示。前三名用金/银/铜奖牌样式，第 4 名起显示普通「第N名」标识（样式区分）
// 获奖公示态已有奖项徽标，不重复叠加
function rankBadgeOf(item) {
  if (item.awardText) return null
  const rank = Number(item.liveRank) || 0
  if (!(Number(item.voteCount) > 0) || rank < 1) return null
  if (rank <= 3) {
    const text = rank === 1 ? '🥇 第1名' : (rank === 2 ? '🥈 第2名' : '🥉 第3名')
    return { rankBadgeText: text, rankBadgeClass: 'pc-rank-badge--' + rank }
  }
  return { rankBadgeText: '第' + rank + '名', rankBadgeClass: 'pc-rank-badge--other' }
}

function decorateEntry(item) {
  const author = item.author || {}
  const name = author.nickName || author.displayName || '参赛选手'
  const badge = rankBadgeOf(item) || {}
  return Object.assign({}, item, {
    noText: padNo(item.entryNo),
    authorChar: name.slice(0, 1),
    timeText: fmtTime(item.createdAt),
    rankBadgeText: badge.rankBadgeText || '',
    rankBadgeClass: badge.rankBadgeClass || '',
    author: Object.assign({}, author, { nickName: name })
  })
}

Page({
  data: {
    loading: true,
    loaded: false,
    overviewLoaded: false,
    fxOff: false,
    // 多期次（2026-12-17）：期次列表（不含草稿）与当前查看的期次 id；0 = 由服务端取当前默认期
    editions: [],
    contestId: 0,
    currentEditionId: 0,
    viewingPast: false,
    contest: null,
    phaseText: '',
    stats: { participants: 0, entries: 0, votes: 0 },
    me: null,
    // 今日已投占比（0-100），驱动状态条 / 今日剩余票进度条
    voteUsedPct: 0,
    // 头图简介末尾「点击文字查看奖品」展开展示奖品设置（紧凑小卡片）
    prizesOpen: false,
    // 投票成功动效弹层：投票成功，作者人气 +X（含今日剩余票）
    votePopVisible: false,
    votePopVotes: 0,
    votePopRemain: -1,
    // 当前用户已上传的作品 id（0 = 还没发布作品）：决定主按钮显示「我的作品」还是「立即参赛」
    myEntryId: 0,
    sortTabs: SORT_TABS,
    sort: 'latest',
    // 搜索：keyword=输入框草稿，searchKeyword=已生效关键词（按作品序号 / 标题）
    keyword: '',
    searchKeyword: '',
    searchTotal: 0,
    awards: [],
    entries: [],
    page: 1,
    hasMore: false,
    loadingMore: false,
    votingId: 0,
    justVotedId: 0
  },

  onLoad(options) {
    // 兼容旧版投票海报小程序码落到本页（scene=id=<entryId> 或 ?id=<entryId>）：直接转到该作品详情页
    const directId = Number(options && options.id) || 0
    let sceneEntryId = directId
    if (!sceneEntryId && options && options.scene) {
      let scene = ''
      try { scene = decodeURIComponent(String(options.scene)) } catch (e) { scene = String(options.scene) }
      const m = scene.match(/(?:^|&)id=(\d+)/)
      if (m) sceneEntryId = Number(m[1]) || 0
    }
    if (sceneEntryId) {
      wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + sceneEntryId })
      return
    }
    // 多期次：分享卡 / 获奖海报码可带期次（?contestId=2 或 scene=from=award&cid=2）
    let initialContestId = Number(options && options.contestId) || 0
    if (!initialContestId && options && options.scene) {
      let scene = ''
      try { scene = decodeURIComponent(String(options.scene)) } catch (e) { scene = String(options.scene) }
      const cm = scene.match(/(?:^|&)cid=(\d+)/)
      if (cm) initialContestId = Number(cm[1]) || 0
    }
    this.setData({ fxOff: motion.isCardFxOff(), contestId: initialContestId })
    // 多期次：先取期次列表（确定当前默认期），再并行加载概览与作品
    this.loadEditions().then(() => Promise.all([this.loadOverview(), this.loadEntries(1)]))
  },

  onShow() {
    const fxOff = motion.isCardFxOff()
    if (fxOff !== this.data.fxOff) this.setData({ fxOff })
    // 从投稿页 / 作品详情返回后刷新：参赛号、今日剩余票数、作品列表（新发布 / 已删除）都同步更新；
    // loadEntries(1) 沿用当前排序与搜索词，不重置用户的筛选条件
    if (this.data.loaded) {
      this.loadEditions().then(() => {
        this.loadOverview()
        this.loadEntries(1)
      })
    }
  },

  onHide() {
    this.clearVotePop()
  },

  onUnload() {
    if (this._bumpTimer) { clearTimeout(this._bumpTimer); this._bumpTimer = null }
    this.clearVotePop()
  },

  // 点击简介末尾「点击文字查看奖品」：展开 / 收起奖品设置
  togglePrizes() {
    wx.vibrateShort({ type: 'light' })
    this.setData({ prizesOpen: !this.data.prizesOpen })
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

  onPullDownRefresh() {
    Promise.all([this.loadOverview(), this.loadEntries(1)]).then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) this.loadEntries(this.data.page + 1, true)
  },

  // 期次列表（多期次：当前进行中 + 往期回顾；不含草稿）
  loadEditions() {
    return api.getContestEditions().then((res) => {
      // 顶部不再展示期次切换胶囊（改用工具栏「回顾往期」进入专门页面）；这里仅保留列表用于按钮显隐与往期提示
      const list = ((res && res.list) || []).map((item) => Object.assign({}, item))
      const currentId = Number(res && res.currentId) || 0
      const picked = Number(this.data.contestId) || 0
      const exists = picked && list.some((item) => Number(item.id) === picked)
      this.setData({
        editions: list,
        currentEditionId: currentId,
        contestId: exists ? picked : currentId
      })
      return list
    }).catch(() => {
      // 期次列表失败不阻断主流程（按默认期次继续）
      return []
    })
  },

  // 回顾往期：跳转仅展示摄影大赛各期的往期回顾页（按钮仅在 editions.length > 1 时显示）
  onGoHistory() {
    wx.vibrateShort({ type: 'light' })
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/history' })
  },

  // 切换期次：重置列表与搜索，重新加载该期概览 / 作品 / 获奖公示
  onChooseEdition(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (!id || id === Number(this.data.contestId)) return
    wx.vibrateShort({ type: 'light' })
    this.setData({
      contestId: id,
      contest: null,
      overviewLoaded: false,
      awards: [],
      entries: [],
      page: 1,
      hasMore: false,
      loading: true,
      loaded: false,
      keyword: '',
      searchKeyword: '',
      sort: 'latest',
      prizesOpen: false
    })
    this.loadOverview()
    this.loadEntries(1)
  },

  // 赛事信息 + 我的参赛状态（参赛号 / 今日剩余票数）；已结算时加载获奖公示
  loadOverview() {
    return api.getContestOverview(this.data.contestId).then((res) => {
      const rawContest = (res && res.contest) || null
      const contest = rawContest ? Object.assign({}, rawContest, { intro: normalizeIntro(rawContest.intro) }) : null
      const me = (res && res.me) || null
      const firstEntry = me && me.joined && Array.isArray(me.entries) && me.entries.length ? me.entries[0] : null
      const cid = Number(contest && contest.id) || this.data.contestId || 0
      const edition = (this.data.editions || []).find((item) => Number(item.id) === cid) || null
      const viewingPast = !!(edition && !edition.active) || !!(contest && (contest.archived || Number(contest.status) !== 1))
      this.setData({
        contestId: cid,
        viewingPast,
        contest,
        phaseText: phaseText(contest),
        stats: (res && res.stats) || { participants: 0, entries: 0, votes: 0 },
        me: me ? Object.assign({}, me, { noText: me.joined ? padNo(me.entryNo) : '' }) : null,
        voteUsedPct: voteUsedPctOf(me, contest),
        myEntryId: firstEntry ? Number(firstEntry.id) || 0 : 0,
        overviewLoaded: true
      })
      // 活动结束（已结算 / 后台已关闭赛事）后加载获奖公示（独立卡片，头图与状态条之间）；未结算时接口返回空不显示
      if (contest && (contest.settled || Number(contest.status) !== 1)) return this.loadAwards()
      if (this.data.awards.length) this.setData({ awards: [] })
      return null
    }).catch(() => {
      // 概览失败也要结束骨架态，避免一直停在占位
      this.setData({ overviewLoaded: true })
    })
  },

  // 获奖公示（结算后展示）
  loadAwards() {
    return api.getContestAwards(this.data.contestId).then((res) => {
      this.setData({ awards: decorateAwards(res && res.groups) })
    }).catch(() => {})
  },

  // 作品广场（只返回已通过且未下架的作品；最新 / 最热）
  loadEntries(page, append) {
    const seq = (this._listSeq = (this._listSeq || 0) + 1)
    if (append) this.setData({ loadingMore: true })
    else this.setData({ loading: true })
    const params = {
      page,
      pageSize: 10,
      sort: this.data.sort,
      // 搜索词随分页 / 排序 / 上拉加载一起带上，保证结果不串
      keyword: this.data.searchKeyword || ''
    }
    if (Number(this.data.contestId) > 0) params.contestId = Number(this.data.contestId)
    return api.getContestEntries(params).then((res) => {
      if (seq !== this._listSeq) return
      const list = ((res && res.list) || []).map(decorateEntry)
      this.setData({
        entries: append ? this.data.entries.concat(list) : list,
        page,
        searchTotal: Number(res && res.total) || 0,
        hasMore: !!(res && res.hasMore),
        loading: false,
        loaded: true,
        loadingMore: false
      })
    }).catch(() => {
      if (seq !== this._listSeq) return
      this.setData({ loading: false, loaded: true, loadingMore: false })
    })
  },

  chooseSort(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.sort) return
    wx.vibrateShort({ type: 'light' })
    // 清空旧列表并切到骨架态，避免旧卡片残留造成"切换没反应"的错觉
    this.setData({ sort: key, entries: [], page: 1, hasMore: false, loaded: false, loading: true })
    this.loadEntries(1)
  },

  // ===== 搜索作品：按作品序号（1 / 001 / No.1 / #1）或作品标题 =====
  onSearchInput(e) {
    this.setData({ keyword: e.detail.value })
  },

  onSearchConfirm() {
    const kw = String(this.data.keyword || '').trim()
    if (kw === this.data.searchKeyword && this.data.loaded) {
      // 重复点搜索：原地刷新结果
      this.setData({ entries: [], page: 1, hasMore: false, loaded: false, loading: true })
      this.loadEntries(1)
      return
    }
    this.setData({
      keyword: kw,
      searchKeyword: kw,
      entries: [],
      page: 1,
      hasMore: false,
      loaded: false,
      loading: true
    })
    this.loadEntries(1)
  },

  onClearSearch() {
    if (!this.data.keyword && !this.data.searchKeyword) return
    this.setData({
      keyword: '',
      searchKeyword: '',
      entries: [],
      page: 1,
      hasMore: false,
      loaded: false,
      loading: true
    })
    this.loadEntries(1)
  },

  onEntryTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + id })
  },

  // 卡片上的快捷投票：一次 1 票（更多票数进详情页投）；投出不可撤回，首次点击先做轻量确认防误触
  // 未登录不拦登录页：静默获取游客身份（wx.login code 换基础账号）后直接可投
  onVoteTap(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    if (this.data.votingId) return
    const contest = this.data.contest
    if (contest && !contest.voteOpen) { wx.showToast({ title: '当前不在投票时间内', icon: 'none' }); return }
    if (this.data.me && this.data.me.remainingToday === 0) { wx.showToast({ title: '今日票已用完，明天再来', icon: 'none' }); return }
    const entry = (this.data.entries || []).find((item) => Number(item.id) === id)
    if (entry && entry.isMine) { wx.showToast({ title: '不能给自己的作品投票', icon: 'none' }); return }
    if (auth.isLoggedIn()) { this.confirmVoteAndSend(id); return }
    // 未登录：静默换取游客身份并刷新今日票数 / 我的状态，再继续投票
    this.setData({ votingId: -1 })
    wechat.ensureLogin().then(() => this.loadOverview()).then(() => {
      this.setData({ votingId: 0 })
      const me = this.data.me
      if (me && me.joined && Array.isArray(me.entries) && me.entries.some((item) => Number(item.id) === id)) {
        wx.showToast({ title: '不能给自己的作品投票', icon: 'none' })
        return
      }
      if (me && me.remainingToday === 0) { wx.showToast({ title: '今日票已用完，明天再来', icon: 'none' }); return }
      this.confirmVoteAndSend(id)
    }).catch(() => {
      this.setData({ votingId: 0 })
      wx.showToast({ title: '网络异常，请重试', icon: 'none' })
    })
  },

  // 首次投票轻量确认（记住已确认），确认后调用 doVote 投出 1 票
  confirmVoteAndSend(id) {
    let acked = false
    try { acked = wx.getStorageSync('contestVoteConfirmAck') === 1 } catch (err) { acked = false }
    if (acked) { this.doVote(id, 1); return }
    wx.showModal({
      title: '确认投票',
      content: '将给该作品投 1 票，投出后不可撤回，确定吗？',
      confirmText: '确认投票',
      cancelText: '再想想',
      success: (res) => {
        if (!res.confirm) return
        try { wx.setStorageSync('contestVoteConfirmAck', 1) } catch (err) { /* 忽略存储失败，本次已确认 */ }
        this.doVote(id, 1)
      }
    })
  },

  doVote(id, votes) {
    this.setData({ votingId: id })
    return api.voteContestEntry(id, votes).then((res) => {
      const entries = this.data.entries.map((item) => Number(item.id) === id
        ? Object.assign({}, item, {
          voteCount: res.voteCount,
          myVotes: (Number(item.myVotes) || 0) + votes
        })
        : item)
      const me = this.data.me
        ? Object.assign({}, this.data.me, { usedToday: res.usedToday, remainingToday: res.remainingToday })
        : this.data.me
      this.setData({
        entries,
        me,
        voteUsedPct: voteUsedPctOf(me, this.data.contest),
        votingId: 0,
        justVotedId: id
      })
      if (this._bumpTimer) clearTimeout(this._bumpTimer)
      this._bumpTimer = setTimeout(() => {
        this._bumpTimer = null
        this.setData({ justVotedId: 0 })
      }, 520)
      // 动态反馈：弹出「投票成功，作者人气 +X」，同时带上今日剩余票数
      wx.vibrateShort({ type: 'light' })
      this.showVotePop(votes, res && res.remainingToday)
      // 刷新概览：同步「作品排名」等实时状态（静默，不打断投票反馈）
      this.loadOverview()
    }).catch((err) => {
      this.setData({ votingId: 0 })
      wx.showToast({ title: (err && err.message) || '投票失败，请重试', icon: 'none' })
      this.loadOverview()
    })
  },

  onGoSubmit() {
    // 参赛同样无需登录：投稿页会自动静默获取游客身份；带上当前期次，避免投到别的期
    const cid = Number(this.data.contestId) > 0 ? '?contestId=' + this.data.contestId : ''
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/submit' + cid })
  },

  // 我的投票记录（登录后可查看投过的作品与票数）
  onGoMyVotes() {
    if (!auth.isLoggedIn()) { auth.requireLogin('查看投票记录前请先登录'); return }
    const cid = Number(this.data.contestId) > 0 ? '?contestId=' + this.data.contestId : ''
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/my-votes' + cid })
  },

  // 主按钮：已发布作品 → 进入自己的作品详情页；未发布 → 进入参赛/投稿页
  onGoPrimary() {
    if (this.data.myEntryId) {
      wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + this.data.myEntryId })
      return
    }
    this.onGoSubmit()
  },

  onShareAppMessage() {
    const cid = Number(this.data.contestId) > 0 ? '?contestId=' + this.data.contestId : ''
    return {
      title: (this.data.contest && this.data.contest.title) || '校园摄影大赛',
      path: '/pkg-feature/pages/photo-contest/index' + cid
    }
  }
})
