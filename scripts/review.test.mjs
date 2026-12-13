// Node 22.18+ can load the TypeScript helpers without a separate test runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  checkFrame, cleanLabel, confidence, defaultRules, experimentTime,
  indexAt, labelStats, videoTime,
} from '../src/utils/review.ts'
import {
  normalizedActivity, parseDynamicEdgeCsv, parseLabelTimelineCsv,
} from '../src/modules/neuron3d/core/neuron/neuronUtils.ts'

const frame = {
  reviewType: 'none', videoLabel: 'motor', neuralLabel: 'motor', eegStage: 'W',
  videoConf: .9, neuralConf: .86, eegConf: .9, neuralStage: 'W', neuralStageConf: .9,
}

test('缺失占位符不可裁决，低置信度不依赖预置分歧', () => {
  for (const label of ['NA', 'N/A', 'unknown', 'uncertain', null, ' ']) assert.equal(cleanLabel(label), '')
  assert.equal(confidence('NA'), null)
  assert.equal(confidence(0), 0)
  assert.deepEqual(checkFrame(frame, defaultRules()).reasons, [])
  assert.deepEqual(checkFrame({ ...frame, neuralConf: .7 }, defaultRules()).reasons, ['低置信度'])
  assert.ok(checkFrame({ ...frame, videoLabel: '' }, defaultRules()).reasons.includes('无法判定'))
})

test('先映射再检查互斥，行为一致仍可触发复核', () => {
  const rules = defaultRules()
  const item = { ...frame, videoLabel: 'run', eegStage: 'REM', neuralStage: 'REM' }
  assert.ok(checkFrame(item, rules).reasons.includes('缺少标签映射'))
  rules.mappings.push({ source: 'video', raw: 'run', label: 'motor' })
  rules.relations.push({ left: 'REM', right: 'motor', kind: 'exclusive' })
  assert.deepEqual(checkFrame(item, rules).reasons, ['互斥 · REM / motor'])
  rules.relations[0].kind = 'compatible'
  assert.equal(checkFrame(item, rules).candidate, 'motor')
  assert.deepEqual(checkFrame(item, rules).reasons, [])
})

test('主时钟按左闭右开区间定位，视频回读不跳到下一格', () => {
  const rows = [
    { timestamp: 0, endTime: .52, videoFrameStart: 0 },
    { timestamp: .52, endTime: 1.041, videoFrameStart: 7 },
    { timestamp: 1.041, endTime: 1.56, videoFrameStart: 15 },
  ]
  const find = t => indexAt(rows, t, row => row.timestamp)
  for (const t of [0, .51999, .52, .93, 1.041, 1.56]) {
    assert.equal(find(experimentTime(rows, videoTime(rows, t))), find(t))
  }
  assert.equal(find(.51999), 0)
  assert.equal(find(.52), 1)
  assert.equal(videoTime(rows, .52), 7 / 15)
})

test('标签占比按有效时长加权，缺失活动不作零值', () => {
  const stats = labelStats([
    { finalLabel: 'quiet_wake', timestamp: 0, endTime: .5 },
    { finalLabel: 'motor', timestamp: .5, endTime: .75 },
    { finalLabel: '', timestamp: .75, endTime: 1 },
  ], [{ values: { n1: 1, n2: null } }, { values: { n1: 2 } }, { values: {} }])
  assert.equal(stats[0].fraction, 2 / 3)
  assert.equal(stats[0].mean, 1)
})

test('逐神经元 P5/P95 归一化与无向边去重', () => {
  const range = { p05: -1, p95: 3 }
  assert.deepEqual([-2, 1, 7, null].map(v => normalizedActivity(v, range)), [0, .5, 1, null])
  assert.equal(normalizedActivity(3, { p05: 3, p95: 3 }), null)
  const csv = ['frame,source,target,correlation', '0,n1,n2,0.2', '0,n2,n1,-0.98', '0,n1,n1,1', '0,n1,n3,NaN']
  assert.deepEqual(parseDynamicEdgeCsv(csv.join('\n'))[0], [{ source: 'n1', target: 'n2', weight: .98 }])
})

test('三组公开记录各排除 18 个跨拼接窗口，其余帧最多 30 条有效连接', async () => {
  for (const condition of ['healthy', 'cort_like', 'ketamine_like_recovery']) {
    const base = `public/data/visualization_input/${condition}/`
    const ticks = parseLabelTimelineCsv(await readFile(base + 'final_label_timeline.csv', 'utf8'))
    const edges = parseDynamicEdgeCsv(await readFile(base + 'dynamic_edges.csv', 'utf8'), ticks)
    assert.equal(edges.length, ticks.length)
    assert.equal(edges.filter(group => !group.length).length, 18)
    assert.ok(edges.every(group => group.length <= 30))
    for (const tick of ticks.filter(t => t.seamBefore)) {
      assert.equal(edges[tick.frameId - 1].length, 30)
      assert.equal(edges[tick.frameId].length, 0)
      assert.equal(edges[tick.frameId + 9].length, 30)
    }
  }
})
