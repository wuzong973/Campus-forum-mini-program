const api = require('../../../utils/api')
const auth = require('../../../utils/auth')
const { runPullDownRefresh } = require('../../../utils/refresh')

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

function decorateRow(row) {
  const author = row.author || {}
  const name = author.nickName || author.displayName || '参赛选手'
  return Object.assign({}, row, {
    noText: padNo(row.entryNo),
    votedAtText: fmtTime(row.votedAt),
    author: Object.assign({}, author, { nickName: name })
  })
}

Page({
  data: {
    needLogin: false,
    loading: true,
    // 多期次：查看哪一期的投票记录（0 = 服务端默认期次）
    contestId: 0,
    list: [],
    totalVotes: 0,
    // 已下架 / 已删除作品占位数量（摘要里说明票数口径）
    offlineCount: 0
  },

  onLoad(options) {
    this.setData({ contestId: Number(options && options.contestId) || 0 })
  },

  onShow() {
    if (!auth.isLoggedIn()) {
      this.setData({ needLogin: true, loading: false, list: [], totalVotes: 0 })
      return
    }
    this.setData({ needLogin: false })
    this.loadList()
  },

  goLogin() {
    wx.navigateTo({ url: '/pages/login/index' })
  },

  loadList() {
    return api.getMyContestVotes(this.data.contestId).then((res) => {
      const list = ((res && res.list) || []).map(decorateRow)
      const totalVotes = Number(res && res.totalVotes) || list.reduce((sum, item) => sum + (Number(item.myVotes) || 0), 0)
      const offlineCount = list.filter((item) => item.offline).length
      this.setData({ loading: false, list, totalVotes, offlineCount })
    }).catch(() => {
      this.setData({ loading: false })
    })
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadList())
  },

  onEntryTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    // 已下架 / 已删除作品只留占位，不跳详情（详情接口只返回在架作品）
    const item = (this.data.list || []).find((row) => Number(row.id) === Number(id))
    if (item && item.offline) {
      wx.showToast({ title: (item.offlineText || '该作品已下架') + '，无法查看', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pkg-feature/pages/photo-contest/detail?id=' + id })
  },

  onGoVote() {
    const cid = Number(this.data.contestId) > 0 ? '?contestId=' + this.data.contestId : ''
    wx.redirectTo({ url: '/pkg-feature/pages/photo-contest/index' + cid })
  }
})
