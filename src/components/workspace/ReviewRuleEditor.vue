<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Experiment } from '@/types/models'
import { readRules, saveRules } from '@/services/data/record'
import { cleanLabel, defaultRules } from '@/utils/review'

const props = defineProps<{ experiment: Experiment }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const rules = ref(readRules(props.experiment))
const added = ref('')
const message = ref('')
const labels = computed(() => rules.value.vocabulary)
function addLabel() {
  const value = cleanLabel(added.value)
  if (!value || labels.value.includes(value)) { message.value = '请输入有效且不重复的标签'; return }
  labels.value.push(value)
  added.value = message.value = ''
}
function save() {
  const { threshold, mappings, relations } = rules.value
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1 || !labels.value.length) {
    message.value = '请保留至少一个标签，并填写 0 到 1 之间的阈值'
    return
  }
  for (const entry of mappings) entry.raw = cleanLabel(entry.raw)
  if (mappings.some(m => !m.raw || !labels.value.includes(m.label)) ||
    new Set(mappings.map(m => JSON.stringify([m.source, m.raw]))).size !== mappings.length) {
    message.value = '请补全映射，同一来源的原始标签只能映射一次'
    return
  }
  if (relations.some(r => r.left === r.right || !labels.value.includes(r.left) || !labels.value.includes(r.right)) ||
    new Set(relations.map(r => JSON.stringify([r.left, r.right].sort()))).size !== relations.length) {
    message.value = '每对不同标签只能设置一种关系，请检查关系表'
    return
  }
  if (added.value.trim()) {
    message.value = '请先添加新标签或清空输入框'
    return
  }
  try {
    saveRules(props.experiment, rules.value)
    emit('saved')
  } catch { message.value = '规则保存失败，请检查浏览器会话存储权限' }
}
</script>

<template>
  <section class="rules">
    <h3>{{ experiment.displayName }}的复核规则</h3>
    <p>设置仅在本次浏览器会话生效。保留原有复核任务，在已有预测上补充检查。</p>
    <p v-if="experiment.imported">保存后需重新处理并定稿。已保存的有效裁决会保留。</p>
    <label>置信度低于 <input v-model.number="rules.threshold" type="number" min="0" max="1" step="0.01" /> 的区间加入复核</label>
    <h4>统一词表</h4>
    <div class="line">
      <button v-for="(label, i) in labels" :key="label" :aria-label="'移除 ' + label" @click="labels.splice(i, 1)">{{ label }} ×</button>
      <input v-model="added" placeholder="新标签" aria-label="新标签" @keydown.enter.prevent="addLabel" /><button @click="addLabel">添加</button>
    </div>
    <h4>模型输出映射</h4>
    <p>默认按同名标签匹配，Wake 记为 W。</p>
    <div v-for="(m, i) in rules.mappings" :key="i" class="line">
      <select v-model="m.source" aria-label="模型来源"><option value="video">视频</option><option value="neural">钙活动</option><option value="eeg">EEG / EMG</option></select>
      <input v-model.trim="m.raw" placeholder="原始标签" aria-label="原始标签" /> 映射到
      <select v-model="m.label" aria-label="统一标签"><option v-for="v in labels" :key="v">{{ v }}</option></select>
      <button @click="rules.mappings.splice(i, 1)">移除</button>
    </div>
    <button @click="rules.mappings.push({ source: 'video', raw: '', label: labels[0] })">添加映射</button>
    <h4>标签关系</h4>
    <div v-for="(r, i) in rules.relations" :key="i" class="line">
      <select v-model="r.left" aria-label="标签一"><option v-for="v in labels" :key="v">{{ v }}</option></select>
      <select v-model="r.kind" aria-label="关系"><option value="exclusive">互斥</option><option value="compatible">相容</option></select>
      <select v-model="r.right" aria-label="标签二"><option v-for="v in labels" :key="v">{{ v }}</option></select>
      <button @click="rules.relations.splice(i, 1)">移除</button>
    </div>
    <button @click="rules.relations.push({ left: labels[0], right: labels[1], kind: 'exclusive' })">添加关系</button>
    <p v-if="message" role="alert">{{ message }}</p>
    <footer><button @click="rules = defaultRules()">恢复默认</button><button @click="emit('close')">取消</button><button class="save" @click="save">保存规则</button></footer>
  </section>
</template>

<style scoped>
.rules { padding:12px 24px; display:grid; gap:10px; justify-items:start; font-size:14px; }
.rules p { color:#526482; }
.rules h4 { margin:6px 0 0; }
.line,footer { display:flex; flex-wrap:wrap; align-items:center; gap:7px; }
.rules :is(input,button,select) { font-size:14px; border:1px solid var(--border-strong); background:var(--surface-alt); border-radius:6px; color:var(--text); padding:6px 10px; }
.rules input { width:120px; background:white; }
.rules .save { background:var(--brand-strong); color:white; }
.rules [role=alert] { color:#ac3142; }
footer { justify-self:end; margin-top:12px; }
</style>
