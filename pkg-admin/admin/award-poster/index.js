// 摄影大赛 · 获奖公示海报（管理端）
// 结朿活动并结算后，运营可在后台「获奖名单 → 生成公示海报」进入本页：
// 用 canvas 绘制「活动标题 + 各奖项获奖作品 + 活动页小程序码」的竖版公示海报，可长按转发或保存到相册。
const admin = require('../../utils/admin')

// 画布逻辑尺寸（与海报页同款 2D canvas 绘制）
const W = 360
const CARD_X = 22
const CARD_W = W - CARD_X * 2
const CARD_PAD = 18
const CARD_Y = 164
const TAG_COLORS = { 1: '#e8a020', 2: '#315cff', 3: '#7d8aa0', 4: '#4a9e7a', 5: '#7a86b8' }

function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

function truncateText(ctx, text, maxWidth) {
  const s = String(text || '')
  if (ctx.measureText(s).width <= maxWidth) return s
  let out = s
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1)
  return out + '…'
}

// 按宽度折行：最多 maxLines 行，超出部分截断并加省略号
function wrapLines(ctx, text, maxWidth, maxLines) {
  const s = String(text || '').trim()
  if (!s) return []
  const lines = []
  let line = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (line && ctx.measureText(line + ch).width > maxWidth) {
      lines.push(line)
      if (lines.length >= maxLines) {
        let last = lines[maxLines - 1]
        while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1)
        lines[maxLines - 1] = last + '…'
        return lines
      }
      line = ch
    } else {
      line += ch
    }
  }
  if (line) {
    if (lines.length >= maxLines) {
      let last = lines[maxLines - 1]
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1)
      lines[maxLines - 1] = last + '…'
      return lines
    }
    lines.push(line)
  }
  return lines
}

