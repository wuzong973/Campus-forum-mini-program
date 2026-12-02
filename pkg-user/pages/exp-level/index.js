// 经验等级页（2026-11-11，对齐参考版式图二）：
//   顶部等级卡（大号等级徽章 + 下级奖励 + 累计经验 + 升级进度条）
//   头衔板块（奇数级 15 枚，已解锁/未解锁分组，点按佩戴/再点取消）
//   头衔颜色板块（偶数级 15 枚渐变色，同上）
//   经验获取板块（今日各动作明细，数据同「我的」页经验卡）
// 显示规则：作者标签与头衔互斥 —— 佩戴头衔后帖子/评论只显示头衔，取消佩戴恢复「作者」标签。
const app = getApp()
const request = require('../../../utils/request')
const auth = require('../../../utils/auth')
const titleMeta = require('../../../utils/title-meta')

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadError: false,
    detail: null,
    titles: [],
    colors: [],
    // 未解锁头衔数量：兑换码可以解锁任意等级，不能再拿「等级 < 29」判断是否显示未解锁分组
    lockedTitleCount: 0,
    // 限定头衔（2026-11-25c）：运营自建、用户通过兑换码获得的头衔，与等级头衔并列展示
    customTitles: [],
    wornTitleLevel: null,
    wornColorIndex: null,
    saving: false
  },

  onLoad(options) {
    // 从「个人中心 - 头衔设置」进来时带 section=titles|colors，加载完后滚到对应板块
    this._section = (options && options.section) || ''
    this.setData({ statusBarHeight: app.globalData.statusBarHeight || 20 })
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  load(opts) {
    if (!auth.requireLogin('查看经验等级需要先登录')) {
      this.setData({ loading: false, loadError: true })
      return Promise.resolve()
    }
    // silent：兑换成功后原地刷新，不闪「加载中」
    if (!(opts && opts.silent)) this.setData({ loading: true, loadError: false })
    return request.get('/user/exp-detail', {}, true, { silent: true }).then((d) => {
      if (!d || !d.level) {
        this.setData({ loading: false, loadError: true })
        return
      }
      // 佩戴态必须归一化：库里可能残留「未解锁」的佩戴值（等级调整/历史脏数据），
      // 原样当已佩戴会把未解锁项标成选中，还会被「我的」页当成当前头衔渲染
      // 2026-11-25：解锁口径加入兑换解锁集合（extraTitleLevels），兑换的头衔同样可佩戴
      const extras = titleMeta.extraLevelsOf(d.extraTitleLevels)
      // 限定头衔与等级头衔互斥：戴了限定头衔时等级头衔不再亮勾。
      // 服务端已按此口径返回（customWorn 时 displayTitleLevel 为 null），
      // 这里再兜一层，避免旧服务端/缓存未命中时两个头衔同时显示「佩戴中」。
      const wornTitleLevel = d.displayCustomTitleId ? null : titleMeta.wornTitleLevel(d.level, d.displayTitleLevel, extras)
      const wornColorIndex = titleMeta.wornColorIndex(d.level, d.displayTitleColor)
      const titles = this.buildTitles(d.level, wornTitleLevel, extras)
      this.setData({
        loading: false,
        detail: d,
        wornTitleLevel,
        wornColorIndex,
        titles,
        lockedTitleCount: titles.filter((t) => !t.unlocked).length,
        // 限定头衔：服务端只下发「仍已发布」的，运营下架后自动消失
        customTitles: d.customTitleList || [],
        colors: this.buildColors(d.level, wornColorIndex)
      })
      this.scrollToSection()
    }).catch(() => {
      // 静默刷新失败不把页面打成「加载失败」（已有数据仍在屏幕上）
      if (opts && opts.silent) return
      this.setData({ loading: false, loadError: true })
    })
  },

  // 只处理一次：定位后清掉，避免每次 onShow 重载都把页面拽回去
  scrollToSection() {
    const section = this._section
    if (!section) return
    this._section = ''
    setTimeout(() => {
      wx.pageScrollTo({ selector: '#' + section, duration: 220, offsetTop: -20 })
    }, 120)
  },

  buildTitles(level, wornTitleLevel, extraLevels) {
    const extras = titleMeta.extraLevelsOf(extraLevels)
    return titleMeta.TITLES.map((t) => ({
      level: t.level,
      title: t.title,
      label: t.level + '级 ' + t.title,
      // 解锁 = 等级达到 **或** 兑换码解锁（与服务端 wornTitleLevelOf 同口径）
      unlocked: level >= t.level || extras.indexOf(t.level) > -1,
      worn: wornTitleLevel === t.level
    }))
  },

  buildColors(level, wornColorIndex) {
    return titleMeta.TITLE_COLORS.map((c, i) => ({
      index: i + 1,
      level: c.level,
      unlocked: level >= c.level,
      worn: wornColorIndex === i + 1,
      bg: titleMeta.gradientOf(i + 1)
    }))
  },

  // 佩戴信息落库后就地重算板块 + 同步本地缓存（帖子/评论的芯片显示依赖它）
  applyWear(wornTitleLevel, wornColorIndex, toastText) {
    const level = this.data.detail.level
    // 兑换解锁集合也要参与归一化：兑换来的头衔佩戴后不能被当成「未解锁」清掉
    const extras = titleMeta.extraLevelsOf(this.data.detail.extraTitleLevels)
    // 再归一化一次：只有已解锁的佩戴值才写进缓存，未佩戴（null）如实清空
    const titleLevel = titleMeta.wornTitleLevel(level, wornTitleLevel, extras)
    const colorIndex = titleMeta.wornColorIndex(level, wornColorIndex)
    const titles = this.buildTitles(level, titleLevel, extras)
    this.setData({
      wornTitleLevel: titleLevel,
      wornColorIndex: colorIndex,
      titles,
      lockedTitleCount: titles.filter((t) => !t.unlocked).length,
      colors: this.buildColors(level, colorIndex)
    })
    const fresh = Object.assign({}, app.globalData.userInfo || {}, {
      displayTitleLevel: titleLevel,
      displayTitleColor: colorIndex
    })
    app.globalData.userInfo = fresh
    try { wx.setStorageSync('userInfo', fresh) } catch (e) {}
    wx.showToast({ title: toastText, icon: 'success' })
  },

  // 头衔：点已解锁的佩戴；再点一次取消佩戴（恢复默认「作者」标签）
  onTitleTap(e) {
    if (this.data.saving) return
    const level = Number(e.currentTarget.dataset.level)
    const item = this.data.titles.find((t) => t.level === level)
    if (!item) return
    if (!item.unlocked) {
      wx.showToast({ title: 'Lv.' + level + ' 解锁该头衔', icon: 'none' })
      return
    }
    const value = item.worn ? null : level
    this.setData({ saving: true })
    request.put('/user/info', { displayTitleLevel: value }, true).then(() => {
      this.setData({ saving: false })
      this.applyWear(value, this.data.wornColorIndex, value ? '已佩戴「' + item.title + '」' : '已恢复作者标签')
      // 佩戴等级头衔会取消限定头衔（服务端互斥写入），本地缓存同步清 customTitle：
      // 发帖/发评论的乐观上屏读它渲染渐变芯片，不清就会继续显示上一个限定头衔
      if (value) {
        this.setData({ customTitles: this.data.customTitles.map((t) => Object.assign({}, t, { worn: false })) })
        const fresh = Object.assign({}, app.globalData.userInfo || {}, { customTitle: null })
        app.globalData.userInfo = fresh
        try { wx.setStorageSync('userInfo', fresh) } catch (e) {}
      }
    }).catch((err) => {
      this.setData({ saving: false })
      wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' })
    })
  },

  // ===== 兑换头衔（2026-11-25）=====
  // 入口在头衔板块标题行右侧；弹窗由共享组件 components/title-redeem 提供。
  // 兑换码只能由管理员生成（/admin/title-codes），用户侧没有任何生成入口。
  openRedeem() {
    const comp = this.selectComponent('#titleRedeem')
    if (comp) comp.open()
  },

  // 兑换成功：服务端已把该头衔写进 extra_title_levels（未佩戴任何头衔时顺手佩戴），
  // 这里静默重拉一次把「已解锁」与佩戴态刷新出来
  onRedeemSuccess(e) {
    const d = e.detail || {}
    wx.showToast({ title: '已解锁「' + (d.title || '头衔') + '」', icon: 'none' })
    // 本地缓存同步（帖子/评论乐观上屏的芯片读 userInfo）：服务端已改写 extra_title_levels，
    // 不覆盖缓存的话 extraTitleLevels 仍是旧值，兑换来的头衔会被当成未解锁
    request.get('/user/info', {}, true, { silent: true }).then((u) => {
      if (!u) return
      const fresh = Object.assign({}, app.globalData.userInfo || {}, u)
      app.globalData.userInfo = fresh
      try { wx.setStorageSync('userInfo', fresh) } catch (err) {}
    }).catch(() => {}).then(() => {
      this.load({ silent: true })
    })
  },

  // ===== 限定头衔（2026-11-25c）=====
  // 只能靠兑换码获得，佩戴后优先于等级头衔（服务端 levelFields / authorLevelOfRow 同口径）
  onCustomTitleTap(e) {
    if (this.data.saving) return
    const id = Number(e.currentTarget.dataset.id)
    const item = this.data.customTitles.find((t) => Number(t.id) === id)
    if (!item) return
    const value = item.worn ? null : id
    this.setData({ saving: true })
    request.put('/user/info', { displayCustomTitleId: value }, true).then(() => {
      // 先就地翻转佩戴态再静默重拉：重拉之前用户就能看到勾选标记，
      // 否则「已恢复等级头衔」这类 toast 会和界面上「看起来没戴」的状态互相矛盾。
      // 佩戴限定头衔时等级头衔要让位（互斥展示），本地先把等级头衔的勾摘掉。
      const nextData = {
        saving: false,
        customTitles: this.data.customTitles.map((t) => Object.assign({}, t, {
          worn: t.id === id ? !!value : t.worn
        }))
      }
      if (value) {
        nextData.wornTitleLevel = null
        nextData.titles = this.data.titles.map((t) => Object.assign({}, t, { worn: false }))
      }
      this.setData(nextData)
      wx.showToast({ title: value ? '已佩戴「' + item.name + '」' : '已恢复等级头衔', icon: 'none' })
      // 本地缓存同步：发帖/发评论的乐观上屏读 userInfo.customTitle 渲染渐变芯片，
      // 只改服务端不写缓存，自己刚发的那条会退化成等级头衔的纯色芯片
      const patch = value
        ? {
            levelTitle: item.name,
            customTitle: {
              id: item.id,
              main: item.main || '',
              sub: item.sub || '',
              name: item.name,
              style: item.style,
              gradient: item.gradient
            }
          }
        : { customTitle: null }
      const fresh = Object.assign({}, app.globalData.userInfo || {}, patch)
      app.globalData.userInfo = fresh
      try { wx.setStorageSync('userInfo', fresh) } catch (e) {}
      // 静默重拉：服务端会回传正确的 worn 与 levelTitle，避免端上自己维护两套状态
      this.load({ silent: true })
    }).catch((err) => {
      this.setData({ saving: false })
      wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' })
    })
  },

  // 头衔颜色：点已解锁的佩戴；再点一次取消（恢复按等级默认档）
  onColorTap(e) {
    if (this.data.saving) return
    const index = Number(e.currentTarget.dataset.index)
    const item = this.data.colors.find((c) => c.index === index)
    if (!item) return
    if (!item.unlocked) {
      wx.showToast({ title: 'Lv.' + item.level + ' 解锁该颜色', icon: 'none' })
      return
    }
    const value = item.worn ? null : index
    this.setData({ saving: true })
    request.put('/user/info', { displayTitleColor: value }, true).then(() => {
      this.setData({ saving: false })
      this.applyWear(this.data.wornTitleLevel, value, value ? '已佩戴该颜色' : '已恢复默认颜色')
    }).catch((err) => {
      this.setData({ saving: false })
      wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' })
    })
  }
})
