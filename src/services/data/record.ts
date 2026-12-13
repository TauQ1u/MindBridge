import { experimentApi } from '@/services/api/experimentApi'
import { visualizationApi } from '@/services/api/visualizationApi'
import { reviewApi } from '@/services/api/reviewApi'
import { assembleTimeline, defaultRules, type ReviewRules } from '@/utils/review'
import type { Experiment } from '@/types/models'

const rulesKey = (experiment: Experiment) => `mindbridge.rules.${experiment.experimentId}.${experiment.resultVersion}`

export function readRules(experiment: Experiment): ReviewRules {
  const raw = sessionStorage.getItem(rulesKey(experiment))
  return raw ? JSON.parse(raw) : defaultRules()
}

export function saveRules(experiment: Experiment, rules: ReviewRules) {
  sessionStorage.setItem(rulesKey(experiment), JSON.stringify(rules))
}

// 所有下游视图以同一份定稿序列为准，原始预测只留在复核记录中。
export async function loadRecord(experiment: Experiment) {
  const [predictions, dataset, reviews] = await Promise.all([
    experimentApi.timeline(experiment.condition),
    visualizationApi.loadCondition(experiment.condition),
    reviewApi.list(experiment.experimentId),
  ])
  const rules = readRules(experiment)
  const timeline = assembleTimeline(predictions, dataset.frames,
    reviews.filter(item => item.resultVersion === dataset.version), rules)
  return { experiment, dataset, timeline, rules }
}

export type RecordData = Awaited<ReturnType<typeof loadRecord>>

export function requireComplete(record: RecordData) {
  if (record.timeline.some(frame => !frame.finalLabel || (frame.reasons.length && !frame.reviewed))) {
    throw new Error(`${record.experiment.displayName} 仍有待复核区间，请返回复核后再试`)
  }
  return record
}
