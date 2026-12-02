const versionUpdate = require('../../utils/version-update')
const qr = require('../../utils/qr')

Component({
  properties: {
    visible: { type: Boolean, value: false },
    latestVersion: { type: String, value: '' },
    localVersion: { type: String, value: '' },
    updating: { type: Boolean, value: false },
    // 发布日期与更新说明：来自 GET /config/app-version（后台「版本更新说明」可维护）
    releasedAt: { type: String, value: '' },
    notes: { type: Array, value: [] },
    // 公告配图（后台「公告图片」上传，最多 3 张）
    images: { type: Array, value: [] },
    // restart = 新包已就绪需重启；notice = 只展示更新说明（手动查看时用它）
    mode: { type: String, value: 'restart' },
    appName: { type: String, value: '校园论坛' },
    // 自动模式：组件自己拉「更新说明」、按内容指纹决定弹不弹（挂在每个页面，页面零逻辑）。
    // 与受控模式（首页的重启弹窗、关于页的手动查看）互不影响，显隐用 autoVisible 区分。
    auto: { type: Boolean, value: false }
  },
  data: { displayVersion: '', autoVisible: false, autoNotesKey: '', zoomUrl: '' },
  observers: {
    // 角标旁的版本号：优先展示远端新版本；服务端版本配置滞后（latestVersion 为 'package'）时退回本地版本
    "latestVersion, localVersion": function (latestVersion, localVersion) {
      // 自动模式自己算好了版本号，别被受控属性的观察器覆盖
      if (this.data.auto) return
      const isSemver = /^\d+(?:\.\d+)+/.test(String(latestVersion || ''))
      this.setData({ displayVersion: isSemver ? latestVersion : (localVersion || '') })
    }
  },
  pageLifetimes: {
    // 每个页面 onShow 都会走到这里：内容变了才弹，内容没变直接返回（去重逻辑在工具层）
    show() {
      if (this.data.auto) this.checkNotes()
    },
    // 页面被切走/切后台：放大态收起，并把 tabBar 放回来（否则回来时是「半屏放大 + tabBar 浮在上面」）
    hide() {
      this.closeZoom()
    }
  },
  lifetimes: {
    attached() {
      if (this.data.auto) this.checkNotes()
    },
    // 组件被销毁（切页/热重载）：兜底恢复 tabBar，漏一个恢复点 = 那个 tab 页的 tabBar 永久消失
    detached() {
      this.setTabBarHidden(false)
    }
  },
  methods: {
    checkNotes() {
      versionUpdate.checkNotesUpdate((info) => {
        this.setData({
          autoVisible: true,
          zoomUrl: '',
          mode: 'notice',
          displayVersion: info.version || info.localVersion || '',
          releasedAt: info.releasedAt || '',
          notes: info.notes || [],
          images: info.images || [],
          autoNotesKey: info.notesKey || ''
        })
      })
    },
    // 点图放大：**不走 wx.previewImage**（2026-11-24 用户反馈「放大后长按没反应」）。
    // 微信自带查看器的长按菜单由它自己决定：showmenu 默认 false，且页面里的
    // show-menu-by-longpress / 自定义 longpress 都注入不进去（pages/push-groups 已踩过一次）。
    // 所以改成弹窗内就地放大同一张图，长按仍走 qr.recognize —— 与缩略图上的长按完全一致。
    onPreviewImage(e) {
      const { url } = e.currentTarget.dataset
      if (!url) return
      this.setData({ zoomUrl: url })
      // 自定义 tabBar 由框架渲染在页面内容之上、z-index 盖不住（同 contact-admin / push-groups 的结论），
      // 放大态要真正全屏只能整块隐藏；关闭时务必恢复
      this.setTabBarHidden(true)
    },
    closeZoom() {
      const opened = !!this.data.zoomUrl
      if (opened) this.setData({ zoomUrl: '' })
      if (opened) this.setTabBarHidden(false)
    },
    // 放大态长按：识别二维码 / 保存图片（与缩略图同一个菜单）
    onZoomLongPress(e) {
      const { url, urls } = e.currentTarget.dataset
      qr.recognize(url, urls, { save: true })
    },
    // 每个 tab 页的自定义 tabBar 是独立实例，非 tab 页 getTabBar() 返回 undefined —— 必须判空
    setTabBarHidden(hidden) {
      try {
        const pages = getCurrentPages()
        const cur = pages[pages.length - 1]
        const tabBar = cur && typeof cur.getTabBar === 'function' ? cur.getTabBar() : null
        if (tabBar && typeof tabBar.setData === 'function') tabBar.setData({ hidden: !!hidden })
      } catch (e) {}
    },
    // 长按：识别二维码 / 预览大图 / 保存图片
    onImageLongPress(e) {
      const { url, urls } = e.currentTarget.dataset
      qr.recognize(url, urls, { save: true })
    },
    onConfirm() {
      if (this.data.updating) return
      this.closeZoom()
      this.triggerEvent('confirm')
    },
    onCancel() {
      this.closeZoom()
      // 自动模式：记住「这版说明看过了」（按内容指纹，改一个字会重新弹）
      if (this.data.auto) {
        versionUpdate.markNotesSeen(this.data.autoNotesKey)
        this.setData({ autoVisible: false })
        return
      }
      this.triggerEvent('cancel')
    },
    stopPropagation() {}
  }
})
