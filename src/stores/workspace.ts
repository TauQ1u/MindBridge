import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { experimentApi } from '@/services/api/experimentApi'
import { moduleApi } from '@/services/api/moduleApi'
import { toConditionViewModel, type ConditionViewModel } from '@/services/data/conditionAdapter'
import type { Experiment, ProcessingRun, TimelineFrame, Neuron, ReportTask, DecoderModule, ModuleFrameEvidence, NeuronModuleProfile, ModuleHighlightMode } from '@/types/models'
import { reportApi } from '@/services/api/reportApi'
import { loadRecord, requireComplete, type RecordData } from '@/services/data/record'
import { indexAt } from '@/utils/review'
import { processingApi } from '@/services/api/processingApi'

const IMPORT_KEY = 'mindbridge.importedConditions'
const ACTIVE_KEY = 'mindbridge.activeCondition'

function loadImportedConditions(): Set<string> {
  try {
    const raw = sessionStorage.getItem(IMPORT_KEY)
    return raw ? new Set(JSON.parse(raw) as string) : new Set()
  } catch {
    return new Set()
  }
}

function persistImportedConditions(conditions: Set<string>) {
  try { sessionStorage.setItem(IMPORT_KEY, JSON.stringify([...conditions])) } catch { /* ignore quota / privacy errors */ }
}

export type ModuleCardStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'failed'

