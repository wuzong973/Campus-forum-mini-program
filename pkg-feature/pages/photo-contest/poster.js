const api = require('../../../utils/api')
const { runPullDownRefresh } = require('../../../utils/refresh')

// 参赛号展示：1 → 001
function padNo(n) {
  const s = String(Number(n) || 0)
  return s.length >= 3 ? s : ('000' + s).slice(-3)
}

Page({
  data: {
    entryId: 0,
    entry: null,
    contest: null,
    noText: '',
    posterTempPath: '',
    generating: true,
    loadError: '',
    canvasWidth: 0,
    canvasHeight: 0,
    // 预览区尺寸：按窗口可用空间等比缩放，整张海报一屏完整显示（不裁切、不挡住底部操作按钮）
    previewW: 0,
    previewH: 0
  },

  onLoad(options) {
    const entryId = parseInt(options && options.id, 10)
    if (!entryId) {
      wx.showToast({ title: '参数错误', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 1500)
      return
    }
    const sysInfo = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const dpr = sysInfo.pixelRatio || 2
    const canvasWidth = Math.floor(sysInfo.windowWidth * 0.86)
    const canvasHeight = Math.floor(canvasWidth * 1.72)
    this._winW = sysInfo.windowWidth || 375
    this._winH = sysInfo.windowHeight || 667
    this.setData({ entryId, canvasWidth, canvasHeight })
    this._dpr = dpr
    this.loadEntry(entryId)
  },

  // 预览图等比缩放：宽度不超过页面内容宽、高度留出底部提示与按钮，整张海报完整可见
  computePreviewSize(canvasW, canvasH) {
    const winW = this._winW || 375
    const winH = this._winH || 667
    const sidePad = 24
    const verticalReserve = 140
    const maxW = Math.max(160, winW - sidePad)
    const maxH = Math.max(220, winH - verticalReserve)
    const scale = Math.min(maxW / canvasW, maxH / canvasH)
    return {
      w: Math.max(120, Math.floor(canvasW * scale)),
      h: Math.max(120, Math.floor(canvasH * scale))
    }
  },

  loadEntry(entryId) {
    this.setData({ generating: true, loadError: '' })
    return api.getContestEntry(entryId).then((res) => {
      const entry = (res && res.entry) || null
      const contest = (res && res.contest) || null
      if (!entry) {
        this.fail('作品不存在或已被删除')
        return
      }
      this.setData({ entry, contest, noText: padNo(entry.entryNo) })
      // 顶部 = 转发者（当前登录用户，无登录缓存时回落为作品作者）；中间副信息 = 原作者参赛昵称
      const app = getApp()
      const userInfo = ((app && app.globalData) || {}).userInfo || {}
      let cached = {}
      try { cached = wx.getStorageSync('userInfo') || {} } catch (e) { cached = {} }
      this._shareUser = {
        nickName: String(userInfo.nickName || cached.nickName || '').trim(),
        avatarUrl: userInfo.avatarUrl || cached.avatarUrl || ''
      }
      return this.prepareAssets(entry).then(() => this.generatePoster(entry, contest, Number(res.liveRank) || 0))
    }).catch((error) => {
      console.warn('[contest-poster] 加载失败:', error && error.message)
      this.fail('海报生成失败，请重试')
    })
  },

  fail(message) {
    this.setData({ generating: false, loadError: message })
    wx.showToast({ title: message, icon: 'none' })
  },

  retry() {
    if (!this.data.entryId) return
    this.loadEntry(this.data.entryId)
  },

  // 远程图片先下载为本地临时文件；包内资源读成 base64（canvas 2d 不能直接画网络图/包内图）
  downloadImage(url) {
    if (!url) return Promise.resolve('')
    if (/^https?:\/\//i.test(url)) {
      return new Promise((resolve) => {
        wx.downloadFile({
          url,
          success: (res) => resolve(res.statusCode === 200 ? res.tempFilePath : ''),
          fail: () => resolve('')
        })
      })
    }
    if (/^(wxfile:|http:\/\/tmp\/|\/tmp\/|\/var\/)/i.test(url)) return Promise.resolve(url)
    return new Promise((resolve) => {
      wx.getFileSystemManager().readFile({
        filePath: url,
        encoding: 'base64',
        success: (res) => {
          const ext = (url.split('.').pop() || 'png').toLowerCase()
          const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/' + ext
          resolve('data:' + mime + ';base64,' + res.data)
        },
        fail: () => resolve('')
      })
    })
  },

  prepareAssets(entry) {
    const tasks = []
    this._avatarPath = ''
    this._authorAvatarPath = ''
    this._coverPath = ''
    this._qrTempPath = ''
    const author = entry.author || {}
    // 顶部头像用转发者头像；无登录缓存时回落原作者头像
    const shareAvatar = (this._shareUser && this._shareUser.avatarUrl) || author.avatarUrl || ''
    const shareTask = this.downloadImage(shareAvatar).then((p) => { this._avatarPath = p; return p })
    tasks.push(shareTask)
    // 中间副信息行：原作者头像（与顶部转发者头像分开，同源时复用下载结果）
    const authorAvatar = author.avatarUrl || ''
    if (authorAvatar && authorAvatar === shareAvatar) {
      tasks.push(shareTask.then((p) => { this._authorAvatarPath = p }))
    } else {
      tasks.push(this.downloadImage(authorAvatar).then((p) => { this._authorAvatarPath = p }))
    }
    tasks.push(this.downloadImage(entry.imageUrl || '').then((p) => { this._coverPath = p }))
    // 小程序码：直达作品详情（扫码进入投票页），失败时绘制占位样式
    tasks.push(
      api.getContestEntryWxacode(entry.id).then((res) => {
        const url = res && res.url
        if (!url) return
        if (/^data:image\//i.test(url)) {
          this._qrTempPath = url
          return
        }
        return this.downloadImage(url).then((path) => { if (path) this._qrTempPath = path })
      }).catch(() => {})
    )
    return Promise.all(tasks)
  },

  loadCanvasImage(canvas, src) {
    return new Promise((resolve) => {
      if (!src) return resolve(null)
      try {
        const img = canvas.createImage()
        img.onload = () => resolve(img)
        img.onerror = () => resolve(null)
        img.src = src
      } catch (e) {
        resolve(null)
      }
    })
  },

  generatePoster(entry, contest, liveRank) {
    const query = wx.createSelectorQuery()
    query.select('#posterCanvas')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) {
          this.fail('海报生成失败，请重试')
          return
        }
        const canvas = res[0].node
        Promise.all([
          this.loadCanvasImage(canvas, this._avatarPath),
          this.loadCanvasImage(canvas, this._coverPath),
          this.loadCanvasImage(canvas, this._qrTempPath),
          this.loadCanvasImage(canvas, this._authorAvatarPath)
        ]).then((imgs) => {
          this.drawPoster(canvas, entry, contest, this.data.canvasWidth, this._dpr, {
            avatarImg: imgs[0],
            coverImg: imgs[1],
            qrImg: imgs[2],
            authorAvatarImg: imgs[3]
          }, liveRank)
        }).catch((error) => {
          console.warn('[contest-poster] 绘制失败:', error && error.message)
          this.fail('海报生成失败，请重试')
        })
      })
  },

  drawPoster(canvas, entry, contest, W, dpr, assets, liveRank) {
    const cardX = Math.round(W * 0.045)
    const cardW = W - cardX * 2
    const pad = 12
    const innerW = cardW - pad * 2
    const qrSize = Math.round(W * 0.30)
    const cardY = Math.round(W * 0.32)
    // 作品图片：正方形（1:1）并左右贴合卡片边缘（宽度 = 卡片宽度，cover 居中裁剪不变形）
    const imgW = cardW
    const imgH = cardW
    // 票数 / 排名胶囊：比原版多一行动态信息（statsH + 12 间距）
    const statsH = Math.round(W * 0.085)
    // 图片与卡片顶部齐平（无顶部内边距），文字区底部保留 pad
    const cardH = imgH + 14 + 24 + 20 + 16 + statsH + 12 + 14 + qrSize + 12 + 16 + 20 + 36 + pad
    const H = cardY + cardH + Math.round(W * 0.12)
    const preview = this.computePreviewSize(W, H)
    this.setData({ canvasHeight: H, previewW: preview.w, previewH: preview.h })

    canvas.width = W * dpr
    canvas.height = H * dpr
    const c = canvas.getContext('2d')
    c.scale(dpr, dpr)

    // ===== 蓝色背景 =====
    const bg = c.createLinearGradient(0, 0, 0, H)
    bg.addColorStop(0, '#4ea8ff')
    bg.addColorStop(1, '#2f7bff')
    c.fillStyle = bg
    c.fillRect(0, 0, W, H)

    // ===== 顶部：转发者头像 + 转发者昵称 + 邀请文案 =====
    const author = entry.author || {}
    const shareName = String((this._shareUser && this._shareUser.nickName) || author.displayName || author.nickName || '参赛选手').trim() || '参赛选手'
    const avatarSize = Math.round(W * 0.155)
    // 顶部头像与文字左移，左边缘对齐作品图片左边缘（图片贴合卡片左边缘 cardX）
    const avatarX = cardX
    const avatarY = Math.round(W * 0.11)
    const avatarCx = avatarX + avatarSize / 2
    const avatarCy = avatarY + avatarSize / 2
    c.save()
    c.beginPath()
    c.arc(avatarCx, avatarCy, avatarSize / 2 + 2, 0, Math.PI * 2)
    c.fillStyle = '#ffffff'
    c.fill()
    c.beginPath()
    c.arc(avatarCx, avatarCy, avatarSize / 2, 0, Math.PI * 2)
    c.closePath()
    c.clip()
    if (assets.avatarImg) {
      c.drawImage(assets.avatarImg, avatarX, avatarY, avatarSize, avatarSize)
    } else {
      c.fillStyle = '#E5E7EB'
      c.fillRect(avatarX, avatarY, avatarSize, avatarSize)
      c.fillStyle = '#7a869a'
      c.font = 'bold ' + Math.round(avatarSize * 0.42) + 'px sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(String(shareName || '参赛选手').slice(0, 1), avatarCx, avatarCy + 1)
    }
    c.restore()

    const inviteX = avatarX + avatarSize + Math.round(W * 0.045)
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    c.fillStyle = '#ffffff'
    const inviteFont = 'bold ' + Math.round(W * 0.058) + 'px sans-serif'
    c.font = inviteFont
    const inviteText = this.truncateText(c, shareName + ' 想邀请你投票', W - inviteX - Math.round(W * 0.04), inviteFont)
    c.fillText(inviteText, inviteX, avatarCy - Math.round(W * 0.025))
    c.fillStyle = 'rgba(255,255,255,0.88)'
    c.font = Math.round(W * 0.037) + 'px sans-serif'
    c.fillText(String((contest && contest.title) || '校园摄影大赛'), inviteX, avatarCy + Math.round(W * 0.035))

    // ===== 白色票券卡片 =====
    this.roundRect(c, cardX, cardY, cardW, cardH, 18)
    c.fillStyle = '#ffffff'
    c.fill()
    // 两侧票券缺口（落在图片下方的虚线分隔线上，不压到作品图片）
    const notchY = cardY + imgH + 14 + 24 + 36 + statsH + 12
    c.fillStyle = '#3b8bff'
    ;[cardX, cardX + cardW].forEach((nx) => {
      c.beginPath()
      c.arc(nx, notchY, 8, 0, Math.PI * 2)
      c.fill()
    })

    // 图片顶部与卡片顶部齐平（无顶部内边距）
    let y = cardY

    // --- 作品图片（正方形 1:1，左右贴合卡片边缘；cover 居中裁剪，顶部圆角贴合卡片）---
    const imgX = cardX
    const imgLeft = imgX
    if (assets.coverImg) {
      c.save()
      this.topRoundRect(c, imgX, y, imgW, imgH, 18)
      c.clip()
      c.fillStyle = '#f3f5f9'
      c.fillRect(imgX, y, imgW, imgH)
      const sw = assets.coverImg.width || 0
      const sh = assets.coverImg.height || 0
      if (sw > 0 && sh > 0) {
        const side = Math.min(sw, sh)
        const sx = Math.round((sw - side) / 2)
        const sy = Math.round((sh - side) / 2)
        c.drawImage(assets.coverImg, sx, sy, side, side, imgX, y, imgW, imgH)
      } else {
        c.drawImage(assets.coverImg, imgX, y, imgW, imgH)
      }
      c.restore()
    } else {
      this.topRoundRect(c, imgX, y, imgW, imgH, 18)
      c.fillStyle = '#eef1f5'
      c.fill()
      c.fillStyle = '#9aa6b8'
      c.font = Math.round(W * 0.04) + 'px sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('校园摄影作品', W / 2, y + imgH / 2)
    }
    // --- 作品序号角标（图片左上角，明确展示 No.001）---
    c.font = 'bold ' + Math.round(W * 0.032) + 'px sans-serif'
    const noBadge = '作品序号 No.' + this.data.noText
    const badgeW = Math.round(c.measureText(noBadge).width + W * 0.05)
    const badgeH = Math.round(W * 0.072)
    this.roundRect(c, imgLeft + 12, y + 12, badgeW, badgeH, badgeH / 2)
    c.fillStyle = 'rgba(15, 23, 42, 0.62)'
    c.fill()
    c.fillStyle = '#ffffff'
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    c.fillText(noBadge, imgLeft + 12 + Math.round(W * 0.025), y + 12 + badgeH / 2 + 1)
    y += imgH + 14

    // --- 作品标题（粉蓝渐变字）---
    const title = String(entry.title || '校园摄影作品').trim()
    const titleText = '《' + this.truncateText(c, title, innerW - 8, 'bold ' + Math.round(W * 0.055) + 'px sans-serif', '》') + '》'
    c.font = 'bold ' + Math.round(W * 0.055) + 'px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'top'
    const titleGrad = c.createLinearGradient(W / 2 - innerW / 2, 0, W / 2 + innerW / 2, 0)
    titleGrad.addColorStop(0, '#ff5fa2')
    titleGrad.addColorStop(1, '#3f7bff')
    c.fillStyle = titleGrad
    c.fillText(titleText, W / 2, y)
    y += 24

    // --- 副信息：参赛号 · 原作者头像 + 原作者参赛昵称 · 邀你投票（头像紧挨昵称左侧）---
    const nick = String(author.displayName || author.nickName || '参赛选手')
    const subFont = Math.round(W * 0.035) + 'px sans-serif'
    const subAvatar = Math.round(W * 0.052)
    const subGap = Math.round(W * 0.014)
    const subLineH = 20
    c.font = subFont
    const subPrefix = 'No.' + this.data.noText + ' · '
    const subSuffix = ' · 邀你投票'
    const prefixW = c.measureText(subPrefix).width
    const suffixW = c.measureText(subSuffix).width
    const nickMaxW = Math.max(20, innerW - subAvatar - subGap - prefixW - suffixW)
    const nickShown = this.truncateText(c, nick, nickMaxW, subFont)
    const nickW = c.measureText(nickShown).width
    const subTotalW = prefixW + subAvatar + subGap + nickW + suffixW
    const subStartX = Math.max(cardX + pad, Math.round((W - subTotalW) / 2))
    const subCy = y + Math.round(subLineH / 2)
    // 参赛号前缀
    c.fillStyle = '#8a94a6'
    c.font = subFont
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    c.fillText(subPrefix, subStartX, subCy + 1)
    // 原作者头像（小圆，无图时以昵称首字兜底），位于昵称左侧
    const subAvatarX = subStartX + prefixW
    c.save()
    c.beginPath()
    c.arc(subAvatarX + subAvatar / 2, subCy, subAvatar / 2, 0, Math.PI * 2)
    c.closePath()
    c.clip()
    if (assets.authorAvatarImg) {
      c.drawImage(assets.authorAvatarImg, subAvatarX, subCy - subAvatar / 2, subAvatar, subAvatar)
    } else {
      c.fillStyle = '#E5E7EB'
      c.fillRect(subAvatarX, subCy - subAvatar / 2, subAvatar, subAvatar)
      c.fillStyle = '#7a869a'
      c.font = 'bold ' + Math.round(subAvatar * 0.55) + 'px sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(nickShown.slice(0, 1), subAvatarX + subAvatar / 2, subCy + 1)
    }
    c.restore()
    // 原作者昵称 + 后缀（头像右侧）
    c.fillStyle = '#8a94a6'
    c.font = subFont
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    const nickX = subAvatarX + subAvatar + subGap
    c.fillText(nickShown, nickX, subCy + 1)
    c.fillText(subSuffix, nickX + nickW, subCy + 1)
    y += subLineH + 16

    // --- 动态信息：当前票数 / 排名（或获奖名次），拉票更有说服力 ---
    const voteCount = Number(entry.voteCount) || 0
    let statsText = '当前 0 票 · 期待你的一票'
    if (entry.awardText) {
      statsText = entry.awardText + ' · 共 ' + voteCount + ' 票'
    } else if (voteCount > 0) {
      statsText = '当前 ' + voteCount + ' 票' + (Number(liveRank) > 0 ? ' · 暂列第 ' + Number(liveRank) + ' 名' : '')
    }
    const statsFont = 'bold ' + Math.round(W * 0.036) + 'px sans-serif'
    const statsShown = this.truncateText(c, statsText, innerW - Math.round(W * 0.06), statsFont)
    c.font = statsFont
    const statsW = Math.min(innerW, Math.round(c.measureText(statsShown).width + W * 0.09))
    const statsX = Math.round((W - statsW) / 2)
    const statsGrad = c.createLinearGradient(statsX, 0, statsX + statsW, 0)
    statsGrad.addColorStop(0, '#ffe8f3')
    statsGrad.addColorStop(1, '#e8efff')
    this.roundRect(c, statsX, y, statsW, statsH, statsH / 2)
    c.fillStyle = statsGrad
    c.fill()
    c.fillStyle = '#2e6bff'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(statsShown, W / 2, y + statsH / 2 + 1)
    y += statsH + 12

    // --- 虚线分隔 ---
    c.save()
    c.setLineDash([4, 3])
    c.strokeStyle = '#dbe3ef'
    c.lineWidth = 1
    c.beginPath()
    c.moveTo(cardX + pad, y)
    c.lineTo(cardX + pad + innerW, y)
    c.stroke()
    c.restore()
    y += 14

    // --- 小程序码 ---
    const qrX = Math.round((W - qrSize) / 2)
    this.roundRect(c, qrX, y, qrSize, qrSize, 10)
    c.fillStyle = '#ffffff'
    c.fill()
    c.strokeStyle = '#e8eef7'
    c.lineWidth = 1
    c.stroke()
    if (assets.qrImg) {
      c.drawImage(assets.qrImg, qrX + 4, y + 4, qrSize - 8, qrSize - 8)
    } else {
      c.fillStyle = '#f3f6fb'
      this.roundRect(c, qrX + 4, y + 4, qrSize - 8, qrSize - 8, 6)
      c.fill()
      c.fillStyle = '#9aa6b8'
      c.font = Math.round(W * 0.034) + 'px sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('小程序码', W / 2, y + qrSize / 2)
    }
    y += qrSize + 12

    // --- 长按识别提示 ---
    c.fillStyle = '#9aa6b8'
    c.font = Math.round(W * 0.034) + 'px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'top'
    c.fillText('长按识别二维码', W / 2, y)
    y += 16 + 20

    // --- 按钮：帮我投票 ---
    const btnW = Math.round(W * 0.36)
    const btnH = 36
    const btnX = Math.round((W - btnW) / 2)
    const btnGrad = c.createLinearGradient(btnX, 0, btnX + btnW, 0)
    btnGrad.addColorStop(0, '#ff5fa2')
    btnGrad.addColorStop(1, '#4b8dff')
    this.roundRect(c, btnX, y, btnW, btnH, btnH / 2)
    c.fillStyle = btnGrad
    c.fill()
    c.fillStyle = '#ffffff'
    c.font = 'bold ' + Math.round(W * 0.045) + 'px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('帮我投票', W / 2, y + btnH / 2 + 1)

    // --- 底部品牌 ---
    c.fillStyle = 'rgba(255,255,255,0.92)'
    c.font = 'bold ' + Math.round(W * 0.038) + 'px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('广轻工论坛 · 校园摄影大赛', W / 2, cardY + cardH + Math.round(W * 0.075))

    setTimeout(() => this.exportCanvas(canvas, W, H, dpr), 120)
  },

  exportCanvas(canvas, W, H, dpr) {
    wx.canvasToTempFilePath({
      canvas,
      x: 0,
      y: 0,
      width: W,
      height: H,
      destWidth: W * dpr,
      destHeight: H * dpr,
      quality: 1,
      success: (res) => {
        this.setData({ posterTempPath: res.tempFilePath, generating: false })
      },
      fail: () => {
        this.fail('海报生成失败，请重试')
      }
    })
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

  // 仅顶部两个圆角的矩形：海报作品图左右贴边，顶部圆角贴合卡片、底部直角衔接文字区
  topRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h)
    ctx.lineTo(x, y + h)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  },

  truncateText(ctx, text, maxWidth, font, suffix) {
    const tail = suffix || '…'
    if (font) ctx.font = font
    if (ctx.measureText(text).width <= maxWidth) return text
    let result = ''
    for (let i = 0; i < text.length; i++) {
      const test = result + text[i]
      if (ctx.measureText(test + tail).width > maxWidth) break
      result = test
    }
    return result + tail
  },

  // 点击海报放大预览：与微信原生图片查看器样式保持一致（纯黑背景 + 顶部「1/1」计数 + 整图居中完整显示），
  // 支持双指缩放、左右滑动切换，长按可保存 / 识别二维码
  onPreviewPoster() {
    if (!this.data.posterTempPath) return
    wx.previewImage({
      current: this.data.posterTempPath,
      urls: [this.data.posterTempPath],
      showmenu: true
    })
  },

  onSaveToAlbum() {
    if (!this.data.posterTempPath) return
    wx.saveImageToPhotosAlbum({
      filePath: this.data.posterTempPath,
      success: () => {
        wx.showToast({ title: '已保存到相册', icon: 'success' })
      },
      fail: (err) => {
        if (err.errMsg && err.errMsg.includes('auth deny')) {
          wx.showModal({
            title: '提示',
            content: '需要您授权保存图片到相册',
            confirmText: '去设置',
            success: (res) => { if (res.confirm) wx.openSetting() }
          })
        } else {
          wx.showToast({ title: '保存失败', icon: 'none' })
        }
      }
    })
  },

  onSharePosterImage() {
    if (!this.data.posterTempPath) return
    if (!wx.showShareImageMenu) {
      wx.showToast({ title: '微信版本过低，请先保存到相册再分享', icon: 'none' })
      return
    }
    wx.showShareImageMenu({
      path: this.data.posterTempPath,
      fail: (e) => {
        if (String((e && e.errMsg) || '').indexOf('cancel') > -1) return
        wx.showToast({ title: '分享失败，可先保存到相册', icon: 'none' })
      }
    })
  },

  onShareAppMessage() {
    const entry = this.data.entry
    const share = {
      title: entry ? ('No.' + this.data.noText + ' ' + (entry.title || '校园摄影作品') + '，快来帮我投票') : '校园摄影大赛',
      path: '/pkg-feature/pages/photo-contest/detail?id=' + (entry ? entry.id : '')
    }
    if (this.data.posterTempPath) share.imageUrl = this.data.posterTempPath
    return share
  },

  onPullDownRefresh() {
    runPullDownRefresh(this, () => this.loadEntry(this.data.entryId))
  }
})
