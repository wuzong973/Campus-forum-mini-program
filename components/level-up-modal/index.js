// 自订阅 level-up 事件，页面只放 <level-up-modal />，无需写 onShow/setData
const levelUp = require('../../utils/level-up')
const titleMeta = require('../../utils/title-meta')

Component({
  data: {
    visible: false,
    from: 0,
    to: 0,
    kind: 'color',
    label: '',
    chipText: '',
    chipBg: ''
  },

  lifetimes: {
    attached() {
      this._off = levelUp.onChange((payload) => this.present(payload))
      const pending = levelUp.takePending()
      if (pending) this.present(pending)
    },
    detached() {
      if (this._off) this._off()
      this._off = null
    }
  },

  // 换页回来补弹（当时没有组件挂载）
  pageLifetimes: {
    show() {
      const pending = levelUp.takePending()
      if (pending) this.present(pending)
    }
  },

  methods: {
    present(payload) {
      if (!levelUp.claim(payload && payload.id)) return
      const to = Number(payload && payload.to) || 0
      const from = Number(payload && payload.from) || 0
      if (!to || to <= from) return
      // 偶数级=头衔颜色、奇数级=头衔，与经验等级页同规则
      const isColor = to % 2 === 0
      const index = Number(payload.color) || titleMeta.defaultColorIndex(to)
      const hit = titleMeta.TITLES.filter((item) => item.level === to)[0]
      this.setData({
        visible: true,
        from,
        to,
        kind: isColor ? 'color' : 'title',
        label: isColor ? '获得新头衔颜色' : '获得新头衔',
        chipText: isColor ? '头衔颜色' : ((hit && hit.title) || '新头衔'),
        chipBg: titleMeta.gradientOf(index)
      })
    },
    onClose() {
      this.setData({ visible: false })
    },
    onView() {
      this.setData({ visible: false })
      const pages = getCurrentPages()
      const top = pages[pages.length - 1]
      // 已经在经验等级页就只关弹窗，避免 navigateTo 自己压栈
      if (top && top.route === 'pkg-user/pages/exp-level/index') return
      wx.navigateTo({ url: '/pkg-user/pages/exp-level/index' })
    },
    noop() {}
  }
})
