<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { NeuronFrame } from '@neuron3d/neuron/neuronUtils'
import { signalApi, type EegEmgData } from '@/services/api/signalApi'
import { indexAt } from '@/utils/review'

const props = defineProps<{
  conditionId: string
  frames: NeuronFrame[]
  currentTimestamp: number
  neuronId?: string
}>()
const channels = [
  { key: 'eeg1', label: 'EEG1', color: '#2f7ef7' },
  { key: 'eeg2', label: 'EEG2', color: '#8053cf' },
  { key: 'emg', label: 'EMG', color: '#d96416' },
  { key: 'activ', label: 'Activ', color: '#008777' },
] as const
const canvas = ref<HTMLCanvasElement | null>(null)
const data = shallowRef<EegEmgData | null>(null)
const error = ref('')
const index = computed(() => indexAt(props.frames, props.currentTimestamp, frame => Number(frame.stamp)))
const tick = computed(() => props.frames[index.value]?.clock)
let token = 0

async function load() {
  const id = ++token
  data.value = null
  error.value = ''
  try {
    const result = await signalApi.loadEegEmg(props.conditionId)
    if (id === token) data.value = result
  } catch (e) {
    if (id === token) error.value = e instanceof Error ? e.message : '信号加载失败'
  }
}

function range(samples: number[]) {
  const sorted = samples.filter(Number.isFinite).sort((a, b) => a - b)
  const low = sorted[Math.floor(sorted.length * .01)] ?? 0
  const high = sorted[Math.floor(sorted.length * .99)] ?? 1
  return { low, span: Math.max(high - low, .00001) }
}
const limits = computed(() => channels.map(({ key }) => {
  const values = data.value?.[key]
  const samples: number[] = []
  if (values) for (let i = 0; i < values.length; i += 37) samples.push(values[i])
  return range(samples)
}))
const calcium = computed(() => {
  const id = props.neuronId
  return id ? range(props.frames.map(f => f.values[id] ?? NaN)) : null
})

function draw() {
  const el = canvas.value
  const ctx = el?.getContext('2d')
  const point = tick.value
  if (!ctx || !el || !point || !el.clientWidth) return
  const w = el.clientWidth, h = el.clientHeight
  const dpr = Math.min(window.devicePixelRatio, 2)
  el.width = Math.round(w * dpr)
  el.height = Math.round(h * dpr)
  ctx.scale(dpr, dpr)
  const frames = props.frames
  let first = index.value, last = first
  while (first > 0 && first > index.value - 6 && !frames[first].seamBefore) first--
  while (last + 1 < frames.length && last < index.value + 6 && !frames[last + 1].seamBefore) last++
  const start = frames[first].clock!.eegSampleStart
  const end = frames[last].clock!.eegSampleEnd
  const left = 52, right = w - 10
  const x = (sample: number) => left + (sample - start) / (end - start) * (right - left)
  const rowH = (h - 22) / (channels.length + (props.neuronId ? 1 : 0))
  ctx.fillStyle = '#e3edff'
  ctx.fillRect(x(point.eegSampleStart), 0, x(point.eegSampleEnd) - x(point.eegSampleStart), h - 22)
  ctx.font = '600 12px Consolas, monospace'
  ctx.textBaseline = 'middle'
  const axis = (i: number, label: string, color: string, limits: { low: number; span: number }) => {
    const top = rowH * i
    ctx.fillStyle = color
    ctx.fillText(label, 6, top + rowH / 2)
    ctx.fillStyle = '#e1e7f1'
    ctx.fillRect(left, top + rowH / 2, right - left, 1)
    ctx.strokeStyle = color
    ctx.beginPath()
    return (v: number) => top + rowH * (.9 - .8 * Math.max(0, Math.min(1, (v - limits.low) / limits.span)))
  }
  if (props.neuronId && calcium.value) {
    const y = axis(0, 'ΔF/F', '#143568', calcium.value)
    let connected = false
    for (let j = first; j <= last; j++) {
      const v = frames[j].values[props.neuronId]
      if (v == null) { connected = false; continue }
      const px = x(frames[j].clock!.eegSampleStart)
      if (connected) ctx.lineTo(px, y(v))
      else ctx.moveTo(px, y(v))
      ctx.fillStyle = '#143568'
      ctx.fillRect(px - 2, y(v) - 2, 4, 4)
      connected = true
    }
    ctx.stroke()
  }
  channels.forEach((channel, i) => {
    const y = axis(i + Number(!!props.neuronId), channel.label, channel.color, limits.value[i])
    const values = data.value?.[channel.key]
    if (!values) return
    for (let j = start; j < Math.min(end, values.length); j++) {
      if (j === start) ctx.moveTo(x(j), y(values[j]))
      else ctx.lineTo(x(j), y(values[j]))
    }
    ctx.stroke()
  })
  ctx.fillStyle = '#1d64d8'
  ctx.fillRect(x(point.eegSampleStart), 0, 1.5, h - 22)
  ctx.fillStyle = '#536888'
  ctx.font = '12px Consolas, monospace'
  ctx.fillText(Number(frames[first].stamp).toFixed(2) + ' s', left, h - 10)
  ctx.textAlign = 'right'
  ctx.fillText((Number(frames[last].stamp) + (end - frames[last].clock!.eegSampleStart) / (data.value?.sampleRate || 1000)).toFixed(2) + ' s', right, h - 10)
}

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(draw)
  if (canvas.value) observer.observe(canvas.value)
})
watch(() => props.conditionId, load, { immediate: true })
watch([tick, data, calcium], draw, { flush: 'post' })
onBeforeUnmount(() => { token++; observer?.disconnect() })
</script>

<template>
  <div class="signals">
    <canvas ref="canvas" aria-label="同步钙活动、脑电、肌电与 Activ 波形" />
    <div class="signal-note">
      <span v-if="error" role="alert">{{ error }} <button @click="load">重试</button></span>
      <span v-else-if="!data">正在读取脑电和肌电记录…</span>
      <span v-else-if="tick">蓝色区间对应采样 [{{ tick.eegSampleStart }}, {{ tick.eegSampleEnd }})</span>
    </div>
  </div>
</template>

<style scoped>
.signals { display:grid; grid-template-rows:minmax(0,1fr) auto; min-height:216px; height:100%; background:white; }
.signals canvas { display:block; width:100%; height:100%; min-height:0; }
.signal-note { font-size:12px; color:#536888; text-align:center; padding:4px 0; }
.signal-note [role=alert] { color:#ad3442; }
</style>