export const useWorkspaceStore = defineStore('workspace', () => {
  const experiments = ref<Experiment[]>([])
  const importedConditions = loadImportedConditions()
  const processingRun = ref<ProcessingRun | null>(null)
  const processingError = ref('')
  let pollTimer: number | null = null
  let pollToken = 0
  const timeline = ref<TimelineFrame[]>([])
  const dataset = shallowRef<RecordData['dataset'] | null>(null)
  const workspaceError = ref('')
  let dataToken = 0
  const neurons = ref<Neuron[]>([])
  const edgeCounts = ref<number[]>([])
  const selectedExperiment = ref<Experiment | null>(null)
  const selectedNeuron = ref<Neuron | null>(null)
  const currentTimestamp = ref(0)
  const activeStep = ref<'workspace' | 'processing' | 'review'>('workspace')
  const report = ref<ReportTask>({ id: '', status: 'idle' })
  const hasImportedData = ref(false)
  const playing = ref(false)
  const playbackSpeed = ref(1)
  const activeDrawer = ref<'neuron' | 'compare' | 'report' | null>(null)
  const visualizationMetadata = ref<Record<string, unknown> | null>(null)

  /* ---- 行为解码贡献 Module：一次性加载整段预计算结果，播放时只查当前帧 ---- */
  const moduleJobStatus = ref<ModuleCardStatus>('idle')
  const decoderModules = ref<DecoderModule[]>([])
  const moduleFrameEvidence = ref<ModuleFrameEvidence[]>([])
  const neuronModuleProfiles = ref<NeuronModuleProfile[]>([])
  const selectedDecoderModuleId = ref<string | null>(null)
  const moduleHighlightMode = ref<ModuleHighlightMode>('none')
  let moduleLoadToken = 0

  const selectedCondition = computed<ConditionViewModel | null>(() => selectedExperiment.value ? toConditionViewModel(selectedExperiment.value) : null)
  const loadedExperiments = computed(() => experiments.value.filter(experiment => experiment.imported))
  const duration = computed(() => timeline.value[timeline.value.length - 1]?.endTime ?? 0)

  const currentFrame = computed(() => {
    const frames = timeline.value
    if (!frames.length) return undefined
    return frames[indexAt(frames, currentTimestamp.value, f => f.timestamp)]
  })
  const disagreementCount = computed(() => timeline.value.filter(frame => frame.reasons.length && !frame.reviewed).length)
  const currentEdgeCount = computed(() => {
    const frame = currentFrame.value
    const index = frame ? timeline.value.indexOf(frame) : -1
    return index >= 0 ? (edgeCounts.value[index] ?? 0) : 0
  })

  const currentModuleEvidence = computed<ModuleFrameEvidence | null>(() => {
    const frame = currentFrame.value
    if (!frame || !moduleFrameEvidence.value.length) return null
    const evidence = moduleFrameEvidence.value
    let lo = 0
    let hi = evidence.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (evidence[mid].frameId < frame.frameId) lo = mid + 1
      else hi = mid
    }
    const item = evidence[lo]
    // 预计算贡献只解释原目标，不能把旧归因移植到人工改判的标签。
    if (item?.frameId !== frame.frameId || item.targetLabel !== frame.finalLabel) return null
    return item
  })
  const currentDecoderModule = computed<DecoderModule | null>(() => {
    if (!currentModuleEvidence.value) return null
    const moduleId = currentModuleEvidence.value?.moduleId ?? selectedDecoderModuleId.value
    if (moduleId) return decoderModules.value.find(module => module.id === moduleId) ?? null
    /* 证据帧缺失 moduleId 时按当前行为/睡眠标签兜底匹配模块，
       保证“当前行为模块”高亮在有对应模块时始终生效 */
    const label = (currentFrame.value?.finalLabel || currentFrame.value?.sleepStage || '').trim().toLowerCase()
    if (!label) return null
    return decoderModules.value.find(module => String(module.targetLabel).toLowerCase() === label) ?? null
  })
  const currentTopContributionNeurons = computed(() => currentModuleEvidence.value?.topNeurons ?? [])
  const currentTopNeuronIds = computed(() => currentTopContributionNeurons.value.map(item => item.neuronId))
  /* 3D 高亮集合：module 模式高亮整个模块成员，top3 模式只高亮当前 Top 神经元 */
  const highlightedNeuronIds = computed<string[]>(() => {
    if (moduleHighlightMode.value === 'module') return currentDecoderModule.value?.memberNeuronIds ?? []
    if (moduleHighlightMode.value === 'top3') return currentTopNeuronIds.value
    return []
  })

  function resetModuleState() {
    moduleLoadToken += 1
    moduleJobStatus.value = 'idle'
    decoderModules.value = []
    moduleFrameEvidence.value = []
    neuronModuleProfiles.value = []
    selectedDecoderModuleId.value = null
    moduleHighlightMode.value = 'none'
  }

  /* 切换 Condition 后启动一次 Module 任务；ready 前不重复发起 */
  async function startModuleJob(conditionId = selectedExperiment.value?.condition) {
    const token = moduleLoadToken
    if (!conditionId) { resetModuleState(); return }
    const experiment = experiments.value.find(item => item.condition === conditionId)
    if (experiment && experiment.packages.moduleEvidence === false) {
      resetModuleState()
      moduleJobStatus.value = 'unavailable'
      return
    }
    if (moduleJobStatus.value === 'loading' || moduleJobStatus.value === 'ready') return
    moduleJobStatus.value = 'loading'
    try {
      const result = await moduleApi.loadEvidence(conditionId, experiment?.experimentId)
      if (token !== moduleLoadToken) return
      decoderModules.value = result.modules
      neuronModuleProfiles.value = result.neuronProfiles
      moduleFrameEvidence.value = result.frames
      moduleJobStatus.value = 'ready'
    } catch {
      if (token !== moduleLoadToken) return
      moduleJobStatus.value = 'failed'
    }
  }

  async function loadExperiments() {
    const discovered = await experimentApi.list()
    /* 合并后端复核定稿状态（finalized / analysisReady），用于列表决定按钮：
       开始处理 / 进入复核 / 科研工作区。个别状态读取失败不阻断列表。 */
    const enriched = await Promise.all(discovered.map(async experiment => {
      try {
        const status = await experimentApi.reviewStatus(experiment.condition)
        return { ...experiment, reviewStatus: status.finalized ? 'finalized' : 'pending', analysisReady: status.analysisReady }
      } catch {
        return experiment
      }
    }))
    experiments.value = enriched.map(experiment => ({ ...experiment, imported: importedConditions.has(experiment.condition) && experiment.reviewStatus === 'finalized' && !!experiment.analysisReady }))
    if (selectedExperiment.value) {
      const refreshed = experiments.value.find(experiment => experiment.condition === selectedExperiment.value?.condition)
      if (refreshed) selectedExperiment.value = refreshed
    } else {
      const activeId = sessionStorage.getItem(ACTIVE_KEY)
      const restored = experiments.value.find(experiment => experiment.imported && experiment.condition === activeId)
        ?? experiments.value.find(experiment => experiment.imported)
      if (restored) {
        selectedExperiment.value = restored
      }
    }
  }
  function clearRecord() {
    resetReport()
    dataToken++
    timeline.value = []
    neurons.value = []
    edgeCounts.value = []
    dataset.value = null
    visualizationMetadata.value = null
    hasImportedData.value = false
    workspaceError.value = ''
    playing.value = false
    resetModuleState()
  }

  function displayRecord(record: RecordData) {
    const data = record.dataset
    dataset.value = data
    timeline.value = record.timeline
    neurons.value = Array.from(data.positions.keys(), id => ({
      id, activity: data.frames[0]?.values[id] ?? 0,
      activityTrace: data.frames.map(frame => frame.values[id] ?? NaN),
    }))
    edgeCounts.value = data.frames.map((_, i) => data.edgeFrames[i]?.length ?? 0)
    visualizationMetadata.value = data.metadata
  }

  async function loadWorkspaceData() {
    const exp = selectedExperiment.value
    if (!exp?.imported) {
      clearRecord()
      selectedExperiment.value = null
      return
    }
    if (hasImportedData.value && dataset.value?.conditionId === exp.condition) return
    clearRecord()
    const token = dataToken
    try {
      const record = requireComplete(await loadRecord(exp))
      if (token !== dataToken) return
      displayRecord(record)
      hasImportedData.value = true
      void startModuleJob(exp.condition)
    } catch (error) {
      if (token !== dataToken) return
      workspaceError.value = error instanceof Error ? error.message : '加载实验失败'
    }
  }

  /* ---- 统一处理任务：创建 → 轮询后端状态；页面只渲染 processingRun，不自行推导进度 ---- */

  function stopProcessingPolling() {
    pollToken += 1
    if (pollTimer !== null) { window.clearTimeout(pollTimer); pollTimer = null }
  }

  async function pollProcessingRun(runId: string, token: number) {
    try {
      const run = await processingApi.getRun(runId)
      if (token !== pollToken) return
      processingRun.value = run
      processingError.value = ''
      if (run.status === 'running' || run.status === 'queued') {
        pollTimer = window.setTimeout(() => { void pollProcessingRun(runId, token) }, 800)
      } else {
        pollTimer = null
      }
    } catch (error) {
      if (token !== pollToken) return
      processingError.value = error instanceof Error ? error.message : '处理任务查询失败'
      pollTimer = window.setTimeout(() => { void pollProcessingRun(runId, token) }, 2000)
    }
  }

  async function createProcessingRun(experimentId = selectedExperiment.value?.experimentId) {
    stopProcessingPolling()
    processingRun.value = null
    processingError.value = ''
    if (!experimentId) return
    const token = pollToken
    try {
      const run = await processingApi.createRun(experimentId)
      if (token !== pollToken) return
      processingRun.value = run
      if (run.status === 'running' || run.status === 'queued') void pollProcessingRun(run.runId, token)
    } catch (error) {
      if (token !== pollToken) return
      processingError.value = error instanceof Error ? error.message : '处理任务创建失败'
    }
  }

  function reopenExperiment(experiment: Experiment | null) {
    if (!experiment?.imported) return
    importedConditions.delete(experiment.condition)
    persistImportedConditions(importedConditions)
    experiment.imported = false
    if (selectedExperiment.value?.condition === experiment.condition) {
      clearRecord()
      selectedExperiment.value = null
      selectedNeuron.value = null
      activeDrawer.value = null
    }
    resetReport()
  }

  function selectExperiment(experiment: Experiment) {
    clearRecord()
    selectedExperiment.value = experiment
    activeDrawer.value = null
    selectedNeuron.value = null
    currentTimestamp.value = 0
    playing.value = false
    activeStep.value = 'processing'
    void createProcessingRun(experiment.experimentId)
  }
  async function switchCondition(experiment: Experiment) {
    if (!experiment.imported) throw new Error('请先完成该实验的复核和定稿')
    selectedExperiment.value = experiment
    activeDrawer.value = null
    selectedNeuron.value = null
    currentTimestamp.value = 0
    playing.value = false
    try { sessionStorage.setItem(ACTIVE_KEY, experiment.condition) } catch { /* ignore */ }
    await loadWorkspaceData()
  }

  async function openReview() {
    const exp = selectedExperiment.value
    if (!exp) throw new Error('请选择实验')
    activeStep.value = 'review'
    clearRecord()
    const token = dataToken
    const record = await loadRecord(exp)
    if (token !== dataToken) return
    displayRecord(record)
  }

  async function completeReview() {
    const exp = selectedExperiment.value
    if (!exp || !timeline.value.length || disagreementCount.value || timeline.value.some(f => !f.finalLabel)) {
      throw new Error('请先完成所有待复核区间')
    }
    const token = dataToken
    const result = await experimentApi.finalizeReview(exp.condition)
    if (!result.finalized || !result.analysisReady) throw new Error('定稿结果尚未就绪，请稍后重试')
    const record = requireComplete(await loadRecord(exp))
    if (result.visualizationVersion && result.visualizationVersion !== record.dataset.version) {
      throw new Error('当前可视化数据与定稿版本不一致，请稍后重试')
    }
    if (timeline.value.some((frame, i) => frame.reviewed && record.timeline[i]?.finalLabel !== frame.finalLabel)) {
      throw new Error('定稿结果与已保存的裁决不一致，请检查复核记录后重试')
    }
    if (token !== dataToken) throw new Error('当前实验已切换')
    displayRecord(record)
    const confirmed = { ...exp, imported: true, reviewStatus: 'finalized', analysisReady: true }
    selectedExperiment.value = confirmed
    experiments.value = experiments.value.map(item => item.condition === exp.condition ? confirmed : item)
    importedConditions.add(exp.condition)
    persistImportedConditions(importedConditions)
    try { sessionStorage.setItem(ACTIVE_KEY, exp.condition) } catch { /* ignore */ }
    activeStep.value = 'workspace'
    hasImportedData.value = true
    currentTimestamp.value = 0
    void startModuleJob(exp.condition)
  }
  function resetReport() {
    if (report.value.url) URL.revokeObjectURL(report.value.url)
    report.value = { id: '', status: 'idle' }
  }
  async function generateReport() {
    resetReport()
    const token = dataToken
    report.value = { id: 'pending', status: 'generating' }
    try {
      const task = await reportApi.create({ experiments: loadedExperiments.value })
      if (token === dataToken) report.value = task
      else if (task.url) URL.revokeObjectURL(task.url)
    } catch (err) {
      report.value = { id: 'failed', status: 'failed', error: err instanceof Error ? err.message : '报告生成失败' }
    }
  }
  function selectNeuron(neuron: Neuron | null) {
    selectedNeuron.value = neuron
    activeDrawer.value = neuron ? 'neuron' : (activeDrawer.value === 'neuron' ? null : activeDrawer.value)
  }
  function setTimestamp(timestamp: number) { currentTimestamp.value = Math.min(Math.max(timestamp, 0), duration.value) }

  function setModuleHighlightMode(mode: ModuleHighlightMode) {
    // 切换高亮不改变研究人员选定的时间区间。
    moduleHighlightMode.value = mode
  }
  function setPlaying(value: boolean) {
    if (value && (!hasImportedData.value || duration.value <= 0)) return
    if (value && duration.value > 0 && currentTimestamp.value >= duration.value) currentTimestamp.value = 0
    playing.value = value
  }
  function setPlaybackSpeed(value: number) { playbackSpeed.value = value }
  function resetFlow() { activeStep.value = 'workspace'; selectedExperiment.value = null; resetModuleState(); stopProcessingPolling(); processingRun.value = null; processingError.value = '' }

  /* 退出登录 / 重新登录时调用：清空工作区全部状态与本地持久化，
     保证每次登录后界面回到初始（实验条件需重新导入） */
  function resetSessionData() {
    stopProcessingPolling()
    clearRecord()
    experiments.value = []
    importedConditions.clear()
    processingRun.value = null
    processingError.value = ''
    timeline.value = []
    neurons.value = []
    edgeCounts.value = []
    selectedExperiment.value = null
    selectedNeuron.value = null
    currentTimestamp.value = 0
    activeStep.value = 'workspace'
    report.value = { id: '', status: 'idle' }
    hasImportedData.value = false
    playing.value = false
    playbackSpeed.value = 1
    activeDrawer.value = null
    visualizationMetadata.value = null
    try {
      sessionStorage.removeItem(IMPORT_KEY)
      sessionStorage.removeItem(ACTIVE_KEY)
      // 清理旧版本遗留的持久化导入状态，避免跨演示会话误显示“已就绪”。
      localStorage.removeItem(IMPORT_KEY)
      localStorage.removeItem(ACTIVE_KEY)
    } catch { /* ignore */ }
  }

  return {
    experiments, processingRun, processingError, workspaceError, dataset, timeline, neurons, selectedExperiment, selectedCondition, selectedNeuron,
    currentTimestamp, activeStep, report, hasImportedData, playing, playbackSpeed, activeDrawer, visualizationMetadata,
    moduleJobStatus, decoderModules, moduleFrameEvidence, neuronModuleProfiles, selectedDecoderModuleId, moduleHighlightMode,
    loadedExperiments, duration, currentFrame, disagreementCount, currentEdgeCount,
    currentModuleEvidence, currentDecoderModule, currentTopContributionNeurons, currentTopNeuronIds, highlightedNeuronIds,
    loadExperiments, loadWorkspaceData, createProcessingRun, pollProcessingRun, stopProcessingPolling, startModuleJob, reopenExperiment, selectExperiment, switchCondition, openReview,
    completeReview, generateReport, selectNeuron, setTimestamp, setModuleHighlightMode, setPlaying, setPlaybackSpeed, resetFlow, resetSessionData,
  }
})
