<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import AppButton from '@/components/ui/AppButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import ExperimentSelectionModal from '@/components/workspace/ExperimentSelectionModal.vue'
import PhysiologicalSignalFigure from '@/components/panel/PhysiologicalSignalFigure.vue'
import { applyDecision, defaultRules, experimentTime, indexAt, mappedLabel, stages, videoTime } from '@/utils/review'
import { readRules } from '@/services/data/record'
import { isStaticDemoMode } from '@/services/api/staticDemo'
import { useWorkspaceStore } from '@/stores/workspace'
import { reviewApi } from '@/services/api/reviewApi'
import { apiUrl } from '@/services/api/http'
import { formatTimestamp } from '@/utils/time'
import { withBehaviorZh } from '@/utils/behaviorLabels'
import type { TimelineFrame } from '@/types/models'

const store = useWorkspaceStore()
const router = useRouter()
const modalOpen = ref(false)
const exp = computed(() => store.selectedExperiment)
const frames = computed(() => store.timeline)

const rules = ref(defaultRules())
const neuron = ref('')
const loading = ref(false)
const error = ref('')
const saving = ref(false)
const finishing = ref(false)
const finalizeFailed = ref(false)
const savedMessage = ref('')
const otherOpen = ref(false)
const busy = computed(() => loading.value || saving.value || finishing.value)
const filter = ref('all')
const video = ref<HTMLVideoElement | null>(null)
const videoSrc = computed(() => exp.value ? apiUrl(`/api/artifacts/${exp.value.condition}.raw.video`) : '')
const videoFailed = ref(false)
const frameIndex = ref(0)
const current = computed<TimelineFrame | null>(() => frames.value[frameIndex.value] ?? null)
const playing = ref(false)
function nearestFrameIndex(timestamp: number) {
  return indexAt(frames.value, timestamp, f => f.timestamp)
}
function syncVideo() {
  if (video.value && current.value) video.value.currentTime = videoTime(frames.value, current.value.timestamp)
}
function seekToFrame(index: number) {
  frameIndex.value = Math.max(0, Math.min(frames.value.length - 1, index))
  const frame = frames.value[frameIndex.value]
  if (video.value && frame) {
    video.value.pause()
    syncVideo()
  }
  otherOpen.value = false
}
function onTimeUpdate() {
  if (!video.value || video.value.paused) return
  frameIndex.value = nearestFrameIndex(experimentTime(frames.value, video.value.currentTime))
}
function onVideoEnded() { playing.value = false }
function togglePlay() {
  const el = video.value
  if (!el || busy.value) return
  if (el.paused) { void el.play().catch(() => { videoFailed.value = true }) }
  else { el.pause(); playing.value = false }
}
async function load() {
  if (!exp.value) return
  loading.value = true
  error.value = ''
  savedMessage.value = ''
  videoFailed.value = false
  try {
    rules.value = readRules(exp.value)
    await store.openReview()
    neuron.value = store.neurons[0]?.id ?? ''
    jumpToFrameId(pendingConflicts.value[0]?.frameId ?? conflicts.value[0]?.frameId ?? 0)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '复核数据加载失败'
  } finally {
    loading.value = false
  }
}

const conflicts = computed(() => frames.value.filter(f => f.reasons.length))
const visibleTasks = computed(() => conflicts.value.filter(f => filter.value === 'all' ||
  (filter.value === 'pending' ? !f.reviewed : f.reasons.includes(filter.value))))
const pendingConflicts = computed(() => conflicts.value.filter(f => !f.reviewed))
const conflictPos = computed(() => visibleTasks.value.findIndex(f => f.frameId === current.value?.frameId))
function jumpToConflict(offset: number) {
  if (busy.value) return
  const tasks = visibleTasks.value
  if (!tasks.length) return
  const i = conflictPos.value < 0 ? 0 : (conflictPos.value + offset + tasks.length) % tasks.length
  jumpToFrameId(tasks[i].frameId)
}
function jumpToFrameId(frameId: number) {
  const idx = frames.value.findIndex(f => f.frameId === frameId)
  if (idx !== -1) seekToFrame(idx)
}

