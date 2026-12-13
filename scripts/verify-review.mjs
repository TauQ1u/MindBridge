// Run after npm run build:pages, or pass --api after npm run build.
// Both paths use isolated review state.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { randomBytes, scryptSync } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { preview } from 'vite'
import { once } from 'node:events'

const api = process.argv.includes('--api')
const user = api ? 'researcher' : process.env.VITE_DEMO_USERNAME || 'admin'
const password = api ? randomBytes(12).toString('hex') : process.env.DEMO_PASSWORD || 'MindBridge@2026'
await mkdir('verify-shots', { recursive: true })
const site = api
  ? createServer().listen(0, '127.0.0.1')
  : (await preview({ preview: { host: '127.0.0.1', port: 0 } })).httpServer
if (!site.listening) await once(site, 'listening')
const port = site.address().port
let backend, browser, page
try {
  if (api) {
    await new Promise(resolve => site.close(resolve))
    const salt = randomBytes(16).toString('hex')
    const digest = scryptSync(password, salt, 64).toString('hex')
    backend = spawn(process.execPath, ['server/index.mjs'], { windowsHide: true, env: {
      ...process.env, PORT: String(port), MINDBRIDGE_ADMIN_USER: user,
      MINDBRIDGE_ADMIN_PASSWORD_HASH: `scrypt$16384$8$1$${salt}$${digest}`,
      MINDBRIDGE_STATE_ROOT: await mkdtemp('verify-shots/state-'),
    } })
    await once(backend.stdout, 'data')
  }
  browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, headless: true, args: ['--enable-unsafe-swiftshader'] })
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', e => { console.log(e.message); errors.push(e.message) })
  page.setDefaultTimeout(18000)
  const button = name => page.getByRole('button', { name, exact: true })
  const shot = name => page.screenshot({ path: `verify-shots/${name}.png` })
  const jump = async time => {
    const field = page.locator('.tl-jump input')
    await field.fill(time)
    await field.press('Enter')
  }
  await page.goto(`http://127.0.0.1:${port}/#/mpfc`)
  await page.locator('[autocomplete=username]').fill(user)
  await page.locator('[autocomplete=current-password]').fill(password)
  await page.locator('.login-submit').click()
  await page.locator('.rail-add').waitFor()
  const begin = async name => {
    await page.locator('.rail-add').click()
    const card = page.locator('.picker .card').filter({ hasText: name })
    if (name === '健康') {
      await card.getByText('复核规则').click()
      await button('保存规则').click()
    }
    await card.getByText('开始处理').click()
    await page.locator('.stage__action').click()
    await page.locator('.queue-item').first().waitFor()
    console.log(name, await page.locator('.queue-head b').innerText())
    assert.ok(await page.locator('.rev__nav button').last().isDisabled())
  }
  const finish = async () => {
    await button('确认定稿并进入工作区').click()
    await page.locator('.plane circle').first().waitFor()
    assert.equal(await page.locator('.plane circle').count(), 117)
  }
  await begin('健康')
  if (api) {
    await page.route('**/api/reviews', route => route.fulfill({ status: 500 }), { times: 1 })
    await button('采用神经').click()
    await page.locator('.failure').waitFor()
    assert.equal(await page.locator('.saved-msg').count(), 0)
    assert.ok(await button('确认定稿并进入工作区').isDisabled())
  }
  await button('采用神经').click()
  await page.locator('.saved-msg').filter({ hasText: 'quiet_wake' }).waitFor()
  if (api) {
    await page.route('**/review/finalize', route => route.fulfill({ status: 409 }), { times: 1 })
    await button('确认定稿并进入工作区').click()
    await page.locator('.failure').waitFor()
    assert.ok(page.url().endsWith('#/review'))
    await button('重试定稿').click()
    await page.locator('.plane circle').first().waitFor()
  } else await finish()
  await jump('82.16')
  await page.locator('.state-card').filter({ hasText: 'quiet_wake' }).waitFor()
  await page.waitForFunction(() => {
    const video = document.querySelector('.video-stage video')
    return video && video.readyState >= 2 && Math.abs(video.currentTime - 1232 / 15) < .01
  })
  await shot('network')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile-network')
  await page.setViewportSize({ width: 1440, height: 900 })
  await jump('150.28')
  await page.getByText('片段拼接处，已跳过跨段连接').waitFor()
  assert.equal(await page.locator('.plane line').count(), 0)
  await button('功能纵深 3D').click()
  await page.locator('.react-3d-host canvas').waitFor()
  await page.locator('.neuron-loading-mask').waitFor({ state: 'hidden' })
  await button('二维 ROI').click()
  await button('单条件分析').click()
  await page.locator('.stats').filter({ hasText: 'quiet_wake' }).waitFor()
  assert.equal(await page.locator('tr').filter({ hasText: 'rearing' }).locator('td').nth(1).innerText(), '4.679')
  await page.locator('.panel-head__actions button').first().click()
  await begin('给药后恢复')
  await button('采用神经').click()
  await button('NREM').click()
  await finish()
  await button('多条件对比分析').click()
  await page.locator('.evidence').click()
  await page.locator('.report-action').click()
  await page.locator('.generate').click()
  const link = page.locator('.report-settings a')
  await link.waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
  const body = await readFile(await download.path(), 'utf8')
  assert.equal(download.suggestedFilename(), 'mindbridge-healthy-ketamine_like_recovery.md')
  for (const word of ['健康', '给药后恢复', '跨条件效应图', '读图提示', '来源']) assert.ok(body.includes(word))
  assert.ok(!body.includes('抑郁'))
  await page.locator('.evidence-stack button').click()
  assert.equal(await link.count(), 0)
  await page.locator('.mode-bar button').first().click()
  await begin('抑郁')
  await button('采用神经').click()
  await page.locator('.evidence').filter({ hasText: '#130' }).waitFor()
  assert.equal(await button('采用视频').count(), 0)
  await page.locator('.signal-note').filter({ hasText: '蓝色' }).waitFor()
  await shot('review')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile')
  assert.ok(await page.locator('.logout-btn').evaluate(el => el.getBoundingClientRect().right <= window.innerWidth))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await page.setViewportSize({ width: 1440, height: 900 })
  await button('NREM').click()
  await button('Wake').click()
  await finish()
  await button('多条件对比分析').click()
  const conditions = page.locator('.condition-selector button')
  await page.locator('.report-settings').waitFor()
  await conditions.filter({ hasText: '抑郁' }).click()
  await page.locator('.pair-select').waitFor()
  await conditions.filter({ hasText: '健康' }).click()
  await page.getByText('所选组合暂无对应分析包', { exact: false }).waitFor()
  await conditions.filter({ hasText: '健康' }).click()
  await page.locator('.report-settings').waitFor()
  await shot('analysis')
  assert.equal(await page.locator('.condition-selector .active').count(), 3)
  await page.locator('.mode-bar button').first().click()
  await page.locator('.rail-add').click()
  const healthy = page.locator('.picker .card').filter({ hasText: '健康' })
  await healthy.getByText('复核规则').click()
  await page.locator('.rules input[placeholder="新标签"]').fill('observation')
  await button('添加').click()
  await button('保存规则').click()
  await healthy.getByText('开始处理').click()
  await page.locator('.stage__action').click()
  await page.locator('.queue-item').filter({ hasText: 'quiet_wake' }).waitFor()
  await finish()
  await button('多条件对比分析').click()
  await page.getByText('所选条件的统一词表不一致', { exact: false }).waitFor()
  assert.deepEqual(errors, [])
  console.log(api ? 'API' : 'Pages', 'review → network → comparison → report OK')
} catch (e) {
  if (page) {
    console.error((await page.locator('body').innerText()).slice(0, 540))
    await page.screenshot({ path: 'verify-shots/failure.png' })
  }
  throw e
} finally {
  await browser?.close()
  if (site.listening) site.close()
  backend?.kill()
}
