import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { locale } from '@/i18n/Index.js'
import { desktopCapture, questionAcceptsImages } from '@/lib/learning/screenshots.js'
import RegionScreenshotOverlay from '@/components/Workspace/RegionScreenshotOverlay.vue'

beforeEach(() => {
  locale.value = 'zh-CN'
  vi.stubGlobal('requestAnimationFrame', callback => setTimeout(callback, 0))
})

const mounted = []
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The learning area the overlay covers: 800×600 at viewport (100, 50). */
function mountOverlay() {
  const root = document.createElement('div')
  root.getBoundingClientRect = () => ({ left: 100, top: 50, right: 900, bottom: 650, x: 100, y: 50, width: 800, height: 600 })
  document.body.appendChild(root)
  const wrapper = mount(RegionScreenshotOverlay, { props: { root }, attachTo: root })
  mounted.push(wrapper)
  return wrapper
}

function pointer(target, type, x, y) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  target.dispatchEvent(event)
}

async function drag(wrapper, from, to) {
  const overlay = wrapper.find('[data-testid="screenshot-overlay"]').element
  pointer(overlay, 'pointerdown', ...from)
  pointer(overlay, 'pointermove', ...to)
  pointer(overlay, 'pointerup', ...to)
  await nextTick()
}

function key(target, name) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

describe('RegionScreenshotOverlay', () => {
  it('frames an area by dragging and confirms it in viewport pixels once it has hidden itself', async () => {
    const wrapper = mountOverlay()
    expect(wrapper.text()).toContain('按住拖动，框选要截图的区域')
    // Dragging up-left from the start still frames the rectangle between the two points.
    await drag(wrapper, [350, 220], [150, 100])
    const box = wrapper.find('[data-testid="screenshot-selection"]')
    expect(box.attributes('style')).toContain('left: 50px; top: 50px; width: 200px; height: 120px')
    expect(wrapper.find('[data-testid="screenshot-size"]').text()).toBe('200 × 120')
    expect(wrapper.text()).not.toContain('按住拖动')

    await wrapper.find('[data-testid="screenshot-confirm"]').trigger('click')
    expect(wrapper.find('[data-testid="screenshot-overlay"]').classes()).toContain('capturing')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    await vi.waitFor(() => expect(wrapper.emitted('confirm')).toEqual([[{ x: 150, y: 100, width: 200, height: 120 }]]))
  })

  it('treats a tiny drag as a stray click and keeps the frame inside the learning area', async () => {
    const wrapper = mountOverlay()
    await drag(wrapper, [200, 200], [205, 230])
    expect(wrapper.find('[data-testid="screenshot-selection"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="screenshot-confirm"]').exists()).toBe(false)

    await drag(wrapper, [800, 600], [2000, 2000])
    expect(wrapper.find('[data-testid="screenshot-selection"]').attributes('style'))
      .toContain('left: 700px; top: 550px; width: 100px; height: 50px')
  })

  it('keeps the size label inside the learning area when the frame touches its top or right edge', async () => {
    // jsdom has no layout: give the label the size it renders at (72 × 18).
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(72)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(18)
    const wrapper = mountOverlay()
    const label = () => wrapper.find('[data-testid="screenshot-size"]').attributes('style')

    // Room above: the label sits over the frame's top left corner.
    await drag(wrapper, [200, 150], [400, 250])
    expect(label()).toBe('left: 99px; top: 79px;')

    // Frame at the top edge: no room above, the label moves just inside the frame.
    await drag(wrapper, [200, 50], [400, 150])
    expect(label()).toBe('left: 99px; top: 3px;')

    // Narrow frame at the top right corner: the label shifts left so it ends at the area's right edge.
    await drag(wrapper, [870, 52], [900, 100])
    expect(label()).toBe('left: 728px; top: 5px;')
  })

  it('cancels on Esc or 「取消」 and never lets Enter reach the composer', async () => {
    const wrapper = mountOverlay()
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    const composerEnter = vi.fn()
    input.addEventListener('keydown', composerEnter)

    // No frame yet: Enter is swallowed and confirms nothing.
    expect(key(input, 'Enter').defaultPrevented).toBe(true)
    expect(composerEnter).not.toHaveBeenCalled()
    expect(wrapper.emitted('confirm')).toBeUndefined()

    await drag(wrapper, [150, 100], [350, 220])
    key(input, 'Enter')
    await vi.waitFor(() => expect(wrapper.emitted('confirm')).toHaveLength(1))
    expect(composerEnter).not.toHaveBeenCalled()

    const other = mountOverlay()
    key(window, 'Escape')
    expect(other.emitted('cancel')).toHaveLength(1)
    await drag(other, [150, 100], [350, 220])
    await other.find('[data-testid="screenshot-cancel"]').trigger('click')
    expect(other.emitted('cancel')).toHaveLength(2)
  })
})

describe('screenshot availability', () => {
  const row = (overrides) => ({ id: 'default', baseUrl: 'http://model/v1', model: 'vision', imageInput: true, ...overrides })

  it('follows the image input switch of the model the question resolves to', () => {
    expect(questionAcceptsImages({ models: [row()], features: { question: 'default' } })).toBe(true)
    const textOnly = row({ id: 'fast', imageInput: false })
    expect(questionAcceptsImages({ models: [row(), textOnly], features: { question: 'fast' } })).toBe(false)
    // An unconfigured question row falls back to the default row, like the server.
    const unconfigured = row({ id: 'fast', baseUrl: '', imageInput: true })
    expect(questionAcceptsImages({ models: [row({ imageInput: false }), unconfigured], features: { question: 'fast' } })).toBe(false)
    expect(questionAcceptsImages(null)).toBe(true)
  })

  it('is a desktop capability: only present when the app window exposes the capture bridge', async () => {
    expect(desktopCapture()).toBeNull()
    const captureRegion = vi.fn(async () => ({ mediaType: 'image/png', data: new Uint8Array([1]) }))
    vi.stubGlobal('deckrush', { captureRegion })
    const capture = desktopCapture()
    const rect = { x: 1, y: 2, width: 3, height: 4 }
    expect(await capture(rect)).toEqual({ mediaType: 'image/png', data: new Uint8Array([1]) })
    expect(captureRegion).toHaveBeenCalledWith(rect)
  })
})
