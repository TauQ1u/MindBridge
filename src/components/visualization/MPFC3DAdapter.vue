<script setup lang="ts">
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MPFCNeuronRoot } from '@/modules/neuron3d/MPFCNeuronRoot'
import { type VisualizationDataset } from '@/services/api/visualizationApi'

const props = defineProps<{
  dataset: VisualizationDataset
  frameIndex: number
  selectedNeuronId?: string
  highlightNeuronIds?: string[]
  topNeuronIds?: string[]
  highlightColor?: string
}>()
const emit = defineEmits<{
  neuronSelect: [id: string | null]
}>()
const host = ref<HTMLElement | null>(null)
let root: Root | null = null
/*
 * 渲染去重：神经数据按帧网格采样（约 0.5s 一帧），
 * 播放时 currentTimestamp 每帧视频都会变化，但 3D 场景
 * 只需要帧粒度更新。量化到帧索引后跳过重复渲染，
 * 把 React 重渲染频率从 ~30 次/s 降到 ~2 次/s。
 */
let lastRenderedIndex = -1
let lastRenderedNeuron: string | undefined
let lastRenderedHighlight = ''

function render() {
  if (!root) return
  const dataset = props.dataset
  const index = props.frameIndex
  const instant = Math.abs(index - lastRenderedIndex) !== 1 ||
    !!dataset.frames[Math.max(index, lastRenderedIndex)]?.seamBefore ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const highlightKey = `${(props.highlightNeuronIds ?? []).join(',')}|${(props.topNeuronIds ?? []).join(',')}|${props.highlightColor ?? ''}`
  if (index === lastRenderedIndex && props.selectedNeuronId === lastRenderedNeuron && highlightKey === lastRenderedHighlight) return
  lastRenderedIndex = index
  lastRenderedNeuron = props.selectedNeuronId
  lastRenderedHighlight = highlightKey
  root.render(createElement(MPFCNeuronRoot, {
    dataset,
    frameIndex: index, instant,
    selectedNeuronId: props.selectedNeuronId,
    highlightNeuronIds: props.highlightNeuronIds,
    topNeuronIds: props.topNeuronIds,
    highlightColor: props.highlightColor,
    onNeuronSelect: (id) => emit('neuronSelect', id),
  }))
}

function load() {
  lastRenderedIndex = -1
  render()
}
onMounted(() => { if (host.value) root = createRoot(host.value); load() })
watch(() => props.dataset, load)
watch(() => [props.frameIndex, props.selectedNeuronId, props.highlightNeuronIds, props.topNeuronIds, props.highlightColor], render)
onBeforeUnmount(() => { root?.unmount(); root = null })
</script>

<template>
  <div class="adapter-stage">
    <div ref="host" class="react-3d-host" />
  </div>
</template>

<style scoped>
.adapter-stage,.react-3d-host{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}.react-3d-host{background:var(--scene-bg-neuron)}.react-3d-host :deep(.scene-container){position:absolute;inset:0;width:100%;height:100%;overflow:hidden}.react-3d-host :deep(canvas){display:block;width:100%!important;height:100%!important}
/* 原版 NeuronScene 自带的场景装配遮罩（模型加载期间显示） */
.react-3d-host :deep(.neuron-loading-mask){position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:#000;color:#dbe7f5;font-size: 15px;pointer-events:none}
.react-3d-host :deep(.neuron-loading-mask span){color:#7d93b2;font-size: 13px}
.react-3d-host :deep(.intro-loading-spinner){animation:adapter-spin 1s linear infinite;color:#4fc3e8}
@keyframes adapter-spin{to{transform:rotate(360deg)}}
</style>
