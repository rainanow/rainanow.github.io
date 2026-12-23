;(function () {
  'use strict'
  window.createYuloComposer = function ({ root, getMe, uploadFile, sendMessage }) {
    const form = root.querySelector('[data-chat-composer]')
    const input = root.querySelector('[data-chat-input]')
    const stickers = root.querySelector('[data-chat-stickers]')
    const emoji = root.querySelector('[data-chat-emoji]')
    const plus = root.querySelector('[data-chat-plus]')
    const tools = root.querySelector('#chat-tools')
    const imageFile = root.querySelector('[data-chat-image-file]')
    const voice = root.querySelector('[data-chat-voice]')
    let uploading = false

    // 部分手机弹出软键盘时只缩小 visualViewport。通话展开后由通话布局自行处理。
    const viewport = window.visualViewport
    function fitKeyboard() {
      const editing = document.activeElement === input && viewport?.scale === 1 &&
        form.parentElement?.matches('[data-chat-room]') && window.innerWidth <= 800
      if (editing) root.style.setProperty('--chat-viewport', viewport.height + 'px')
      else root.style.removeProperty('--chat-viewport')
    }
    viewport?.addEventListener('resize', fitKeyboard)
    input.addEventListener('focus', fitKeyboard)
    input.addEventListener('blur', fitKeyboard)

    function sync() {
      const hasText = !!input.value.trim()
      form.classList.toggle('has-text', hasText)
      const send = form.querySelector('[data-chat-send]')
      if (send) send.disabled = !hasText
      if (voice) voice.disabled = uploading || !getMe()
      for (const button of form.querySelectorAll('[data-chat-photo],[data-chat-upload]')) button.disabled = uploading
      input.style.height = 'auto'
      if (input.value) input.style.height = (input.scrollHeight + 2) + 'px'
    }
    function reset() { uploading = false; input.value = ''; close(); sync() }
    function close() {
      if (stickers) stickers.hidden = true
      form.classList.remove('is-expanded')
      if (emoji) emoji.setAttribute('aria-expanded', 'false')
      if (plus) plus.setAttribute('aria-expanded', 'false')
    }
    function toggle(node, button) {
      const opening = node === tools ? !form.classList.contains('is-expanded') : node.hidden
      close()
      if (node === tools) form.classList.toggle('is-expanded', opening)
      else node.hidden = !opening
      button.setAttribute('aria-expanded', String(opening))
    }
    emoji?.addEventListener('click', () => toggle(stickers, emoji))
    plus?.addEventListener('click', () => toggle(tools, plus))
    form.addEventListener('click', e => {
      const sticker = e.target.closest('[data-chat-sticker]')
      if (!sticker) return
      sendMessage('[sticker:' + sticker.dataset.chatSticker + ']')
      close()
    })
    form.querySelector('[data-chat-photo]')?.addEventListener('click', () => imageFile?.click())
    imageFile?.addEventListener('change', () => {
      const file = imageFile.files?.[0]; if (file) uploadFile(file); imageFile.value = ''
    })
    input.addEventListener('input', () => { close(); sync() })
    input.addEventListener('focus', close)
    tools.addEventListener('click', e => { if (e.target.closest('button:not([data-chat-call-route])')) close() })
    input.addEventListener('paste', e => {
      const file = Array.from(e.clipboardData?.items || []).map(x => x.getAsFile()).find(Boolean)
      if (file) { e.preventDefault(); uploadFile(file) }
    })
    root.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); form.classList.add('is-dragging') } })
    root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget)) form.classList.remove('is-dragging') })
    root.addEventListener('drop', e => {
      form.classList.remove('is-dragging')
      const file = e.dataTransfer?.files?.[0]
      if (file) { e.preventDefault(); uploadFile(file) }
    })
    document.addEventListener('pointerdown', e => { if (!form.contains(e.target)) close() })
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close() })
    sync()
    return { sync, reset, setUploading(value) { uploading = !!value; sync() } }
  }
})()
