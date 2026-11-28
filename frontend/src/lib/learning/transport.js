import { DefaultChatTransport, readUIMessageStream } from 'ai'
import { fetchStream } from '@/api/Index.js'
import { t } from '@/i18n/Index.js'

/** 读取一个回答流（AI SDK UI message stream）；`api` 默认是 /api/chat。 */
export async function streamAnswer(request, signal, text, api = '/api/chat') {
  const transport = new DefaultChatTransport({
    api,
    prepareSendMessagesRequest: () => ({ body: request }),
    // Accept-Language + 服务端文案本地化统一走 API 边界，流式解析保持原样。
    fetch: async (input, init) => fetchStream(input instanceof Request ? input.url : String(input), init),
  })
  const stream = await transport.sendMessages({
    chatId: request.documentId, trigger: 'submit-message', messageId: undefined, messages: [], abortSignal: signal,
  })
  let finished = false
  const inspected = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (chunk.type === 'finish') {
        finished = true
        if (request.kind === 'explain' && chunk.finishReason === 'length') throw new Error(t('chat.explainLengthLimit'))
        if (request.kind === 'explain' && chunk.finishReason && chunk.finishReason !== 'stop') throw new Error(t('chat.explainIncomplete'))
      }
      if (chunk.type === 'abort') throw new Error(t('chat.aborted'))
      controller.enqueue(chunk)
    },
  }))
  for await (const message of readUIMessageStream({ stream: inspected, terminateOnError: true })) {
    signal.throwIfAborted()
    text(message.parts.filter(part => part.type === 'text').map(part => part.text).join(''))
  }
  signal.throwIfAborted()
  if (!finished) throw new Error(t('chat.disconnected'))
}
