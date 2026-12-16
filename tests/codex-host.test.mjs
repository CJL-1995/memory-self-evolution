import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMemoryHarness } from './helpers/memory.mjs'
import { hostOf } from '../lib/hosts/index.mjs'
import { selectHosts } from '../tools/hosts/index.mjs'
import { diagnose } from '../tools/check-codex.mjs'

const payload = { session_id: 'session-1', turn_id: 'turn-1', prompt: '以后每次提交前先跑测试' }

test('Codex 检查按当前命令定位，能识别信任丢失、重复注册和 MCP 缺失', () => {
  const script = name => fileURLToPath(new URL('../bin/' + name, import.meta.url))
  const server = { enabled: true, transport: { type: 'stdio', command: process.execPath,
    args: [script('memory-mcp.mjs'), '--agent', 'codex'] } }
  const hooks = ['sessionStart', 'userPromptSubmit', 'stop'].map(eventName => ({
    eventName, command: '"' + process.execPath + '" "' + script('memory.mjs') + '" hook --agent codex',
    key: 'hooks.json:' + eventName + ':1:0', enabled: true, trustStatus: 'trusted',
  }))
  const block = text => '# BEGIN pixelcode-session-record trusted-hash block (do not edit inside)\n' +
    text + '\n# END pixelcode-session-record trusted-hash block'
  const own = '[hooks.state."' + hooks[2].key + '"]'
  const other = block('[hooks.state."hooks.json:stop:0:0"]')
  const check = patch => diagnose({ hooks, server, toml: own + '\n' + other, ...patch })
  assert.deepEqual(check({}), [])
  assert.match(check({ toml: block(own) }).join(), /Pixelcode/)
  assert.match(check({ server: null }).join(), /MCP/)
  assert.match(check({ hooks: [...hooks, hooks[2]] }).join(), /stop 重复/)
  assert.match(check({ hooks: hooks.slice(1) }).join(), /sessionStart 未注册/)
  hooks[1].trustStatus = 'untrusted'
  hooks[2].enabled = false
  assert.deepEqual(check({}), ['userPromptSubmit 需要在 /hooks 审核', 'stop 已禁用'])
})

test('Codex 只判别用户输入，按 turn_id 去重，并按事件注入上下文', async (t) => {
  const h = await createMemoryHarness(t)
  const side = await h.load('lib/core/sidepath.mjs')
  const host = hostOf('codex')
  const submit = (p) => side.maybeStartSideJob({ agent: 'codex', payload: p, promptText: host.promptText(p) })
  for (const prompt of ['/review 检查提交', '<task>继续执行</task>', 'MEMORY_CONFIRM_V1 测试']) {
    await submit({ ...payload, prompt })
  }
  await submit({ ...payload, agent_id: 'child' })
  assert.equal(h.state.spawns.length, 0)
  await submit(payload)
  await submit(payload)
  await submit({ ...payload, turn_id: 'turn-2' })
  assert.equal(h.state.spawns.length, 2)
  for (const event of ['SessionStart', 'UserPromptSubmit']) {
    assert.deepEqual(host.wrapInjection(event, '记忆'), {
      hookSpecificOutput: { hookEventName: event, additionalContext: '记忆' },
    })
  }
  assert.deepEqual(host.showToUser('已召回'), { systemMessage: '已召回' })
})

for (const confirm of [false, true]) {
  test('Codex Stop ' + (confirm ? '只续轮一次，等待明确确认' : '自动写入后仅展示结果'), async (t) => {
    const h = await createMemoryHarness(t)
    h.settings.confirm = confirm
    const side = await h.load('lib/core/sidepath.mjs')
    const job = {
      id: 's_codex', agent: 'codex', sessionKey: payload.session_id, status: 'ready',
      startedAt: new Date().toISOString(), prompted: false, applied: false,
      proposal: { action: 'create', text: payload.prompt, category: 'rule' },
    }
    await fsp.mkdir(path.join(h.root, 'side'))
    await fsp.writeFile(path.join(h.root, 'side', job.id + '.json'), JSON.stringify(job))
    assert.equal(await side.takeSideFollowup('codex', { session_id: 'other' }, 0), null)
    const out = await side.takeSideFollowup('codex', payload, 0)
    assert.equal(await side.takeSideFollowup('codex', payload, 0), null)
    if (confirm) {
      assert.equal(out.decision, 'block')
      assert.match(out.reason, /MEMORY_CONFIRM_V1/)
      assert.match(out.reason, /request_user_input/)
      assert.match(out.reason, /sessionID：s_codex/)
      assert.equal(side.shouldJudgePrompt(out.reason, 'codex', payload), false)
      assert.equal(hostOf('codex').isBackground({ stop_hook_active: true }), true)
      assert.equal((await side.resolvePendingSession(job.id, 'create_rule', 'claude')).ok, false)
      assert.equal((await side.resolvePendingSession(job.id, 'create_rule', 'codex')).ok, true)
    } else {
      assert.deepEqual(Object.keys(out), ['systemMessage'])
      assert.ok(out.systemMessage.includes(payload.prompt))
    }
    assert.deepEqual((await h.records()).map(r => r.text), [payload.prompt])
  })
}

test('Codex 使用同一个 CODEX_HOME，重复安装和卸载保留其他 hook', async (t) => {
  const { home } = await createMemoryHarness(t)
  const dir = path.join(home, 'custom codex')
  await fsp.mkdir(dir)
  const bin = path.join(home, 'mock-codex')
  await fsp.writeFile(bin, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$CODEX_HOME/calls"\n', { mode: 0o755 })
  for (const [key, value] of Object.entries({ HOME: home, CODEX_HOME: dir, MEMORY_CODEX_BIN: bin })) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = value
  }
  const [install] = selectHosts('codex')
  const ctx = {
    nodeBin: '/user/bin/node', hookScript: '/my repo/bin/memory.mjs', mcpScript: '/my repo/bin/memory-mcp.mjs',
    skillSource: fileURLToPath(new URL('../skills/memory-self-evolution-manage/SKILL.md', import.meta.url)),
  }
  const hooks = path.join(dir, 'hooks.json')
  const skill = path.join(dir, 'skills/memory-self-evolution-manage/SKILL.md')
  const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] } }
  await fsp.writeFile(hooks, JSON.stringify(other))
  install.register(home, ctx)
  install.register(home, ctx)
  const data = JSON.parse(await fsp.readFile(hooks, 'utf8'))
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    assert.equal(data.hooks[event].length, event === 'Stop' ? 2 : 1)
    assert.equal(data.hooks[event].at(-1).hooks[0].command, '"/user/bin/node" "/my repo/bin/memory.mjs" hook --agent codex')
  }
  await fsp.access(skill)
  install.removeHooks(home)
  install.removeMcp(home)
  install.removeSkill(home)
  assert.deepEqual(JSON.parse(await fsp.readFile(hooks, 'utf8')), other)
  await assert.rejects(fsp.access(skill), { code: 'ENOENT' })
  const add = ['mcp', 'add', 'memory-self-evolution', '--', ctx.nodeBin, ctx.mcpScript, '--agent', 'codex']
  const calls = await fsp.readFile(path.join(dir, 'calls'), 'utf8')
  assert.deepEqual(calls.trim().split('\n'), [...add, ...add, 'mcp', 'remove', 'memory-self-evolution'])
})
