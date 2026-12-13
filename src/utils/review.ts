import type { TimelineFrame } from '@/types/models'
import type { NeuronFrame } from '@neuron3d/neuron/neuronUtils'
import type { SavedReview } from '@/services/api/reviewApi'

export function cleanLabel(value: unknown) {
  const label = String(value ?? '').trim()
  return /^(na|n\/a|nan|null|unknown|uncertain|—|-)$/i.test(label) ? '' : /^wake$/i.test(label) ? 'W' : label
}

export function confidence(value: unknown): number | null {
  const n = Number(value)
  return cleanLabel(value) && Number.isFinite(n) && n >= 0 && n <= 1 ? n : null
}

export const stages = ['W', 'NREM', 'REM', 'MA']
export const defaultVocabulary = ['rearing', 'locomotion', 'motor', 'nesting', 'quiet_wake', ...stages]
export type Source = 'video' | 'neural' | 'eeg'
export interface ReviewRules {
  threshold: number
  vocabulary: string[]
  mappings: { source: Source; raw: string; label: string }[]
  relations: { left: string; right: string; kind: 'compatible' | 'exclusive' }[]
}

export function defaultRules(): ReviewRules {
  return { threshold: 0.8, vocabulary: [...defaultVocabulary], mappings: [], relations: [] }
}

export function mappedLabel(rules: ReviewRules, source: Source, raw: string) {
  if (!raw) return ''
  const label = rules.mappings.find(m => m.source === source && m.raw === raw)?.label ?? raw
  return rules.vocabulary.includes(label) ? label : ''
}

export function checkFrame(frame: TimelineFrame, rules: ReviewRules) {
  const reasons = new Set<string>()
  const video = mappedLabel(rules, 'video', frame.videoLabel)
  const neural = mappedLabel(rules, 'neural', frame.neuralLabel)
  const eeg = mappedLabel(rules, 'eeg', frame.eegStage)
  const sleepConflict = frame.reviewType === 'sleep_stage' ||
    (frame.neuralStage && frame.eegStage && frame.neuralStage !== frame.eegStage)
  if (sleepConflict) reasons.add('睡眠分期冲突')
  if ((frame.disagreement || frame.reviewType === 'wake_behavior') && !sleepConflict) reasons.add('行为分歧')
  if ((frame.videoLabel && !video) || (frame.neuralLabel && !neural) || (frame.eegStage && !eeg)) {
    reasons.add('缺少标签映射')
  }
  // 当前包在睡眠段不提供清醒行为预测。缺失占位符不参与置信度比较。
  if (!eeg || (eeg === 'W' && (!video || !neural))) reasons.add('无法判定')
  if (frame.reviewType !== 'none' && !['wake_behavior', 'sleep_stage'].includes(frame.reviewType)) {
    reasons.add('需复核 · ' + frame.reviewType)
  }
  const behavior = [...new Set([video, neural].filter(Boolean))]
  if (behavior.length > 1) {
    reasons.add('候选不唯一')
    if (!rules.relations.some(r => behavior.includes(r.left) && behavior.includes(r.right))) reasons.add('无法判定')
  }
  const candidates = [...new Set([...behavior, eeg].filter(Boolean))]
  for (const rule of rules.relations) {
    if (rule.kind === 'exclusive' && candidates.includes(rule.left) && candidates.includes(rule.right)) {
      reasons.add(`互斥 · ${rule.left} / ${rule.right}`)
    }
  }
  if (behavior.length && eeg && eeg !== 'W' && !behavior.includes(eeg)) {
    for (const b of behavior) {
      if (!rules.relations.some(r => [r.left, r.right].includes(b) && [r.left, r.right].includes(eeg))) {
        reasons.add('行为与分期关系未定义')
      }
    }
  }
  const predictions = [
    [frame.videoLabel, frame.videoConf], [frame.neuralLabel, frame.neuralConf],
    [frame.eegStage, frame.eegConf], [frame.neuralStage, frame.neuralStageConf],
  ] as const
  if (predictions.some(([label, score]) => label && score != null && score < rules.threshold)) reasons.add('低置信度')
  return { reasons: [...reasons], candidate: behavior[0] || eeg }
}

