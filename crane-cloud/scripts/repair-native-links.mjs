import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')
const modules = path.join(root, 'node_modules')
const virtual = path.join(modules, '.pnpm')
let linked = 0

for (const entry of fs.readdirSync(virtual, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const packageModules = path.join(virtual, entry.name, 'node_modules')
  if (!fs.existsSync(packageModules)) continue
  const packages = []
  for (const item of fs.readdirSync(packageModules, { withFileTypes: true })) {
    if (item.name.startsWith('@')) {
      const scopeDir = path.join(packageModules, item.name)
      for (const child of fs.readdirSync(scopeDir)) packages.push([item.name, child])
    } else if (item.name !== '.bin') {
      packages.push([null, item.name])
    }
  }
  for (const [scope, name] of packages) {
    const source = path.join(packageModules, ...(scope ? [scope, name] : [name]))
    const parent = path.join(modules, ...(scope ? [scope] : []))
    const target = path.join(parent, name)
    if (!fs.existsSync(source) || fs.existsSync(target)) continue
    fs.mkdirSync(parent, { recursive: true })
    fs.symlinkSync(path.relative(parent, source), target, 'dir')
    linked += 1
  }
}
console.log(`native dependency links repaired: ${linked}`)
