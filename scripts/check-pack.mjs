/**
 * Read-only publish guard: assert that `npm pack` would actually ship every
 * runtime/asset file the plugin needs, and that dev-only trees stay out.
 *
 * `files` in package.json can silently skip paths that do not exist, so this
 * checks the tarball manifest instead of trusting the declaration.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const npmArgs = ['pack', '--dry-run', '--json', '--ignore-scripts']

let raw
if (process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath)) {
  raw = execFileSync(process.execPath, [process.env.npm_execpath, ...npmArgs], { cwd: root, encoding: 'utf8' })
} else {
  raw = execFileSync('npm', npmArgs, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
}

// npm 10: `npm pack --json` prints an array of pack results.
// npm 11/12 (Node 24 on GitHub Actions): it prints an object keyed by package name.
const parsed = JSON.parse(raw)
const packed = Array.isArray(parsed) ? parsed[0] : parsed?.[Object.keys(parsed)[0]]
const files = Array.isArray(packed?.files) ? packed.files : []
const byPath = new Map(files.map((file) => [file.path, file]))

const required = [
  'index.js',
  'lib/client.js',
  'lib/catalog.js',
  'lib/controller.js',
  'lib/fallback.js',
  'lib/model.js',
  'lib/prompt-sync.js',
  'lib/store.js',
  'lib/tool-input.js',
  'cordis.patch.yml',
  'locale/zh.json',
  'locale/en.json',
  'docs/PROTOCOL.md',
  'docs/protocols/create.md',
  'docs/protocols/use.md',
  'docs/protocols/modify.md',
  'README.md',
  'LICENSE',
  'icon.svg',
]
const forbiddenPrefixes = ['src/', 'research/', 'tests/', 'scripts/', 'node_modules/']
const problems = []

for (const file of required) {
  const entry = byPath.get(file)
  if (!entry) problems.push(`缺少 ${file}（files 可能漏列，或该文件没有生成/提交）`)
  else if (!(Number(entry.size) > 0)) problems.push(`${file} 被打包但内容为空`)
}
for (const file of files) {
  if (forbiddenPrefixes.some((prefix) => file.path.startsWith(prefix))) {
    problems.push(`开发期文件不应进入发布包：${file.path}`)
  }
}

const localClient = path.join(root, 'lib', 'client.js')
if (fs.existsSync(localClient)) {
  const localSize = fs.statSync(localClient).size
  const packedSize = Number(byPath.get('lib/client.js')?.size ?? -1)
  if (packedSize !== localSize) {
    problems.push(`lib/client.js 打包大小 ${packedSize} 与本地 ${localSize} 不一致（可能没重新构建）`)
  }
} else {
  problems.push('本地缺少 lib/client.js：构建客户端产物后再发布')
}

if (problems.length > 0) {
  console.error(`发布包检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(`发布包检查通过：${packed.name}@${packed.version}，${files.length} 个文件，${packed.size} bytes，dist=${packed.shasum}`)
