/** Lookup worker. Replies `{ id, result, ready? }`; a lookup that threw replies `error`. */
import { resolveLookup, warmup } from './lookup'
import type { RubySpan } from './lookupTypes'

type Incoming =
  | { type: 'warmup'; id: number }
  | { type: 'ping'; id: number }
  | { type: 'lookup'; id: number; text: string; tapOffset: number; ruby?: RubySpan[] }

const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg)

self.onmessage = async (e: MessageEvent<Incoming>) => {
  const msg = e.data
  if (msg.type === 'warmup') {
    post({ id: msg.id, result: await warmup() })
  } else if (msg.type === 'ping') {
    post({ id: msg.id, result: true })
  } else if (msg.type === 'lookup') {
    try {
      const { result, ready } = await resolveLookup(msg.text, msg.tapOffset, msg.ruby)
      post({ id: msg.id, result, ready })
    } catch (err) {
      post({ id: msg.id, result: null, error: String(err) })
    }
  }
}
