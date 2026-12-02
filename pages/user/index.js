const app = getApp()
const messageStore = require('../../utils/messageStore')
const levelUp = require('../../utils/level-up')
const api = require('../../utils/api')
const avatar = require('../../utils/avatar')
const request = require('../../utils/request')
const { runPullDownRefresh } = require('../../utils/refresh')
const subscribe = require('../../utils/subscribe')
const titleMeta = require('../../utils/title-meta')

Page({
  data: {
    statusBarHeight: 20,
    userInfo: null,
    isLogin: false,
    isAdmin: false,
    unreadCount: 0,
    adminPending: 0,
    shortcuts: [
      // 钱包 / 订单 / 黑名单管理：2026-11-08 按需求隐藏（仅隐藏，去掉 hidden 标记即可恢复）
      { icon: '/assets/icons/wallet.png', name: '钱包', route: '/pkg-feature/pages/wallet/index', subscribe: 'withdraw', hidden: true },
      { icon: '/assets/icons/order.png', name: '订单', route: '/pages/errand-order/index', subscribe: 'withdraw', hidden: true },
      { icon: '/assets/icons/ic-lock-purple.png', name: '黑名单管理', route: '/pkg-user/pages/blacklist/index', iconDark: true, hidden: true }
      // 「管理后台」已移到「系统设置」区第一位（onLoad 里过滤掉 hidden 项后本区为空，整卡隐藏）
    ],
    interactionStats: { liked: 0, shared: 0, commented: 0, favorited: 0 },
    // 头衔经验卡（原快捷区位置）：等级进度 + 下级奖励 + 今日各动作明细（仅登录后拉取）
    expDetail: null,
    userExpOpen: false,
    expVisibleRules: [],
    wornTitle: '',
    wornColorIdx: 1,
    sections: [
      {
        title: '消息通知',
        columns: 4,
        stats: [
          { icon: '/assets/icons/heart-outline.png', name: '已点赞', route: '/pages/my-interactions/index?type=liked', stat: 'liked' },
          { icon: '/assets/icons/share.png', name: '已转发', route: '/pages/my-interactions/index?type=shared', stat: 'shared' },
          { icon: '/assets/icons/comment.png', name: '已评论', route: '/pages/my-interactions/index?type=commented', stat: 'commented' },
          { icon: '/assets/icons/star-outline.png', name: '已收藏', route: '/pages/my-interactions/index?type=favorited', stat: 'favorited' }
        ],
        items: [
          { uiIcon: 'post', uiLive: false, name: '我的帖子', route: '/pages/my-posts/index' },
          { uiIcon: 'like', uiLive: true, name: '点赞我的', route: '/pages/my-messages/index?tab=2' },
          { uiIcon: 'comment', uiLive: false, name: '评论我的', route: '/pages/my-messages/index?tab=1' },
          { uiIcon: 'notice', uiLive: true, name: '消息通知', route: '/pages/my-messages/index?tab=5', badge: 'unread', subscribe: 'message' }
        ]
      },
      {
        title: '更新公告',
        columns: 4,
        items: [
          { fontIcon: 'if-gengxingonggao', fontColor: '#faad14', name: '更新公告', route: '/pkg-feature/pages/announcements/index' },
          { fontIcon: 'if-guanyuwomen', fontColor: '#52c41a', name: '关于我们', route: '/pkg-feature/pages/about/index' },
          { icon: '/assets/icons/rider.png', name: '学生认证', route: '/pkg-user/pages/student-verify/index', subscribe: 'riderVerify' },
          { uiIcon: 'profile', uiLive: false, name: '个人中心', route: '/pkg-user/pages/profile-edit/index' }
        ]
      },
      {
        title: '系统设置',
        columns: 4,
        items: [
          // 管理后台：2026-11-08 从顶部快捷区移到这里第一位（仍仅管理员可见，普通用户无感知）
          { icon: '/assets/icons/menu.png', name: '管理后台', route: '/pkg-admin/admin/index', adminOnly: true, adminBadge: true },
          { fontIcon: 'if-xitongshezhi', fontColor: '#315cff', name: '系统设置', route: '/pkg-user/pages/settings/index' },
          { uiIcon: 'feedback', uiLive: true, name: '意见(必回)', route: '/pkg-feature/pages/feedback/index' },
          { fontIcon: 'if-lianxikefu', fontColor: '#5e6675', name: '联系客服', type: 'contact' },
          { icon: '/assets/icons/help.png', name: '常见问题', route: '/pkg-feature/pages/help/index' }
        ]
      }
    ]
  },

  onLoad() {
    // 快捷区隐藏过滤：hidden 标记的入口不渲染（全部隐藏后整卡随之隐藏）
    const visibleShortcuts = this.data.shortcuts.filter((item) => !item.hidden)
    this.setData({ shortcuts: visibleShortcuts })
    this.unsubscribe = messageStore.onMessage((payload) => {
      if (payload && payload.type === 'banner_update') {
        // 管理员更新了消息通知横幅，实时刷新
        this.loadMsgBanner()
        return
      }
      this.setData({ unreadCount: messageStore.getUnreadTotal() })
    })
  },

  onHide() { this.stopAdminPendingPolling() },

  onUnload() {
    if (this.unsubscribe) this.unsubscribe()
    this.stopAdminPendingPolling()
  },

  // ===== 管理后台入口角标：未处理审核数量 =====
  // 进入页面拉一次 + 每 30 秒轮询；从管理后台处理完返回时 onShow 会立即刷新。
  // 数量为 0 时角标整体隐藏；非管理员/接口失败时保持隐藏。
  startAdminPendingPolling() {
    this.stopAdminPendingPolling()
    this.loadAdminPending()
    if (!this.data.isAdmin) return
    this._pendingTimer = setInterval(() => this.loadAdminPending(), 30000)
  },

  stopAdminPendingPolling() {
    if (this._pendingTimer) { clearInterval(this._pendingTimer); this._pendingTimer = null }
  },

  loadAdminPending() {
    if (!this.data.isAdmin) { this.setData({ adminPending: 0 }); return }
    api.getAdminPendingCount().then((d) => {
      this.setData({ adminPending: Number(d && d.total) || 0 })
    }).catch(() => {})
  },

  onShow() {
    const tabBar = this.getTabBar && this.getTabBar()
    if (tabBar) tabBar.setSelected(3)
    const defaultProfile = avatar.getDefaultProfile()
    const userInfo = Object.assign({}, defaultProfile, app.globalData.userInfo || {})
    userInfo.avatarUrl = avatar.normalizeLegacyAvatar(userInfo.avatarUrl)
    if (!avatar.isStoredAvatar(userInfo.avatarUrl)) userInfo.avatarUrl = defaultProfile.avatarUrl
    if (avatar.isDefaultName(userInfo.nickName)) userInfo.nickName = defaultProfile.nickName
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight,
      userInfo,
      isLogin: !!app.globalData.token,
      isAdmin: ['super_admin', 'content_admin', 'user_admin', 'operator'].indexOf(userInfo.role) >= 0,
      unreadCount: messageStore.getUnreadTotal()
    })
    messageStore.syncUnreadCount()
    this.loadInteractionStats()
    this.loadMsgBanner()
    this.refreshUserInfo()
    this.loadUserExpDetail()
    this.applyTitleState()
    this.startAdminPendingPolling()
  },

  // ===== 头衔经验卡：数据同个人主页经验面板（GET /user/exp-detail），失败静默整卡隐藏 =====
  loadUserExpDetail() {
    if (!this.data.isLogin) {
      this.setData({ expDetail: null, userExpOpen: false, expVisibleRules: [] })
      return
    }
    return request.get('/user/exp-detail', {}, true, { silent: true }).then((d) => {
      if (!d || !d.level) return
      levelUp.note(d.level, d.displayTitleColor)
      this.setData({ expDetail: d, expVisibleRules: this.pickVisibleRules(d, this.data.userExpOpen) })
      this.hydrateHeaderLevel(d)
    }).catch(() => {})
  },

  // 老缓存可能缺 level/佩戴态：用经验明细自愈，一并写回页面/全局/缓存（null 即清空）
  hydrateHeaderLevel(d) {
    const ui = this.data.userInfo || {}
    const patch = {
      level: d.level,
      levelTitle: d.levelTitle || d.title || '',
      displayTitleLevel: d.displayTitleLevel === undefined ? null : d.displayTitleLevel,
      displayTitleColor: d.displayTitleColor === undefined ? null : d.displayTitleColor
    }
    const same = String(ui.level) === String(patch.level) && ui.levelTitle === patch.levelTitle
      && String(ui.displayTitleLevel) === String(patch.displayTitleLevel)
      && String(ui.displayTitleColor) === String(patch.displayTitleColor)
    if (same) return
    this.setData({ userInfo: Object.assign({}, ui, patch) })
    const app = getApp()
    const fresh = Object.assign({}, app.globalData.userInfo || {}, patch)
    app.globalData.userInfo = fresh
    try { wx.setStorageSync('userInfo', fresh) } catch (e) {}
    this.applyTitleState()
  },

  // 收起态只显示一行：优先展示今天还有余量的动作，都满了就显示第一行
  pickVisibleRules(detail, open) {
    if (!detail || !Array.isArray(detail.rules) || !detail.rules.length) return []
    if (open) return detail.rules
    const first = detail.rules.find((rule) => rule.used < rule.cap) || detail.rules[0]
    return [first]
  },

  toggleUserExpDetail() {
    const open = !this.data.userExpOpen
    // 首次展开时若明细还没加载（接口偶发失败），先补拉一次
    if (open && !this.data.expDetail) {
      this.setData({ userExpOpen: true })
      this.loadUserExpDetail()
      return
    }
    this.setData({ userExpOpen: open, expVisibleRules: this.pickVisibleRules(this.data.expDetail, open) })
  },

  // 当前头衔：只认「已解锁 + 已佩戴」（旧写法 TITLES[level-1] 在 L9 会显示 17 级头衔）
  buildTitleState() {
    const ui = this.data.userInfo || {}
    // 2026-11-25c：佩戴了自定义头衔时优先展示它（两段名称 + 渐变由 title-chip 渲染）
    const custom = ui.customTitle
    if (custom && custom.name) {
      return {
        wornTitle: '',
        wornColorIdx: null,
        wornCustomLevel: {
          title: custom.name,
          worn: true,
          color: null,
          custom: { main: custom.main, sub: custom.sub, style: custom.style, gradient: custom.gradient }
        }
      }
    }
    const currentLevel = Number(ui.level) || (this.data.expDetail && this.data.expDetail.level) || 1
    // 2026-11-25：解锁口径加入兑换解锁集合，兑换来的头衔佩戴后也要在这里显示
    const worn = titleMeta.displayTitle(currentLevel, ui.displayTitleLevel, ui.extraTitleLevels)
    return {
      // 未佩戴留空，wxml 展示「未佩戴」占位
      wornTitle: worn.worn ? worn.title : '',
      wornColorIdx: titleMeta.displayColorIndex(currentLevel, ui.displayTitleColor),
      wornCustomLevel: null
    }
  },

  applyTitleState() {
    const state = this.buildTitleState()
    this.setData({ wornTitle: state.wornTitle, wornColorIdx: state.wornColorIdx, wornCustomLevel: state.wornCustomLevel })
  },

  // 经验等级页：头衔/头衔颜色的佩戴入口（2026-11-11 由弹层改为独立页面，对齐参考版式）
  goExpLevel() {
    if (!this.data.isLogin) return
    wx.navigateTo({ url: '/pkg-user/pages/exp-level/index' })
  },

  // 本地缓存的头像/昵称可能已过期（比如在别的设备上改过资料），
  // 每次进入页面时以服务端为准刷新，保证和帖子列表等页面的头像一致
  refreshUserInfo() {
    const current = app.globalData.userInfo
    if (!app.globalData.token || !current || !current.id) return
    api.getUserProfile(current.id).then((profile) => {
      if (!profile) return
      const serverAvatarRaw = avatar.normalizeLegacyAvatar(profile.avatarUrl)
      const serverAvatar = avatar.isStoredAvatar(serverAvatarRaw) ? serverAvatarRaw : ''
      const serverNick = avatar.isDefaultName(profile.nickName) ? '' : profile.nickName
      const fresh = Object.assign({}, current, {
        avatarUrl: serverAvatar || current.avatarUrl,
        nickName: serverNick || current.nickName,
        campus: profile.campus || current.campus,
        // 主页接口（本人视角）会带等级字段与头衔显示开关：一并刷新，昵称旁等级胶囊依赖它
        level: profile.level || current.level || 1,
        levelTitle: profile.levelTitle || current.levelTitle || '',
        titleVisible: profile.titleVisible !== undefined ? Number(profile.titleVisible) : (current.titleVisible !== undefined ? current.titleVisible : 1),
        // 佩戴态两字段都要同步，否则恢复默认颜色后旧色一直挂着
        displayTitleLevel: profile.displayTitleLevel !== undefined ? profile.displayTitleLevel : current.displayTitleLevel,
        displayTitleColor: profile.displayTitleColor !== undefined ? profile.displayTitleColor : current.displayTitleColor
      })
      const sameTitleState = String(fresh.displayTitleLevel) === String(current.displayTitleLevel)
        && String(fresh.displayTitleColor) === String(current.displayTitleColor)
      if (fresh.avatarUrl === current.avatarUrl && fresh.nickName === current.nickName && fresh.levelTitle === current.levelTitle && sameTitleState) return
      app.globalData.userInfo = fresh
      wx.setStorageSync('userInfo', fresh)
      this.setData({ userInfo: Object.assign({}, avatar.getDefaultProfile(), fresh) })
      this.applyTitleState()
    }).catch(() => {})
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadInteractionStats())
  },

  loadInteractionStats() {
    if (!this.data.isLogin) {
      this.setData({ interactionStats: { liked: 0, shared: 0, commented: 0, favorited: 0 } })
      return
    }
    api.getMyInteractionStats().then((stats) => {
      this.setData({ interactionStats: stats })
    }).catch(() => {})
  },

  // 消息通知卡片顶部横幅：点击进入详情页（详情页内管理员可编辑发布）
  loadMsgBanner() {
    api.getMessageBanner().then((banner) => {
      const data = banner || { text: '', icon: '', images: [] }
      data.bannerStyle = (data.bgColor ? 'background:' + data.bgColor + ';' : '') + (data.textColor ? '--banner-fg:' + data.textColor + ';' : '')
      this.setData({ msgBanner: data })
    }).catch(() => {})
  },

  goBannerDetail() {
    if (!this.data.msgBanner || !this.data.msgBanner.text) return
    wx.navigateTo({ url: '/pkg-feature/pages/banner-detail/index' })
  },

  goLogin() {
    if (!this.data.isLogin) {
      wx.navigateTo({ url: '/pages/login/index' })
      return
    }
    wx.navigateTo({ url: '/pages/profile/index?id=' + (this.data.userInfo.id || '') })
  },

  goSettings() { wx.navigateTo({ url: '/pkg-user/pages/account-settings/index' }) },

  onShortcutTap(e) {
    const route = e.currentTarget.dataset.route
    const adminOnly = !!e.currentTarget.dataset.adminOnly
    if (!route) return
    if (adminOnly && !this.data.isAdmin) {
      wx.showToast({ title: '无管理员权限', icon: 'none' })
      return
    }
    this.requestEntrySubscribe(e)
    wx.navigateTo({ url: route })
  },

  onFeatureTap(e) {
    const route = e.currentTarget.dataset.route
    const adminOnly = !!e.currentTarget.dataset.adminOnly
    if (!route) return
    if (adminOnly && !this.data.isAdmin) {
      wx.showToast({ title: '无管理员权限', icon: 'none' })
      return
    }
    this.requestEntrySubscribe(e)
    wx.navigateTo({ url: route })
  },

  // 新增：入口级订阅触发。
  // 入口在 data 里用 subscribe 字段标注它归属哪个订阅触发组（如钱包/订单 → withdraw），
  // 点击时在 **tap 同步调用链内** 申请原生授权 —— 微信要求 requestSubscribeMessage
  // 必须由用户手势直接触发，放进回调/定时器会静默失败。
  //
  // 这是「复制式新增」：各业务页原有的触发方式（如提现提交成功、发布成功）完全不动，
  // 这里只是把「进入该功能前先引导授权」补上，两者共用同一个 TRIGGER_GROUPS 分组，
  // 因此弹窗文案与授权结果落库口径完全一致。
  requestEntrySubscribe(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const trigger = dataset.subscribe
    if (!trigger) return
    if (typeof subscribe.requestTriggerByTap === 'function') subscribe.requestTriggerByTap(trigger)
  }
})
