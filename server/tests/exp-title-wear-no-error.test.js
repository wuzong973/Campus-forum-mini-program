const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const flush = () => new Promise((resolve) => setImmediate(resolve))

async function exerciseWear(method, event) {
  const toasts = []
  const app = { globalData: { token: 'token', userInfo: { id: 7, level: 7 } } }
  const request = {
    put: () => Promise.resolve({}),
    get: () => Promise.resolve({})
  }
  const wx = {
    showToast: (options) => toasts.push(options.title),
    setStorageSync() {},
    removeStorageSync() {}
  }
  const avatar = {
    getDefaultProfile: () => ({ avatarUrl: '', nickName: '' }),
    isStoredAvatar: () => false,
    normalizeLegacyAvatar: (value) => value || '',
    isDefaultName: () => false
  }
  const authSandbox = {
    module: { exports: {} },
    exports: {},
    console,
    Promise,
    getApp: () => app,
    wx,
    require(name) {
      const modules = {
        './request': request,
        './level-up': { note() {} },
        './login-expiry': { recordActiveTime() {} },
        './syncQueue': { queueProfile() {} },
        './avatar': avatar,
        './token': { isTokenExpired: () => false }
      }
      return modules[name] || {}
    }
  }
  vm.runInNewContext(read('utils/auth.js'), authSandbox, { filename: 'utils/auth.js' })

  let definition
  const pageSandbox = {
    console,
    Promise,
    getApp: () => app,
    wx,
    Page(config) { definition = config },
    require(name) {
      if (name === '../../../utils/request') return request
      if (name === '../../../utils/auth') return authSandbox.module.exports
      if (name === '../../../utils/title-meta') return require(path.join(ROOT, 'utils/title-meta.js'))
      throw new Error('unexpected require: ' + name)
    }
  }
  vm.runInNewContext(read('pkg-user/pages/exp-level/index.js'), pageSandbox, { filename: 'pkg-user/pages/exp-level/index.js' })

  const page = Object.assign({}, definition)
  page.data = JSON.parse(JSON.stringify(definition.data))
  page.setData = function (patch) { Object.assign(this.data, patch) }
  page.data.detail = { level: 7, extraTitleLevels: [] }
  page.data.titles = [{ level: 7, title: '小有名气', unlocked: true, worn: false }]
  page.data.customTitles = [{ id: 9, name: '开服玩家', main: '', sub: '', style: 2, gradient: '', worn: false }]

  page[method](event)
  await flush()
  return toasts
}

async function main() {
  const titleToasts = await exerciseWear('onTitleTap', { currentTarget: { dataset: { level: 7 } } })
  assert.deepStrictEqual(titleToasts, ['已佩戴「小有名气」'], '佩戴等级头衔成功后只能提示成功，不能追加 undefined 报错')

  const customToasts = await exerciseWear('onCustomTitleTap', { currentTarget: { dataset: { id: 9 } } })
  assert.deepStrictEqual(customToasts, ['已佩戴「开服玩家」'], '佩戴限定头衔成功后只能提示成功，不能追加 undefined 报错')

  console.log('exp-title-wear-no-error: 全部通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
