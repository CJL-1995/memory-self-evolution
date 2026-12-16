// 只读取 Codex 加载的配置。信任状态由 Codex 判断，不推算 hash，也不代替用户授权。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { loadSettings } from '../lib/core/settings.mjs'
import { sedimentBlocker } from '../lib/core/sidepath.mjs'
import { MCP_NAME, hookCommand, isPluginHook } from './hosts/shared.mjs'

const bin = process.env.MEMORY_CODEX_BIN || 'codex'
const repo = fileURLToPath(new URL('../', import.meta.url))
const hookScript = path.join(repo, 'bin/memory.mjs')
const mcpScript = path.join(repo, 'bin/memory-mcp.mjs')

// hooks.json 里的位置可能被其他安装程序改变。每次都查当前工作区实际生效的命令。
async function listHooks(cwd) {
  const child = spawn(bin, ['app-server', '--stdio'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
  let failure
  child.on('error', error => { failure = error })
  child.stdin.on('error', error => { failure = error })
  const timer = setTimeout(() => child.kill(), 20000)
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  try {
    send(1, 'initialize', { clientInfo: { name: 'memory_check', version: '1' }, capabilities: { experimentalApi: true } })
    for await (const line of createInterface({ input: child.stdout })) {
      const { id, result, error } = JSON.parse(line)
      if (error) throw new Error('Codex 请求失败，错误码 ' + error.code)
      if (id === 1) {
        send(undefined, 'initialized', {})
        send(2, 'hooks/list', { cwds: [cwd] })
      }
      if (id === 2) return result.data[0].hooks
    }
    throw failure || new Error('Codex 未返回 Hook 列表，请检查版本与运行权限')
  } finally {
    clearTimeout(timer)
    child.stdin.end()
    child.kill()
  }
}

export function diagnose({ hooks, server, toml, nodeBin = process.execPath }) {
  const issues = []
  const transport = server?.transport
  const expectedArgs = [mcpScript, '--agent', 'codex']
  if (!server?.enabled || transport?.type !== 'stdio' || transport.command !== nodeBin ||
      JSON.stringify(transport.args) !== JSON.stringify(expectedArgs)) {
    issues.push('MCP 缺失、已禁用或启动路径不匹配，请检查 codex mcp get memory-self-evolution')
  }
  const mine = hooks.filter(h => isPluginHook(h.command, 'codex'))
  const expected = hookCommand({ nodeBin, hookScript }, 'codex')
  for (const event of ['sessionStart', 'userPromptSubmit', 'stop']) {
    const rows = mine.filter(h => h.eventName === event)
    if (rows.length !== 1) {
      issues.push(event + (rows.length ? ' 重复注册' : ' 未注册'))
      continue
    }
    const [h] = rows
    if (h.command !== expected) issues.push(event + ' 命令与当前 Node 或仓库路径不符')
    if (!h.enabled) issues.push(event + ' 已禁用')
    if (!['managed', 'trusted'].includes(h.trustStatus)) issues.push(event + ' 需要在 /hooks 审核')
  }

  // TOML 写回时，同类表可能被放进其他插件定期替换的注释区块。
  const blocks = toml.match(/^# BEGIN pixelcode-session-record trusted-hash block[^\n]*\n[\s\S]*?^# END pixelcode-session-record trusted-hash block/gm) || []
  if (blocks.some(block => block.includes('[mcp_servers.' + MCP_NAME + ']') ||
      mine.some(h => h.key && block.includes(JSON.stringify(h.key))))) {
    issues.push('记忆插件配置位于 Pixelcode 管理区块内，刷新时可能丢失，请把本插件的表移到区块外')
  }
  return issues
}

async function main() {
  const dir = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'))
  const cwd = path.resolve(process.argv[2] || process.cwd())
  const get = spawnSync(bin, ['mcp', 'get', MCP_NAME, '--json'], { cwd, encoding: 'utf8', timeout: 20000 })
  if (get.error) throw get.error
  const hooks = await listHooks(cwd)
  const file = path.join(dir, 'config.toml')
  const issues = diagnose({ hooks, server: get.status === 0 ? JSON.parse(get.stdout) : null,
    toml: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' })
  const settings = await loadSettings()
  if (!settings.enabled) issues.push('记忆插件已关闭')
  if (await sedimentBlocker(settings)) issues.push('后台判别未启用，请检查判别接口配置或旧版阻塞模式')
  if (issues.length) {
    for (const issue of issues) console.error('- ' + issue)
    process.exitCode = 1
    return
  }
  console.log('Codex 三个 Hook 已启用并受信任，MCP 注册正确，判别配置齐全。写入方式为' +
    (settings.confirm ? '确认后写入' : '自动写入') + '。')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('无法检查 Codex 配置。' + error.message)
    process.exitCode = 1
  })
}