watch(() => exp.value?.experimentId, load, { immediate: true })
const evidence = computed(() => {
  const f = current.value
  if (!f) return []
  return [
    { label: '视频识别', value: f.videoLabel, score: f.videoConf },
    { label: '钙活动解码', value: f.neuralLabel, score: f.neuralConf },
    { label: 'EEG / EMG 分期', value: f.eegStage, score: f.eegConf },
    { label: '神经分期', value: f.neuralStage, score: f.neuralStageConf },
  ]
})
const sleepTask = computed(() => current.value?.reasons.includes('睡眠分期冲突') ||
  (!current.value?.videoLabel && !current.value?.neuralLabel))
const videoChoice = computed(() => mappedLabel(rules.value, 'video', current.value?.videoLabel ?? ''))
const neuralChoice = computed(() => mappedLabel(rules.value, 'neural', current.value?.neuralLabel ?? ''))
const stageChoices = computed(() => stages.filter(s => rules.value.vocabulary.includes(s)))

async function setFinal(label: string) {
  const frame = current.value
  const experiment = exp.value
  if (!frame || !experiment || busy.value || !rules.value.vocabulary.includes(label)) return
  video.value?.pause()
  saving.value = true
  finalizeFailed.value = false
  savedMessage.value = ''
  error.value = ''
  try {
    const result = await reviewApi.save({
      experimentId: experiment.experimentId, frameId: frame.frameId, finalLabel: label,
      reason: frame.reasons.join('、') || '人工修正', resultVersion: store.dataset?.version,
    })
    if (result.saved !== true) throw new Error('未收到保存确认')
    applyDecision(frame, label)
    savedMessage.value = `帧 ${frame.frameId} 已保存${isStaticDemoMode ? '到本次会话' : ''} · ${withBehaviorZh(label)}`
    otherOpen.value = false
    const next = visibleTasks.value.find(f => !f.reviewed)
    if (next && current.value === frame) jumpToFrameId(next.frameId)
  } catch (err) {
    error.value = (err instanceof Error ? err.message : '保存失败') + '，请重新选择标签保存'
  } finally { saving.value = false }
}

// ---- 四轨时间轴 ----
const palette = ['#12a594', '#2f7ef7', '#8b7cf6', '#e5a323', '#1faa6b', '#e15b78', '#536a88', '#007996', '#bf6b45']
const trackDefs = [
  { key: 'videoLabel', title: '视频' },
  { key: 'neuralLabel', title: '神经' },
  { key: 'eegStage', title: '分期' },
  { key: 'finalLabel', title: '最终' },
] as const
const tracks = computed(() => {
  const duration = store.duration || 1
  const colorOf = new Map<string, string>()
  const colorFor = (label: string) => {
    if (!label) return '#c3cfdf'
    if (!colorOf.has(label)) colorOf.set(label, palette[colorOf.size % palette.length])
    return colorOf.get(label)!
  }
  return trackDefs.map(def => {
    const segs: { left: number; width: number; color: string; frameId: number; pending: boolean; label: string }[] = []

    for (const frame of frames.value) {
      const pending = def.key === 'finalLabel' && !frame.finalLabel
      const label = pending ? '' : frame[def.key]
      const last = segs[segs.length - 1]
      if (last && !frame.seamBefore && last.label === label && last.pending === pending) {
        last.width = frame.endTime / duration * 100 - last.left
        continue
      }
      segs.push({
        label,
        left: (frame.timestamp / duration) * 100,
        width: ((frame.endTime - frame.timestamp) / duration) * 100,
        color: colorFor(label),
        frameId: frame.frameId,
        pending,
      })
    }
    return { ...def, segs }
  })
})
const cursorPct = computed(() => current.value && store.duration > 0 ? (current.value.timestamp / store.duration) * 100 : 0)

