const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const root = path.join(__dirname, '..', '..')
const source = fs.readFileSync(path.join(root, 'utils', 'version-update.js'), 'utf8')

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

function loadUtility({ remoteVersion = '1.2.3', localVersion = '1.0.0', notes = [], releasedAt = '' } = {}) {
  let readyHandler = null
  let applyCalls = 0
  const storage = {
    token: 'test-token',
    userInfo: { id: 9 },
    'app_update_dismissed': '',
    'app_notes_seen': ''
  }
  const wxStub = {
    getStorageSync: (key) => storage[key],
    setStorageSync: (key, value) => { storage[key] = value },
    removeStorageSync: (key) => { delete storage[key] },
    showToast: () => {},
    getAccountInfoSync: () => ({ miniProgram: { version: localVersion } }),
    getUpdateManager: () => ({
      onUpdateReady: (fn) => { readyHandler = fn },
      onUpdateFailed: () => {},
      applyUpdate: () => { applyCalls += 1 }
    })
  }
  const sandbox = {
    module: { exports: {} },
    console,
    Promise,
    setTimeout,
    require: (name) => {
      if (name.endsWith('request')) {
        return { get: () => Promise.resolve({ version: remoteVersion, releasedAt, notes }) }
      }
      return {}
    },
    wx: wxStub
  }
  vm.runInNewContext(source, sandbox, { filename: 'utils/version-update.js' })
  return {
    util: sandbox.module.exports,
    storage,
    get readyHandler() { return readyHandler },
    get applyCalls() { return applyCalls }
  }
}

async function run() {
  const context = loadUtility()
  const prompts = []
  const shown = await context.util.checkForUpdate((info) => prompts.push(info))
  assert.strictEqual(shown, false, '更新包未下载完成时不得提示')
  assert.strictEqual(typeof context.readyHandler, 'function', '更新管理器事件应已注册')

  context.readyHandler()
  await sleep(0)
  assert.strictEqual(prompts.length, 1, '更新包 ready 后应提示一次')
  assert.strictEqual(prompts[0].latestVersion, '1.2.3')
  assert.strictEqual(prompts[0].localVersion, '1.0.0')

  context.util.restart()
  assert.strictEqual(context.applyCalls, 1, '确认后应调用 applyUpdate')

  context.util.markVersionDismissed(prompts[0].latestVersion)
  const secondPrompts = []
  await context.util.checkForUpdate((info) => secondPrompts.push(info))
  assert.strictEqual(secondPrompts.length, 0, '同一版本点击稍后后不得重复弹窗')

  const guest = loadUtility()
  guest.storage.token = ''
  const guestPrompts = []
  await guest.util.checkForUpdate((info) => guestPrompts.push(info))
  await sleep(0)
  assert.strictEqual(guestPrompts.length, 0, '未登录用户不得收到更新弹窗')

  await runNotesCases()

  console.log('PASS: 版本更新提醒机制')
}

// ===== 后台改了「更新说明」→ 也要弹一次（与「新包待重启」解耦）=====
async function runNotesCases() {
  const NOTES = ['新增：课程表支持单双周', '优化：首页加载更快']

  const ctx = loadUtility({ notes: NOTES, releasedAt: '2026-11-24' })
  const prompts = []
  const shown = await ctx.util.checkNotesUpdate((info) => prompts.push(info))
  assert.strictEqual(shown, true, '有未读的更新说明时应弹一次')
  assert.strictEqual(prompts.length, 1)
  assert.strictEqual(prompts[0].mode, 'notice', '说明弹窗必须是 notice 态（只有「我知道了」）')
  assert.deepStrictEqual(prompts[0].notes, NOTES)
  assert.ok(prompts[0].notesKey, '必须带内容指纹，供关闭时记录已读')

  // 同一会话内不重复弹
  const again = await ctx.util.checkNotesUpdate((info) => prompts.push(info))
  assert.strictEqual(again, false, '同一会话内不得重复弹')
  assert.strictEqual(prompts.length, 1)

  // 关闭后记录已读 → 新会话也不再弹
  ctx.util.markNotesSeen(prompts[0].notesKey)
  const ctx2 = loadUtility({ notes: NOTES, releasedAt: '2026-11-24' })
  ctx2.storage['app_notes_seen'] = ctx.storage['app_notes_seen']
  const p2 = []
  assert.strictEqual(await ctx2.util.checkNotesUpdate((info) => p2.push(info)), false, '看过同一版说明后不得重复弹')
  assert.strictEqual(p2.length, 0)

  // 后台改了文案（哪怕只改一个字）→ 指纹变 → 重新弹
  const changed = ['新增：课程表支持单双周', '优化：首页加载更快，图片更清晰']
  const ctx3 = loadUtility({ notes: changed, releasedAt: '2026-11-24' })
  ctx3.storage['app_notes_seen'] = ctx.storage['app_notes_seen']
  const p3 = []
  assert.strictEqual(await ctx3.util.checkNotesUpdate((info) => p3.push(info)), true, '说明内容变了要重新弹')
  assert.strictEqual(p3.length, 1)

  // 说明为空 → 不弹（避免「。」这类脏文案天天弹）
  const ctx4 = loadUtility({ notes: [] })
  const p4 = []
  assert.strictEqual(await ctx4.util.checkNotesUpdate((info) => p4.push(info)), false, '没有说明内容时不得弹')
  assert.strictEqual(p4.length, 0)

  // 只有标点（运营占位用的「。」）→ 视为空，不弹
  const ctx4b = loadUtility({ notes: ['。'] })
  const p4b = []
  assert.strictEqual(await ctx4b.util.checkNotesUpdate((info) => p4b.push(info)), false, '纯标点占位文案不得弹')
  assert.strictEqual(p4b.length, 0)

  // 未登录 → 不弹
  const guest = loadUtility({ notes: NOTES })
  guest.storage.token = ''
  const p5 = []
  assert.strictEqual(await guest.util.checkNotesUpdate((info) => p5.push(info)), false, '未登录不得收到说明弹窗')
  assert.strictEqual(p5.length, 0)

  // 指纹稳定性：同内容同发布日期必须同指纹（否则每次启动都弹）
  assert.strictEqual(
    ctx.util.notesFingerprint({ notes: NOTES, releasedAt: '2026-11-24' }),
    ctx3.util.notesFingerprint({ notes: NOTES, releasedAt: '2026-11-24' }),
    '相同内容必须得到相同指纹'
  )
  assert.notStrictEqual(
    ctx.util.notesFingerprint({ notes: NOTES, releasedAt: '2026-11-24' }),
    ctx3.util.notesFingerprint({ notes: changed, releasedAt: '2026-11-24' }),
    '内容变化必须改变指纹'
  )
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})



