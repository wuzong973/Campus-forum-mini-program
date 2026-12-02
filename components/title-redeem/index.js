// 兑换头衔弹窗（2026-11-25，按参考图二复刻）：输入兑换码 → 一次性核销 → 解锁对应头衔。
//
// 抽成共享组件的原因：经验等级页（头衔板块右上角入口）与个人中心（头衔设置「兑换头衔」行）
// 都要弹同一个窗。两处各写一份必然漂移 —— 与 avatar-sheet 同样的教训。
//
// 用法（页面 wxml 放 <title-redeem id="titleRedeem" bind:success="onRedeemSuccess" />，
// 页面 json 注册 usingComponents）：
//   this.selectComponent('#titleRedeem').open()
// 兑换成功后组件 triggerEvent('success', { titleLevel, title, wearing })，页面自行刷新与提示。
//
// 权限：随机码只由管理员在「管理后台 - 物品」生成（/admin/title-codes）；
// 用户侧唯一接口是 POST /user/title-redeem，这里不提供任何生成能力。
const request = require('../../utils/request')

Component({
  data: {
    visible: false,
    code: '',
    submitting: false,
    // 键盘高度：居中弹窗靠底部留白避让，不能依赖 adjust-position（会把整页上推）
    kbHeight: 0
  },

  methods: {
    open() {
      this.setData({ visible: true, code: '', submitting: false, kbHeight: 0 })
    },

    close() {
      if (this.data.submitting) return
      this.setData({ visible: false, kbHeight: 0 })
    },

    noop() {},

    onInput(e) {
      this.setData({ code: e.detail.value })
    },

    onKeyboardHeight(e) {
      this.setData({ kbHeight: (e.detail && e.detail.height) || 0 })
    },

    onSubmit() {
      if (this.data.submitting) return
      const code = String(this.data.code || '').trim().toUpperCase()
      if (!code) {
        wx.showToast({ title: '请输入兑换码', icon: 'none' })
        return
      }
      this.setData({ submitting: true })
      // silent：错误文案统一在这里 toast（服务端已给出「兑换码已被使用」等精确原因）
      request.post('/user/title-redeem', { code }, true, { silent: true }).then((d) => {
        this.setData({ submitting: false, visible: false, kbHeight: 0 })
        this.triggerEvent('success', d || {})
      }).catch((err) => {
        this.setData({ submitting: false })
        wx.showToast({ title: (err && err.message) || '兑换失败，请重试', icon: 'none' })
      })
    }
  }
})