// ---- 拖动定位：底部统一时间轴 + 四轨共用一个按下即定位、拖动全程联动的手势 ----
const durationVal = computed(() => store.duration || 0)
let scrubRaf = 0
let pendingRatio = 0
function commitSeek(ratio: number) {
  pendingRatio = ratio
  if (scrubRaf) return
  scrubRaf = requestAnimationFrame(() => {
    scrubRaf = 0
    if (!durationVal.value) return
    seekToFrame(nearestFrameIndex(pendingRatio * durationVal.value))
  })
}
function ratioFromEvent(e: PointerEvent, el: HTMLElement) {
  const rect = el.getBoundingClientRect()
  return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
}
function onRailDown(e: PointerEvent) { onRailDownEl(e, e.currentTarget as HTMLElement) }
function onRailMove(e: PointerEvent) { if (e.buttons) onRailMoveEl(e, e.currentTarget as HTMLElement) }
function onRailDownEl(e: PointerEvent, el: HTMLElement) {
  if (!frames.value.length || busy.value) return
  try { el.setPointerCapture(e.pointerId) } catch { /* 合成事件无活动指针，可安全忽略 */ }
  commitSeek(ratioFromEvent(e, el))
}
function onRailMoveEl(e: PointerEvent, el: HTMLElement) {
  commitSeek(ratioFromEvent(e, el))
}
const bottomTrack = ref<HTMLElement | null>(null)
function onBottomDown(e: PointerEvent) { if (bottomTrack.value) onRailDownEl(e, bottomTrack.value) }
function onBottomMove(e: PointerEvent) { if (bottomTrack.value && e.buttons) onRailMoveEl(e, bottomTrack.value) }

// ---- 复核门禁：全部冲突裁决完成后才能返回 ----
onBeforeUnmount(() => cancelAnimationFrame(scrubRaf))
const canFinish = computed(() => !!frames.value.length && !busy.value && !pendingConflicts.value.length && !error.value)
async function finish() {
  if (!canFinish.value) return
  finishing.value = true
  savedMessage.value = ''
  try {
    await store.completeReview()
    await router.replace('/mpfc')
  } catch (err) {
    finalizeFailed.value = true
    error.value = err instanceof Error ? err.message : '定稿失败'
  } finally { finishing.value = false }
}
</script>

