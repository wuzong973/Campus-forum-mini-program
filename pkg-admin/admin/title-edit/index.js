// 自定义头衔编辑（2026-11-25c）：两段名称 + 渐变配色 + 芯片样式 + 实时预览
//
// 独立整页（不走 admin/edit/index）：那边是 14 种内容的通用表单，塞第 15 种会让
// 「5 个 richtext-editor」「scope 分支」等一批既有护栏全部重算，风险远大于收益。
//
// 预览刻意做成「白底卡片 + 深色背景」两套：渐变在深色底上容易发灰，
// 只在白底看会做出上线后才发现看不清的配色。
const admin = require('../../utils/admin')
const titleMeta = require('../../../utils/title-meta')

const STYLE_LABELS = ['', '渐变文字', '渐变底白字', '主名色块 + 子名渐变']
const ANGLES = [0, 45, 90, 135]

function gradientOf(key, from, mid, to, angle) {
  if (key === 'custom') {
    const a = ANGLES.indexOf(Number(angle)) > -1 ? Number(angle) : 90
    const f = from || '#8b95a3'
    const t = to || f
    return 'linear-gradient(' + a + 'deg, ' + f + (mid ? ', ' + mid + ' 50%' : '') + ', ' + t + ')'
  }
  const index = parseInt(String(key || '').replace(/^g/, ''), 10)
  return titleMeta.gradientOf(index) || titleMeta.gradientOf(1)
}