Page({
  data: {
    generating: true,
    loadError: '',
    posterPath: '',
    saving: false,
    canvasWidth: W,
    canvasHeight: 700
  },

  onLoad(options) {
    this.setData({ contestId: Number(options && options.contestId) || 0 })
    this.generate()
  },

  retry() {
    if (this.data.generating) return
    this.generate()
  },

  generate() {
    this.setData({ generating: true, loadError: '', posterPath: '' })
    return admin.contestAwardPoster(this.data.contestId).then((res) => {
      const groups = ((res && res.groups) || []).filter((g) => g.items && g.items.length)
      if (!groups.length) {
        this.setData({ generating: false, loadError: '暂无获奖名单，请先结束活动并完成结算' })
        return null
      }
      return this.drawAll({
        contest: (res && res.contest) || {},
        groups,
        totalAwards: Number(res && res.totalAwards) || 0,
        qrDataUrl: (res && res.qrDataUrl) || ''
      })
    }).catch((err) => {
      this.setData({ generating: false, loadError: (err && err.message) || '生成失败，请重试' })
    })
  },

  drawAll(payload) {
    return new Promise((resolve) => {
      const query = wx.createSelectorQuery()
      query.select('#awardPosterCanvas').fields({ node: true, size: true }).exec(async (res) => {
        const canvas = res && res[0] && res[0].node
        if (!canvas) {
          this.setData({ generating: false, loadError: '画布初始化失败，请重试' })
          resolve()
          return
        }
        try {
          const sys = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync()
          const dpr = sys.pixelRatio || 2
          const ctx = canvas.getContext('2d')
          let qrImg = null
          if (payload.qrDataUrl) {
            try { qrImg = await this.loadImage(canvas, payload.qrDataUrl) } catch (e) { qrImg = null }
          }
          const layout = this.buildLayout(ctx, payload)
          const qrTop = CARD_Y + layout.cardH + 26
          const captionTop = qrImg ? qrTop + 96 + 14 : qrTop
          const footerTop = captionTop + 18 + 16
          const H = Math.ceil(footerTop + 18 + 28)

          canvas.width = Math.floor(W * dpr)
          canvas.height = Math.floor(H * dpr)
          ctx.scale(dpr, dpr)
          this.paint(ctx, payload, layout, { H, qrTop, captionTop, footerTop }, qrImg)

          this.setData({ canvasWidth: W, canvasHeight: H })
          wx.canvasToTempFilePath({
            canvas,
            destWidth: Math.floor(W * dpr),
            destHeight: Math.floor(H * dpr),
            success: (out) => {
              this.setData({ generating: false, posterPath: out.tempFilePath })
              resolve()
            },
            fail: () => {
              this.setData({ generating: false, loadError: '导出海报图片失败，请重试' })
              resolve()
            }
          })
        } catch (e) {
          this.setData({ generating: false, loadError: '海报绘制失败，请重试' })
          resolve()
        }
      })
    })
  },

  loadImage(canvas, src) {
    return new Promise((resolve, reject) => {
      const img = canvas.createImage()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image load error'))
      img.src = src
    })
  },

  // 先按逻辑坐标量出各奖项区块高度（不改画布尺寸），供绘制与算总高共用
  buildLayout(ctx, payload) {
    const innerW = CARD_W - CARD_PAD * 2
    const blocks = []
    let cursor = CARD_PAD
    payload.groups.forEach((g) => {
      ctx.font = 'bold 12px sans-serif'
      const tagText = String(g.name || '').trim() || '奖项'
      const tagW = Math.min(innerW, Math.ceil(ctx.measureText(tagText).width) + 18)
      ctx.font = '12px sans-serif'
      const prizeLines = wrapLines(ctx, g.prize || '', Math.max(40, innerW - tagW - 10), 2)
      const headerH = Math.max(22, prizeLines.length * 17)
      blocks.push({ type: 'group', group: g, tagText, tagW, prizeLines, y: cursor, height: headerH })
      cursor += headerH + 8
      const items = g.items || []
      if (Number(g.level) <= 3) {
        const maxShow = 3
        items.slice(0, maxShow).forEach((item) => {
          blocks.push({ type: 'item', item, y: cursor, height: 40 })
          cursor += 40
        })
        if (items.length > maxShow) {
          blocks.push({ type: 'more', text: '…等共 ' + items.length + ' 件获奖作品', y: cursor, height: 20 })
          cursor += 20
        }
      } else {
        blocks.push({ type: 'count', text: '共 ' + items.length + ' 件作品获奖', y: cursor, height: 20 })
        cursor += 20
      }
      cursor += 14
    })
    const cardH = Math.max(60, cursor - 14 + CARD_PAD)
    return { blocks, cardH }
  },

  paint(ctx, payload, layout, geo, qrImg) {
    const { H, qrTop, captionTop, footerTop } = geo
    const contest = payload.contest || {}
    const title = String(contest.title || '校园摄影大赛')
    const settledDate = String(contest.settledAt || '').slice(0, 10)

    // ===== 背景：蓝紫渐变 + 柔光装饰圆 =====
    const bg = ctx.createLinearGradient(0, 0, 0, H)
    bg.addColorStop(0, '#2f6bff')
    bg.addColorStop(1, '#6a5cff')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = 'rgba(255,255,255,0.10)'
    ;[[-30, 40, 120], [W - 20, 210, 140], [40, H - 60, 100]].forEach(([cx, cy, r]) => {
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.fill()
    })

    // ===== 顶部：标签 / 标题 / 副标题 =====
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 12px sans-serif'
    const pillText = '获奖公示'
    const pillW = Math.ceil(ctx.measureText(pillText).width) + 28
    this.roundRect(ctx, (W - pillW) / 2, 36, pillW, 24, 12)
    ctx.fillStyle = 'rgba(255,255,255,0.22)'
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(pillText, W / 2, 49)

    ctx.font = 'bold 26px sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(truncateText(ctx, title, W - 56), W / 2, 96)

    const subParts = ['共 ' + payload.totalAwards + ' 件获奖作品']
    if (settledDate) subParts.push(settledDate + ' 公示')
    ctx.font = '12px sans-serif'
    ctx.fillStyle = 'rgba(255,255,255,0.86)'
    ctx.fillText(truncateText(ctx, subParts.join(' · '), W - 56), W / 2, 128)

    // ===== 白色圆角卡片：各奖项获奖名单 =====
    ctx.save()
    ctx.shadowColor = 'rgba(12, 20, 56, 0.28)'
    ctx.shadowBlur = 18
    ctx.shadowOffsetY = 8
    this.roundRect(ctx, CARD_X, CARD_Y, CARD_W, layout.cardH, 18)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.restore()

    const innerX = CARD_X + CARD_PAD
    const innerW = CARD_W - CARD_PAD * 2
    layout.blocks.forEach((block) => {
      const y = CARD_Y + block.y
      if (block.type === 'group') {
        const color = TAG_COLORS[Number(block.group.level)] || '#315cff'
        this.roundRect(ctx, innerX, y, block.tagW, 22, 11)
        ctx.fillStyle = color
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.font = 'bold 12px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(block.tagText, innerX + block.tagW / 2, y + 11)
        ctx.textAlign = 'left'
        ctx.font = '12px sans-serif'
        ctx.fillStyle = '#2b3550'
        block.prizeLines.forEach((line, idx) => {
          ctx.fillText(line, innerX + block.tagW + 10, y + 11 + idx * 17)
        })
      } else if (block.type === 'item') {
        const it = block.item
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = 'bold 14px sans-serif'
        ctx.fillStyle = '#1a1a2e'
        ctx.fillText(truncateText(ctx, '《' + (it.title || '校园摄影作品') + '》', innerW), innerX, y + 10)
        ctx.font = '11px sans-serif'
        ctx.fillStyle = '#8a94a6'
        ctx.fillText(truncateText(ctx, 'No.' + padNo(it.entryNo) + ' · ' + (it.authorName || '参赛选手') + ' · ' + (it.voteCount || 0) + ' 票', innerW), innerX, y + 28)
      } else {
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = '11px sans-serif'
        ctx.fillStyle = '#8a94a6'
        ctx.fillText(truncateText(ctx, block.text, innerW), innerX, y + 10)
      }
    })

    // ===== 小程序码（有则画码，无则给文字指引） =====
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    if (qrImg) {
      const qrSize = 96
      const qx = (W - qrSize) / 2
      this.roundRect(ctx, qx - 5, qrTop - 5, qrSize + 10, qrSize + 10, 14)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.drawImage(qrImg, qx, qrTop, qrSize, qrSize)
    }
    ctx.font = '12px sans-serif'
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fillText('长按识别二维码查看完整获奖公示', W / 2, captionTop + 9)

    // ===== 页脚品牌 =====
    ctx.font = 'bold 13px sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(truncateText(ctx, '广轻工论坛 · ' + title, W - 40), W / 2, footerTop + 9)
  },

  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h - r)
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  },

  onSavePoster() {
    if (this.data.saving || !this.data.posterPath) return
    this.setData({ saving: true })
    wx.saveImageToPhotosAlbum({
      filePath: this.data.posterPath,
      success: () => {
        this.setData({ saving: false })
        wx.showToast({ title: '已保存到相册', icon: 'success' })
      },
      fail: (err) => {
        this.setData({ saving: false })
        if (err && err.errMsg && err.errMsg.indexOf('auth deny') >= 0) {
          wx.showModal({
            title: '提示',
            content: '需要您授权保存图片到相册',
            confirmText: '去设置',
            success: (res) => { if (res.confirm) wx.openSetting() }
          })
          return
        }
        if (err && err.errMsg && err.errMsg.indexOf('cancel') >= 0) return
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      }
    })
  }
})