<template>
  <div class="rev">
    <section v-if="!exp" class="rev__empty">
      <EmptyState title="尚未选择实验数据" hint="导入一组数据后，即可在统一时间轴上比对该实验的行为与神经标签。" />
      <AppButton variant="primary" size="md" icon="plus" @click="modalOpen = true">选择实验数据</AppButton>
    </section>

    <section v-else-if="loading || !current" class="rev__empty">
      <p role="status">{{ loading ? '正在同步实验记录…' : error || '没有可复核的记录' }}</p>
      <AppButton v-if="!loading" @click="load">重新加载</AppButton>
      <AppButton variant="ghost" @click="router.push('/mpfc')">返回工作区</AppButton>
    </section>
    <template v-else>
      <div class="rev__grid">
        <section class="rev__left">
          <div class="viewer">
            <div class="viewer__tabs">
              <strong>行为视频</strong>
              <span class="mono">视频帧 {{ current.videoFrameStart }} · 钙样本 {{ current.frameId }}</span>
              <label>钙活动
                <select v-model="neuron" aria-label="钙活动神经元">
                  <option v-for="n in store.neurons" :key="n.id">{{ n.id }}</option>
                </select>
              </label>
            </div>
            <div class="viewer__body">
              <video v-if="videoSrc && !videoFailed" ref="video" :src="videoSrc" crossorigin="use-credentials" preload="metadata" muted playsinline
                @loadedmetadata="syncVideo" @play="playing = true" @pause="playing = false"
                @timeupdate="onTimeUpdate" @ended="onVideoEnded" @error="videoFailed = true"></video>
              <div v-else class="player__missing">视频加载失败</div>
              <PhysiologicalSignalFigure v-if="store.dataset" :frames="store.dataset.frames" :neuron-id="neuron"
                :condition-id="exp.condition" :current-timestamp="current.timestamp" />
            </div>
          </div>

          <div class="tracks">
            <div v-for="track in tracks" :key="track.key" class="track">
              <span class="track__label">{{ track.title }}</span>
              <div class="track__rail"
                @pointerdown="onRailDown"
                @pointermove="onRailMove">
                <span v-for="seg in track.segs" :key="seg.frameId" class="track__seg"
                  :class="{ 'is-pending': seg.pending }"
                  :style="{ left: seg.left + '%', width: seg.width + '%', background: seg.color }"
                  :title="`帧 ${seg.frameId}`"></span>
                <span v-if="track.key === 'finalLabel'" v-for="c in conflicts" :key="'c' + c.frameId" class="track__conflict"
                  :class="{ reviewed: c.reviewed }"
                  :style="{ left: (c.timestamp / (store.duration || 1)) * 100 + '%' }"
                  :title="`分歧 帧 ${c.frameId}`"
                  @pointerdown.stop
                  @click="jumpToFrameId(c.frameId)"></span>
                <i class="track__cursor" :style="{ left: cursorPct + '%' }"></i>
              </div>
            </div>
          </div>
        </section>

        <!-- 右：证据与裁决 -->
        <aside class="rev__right" v-if="current">
          <div class="conflict-head">
            <button class="conflict-nav" :disabled="busy || !visibleTasks.length" @click="jumpToConflict(-1)">‹ 上一区间</button>
            <strong class="mono">{{ conflictPos === -1 ? '—' : `区间 ${conflictPos + 1} / ${visibleTasks.length}` }}</strong>
            <button class="conflict-nav" :disabled="busy || !visibleTasks.length" @click="jumpToConflict(1)">下一区间 ›</button>
          </div>

          <div class="evidence">
            <div class="ev-row">
              <span class="ev-label">复核范围</span>
              <strong class="mono">{{ formatTimestamp(current.timestamp) }} – {{ formatTimestamp(current.endTime) }}</strong>
              <span class="ev-conf mono">#{{ current.frameId }}</span>
            </div>
            <div v-for="item in evidence" :key="item.label" class="ev-row">
              <span class="ev-label">{{ item.label }}</span>
              <strong>{{ withBehaviorZh(item.value) || '—' }}</strong>
              <span class="ev-conf mono" :class="{ low: item.score != null && item.score < rules.threshold }">
                {{ item.value && item.score != null ? item.score.toFixed(2) : '—' }}
              </span>
            </div>
            <div class="ev-flag" :class="{ 'is-ok': current.finalLabel }">
              {{ current.finalLabel ? (current.reviewed ? '已复核' : '自动保留') + ' · ' + withBehaviorZh(current.finalLabel) : current.reasons.join('、') }}
            </div>
          </div>

          <div class="verdict">
            <h4>{{ sleepTask ? '确认睡眠分期' : '确认统一标签' }}</h4>
            <div v-if="sleepTask" class="verdict__quick">
              <button v-for="stage in stageChoices" :key="stage" :disabled="busy" @click="setFinal(stage)">{{ stage === 'W' ? 'Wake' : stage }}</button>
            </div>
            <div v-else class="verdict__quick">
              <button :disabled="busy || !videoChoice" @click="setFinal(videoChoice)">采用视频</button>
              <button :disabled="busy || !neuralChoice" @click="setFinal(neuralChoice)">采用神经</button>
            </div>
            <button class="more" :disabled="busy" :aria-expanded="otherOpen" @click="otherOpen = !otherOpen">{{ otherOpen ? '收起词表' : '从统一词表选择其他标签' }}</button>
            <div v-if="otherOpen" class="verdict__labels">
              <button v-for="label in rules.vocabulary" :key="label" :disabled="busy" @click="setFinal(label)">{{ withBehaviorZh(label) }}</button>
            </div>
            <p v-if="saving || savedMessage" role="status" class="saved-msg">{{ saving ? '保存中…' : savedMessage }}</p>
            <p v-if="error" role="alert" class="failure">{{ error }} <button v-if="finalizeFailed" @click="error = ''; finish()">重试定稿</button></p>
          </div>

          <div class="conflict-queue">
            <div class="queue-head">
              <select v-model="filter" aria-label="筛选复核区间">
                <option value="all">全部任务 ({{ conflicts.length }})</option>
                <option value="pending">仅待复核</option>
                <option>睡眠分期冲突</option><option>行为分歧</option>
                <option value="低置信度">置信度低于 {{ rules.threshold.toFixed(2) }}</option>
                <option>无法判定</option><option>候选不唯一</option>
              </select>
              <b>待复核 {{ pendingConflicts.length }} / {{ conflicts.length }}</b>
            </div>
            <div class="queue-body">
              <button v-for="c in visibleTasks" :key="c.frameId" class="queue-item" :disabled="busy"
                :class="{ active: current.frameId === c.frameId }" :title="c.reasons.join('、')" @click="jumpToFrameId(c.frameId)">
                <span class="mono">#{{ c.frameId }}</span>
                <span class="mono">{{ formatTimestamp(c.timestamp) }}</span>
                <span class="queue-item__labels">{{ c.reviewed ? withBehaviorZh(c.finalLabel) : c.reasons.join('、') }}</span>
                <i :class="c.reviewed ? 'done' : 'flag'"></i>
              </button>
              <p v-if="!visibleTasks.length" class="queue-empty">没有符合条件的任务</p>
            </div>
          </div>
          <div class="rev__nav">
            <AppButton variant="ghost" size="sm" :disabled="busy" @click="router.push('/mpfc')">稍后复核</AppButton>
            <AppButton variant="primary" size="md" icon="arrow" :disabled="!canFinish" :loading="finishing" @click="finish">{{ finishing ? '正在定稿…' : '确认定稿并进入工作区' }}</AppButton>
          </div>
        </aside>
      </div>

      <!-- 底部：统一时间拖动轴（视频 / 脑电 / 四轨共用） -->
      <footer class="rev__timeline">
        <button class="tl-btn tl-btn--main" :disabled="!frames.length || videoFailed" @click="togglePlay" :title="playing ? '暂停' : '播放'">
          {{ playing ? '❚❚' : '▶' }}
        </button>
        <div ref="bottomTrack" class="tl-track" :class="{ disabled: !frames.length }"
          @pointerdown="onBottomDown" @pointermove="onBottomMove">
        <div class="tl-behavior">
            <template v-if="tracks.length">
              <span v-for="(seg, i) in tracks[3].segs" :key="i" class="tl-seg"
                :style="{ left: seg.left + '%', width: seg.width + '%', background: seg.color }"></span>
            </template>
          </div>
          <span v-for="c in conflicts" :key="'b' + c.frameId" class="tl-conflict"
            :class="{ reviewed: c.reviewed }"
            :style="{ left: (c.timestamp / (store.duration || 1)) * 100 + '%' }"
            :title="`分歧 帧 ${c.frameId}`"
            @pointerdown.stop
            @click="jumpToFrameId(c.frameId)"></span>
          <i class="tl-cursor" :style="{ left: cursorPct + '%' }"></i>
        </div>
        <span class="tl-time mono">{{ current ? formatTimestamp(current.timestamp) : '—' }} / {{ formatTimestamp(store.duration) }}</span>
      </footer>
    </template>

    <ExperimentSelectionModal :open="modalOpen" @close="modalOpen = false" />
  </div>
