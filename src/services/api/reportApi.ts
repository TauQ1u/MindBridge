import type { Experiment, ReportTask } from '@/types/models'
import { loadRecord, requireComplete, type RecordData } from '@/services/data/record'
import { labelStats } from '@/utils/review'
import { withBehaviorZh } from '@/utils/behaviorLabels'
import { analysisApi } from './analysisApi'

export const evidence = {
  overview: {
    title: '跨条件效应图', source: '总览 / 结论与跨条件效应',
    caption: '比较所选条件下统一标签的时长占比。',
    guide: '按参考条件到目标条件的顺序读数。占比差以百分点表示。',
  },
  'behavior-neural': {
    title: '行为表型与神经活动图组', source: '行为与神经 / 状态占比和群体活动热图',
    caption: '按定稿标签划分钙活动样本，比较各状态下的平均 ΔF/F。',
    guide: '沿同一标签比较各条件，区分行为持续时间与神经活动强度。',
  },
  network: {
    title: '功能共活动网络比较图', source: '功能网络 / 条件矩阵与变化矩阵',
    caption: '按神经元编号排列 Pearson 相关系数，差值为目标减参考。',
    guide: '暖色与冷色分别对应正值与负值。功能相关不代表解剖连接。',
  },
  advanced: {
    title: '群体活动分布图', source: '高级分析 / 群体活动分布',
    caption: '横轴表示群体活动均值，纵轴表示同一时刻神经元间的离散程度。',
    guide: '比较各条件点云的中心和范围，观察活动分布是否发生变化。',
  },
}

type Summary = Pick<RecordData, 'experiment' | 'timeline' | 'dataset'>
interface CreateReportInput {
  experiments: Experiment[]
  records?: Summary[]
  evidenceIds?: string[]
  pair?: { left: string; right: string }
  networkSummary?: string
}

function cell(value: string) {
  return value.replace(/[|\r\n]/g, ' ')
}

export function reportMarkdown(records: Summary[], input: CreateReportInput) {
  const names = records.map(r => cell(r.experiment.displayName))
  const rows = records.map(r => labelStats(r.timeline, r.dataset.frames))
  const left = input.pair ? records.findIndex(r => r.experiment.condition === input.pair?.left) : 0
  const right = input.pair ? records.findIndex(r => r.experiment.condition === input.pair?.right) : 1
  const lines = [
    `# mPFC 神经行为分析报告 · ${names.join(' / ')}`, '',
    `生成时间 ${new Date().toLocaleString('zh-CN')}`, '', '## 实验概况与数据质量', '',
  ]
  records.forEach(({ experiment, dataset, timeline }, i) => {
    lines.push(`- ${names[i]}（${cell(experiment.experimentId)}，${dataset.version}），${dataset.positions.size} 个神经元，${timeline.length} 个区间，人工复核 ${timeline.filter(f => f.reviewed).length} 个区间。`)
  })
  if (records.some(r => r.experiment.dataNature === 'synthetic_demo')) {
    lines.push('', '本次含重采样演示记录，结果仅作描述性比较，不能据此推断给药效果。')
  }
  lines.push('', '## 定稿标签与神经活动', '', '| 条件 | 标签 | 时长（秒） | 有效时长占比 | 平均 ΔF/F |', '|---|---|---:|---:|---:|')
  rows.forEach((stats, i) => stats.forEach(row => {
    lines.push(`| ${names[i]} | ${cell(withBehaviorZh(row.label))} | ${row.seconds.toFixed(3)} | ${(100 * row.fraction).toFixed(2)}% | ${row.mean?.toFixed(4) ?? '—'} |`)
  }))
  if (rows[left] && rows[right] && left !== right) {
    const labels = new Set([...rows[left], ...rows[right]].map(row => row.label))
    const fraction = (i: number, label: string) => rows[i].find(item => item.label === label)?.fraction ?? 0
    lines.push('', `## 详细比较 · ${names[left]} → ${names[right]}`, '')
    for (const label of labels) {
      const delta = 100 * (fraction(right, label) - fraction(left, label))
      lines.push(`- ${cell(withBehaviorZh(label))} 占比变化 ${delta > 0 ? '+' : ''}${delta.toFixed(2)} 个百分点`)
    }
  }
  if (input.evidenceIds?.length) {
    lines.push('', '## 图表证据', '')
    for (const id of new Set(input.evidenceIds)) {
      const item = evidence[id as keyof typeof evidence]
      if (!item) continue
      lines.push(`### ${item.title}`, '', `来源　${item.source}`, '', `图注　${item.caption}`, '', `读图提示　${item.guide}`, '')
      if (id === 'network' && input.networkSummary) lines.push(input.networkSummary, '')
    }
  }
  lines.push('', '## 分析方法与指标说明', '', '按主时钟区间累计各标签的有效时长，以全部有效标注时长为分母。平均 ΔF/F 取对应区间内有效神经元样本的均值。', '')
  return lines.join('\n')
}

// 两种部署都从本次定稿记录生成文件，避免按条件数量复用旧模板。
export const reportApi = {
  async create(input: CreateReportInput): Promise<ReportTask> {
    const conditions = input.experiments.map(item => item.condition)
    if (!conditions.length || input.experiments.some(item => !item.imported)) throw new Error('请先完成复核')
    if (!input.records) await analysisApi.getAnalysisBundle(conditions)
    const records = input.records ?? await Promise.all(input.experiments.map(async item => requireComplete(await loadRecord(item))))
    const body = reportMarkdown(records, input)
    const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }))
    return { id: 'mindbridge-' + conditions.join('-'), status: 'ready', url }
  },
}
