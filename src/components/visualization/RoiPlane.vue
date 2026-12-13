<script setup lang="ts">
import { computed } from 'vue'
import { moduleColor, normalizedActivity } from '@neuron3d/neuron/neuronUtils'
import type { VisualizationDataset } from '@/services/api/visualizationApi'

const props = defineProps<{
  dataset: VisualizationDataset
  frameIndex: number
  selected?: string
  highlighted?: string[]
  highlightColor?: string
}>()
const emit = defineEmits<{ select: [id: string] }>()
const points = computed(() => Array.from(props.dataset.positions.values()))
const box = computed(() => {
  const xs = points.value.map(p => p.x), ys = points.value.map(p => p.y)
  const x = Math.min(...xs), y = Math.min(...ys)
  const width = Math.max(...xs) - x, height = Math.max(...ys) - y
  const scale = Math.max(width, height, 1) / 500
  const pad = 20 * scale
  return { scale, view: [x - pad, y - pad, width + pad * 2, height + pad * 2].join(' ') }
})
const nodes = computed(() => points.value.map(p => {
  const id = p.neuronName
  const value = props.dataset.frames[props.frameIndex]?.values[id]
  const level = normalizedActivity(value, props.dataset.norm[id])
  const dimmed = props.highlighted?.length && !props.highlighted.includes(id)
  return { ...p, id, value, radius: (4 + 4 * (level ?? 0)) * box.value.scale,
    color: level == null ? '#8995a3' : props.highlighted?.includes(id) && props.highlightColor ? props.highlightColor : moduleColor(p.moduleId),
    opacity: dimmed ? .15 : .48 + .52 * (level ?? 0) }
}))
const edges = computed(() => (props.dataset.edgeFrames[props.frameIndex] ?? []).flatMap(edge => {
  const from = props.dataset.positions.get(edge.source), to = props.dataset.positions.get(edge.target)
  return from && to ? [{ from, to, weight: edge.weight }] : []
}))
</script>

<template>
  <svg class="plane" :viewBox="box.view" aria-label="ROI 原始坐标与功能共活动网络">
    <line v-for="(e, i) in edges" :key="i" :x1="e.from.x" :y1="e.from.y" :x2="e.to.x" :y2="e.to.y"
      stroke="#9bbfdc" :stroke-opacity="e.weight * .82" :stroke-width="(.6 + e.weight) * box.scale" />
    <circle v-for="n in nodes" :key="n.id" :cx="n.x" :cy="n.y" :r="n.radius" :fill="n.color" :fill-opacity="n.opacity"
      :class="{ selected: n.id === selected }" role="button" tabindex="0" :aria-label="n.id"
      @click="emit('select', n.id)" @keydown.enter="emit('select', n.id)" @keydown.space.prevent="emit('select', n.id)">
      <title>{{ n.id }} ({{ n.x }}, {{ n.y }}) · ΔF/F {{ n.value?.toFixed(4) ?? '—' }}</title>
    </circle>
  </svg>
</template>

<style scoped>
.plane { position:absolute; inset:12px 0 84px; height:calc(100% - 96px); width:100%; }
circle { cursor:pointer; outline:none; }
circle:is(:hover,:focus-visible,.selected) { stroke:white; stroke-width:2; vector-effect:non-scaling-stroke; }
</style>
