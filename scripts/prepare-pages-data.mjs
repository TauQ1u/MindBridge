import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrecomputedPipelineProvider } from '../server/src/providers/PrecomputedPipelineProvider.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distData = path.join(root, 'dist', 'data')
const dataRoot = path.join(root, 'server', 'data')
const source = new PrecomputedPipelineProvider({ dataRoot, stateRoot: path.join(root, 'server', 'state') })
const json = async file => JSON.parse(await readFile(file, 'utf8'))

// 只发布 public 中已公开的实验，避免把本地新增的原始记录自动打包上网。
const published = new Set(await readdir(path.join(root, 'public', 'data', 'raw_input')))
const experiments = (await source.listExperiments()).filter(item => published.has(item.condition))
for (const item of experiments) {
  const manifest = await source.readManifest(item.condition)
  const version = manifest.versions[item.resultVersion]
  item.collectedAt = manifest.collectedAt || version.createdAt
  item.labelVersion = version.labelVersion
  const dir = path.join(dataRoot, 'experiments', item.condition, 'versions', item.resultVersion)
  if (item.packages.moduleEvidence) {
    await cp(path.join(dir, 'model_output'), path.join(distData, 'model_output', item.condition), { recursive: true })
  }
}

const analyses = []
await mkdir(path.join(distData, 'analyses'), { recursive: true })
for (const file of await readdir(source.analysesRoot)) {
  if (!file.endsWith('.json')) continue
  const src = path.join(source.analysesRoot, file)
  const { conditions } = await json(src)
  if (!conditions?.length || !conditions.every(id => published.has(id))) continue
  analyses.push({ conditions, file })
  await cp(src, path.join(distData, 'analyses', file))
}
await writeFile(path.join(distData, 'experiments.json'), JSON.stringify(experiments))
await writeFile(path.join(distData, 'analyses/index.json'), JSON.stringify(analyses))
console.log(`Prepared ${experiments.length} public experiments and ${analyses.length} analysis bundles.`)
