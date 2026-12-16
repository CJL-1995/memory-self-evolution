// hooks.json 与个人 skill 使用同一个 Codex 目录。TOML 交给 Codex CLI 更新。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileHost, MCP_NAME, upsertGroupedHook } from './shared.mjs'

const ID = 'codex'

function runMcp(dir, args, ctx) {
  const result = spawnSync(ctx.codexBin || process.env.MEMORY_CODEX_BIN || 'codex', ['mcp', ...args], {
    env: { ...process.env, CODEX_HOME: dir },
    encoding: 'utf8',
    timeout: 30000,
  })
  if (result.status === 0) return '成功'
  const detail = result.error?.message || result.stderr.trim().split('\n').at(-1)
  return `失败（${detail}）。请检查 Codex CLI 或设置 MEMORY_CODEX_BIN 后重试。`
}

const base = fileHost({
  id: ID,
  name: 'Codex',
  dir: '.',
  hooksFile: 'hooks.json',
  skillsDir: 'skills',
  events: [
    { event: 'SessionStart', timeout: 10 },
    { event: 'UserPromptSubmit', timeout: 10 },
    { event: 'Stop', timeout: 20 },
  ],
  emptyHooksFile: () => ({ hooks: {} }),
  upsertHook: (list, command, timeout) => upsertGroupedHook(list, command, timeout, ID),
  cleanup(data) {
    for (const [event, list] of Object.entries(data.hooks)) {
      if (Array.isArray(list) && !list.length) delete data.hooks[event]
    }
  },
  registerMcp(dir, ctx) {
    return runMcp(dir, ['add', MCP_NAME, '--', ctx.nodeBin, ctx.mcpScript, '--agent', ID], ctx)
  },
  removeMcp(dir, ctx) {
    if (!fs.existsSync(dir)) return '客户端目录不存在，已跳过'
    return runMcp(dir, ['remove', MCP_NAME], ctx)
  },
  afterHooks() {
    return '请在 Codex 设置 → Hooks 或 /hooks 里审核本插件的三个命令，随后运行 npm run check:codex 核对'
  },
})

// 传入独立用户目录（例如测试夹具）时不能读写当前用户的 CODEX_HOME。
function codexDir(home) {
  if (home === os.homedir() && process.env.CODEX_HOME) return path.resolve(process.env.CODEX_HOME)
  return path.join(home, '.codex')
}

export default {
  ...base,
  register: (home, ctx) => base.register(codexDir(home), ctx),
  removeHooks: (home) => base.removeHooks(codexDir(home)),
  removeMcp: (home, ctx) => base.removeMcp(codexDir(home), ctx),
  removeSkill: (home) => base.removeSkill(codexDir(home)),
}
