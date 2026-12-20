const api = require('../../../utils/api')
const motion = require('../../../utils/motion')

// 往期回顾筛选：只展示摄影大赛已发布的期次（不含草稿），不展示其他任何校园活动
const TABS = [
  { key: 'all', name: '全部' },
  { key: 'ended', name: '已结束' },
  { key: 'mine', name: '我参与的' }
]

const EMPTY_TEXT = {
  all: '还没有已发布的摄影活动',
  ended: '还没有已结束的往期活动',
  mine: '你还没有参加过任何一期摄影大赛'
}

// 'YYYY-MM-DD HH:mm[:ss]' → 'MM/DD'
function shortDate(value) {
  if (!value) return ''
  const m = String(value).match(/^\d{4}-(\d{2})-(\d{2})/)
  return m ? m[1] + '/' + m[2] : ''
}

// 卡片状态：与校园活动页摄影卡片同一口径（按真实赛程显示 征集中 / 投票中 / 已结束·获奖公示）
function contestCardOf(contest) {
  const c = contest || {}
  const title = c.title || '校园摄影大赛'
  const maxEntries = Number(c.maxEntriesPerUser) || 1
  const quotaText = '每人 1 次 · 最多 ' + maxEntries + ' 件'
  if (Number(c.status) !== 1) {
    return {
      contestTitle: title,
      contestCover: c.coverUrl || '',
      contestBadgeText: '已结束',
      contestBadgeClass: 'ended',
      contestMetaText: c.settled ? '已结束 · 获奖公示' : '活动已结束',
      contestQuotaText: quotaText
    }
  }
  if (c.entryOpen) {
    const entryEnd = shortDate(c.entryCloseAt)
    return {
      contestTitle: title,
      contestCover: c.coverUrl || '',
      contestBadgeText: '征集中',
      contestBadgeClass: 'signing',
      contestMetaText: entryEnd ? '征集中 · 投稿截止 ' + entryEnd : '即日起 · 作品征集中',
      contestQuotaText: quotaText
    }
  }
  if (c.voteOpen) {
    const voteEnd = shortDate(c.voteCloseAt)
    return {
      contestTitle: title,
      contestCover: c.coverUrl || '',
      contestBadgeText: '投票中',
      contestBadgeClass: 'signing',
      contestMetaText: voteEnd ? '投票中 · 截止 ' + voteEnd : '投票进行中',
      contestQuotaText: quotaText
    }
  }
  return {
    contestTitle: title,
    contestCover: c.coverUrl || '',
    contestBadgeText: '未开始',
    contestBadgeClass: 'notStarted',
    contestMetaText: '即将开始 · 敬请期待',
    contestQuotaText: quotaText
  }
}

function buildCard(edition) {
  const c = edition || {}
  const card = contestCardOf(c)
  return Object.assign({}, card, {
    contestId: Number(c.id) || 0,
    editionNo: Number(c.editionNo) || 0,
    // 标题完全按管理员填写的标题展示，不自动加「第N期」前缀
    contestTitle: card.contestTitle,
    joined: !!c.joined,
    active: !!c.active,
    archived: !!c.archived,
    statusText: c.statusText || ''
  })
}

function filterCards(cards, tab) {
  const list = cards || []
  if (tab === 'ended') return list.filter((item) => !item.active)
  if (tab === 'mine') return list.filter((item) => item.joined)
  return list
}

Page({
  data: {
    tabs: TABS,
    activeTab: 'all',
    fxOff: false,
    loading: true,
    loaded: false,
    cards: [],
    visibleCards: [],
    emptyText: EMPTY_TEXT.all
  },

  onShow() {
    const fxOff = motion.isCardFxOff()
    this.setData({ fxOff, loading: true, loaded: false })
    this.loadList()
  },

  onPullDownRefresh() {
    this.loadList().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  // 只请求摄影大赛期次列表（公开接口，不含草稿），页面不加载普通校园活动
  loadList() {
    return api.getContestEditions().then((res) => {
      const cards = ((res && res.list) || []).map(buildCard)
      const tab = this.data.activeTab || 'all'
      this.setData({
        cards,
        visibleCards: filterCards(cards, tab),
        emptyText: EMPTY_TEXT[tab] || EMPTY_TEXT.all,
        loading: false,
        loaded: true
      })
    }).catch(() => {
      this.setData({
        cards: [],
        visibleCards: [],
        emptyText: '加载失败，下拉刷新重试',
        loading: false,
        loaded: true
      })
    })
  },

  chooseTab(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.activeTab) return
    wx.vibrateShort({ type: 'light' })
    this.setData({
      activeTab: key,
      visibleCards: filterCards(this.data.cards, key),
      emptyText: EMPTY_TEXT[key] || EMPTY_TEXT.all
    })
  },

  // 点击某期卡片：进入该期次的作品展示页（替换当前回顾页，避免页面栈越叠越深）
  onCardTap(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (!id) return
    wx.vibrateShort({ type: 'light' })
    wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/index?contestId=' + id })
  }
})
