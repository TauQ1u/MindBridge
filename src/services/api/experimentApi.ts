import Papa from 'papaparse'
import type { Experiment, TimelineFrame } from '@/types/models'
import { cleanLabel, confidence } from '@/utils/review'
import { apiFetch } from '@/services/api/http'
import { fetchStaticJson, fetchStaticText, isStaticDemoMode, readDemoState, writeDemoState } from '@/services/api/staticDemo'

export interface BehaviorStats {
  condition_id: string
  duration_seconds: number
  behavior_fraction: Record<string, number>
  sleep_stage_fraction: Record<string, number>
  review_status: string
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await apiFetch(url)
  if (!response.ok) throw new Error(`API 请求失败 (${response.status}): ${url}`)
  return response.json() as Promise<T>
}

function conditionPath(conditionId: string) {
  if (!/^[a-z0-9_-]+$/i.test(conditionId)) throw new Error('conditionId 格式无效')
  return conditionId
}

export const experimentApi = {
  async list(): Promise<Experiment[]> {
    if (isStaticDemoMode) {
      return fetchStaticJson<Experiment[]>('experiments.json')
    }
    return fetchJson<Experiment[]>('/api/experiments')
  },

  /** 复核定稿状态（finalized / analysisReady），用于实验列表决定按钮状态 */
  async reviewStatus(conditionId: string): Promise<{ conditionId: string; finalized: boolean; analysisReady: boolean; finalizedAt?: string }> {
    if (isStaticDemoMode) {
      const finalized = Boolean(readDemoState<Record<string, boolean>>('finalized', {})[conditionId])
      return { conditionId, finalized, analysisReady: finalized }
    }
    return fetchJson(`/api/experiments/${conditionPath(conditionId)}/review-status`)
  },

  /** 一致性复核定稿：登记 finalized / analysisReady，后端校验无遗留冲突 */
  async finalizeReview(conditionId: string): Promise<{ finalized: boolean; analysisReady: boolean; visualizationVersion?: string }> {
    if (isStaticDemoMode) {
      const finalized = readDemoState<Record<string, boolean>>('finalized', {})
      finalized[conditionId] = true
      writeDemoState('finalized', finalized)
      return { finalized: true, analysisReady: true }
    }
    const response = await apiFetch(`/api/experiments/${conditionPath(conditionId)}/review/finalize`, { method: 'POST' })
    if (!response.ok) {
      const detail = await response.json().catch(() => null)
      throw new Error(detail?.error || `复核定稿失败 (${response.status})`)
    }
    return response.json() as Promise<{ finalized: boolean; analysisReady: boolean; visualizationVersion?: string }>
  },

  async timeline(conditionId: string): Promise<TimelineFrame[]> {
    let timelineText: string
    if (isStaticDemoMode) timelineText = await fetchStaticText(`review/${conditionPath(conditionId)}/timeline.csv`)
    else {
      const response = await apiFetch(`/api/artifacts/${conditionPath(conditionId)}.review.timeline`)
      if (!response.ok) throw new Error(`API 请求失败 (${response.status})`)
      timelineText = await response.text()
    }
    const result = Papa.parse<Record<string, unknown>>(timelineText, { header: true, dynamicTyping: true, skipEmptyLines: 'greedy' })
    if (result.errors.length) throw new Error(`CSV 解析失败: ${result.errors[0].message}`)
    const rows = result.data
    return rows.map((row, index) => ({
      frameId: Number(row.frame_id ?? index),
      timestamp: Number(row.timestamp_s ?? 0),
      videoLabel: cleanLabel(row.video_behavior),
      videoConf: confidence(row.video_behavior_conf),
      neuralLabel: cleanLabel(row.neural_behavior),
      neuralConf: confidence(row.neural_behavior_conf),
      eegStage: cleanLabel(row.eeg_sleep_stage),
      eegConf: confidence(row.eeg_sleep_conf),
      neuralStage: cleanLabel(row.neural_sleep_stage),
      neuralStageConf: confidence(row.neural_sleep_conf),
      sleepStage: cleanLabel(row.final_sleep_stage),
      reviewType: String(row.review_type || 'none'),
      reasons: [],
      endTime: 0, videoFrameStart: 0, eegSampleStart: 0, eegSampleEnd: 0, seamBefore: false,
      disagreement: Number(row.disagreement) === 1,
      reviewed: false,
      finalLabel: cleanLabel(row.final_behavior),
    }))
  },

  behaviorStats(conditionId: string): Promise<BehaviorStats> {
    if (isStaticDemoMode) return fetchStaticJson(`visualization_input/${conditionPath(conditionId)}/behavior_stats.json`)
    return fetchJson(`/api/artifacts/${conditionPath(conditionId)}.visualization.behavior_stats`)
  },
}
