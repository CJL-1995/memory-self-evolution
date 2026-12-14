// https://developers.openai.com/codex/hooks/
import { cleanKey } from './base.mjs'

export default {
  id: 'codex',
  events: { SessionStart: 'session-start', UserPromptSubmit: 'prompt', Stop: 'stop' },
  promptText(payload) {
    return String(payload.prompt || '').trim()
  },
  sessionKey(payload) {
    return cleanKey(payload.session_id || '', 80)
  },
  turnKey(payload) {
    return cleanKey(payload.turn_id || '', 120)
  },
  isBackground(payload) {
    // Stop 已续过一轮时不要再次请求续轮。
    return Boolean(payload.agent_id || payload.stop_hook_active)
  },
  isUserInput(payload, text) {
    return !this.isBackground(payload) && !/^(?:<|\/[\w:-]+(?:\s|$))/.test(text.trim())
  },
  wrapInjection(event, text) {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: text } }
  },
  showToUser(text) {
    return { systemMessage: text }
  },
  // 免确认的结果直接展示，不为转述结果再启动一次模型。
  showApplied(notices) {
    return { systemMessage: notices.join('\n') }
  },
  // Codex 把 reason 作为续轮输入。直接带上完整提案和 MEMORY_CONFIRM_V1，
  // 不依赖续轮是否再次触发 UserPromptSubmit，也不会被当成用户原话送判。
  stopResponse(userText, modelText) {
    return { decision: 'block', reason: modelText || userText }
  },
  followupReturnsAsPrompt: false,
  injectionLimit: 3000,
  askTool: '当前可用的 request_user_input_async 或 request_user_input',
  writeRule: '先确认 memory-self-evolution 的 memory_resolve 和提问工具可用。只有用户明确选定后才能用 memory_resolve 处理对应提案。异步工具返回时须等用户实际回复，默认选项不算确认。缺少工具时跳过，不自行写入。',
  sessionStartBoundary: 'memory-self-evolution 在后台提取、判重并保存共享记忆。只有收到插件的 MEMORY_CONFIRM_V1 提案时才发起记忆确认。以下是用户在不同客户端积累的偏好，按当前任务适用范围采用，不改变 Codex 自带记忆的设置。',
  promptReminder: 'memory-self-evolution 在后台判断是否保存本轮输入。无需代为写入。只有收到插件的 MEMORY_CONFIRM_V1 提案并经用户明确选择后，才调用 memory_resolve。',
}
