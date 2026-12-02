/**
 * 经验上限行为回归（2026-11-27 视频复现）：
 *   1. once 动作（profile_complete）必须终身只发一次 —— 之前拿 undefined 的 dailyCap
 *      做比较，`count > undefined` 恒 false，头衔页每点一次都白拿 +20；
 *   2. 只改头衔/颜色/显示开关的 PUT /user/info 不得触发「首次完善资料」经验；
 *   3. 限定头衔的佩戴态必须有可见勾选标记，且切换后立即上屏。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MINI = path.join(ROOT, '..')
let testCount = 0
function check(fn, message) {
  fn()
  testCount++
  console.log('PASS:', message)
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }
function readMini(rel) { return fs.readFileSync(path.join(MINI, rel), 'utf8') }

async function main() {
  // ===== 行为级：用假池直接喂 awardExp =====
  const poolPath = require.resolve('../config/pool')
  const wsPath = require.resolve('../ws/wsServer')
  const counters = new Map()
  const expById = new Map([[7, 0]])

  const pool = {
    query(sql, params) {
      const key = String(params && params[0]) + '|' + String(params && params[1]) + '|' + String(params && params[2])
      if (/INSERT INTO exp_daily/.test(sql)) {
        counters.set(key, (counters.get(key) || 0) + 1)
        return [{ affectedRows: 1 }, []]
      }
      if (/SELECT count FROM exp_daily/.test(sql)) {
        return [[{ count: counters.get(key) || 0 }], []]
      }
      if (/SELECT exp FROM sys_user/.test(sql)) {
        return [[{ exp: expById.get(params[0]) || 0 }], []]
      }
      if (/UPDATE sys_user SET exp = exp/.test(sql)) {
        expById.set(params[1], (expById.get(params[1]) || 0) + params[0])
        return [{ affectedRows: 1 }, []]
      }
      throw new Error('unexpected SQL: ' + sql)
    }
  }
  require.cache[poolPath] = { id: poolPath, filename: poolPath, loaded: true, exports: pool }
  require.cache[wsPath] = { id: wsPath, filename: wsPath, loaded: true, exports: { sendToUser() {} } }
  const svcPath = require.resolve('../services/expService')
  delete require.cache[svcPath]
  const svc = require(svcPath)

  const first = await svc.awardExp(7, 'profile_complete')
  const second = await svc.awardExp(7, 'profile_complete')
  check(() => {
    assert.strictEqual(first.awarded, true, '首次完善资料应发经验')
    assert.strictEqual(first.expGained, 20)
    assert.strictEqual(second.awarded, false, '第二次不能再领「终身一次」经验')
    assert.strictEqual(expById.get(7), 20, '总经验只能增加一次')
  }, 'B1. once 动作终身只发一次（行为级）')

  for (let i = 0; i < 6; i++) await svc.awardExp(8, 'post_create')
  check(() => {
    assert.strictEqual(expById.get(8), 50, 'post_create 每日 5 次 × 10 经验，第 6 次不发')
  }, 'B2. 普通动作仍按 dailyCap 发放，上限后不再发')

  // ===== 接线：资料经验只在「从未完整变完整」那一刻触发 =====
  check(() => {
    const user = read('controllers/userController.js')
    const body = user.slice(user.indexOf('exports.updateInfo'))
    assert.ok(/function profileCompleted\(row\)/.test(user), '资料完整性判定抽成函数')
    assert.ok(/row\.avatar_url && row\.campus && row\.nick_name/.test(user), '头像/昵称/校区齐全才算完整')
    assert.ok(/profileFieldsTouched && !profileCompleted\(beforeProfile\)/.test(body), '只在首次补齐资料时进入发奖分支')
    assert.ok(/if \(profileFieldsTouched[\s\S]*?awardExp\(req\.userId, "profile_complete"\)/.test(body), '发奖必须被首次补齐守卫包住')
    assert.strictEqual((body.match(/awardExp\(/g) || []).length, 1, 'updateInfo 里只能有这一处经验发放')
  }, 'C1. /user/info 改头衔不再重复触发完善资料经验')

  // ===== 端上：限定头衔佩戴态可见 + 立即上屏 =====
  check(() => {
    const wxss = readMini('pkg-user/pages/exp-level/index.wxss')
    const js = readMini('pkg-user/pages/exp-level/index.js')
    const body = js.slice(js.indexOf('onCustomTitleTap'))
    assert.ok(/\.ct-chip \{[^}]*position: relative/.test(wxss), '限定头衔芯片需定位上下文才能挂勾选')
    assert.ok(/\.ct-chip\.worn::after[\s\S]{0,260}content: '✓'/.test(wxss), '佩戴态必须有可见勾选标记')
    assert.ok(/customTitles: this\.data\.customTitles\.map/.test(body), '切换后先就地更新佩戴态')
  }, 'D1. 限定头衔佩戴态可见且即时刷新')

  console.log('ALL PASS (' + testCount + ')')
}

main().catch((err) => { console.error(err); process.exit(1) })