</template>

<style scoped>
.rev { max-width: var(--layout-max); margin: 0 auto; padding: 20px 28px 24px; height: max(735px, calc(100vh - var(--topbar-h))); display: flex; flex-direction: column; overflow: hidden; }
.rev__empty { display: flex; flex-direction: column; align-items: center; gap: 16px; margin: auto 0; }
.rev__grid { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(410px, 1fr); grid-template-rows: minmax(0, 1fr); gap: 16px; align-items: stretch; }
.rev__left, .rev__right { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); min-width: 0; min-height: 0; overflow: hidden; }
.rev__left { display: flex; flex-direction: column; }
.tracks { min-width: 0; max-width: 100%; overflow: hidden; }
.track, .track__rail { min-width: 0; }
.track__rail { overflow: hidden; }

.player__missing { flex: 1; display: grid; place-content: center; color: var(--text-faint); background: var(--bg-subtle); border-radius: var(--radius); }

.viewer { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 14px 14px 6px; gap: 8px; }
.viewer__tabs { display:flex; align-items:center; gap:14px; font-size:14px; color:#526582; flex-wrap:wrap; }
.viewer__tabs label { margin-left:auto; }
.viewer__tabs strong { color:var(--text-strong); font-size:16px; }
.rev select { color:var(--text); background:white; border:1px solid var(--border-strong); border-radius:6px; padding:4px 8px; }
.viewer__body { flex:1; min-height:0; display:grid; grid-template-columns:1fr 1fr; grid-template-rows:minmax(0,1fr); gap:10px; }
.viewer__body video { width:100%; min-width:0; height:100%; object-fit:contain; background:#101b2e; border-radius:var(--radius); }
.viewer__body > * { min-width:0; }
.more { background:none; color:var(--brand-text); border:none; font-size:14px; padding:6px 0 0; }
.ev-conf.low,.failure { color:#ac3142; font-size:14px; }
.failure button { color:inherit; background:none; text-decoration:underline; border:0; }
.rev :focus-visible { outline:2px solid var(--brand-strong); outline-offset:2px; }
.tracks { padding: 10px 14px 14px; display: flex; flex-direction: column; gap: 8px; }
.track { display: grid; grid-template-columns: 40px 1fr; align-items: center; gap: 10px; }
.track__label { font-size: 12.5px; color: var(--text-faint); text-align: right; }
.track__rail { position: relative; height: 16px; background: var(--bg-subtle); border-radius: 5px; cursor: pointer; touch-action: none; user-select: none; }
.track__seg { position: absolute; top: 2px; bottom: 2px; border-radius: 2px; opacity: .85; pointer-events: none; }
.track__seg.is-pending { opacity: .3; }
.track__conflict { position: absolute; top: -4px; width: 7px; height: 7px; transform: translateX(-50%) rotate(45deg); background: var(--warn); cursor: pointer; z-index: 2; }
.track__conflict.reviewed { background: var(--ok); opacity: .6; }
.track__cursor { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--text-strong); z-index: 3; pointer-events: none; }

.rev__timeline { display: flex; align-items: center; gap: 14px; margin-top: 14px; padding: 12px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); }
.tl-btn { width: 36px; height: 36px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface); color: var(--text-muted); font-size: 15.5px; display: grid; place-items: center; transition: all var(--dur); flex: 0 0 auto; }
.tl-btn--main { background: var(--brand); border: 0; color: #fff; box-shadow: 0 4px 12px rgba(47,126,247,.28); }
.tl-btn--main:hover:not(:disabled) { background: var(--brand-strong); }
.tl-btn:disabled { opacity: .4; cursor: not-allowed; }
.tl-track { flex: 1; min-width: 0; position: relative; height: 22px; background: var(--bg-subtle); border-radius: 7px; cursor: pointer; touch-action: none; user-select: none; overflow: hidden; }
.tl-track.disabled { cursor: default; }
.tl-behavior { position: absolute; inset: 0; pointer-events: none; }
.tl-seg { position: absolute; top: 0; bottom: 0; opacity: .8; }
.tl-conflict { position: absolute; top: -2px; width: 9px; height: 9px; transform: translateX(-50%) rotate(45deg); background: var(--warn); cursor: pointer; z-index: 2; box-shadow: 0 0 0 2px #fff; }
.tl-conflict.reviewed { background: var(--ok); }
.tl-cursor { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text-strong); z-index: 3; pointer-events: none; }
.tl-time { flex: 0 0 auto; color: var(--text-muted); font-size: 14.5px; }

.rev__right { padding: 16px; display: flex; flex-direction: column; gap: 10px; overflow: auto; }
.conflict-head { display: flex; align-items: center; justify-content: space-between; }
.conflict-head strong { color: var(--warn); font-size: 15.5px; }
.conflict-nav { border: 1px solid var(--border); background: var(--surface); color: var(--text-muted); font-size: 13px; padding: 6px 10px; border-radius: 7px; transition: all var(--dur); }
.conflict-nav:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.conflict-nav:disabled { opacity: .4; }
.evidence { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; }
.ev-row { display: flex; align-items: center; gap: 12px; padding: 5px 0; border-bottom: 1px dashed var(--border); }
.ev-row:last-of-type { border-bottom: 0; }
.ev-label { width: 104px; font-size: 13px; color: #536888; }
.ev-row strong { flex: 1; font-size: 14px; color: var(--text-strong); overflow-wrap:anywhere; }
.ev-conf { font-size: 13px; color: var(--text-muted); }
.ev-flag { margin-top: 10px; display: flex; align-items: center; gap: 8px; font-size: 14.5px; color:#915407; background: var(--warn-soft); padding: 9px 12px; border-radius: 8px; }
.ev-flag.is-ok { color:#08734f; background: var(--ok-soft); }
.verdict h4 { font-size: 15px; color: var(--text); margin-bottom: 10px; }
.verdict__quick { display: grid; grid-auto-flow:column; grid-auto-columns:1fr; gap: 7px; }
.verdict__quick button { padding: 9px 4px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text-muted); font-size: 14px; transition: all var(--dur); }
.verdict__quick button:hover:not(:disabled) { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
.verdict__quick button:disabled { opacity: .45; }
.verdict__labels { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 7px; }
.verdict__labels button { padding: 6px 12px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg-subtle); color: var(--text); font-size: 14px; text-transform: capitalize; }
.verdict__labels button:hover { border-color: var(--brand); color: var(--brand-text); }
.saved-msg { margin-top: 8px; font-size: 14px; color: var(--ok); }
.conflict-queue { flex: 1; min-height: 120px; display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-subtle); overflow: hidden; }
.queue-head { display: flex; justify-content: space-between; align-items: center; padding: 9px 12px; border-bottom: 1px solid var(--border); color: var(--text-faint); font-size: 13px; }
.queue-head b { color:#915407; }
.queue-body { flex: 1; overflow: auto; padding: 4px; }
.queue-item { display: grid; grid-template-columns: 40px 90px 1fr 12px; gap: 8px; align-items: center; width: 100%; padding: 6px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--text-muted); font-size: 13px; text-align: left; }
.queue-item:hover { background: var(--panel); }
.queue-item.active { background: var(--brand-soft); color: var(--text-strong); }
.queue-item__labels { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: capitalize; }
.queue-item i { width: 8px; height: 8px; border-radius: 50%; }
.queue-item i.flag { background: var(--warn); box-shadow: 0 0 0 3px var(--warn-soft); }
.queue-item i.done { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.queue-empty { padding: 14px; color: var(--text-faint); font-size: 14px; text-align: center; }
.rev__nav { display: flex; justify-content: space-between; gap: 10px; margin-top: auto; }
@media (max-width:1120px) {
  .viewer__body { grid-template-columns:1fr; grid-template-rows:1fr 1fr; }
}
@media (max-width:940px) {
  .rev { height:auto; padding:12px; overflow:visible; }
  .rev__grid { grid-template-columns:1fr; grid-template-rows:auto auto; }
  .viewer__body { grid-template-columns:1fr 1fr; grid-template-rows:290px; }
  .queue-body { max-height:180px; }
  .rev__timeline { position:sticky; bottom:0; z-index:4; flex-wrap:wrap; box-shadow:0 -3px 15px #24334b12; }
}
@media (max-width:620px) {
  .viewer__body { grid-template-columns:1fr; grid-template-rows:220px 265px; }
  .viewer__tabs { gap:6px; }
  .rev__right { padding:10px; }
  .ev-label { width:76px; }
  .rev__nav { flex-wrap:wrap; }
  .rev__timeline { gap:6px; padding:8px; }
  .tl-time { font-size:12px; }
}
</style>