Page({
  data: {
    id: 0,
    saving: false,
    // 表单
    mainName: '',
    subName: '',
    gradientKey: 'g1',
    colorFrom: '#7c5cd6',
    colorMid: '',
    colorTo: '#f472b6',
    colorAngle: 90,
    textStyle: 1,
    sort: '0',
    remark: '',
    status: 0,
    // 选项
    presets: titleMeta.TITLE_COLORS.map((c, i) => ({
      key: 'g' + (i + 1),
      label: (i + 1) + '号',
      gradient: titleMeta.gradientOf(i + 1)
    })),
    styleOptions: [1, 2, 3].map((s) => ({ value: s, label: STYLE_LABELS[s] })),
    angleOptions: ANGLES,
    styleLabels: STYLE_LABELS,
    // 预览
    previewGradient: '',
    previewName: '',
    // 发布后立刻生成兑换码（2026-11-25d）：头衔已固定，只需次数与备注
    codeForm: { show: false, uses: '1', remark: '', submitting: false },
    codeResult: null
  },

  onLoad(options) {
    const id = Number((options && options.id) || 0)
    if (!id) {
      this.refreshPreview()
      return
    }
    this.setData({ id })
    wx.setNavigationBarTitle({ title: '编辑头衔' })
    this.loadDetail(id)
  },

  // 没有单条详情接口：列表最多 50 条，取回来按 id 找（管理端数据量很小）
  loadDetail(id) {
    wx.showLoading({ title: '加载中...', mask: true })
    admin.customTitles({ pageSize: 50 }).then((d) => {
      wx.hideLoading()
      const row = ((d && d.list) || []).find((r) => Number(r.id) === id)
      if (!row) {
        wx.showToast({ title: '头衔不存在', icon: 'none' })
        return
      }
      this.setData({
        mainName: row.mainName || '',
        subName: row.subName || '',
        gradientKey: row.gradientKey || 'g1',
        colorFrom: row.colorFrom || '#7c5cd6',
        colorMid: row.colorMid || '',
        colorTo: row.colorTo || '#f472b6',
        colorAngle: Number(row.colorAngle) || 90,
        textStyle: Number(row.textStyle) || 1,
        sort: String(row.sort || 0),
        remark: row.remark || '',
        status: Number(row.status) || 0
      })
      this.refreshPreview()
    }).catch(() => {
      wx.hideLoading()
      wx.showToast({ title: '加载失败', icon: 'none' })
    })
  },

  onInput(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ [key]: e.detail.value })
    this.refreshPreview()
  },

  pickPreset(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ gradientKey: key })
    this.refreshPreview()
  },

  pickStyle(e) {
    this.setData({ textStyle: Number(e.currentTarget.dataset.value) || 1 })
  },

  pickAngle(e) {
    this.setData({ colorAngle: Number(e.currentTarget.dataset.value) || 90 })
    this.refreshPreview()
  },

  useCustom() {
    this.setData({ gradientKey: 'custom' })
    this.refreshPreview()
  },

  refreshPreview() {
    const d = this.data
    const name = [String(d.mainName || '').trim(), String(d.subName || '').trim()].filter(Boolean).join(' ')
    this.setData({
      previewGradient: gradientOf(d.gradientKey, d.colorFrom, d.colorMid, d.colorTo, d.colorAngle),
      previewName: name
    })
  },

  // 保存：status 决定存草稿还是直接发布（发布前服务端会再校验名称非空）
  async save(e) {
    if (this.data.saving) return
    const publish = Number(e.currentTarget.dataset.publish) === 1
    const main = String(this.data.mainName || '').trim()
    const sub = String(this.data.subName || '').trim()
    if (!main && !sub) {
      wx.showToast({ title: '主名称与子名称至少填一个', icon: 'none' })
      return
    }
    const isCustom = this.data.gradientKey === 'custom'
    const payload = {
      mainName: main,
      subName: sub,
      gradientKey: this.data.gradientKey,
      colorFrom: isCustom ? this.data.colorFrom : '',
      colorMid: isCustom ? this.data.colorMid : '',
      colorTo: isCustom ? this.data.colorTo : '',
      colorAngle: Number(this.data.colorAngle) || 90,
      textStyle: Number(this.data.textStyle) || 1,
      sort: parseInt(this.data.sort, 10) || 0,
      remark: this.data.remark || '',
      status: publish ? 1 : (this.data.status === 1 ? 1 : 0)
    }
    this.setData({ saving: true })
    wx.showLoading({ title: publish ? '发布中...' : '保存中...', mask: true })
    try {
      let id = Number(this.data.id) || 0
      if (id) {
        await admin.updateCustomTitle(id, payload)
      } else {
        const created = await admin.createCustomTitle(payload)
        id = Number((created && created.id) || 0)
        this.setData({ id })
      }
      wx.hideLoading()
      this.setData({ saving: false, status: publish ? 1 : this.data.status })
      if (publish) {
        // 发布后直接进「生成兑换码」：省掉「再回物品 tab 点生成」这一跳，
        // 否则运营发一个头衔要走两个页面、还容易漏
        wx.showToast({ title: '已发布', icon: 'none' })
        this.setData({
          codeForm: { show: true, uses: '1', remark: '', submitting: false },
          codeResult: null
        })
      } else {
        wx.showToast({ title: '已保存', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 600)
      }
    } catch (err) {
      wx.hideLoading()
      this.setData({ saving: false })
      wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' })
    }
  },

  // ===== 发布后生成兑换码（2026-11-25d）=====
  noop() {},

  onCodeUsesInput(e) { this.setData({ 'codeForm.uses': e.detail.value }) },
  onCodeRemarkInput(e) { this.setData({ 'codeForm.remark': e.detail.value }) },

  // 头衔已经发布成功，「稍后」直接返回列表（不能留在这页反复点发布）
  closeCodeForm() {
    if (this.data.codeForm.submitting) return
    this.setData({ 'codeForm.show': false })
    wx.navigateBack()
  },

  async submitCode() {
    const form = this.data.codeForm
    if (form.submitting) return
    const id = Number(this.data.id)
    if (!id) {
      wx.showToast({ title: '头衔尚未保存，请重新发布', icon: 'none' })
      return
    }
    const uses = Math.min(Math.max(parseInt(form.uses, 10) || 1, 1), 100)
    this.setData({ 'codeForm.submitting': true })
    try {
      const d = await admin.createTitleCodes({ customTitleId: id, uses, remark: String(form.remark || '').trim() })
      const codes = (d && d.codes) || (d && d.code ? [d.code] : [])
      this.setData({
        'codeForm.submitting': false,
        'codeForm.show': false,
        codeResult: {
          code: codes[0] || '',
          maxUses: (d && d.maxUses) || uses,
          batchNo: (d && d.batchNo) || ''
        }
      })
    } catch (e) {
      this.setData({ 'codeForm.submitting': false })
    }
  },

  closeCodeResult() {
    this.setData({ codeResult: null })
    wx.navigateBack()
  },

  copyCode() {
    const code = this.data.codeResult && this.data.codeResult.code
    if (!code) return
    wx.setClipboardData({ data: String(code), success: () => wx.showToast({ title: '已复制', icon: 'none' }) })
  }
})
