import type { AnalysisBundle } from '@/types/models'
import { apiBase, apiFetch } from '@/services/api/http'
import { fetchStaticJson, isStaticDemoMode } from '@/services/api/staticDemo'

/*
 * 科研分析 API：一次性取回后端预计算分析包。
 * 页面只负责选择 Condition、请求分析包、渲染后端结果，
 * 不做 Module 均值 / 网络矩阵 / 状态空间 / 转换统计等浏览器端计算。
 */

export interface AnalysisApi {
  getAnalysisBundle(conditionIds: string[]): Promise<AnalysisBundle>
}

export const analysisApi: AnalysisApi = {
  async getAnalysisBundle(conditionIds) {
    if (!conditionIds.length) throw new Error('至少需要一个 Condition')
    const matches = (ids: string[]) => ids.length === conditionIds.length && conditionIds.every(id => ids.includes(id))
    const validate = (bundle: AnalysisBundle) => {
      if (!matches(bundle.conditions) || conditionIds.some(id => !bundle.metrics?.[id])) {
        throw new Error('分析包与所选条件不匹配，请检查数据版本')
      }
      return bundle
    }
    if (isStaticDemoMode) {
      const index = await fetchStaticJson<Array<{ conditions: string[]; file: string }>>('analyses/index.json')
      const match = index.find(item => matches(item.conditions))
      if (!match) throw new Error('所选组合暂无对应分析包，请调整条件或补齐数据')
      return validate(await fetchStaticJson<AnalysisBundle>(`analyses/${match.file}`))
    }
    const query = encodeURIComponent(conditionIds.join(','))
    const response = await apiFetch(`${apiBase}/analysis?conditions=${query}`)
    if (response.status === 404) throw new Error('所选组合暂无对应分析包，请调整条件或补齐数据')
    if (!response.ok) {
      let message = `科研分析数据请求失败 (${response.status})`
      try { message = (await response.json()).error ?? message } catch { /* 保留默认信息 */ }
      throw new Error(message)
    }
    return validate(await response.json())
  },
}