export function applyDecision(frame: TimelineFrame, label: string) {
  frame.finalLabel = label
  frame.sleepStage = stages.includes(label) ? label : 'W'
  frame.reviewed = true
}

export function assembleTimeline(timeline: TimelineFrame[], frames: NeuronFrame[], reviews: SavedReview[], rules: ReviewRules) {
  if (!frames.length || frames.length !== timeline.length) throw new Error('复核记录与主时钟长度不一致')
  const saved = new Map(reviews.map(item => [item.frameId, cleanLabel(item.finalLabel)]))
  timeline.forEach((frame, i) => {
    const source = frames[i]
    const tick = source.clock
    if (!tick || tick.frameId !== frame.frameId) throw new Error('复核帧与主时钟编号不一致')
    frame.timestamp = tick.timestamp
    frame.videoFrameStart = tick.videoFrameStart
    frame.eegSampleStart = tick.eegSampleStart
    frame.eegSampleEnd = tick.eegSampleEnd
    frame.seamBefore = tick.seamBefore
    frame.endTime = frames[i + 1]?.clock?.timestamp ?? tick.timestamp + (tick.eegSampleEnd - tick.eegSampleStart) / 1000
    const { reasons, candidate } = checkFrame(frame, rules)
    frame.reasons = reasons
    const label = saved.get(frame.frameId)
    if (label && rules.vocabulary.includes(label)) applyDecision(frame, label)
    else if (!reasons.length && candidate) {
      frame.finalLabel = candidate
      frame.sleepStage = stages.includes(candidate) ? candidate : 'W'
    } else frame.finalLabel = ''
    source.behavior = frame.finalLabel
    source.sleepStage = frame.sleepStage
  })
  return timeline
}

// 左闭右开，时间恰好等于下一格起点时才切换。
export function indexAt<T>(rows: T[], time: number, start: (row: T) => number) {
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (start(rows[mid]) <= time) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo - 1)
}

// 当前交接包的视频重编码为 15 fps。定位时使用主时钟中的实际帧界限。
const videoRate = 15
export function videoTime(rows: TimelineFrame[], time: number) {
  const i = indexAt(rows, time, row => row.timestamp)
  const tick = rows[i]
  if (!tick) return 0
  const start = tick.videoFrameStart
  const end = rows[i + 1]?.videoFrameStart ?? Math.ceil(tick.endTime * videoRate)
  const ratio = (time - tick.timestamp) / (tick.endTime - tick.timestamp)
  return (start + Math.max(0, Math.min(end - start - 1, Math.floor(ratio * (end - start))))) / videoRate
}

export function experimentTime(rows: TimelineFrame[], time: number) {
  const i = indexAt(rows, time * videoRate + 1e-6, row => row.videoFrameStart)
  const tick = rows[i]
  if (!tick) return 0
  const end = rows[i + 1]?.videoFrameStart ?? Math.ceil(tick.endTime * videoRate)
  const ratio = (time * videoRate - tick.videoFrameStart) / Math.max(1, end - tick.videoFrameStart)
  return tick.timestamp + Math.max(0, Math.min(1, ratio)) * (tick.endTime - tick.timestamp)
}

export function labelStats(timeline: TimelineFrame[], frames: NeuronFrame[]) {
  const stats = new Map<string, { seconds: number; sum: number; count: number }>()
  let total = 0
  timeline.forEach((tick, i) => {
    if (!tick.finalLabel || tick.endTime <= tick.timestamp) return
    const item = stats.get(tick.finalLabel) ?? { seconds: 0, sum: 0, count: 0 }
    const seconds = tick.endTime - tick.timestamp
    total += seconds
    item.seconds += seconds
    for (const value of Object.values(frames[i].values)) {
      if (value != null && Number.isFinite(value)) { item.sum += value; item.count++ }
    }
    stats.set(tick.finalLabel, item)
  })
  return [...stats].map(([label, item]) => ({
    label, seconds: item.seconds, fraction: item.seconds / total,
    mean: item.count ? item.sum / item.count : null,
  })).sort((a, b) => b.seconds - a.seconds)
}
