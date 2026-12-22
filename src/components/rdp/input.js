// PC/AT set 1, with the E0 prefix preserved for extended keys.
const codes = {}
function row(start, names) {
  names.split(' ').forEach((key, i) => {
    codes[key] = start + i
  })
}
row(
  1,
  'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal'
)
row(86, 'IntlBackslash F11 F12')
row(0xe01c, 'NumpadEnter ControlRight')
row(0xe05b, 'MetaLeft MetaRight ContextMenu')
Object.assign(codes, {
  AltRight: 0xe038,
  Home: 0xe047,
  ArrowUp: 0xe048,
  PageUp: 0xe049,
  ArrowLeft: 0xe04b,
  ArrowRight: 0xe04d,
  End: 0xe04f,
  ArrowDown: 0xe050,
  PageDown: 0xe051,
  Insert: 0xe052,
  Delete: 0xe053,
  NumpadDivide: 0xe035,
  PrintScreen: 0xe037
})
export const shortcuts = {
  'Ctrl + Alt + Delete': ['ControlLeft', 'AltLeft', 'Delete'],
  任务管理器: ['ControlLeft', 'ShiftLeft', 'Escape'],
  运行: ['MetaLeft', 'KeyR'],
  资源管理器: ['MetaLeft', 'KeyE'],
  显示桌面: ['MetaLeft', 'KeyD'],
  切换窗口: ['AltLeft', 'Tab'],
  '锁定 Windows': ['MetaLeft', 'KeyL'],
  复制: ['ControlLeft', 'KeyC'],
  粘贴: ['ControlLeft', 'KeyV']
}
export function chord(name) {
  const keys = shortcuts[name]
  return [
    ...keys.map((k) => ({ type: 'key', code: codes[k], down: true })),
    ...keys
      .slice()
      .reverse()
      .map((k) => ({ type: 'key', code: codes[k], down: false }))
  ]
}
export function inputQueue(api, id, fail) {
  let pending = [],
    sending = false,
    scheduled = false,
    closed = false
  async function flush() {
    scheduled = false
    if (sending || closed || !pending.length) return
    sending = true
    try {
      while (pending.length && !closed) {
        if (pending[0]?.type === 'text') {
          const chars = Array.from(pending.shift().text)
          for (let i = 0; i < chars.length && !closed; i += 48) {
            await api.input(id, [{ type: 'text', text: chars.slice(i, i + 48).join('') }])
            if (i + 48 < chars.length) await new Promise((resolve) => setTimeout(resolve, 20))
          }
        } else {
          const firstText = pending.findIndex((e) => e.type === 'text')
          await api.input(id, pending.splice(0, firstText < 0 ? 64 : Math.min(firstText, 64)))
        }
      }
    } catch (e) {
      pending = []
      if (!closed) fail(e.message)
    } finally {
      sending = false
    }
  }
  function send(...items) {
    if (closed) return
    for (const item of items) {
      if (item.type === 'move' && pending.at(-1)?.type === 'move') pending.pop()
      pending.push(item)
    }
    if (scheduled || sending) return
    scheduled = true
    if (items[0]?.type === 'move') requestAnimationFrame(flush)
    else queueMicrotask(flush)
  }
  return {
    send,
    dispose() {
      closed = true
      pending = []
    }
  }
}

export function bindInput(canvas, keyboard, send) {
  const controller = new AbortController()
  const on = (node, name, fn) =>
    node.addEventListener(name, fn, { signal: controller.signal, passive: false })
  const release = () => send({ type: 'release' })
  function point(e) {
    const r = canvas.getBoundingClientRect()
    const at = (distance, extent, n) => Math.max(0, Math.min(n - 1, Math.floor((distance * n) / extent)))
    return {
      x: at(e.clientX - r.left, r.width, canvas.width),
      y: at(e.clientY - r.top, r.height, canvas.height)
    }
  }
  on(canvas, 'contextmenu', (e) => e.preventDefault())
  on(canvas, 'pointermove', (e) => send({ type: 'move', ...point(e) }))
  on(canvas, 'pointerdown', (e) => {
    e.preventDefault()
    keyboard.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    send({ type: 'button', button: e.button, down: true, ...point(e) })
  })
  on(canvas, 'pointerup', (e) => send({ type: 'button', button: e.button, down: false, ...point(e) }))
  on(canvas, 'pointercancel', release)
  on(canvas, 'wheel', (e) => {
    e.preventDefault()
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY)
    const delta = horizontal ? e.deltaX : -e.deltaY
    send({
      type: 'wheel',
      horizontal,
      delta:
        Math.sign(delta) * Math.min(240, Math.max(1, Math.round(Math.abs(delta) * (e.deltaMode ? 40 : 1)))),
      ...point(e)
    })
  })
  let composition = false
  const held = new Set()
  function key(e) {
    e.stopPropagation()
    const down = e.type === 'keydown'
    if ((composition || e.isComposing || e.keyCode === 229) && !held.has(e.code)) return
    const code = codes[e.code]
    if (!code) return
    e.preventDefault()
    if (down) held.add(e.code)
    else if (!held.delete(e.code)) return
    send({ type: 'key', code, down })
    if (!down && e.code.startsWith('Meta')) {
      release()
      held.clear()
    }
  }
  on(keyboard, 'keydown', key)
  on(keyboard, 'keyup', key)
  on(keyboard, 'compositionstart', () => {
    composition = true
  })
  on(keyboard, 'compositionend', (e) => {
    composition = false
    if (e.data) send({ type: 'text', text: e.data })
    keyboard.value = ''
  })
  on(keyboard, 'blur', () => {
    composition = false
    held.clear()
    release()
  })
  on(window, 'blur', release)
  return () => {
    controller.abort()
    release()
  }
}
