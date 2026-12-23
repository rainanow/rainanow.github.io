;(function () {
  'use strict'

  function element(tag, className, text) {
    const node = document.createElement(tag)
    node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(label, action, className = '') {
    const node = element('button', className, label)
    node.type = 'button'
    node.addEventListener('click', action)
    return node
  }

  // 菜单跟随鼠标或输入框，不让窄屏、虚拟键盘挡住操作。
  function position(menu, x, y, above = y) {
    const view = window.visualViewport
    const top = (view?.offsetTop || 0) + 8
    const left = (view?.offsetLeft || 0) + 8
    const bottom = top + (view?.height || window.innerHeight) - 16
    const right = left + (view?.width || window.innerWidth) - 16
    menu.style.maxHeight = Math.max(44, bottom - top) + 'px'
    menu.style.left = Math.max(left, Math.min(right - menu.offsetWidth, x)) + 'px'
    menu.style.top = Math.max(top, y + menu.offsetHeight <= bottom ? y : above - menu.offsetHeight) + 'px'
  }

  window.createYuloMessages = function ({
    root, getMe, avatar, renderInline, timeElement, isMediaOnly, deleteMessage, notice,
    findByID, loadOlder, canLoadOlder, formatTime, openLightbox,
  }) {
    const feed = root.querySelector('[data-chat-messages]')
    const input = root.querySelector('[data-chat-input]')
    const composer = root.querySelector('[data-chat-composer]')
    const room = root.querySelector('[data-chat-room]')
    const stickers = new Map(Array.from(root.querySelectorAll('[data-chat-sticker]'),
      key => [key.dataset.chatSticker, key.querySelector('img')]))
    const rows = new WeakMap()
    const unread = new Set()
    const reply = element('div', 'chat__replybar')
    const suggestions = element('div', 'chat__popup chat__mentions')
    let members = []
    let menu = null
    let replying = null
    let lookup = 0
    let press = null
    let suppressTap = null
    let selected = 0

    reply.hidden = suggestions.hidden = true
    composer.prepend(reply)
    root.append(suggestions)

    function sticker(body) {
      const match = /^\[sticker:(\d{2})\]$/.exec(body)
      return match && stickers.get(match[1])
    }

    function summary(message) {
      const icon = sticker(message.body)
      const file = /^!?\[([^\]]*)\]\([^)]+\)$/.exec(message.body)
      const text = icon ? '[' + icon.alt + ']' : file ? file[1] || '[附件]' : message.body
      return message.username + '：' + text.replace(/\s+/g, ' ').slice(0, 120)
    }

    function setReply(message) {
      replying = message?.id ?? null
      reply.hidden = !message
      reply.replaceChildren()
      if (!message) return
      const clear = button('×', () => { setReply(null); input.focus() })
      clear.setAttribute('aria-label', '取消引用')
      reply.append(element('span', '', '引用 ' + summary(message)), clear)
      input.focus()
    }

    // 引用目标可能在未加载的历史里。复用原分页游标，限制一次点击触发的请求。
    async function jumpTo(id) {
      const run = ++lookup
      let target = findByID(id)
      for (let page = 0; !target && page < 5 && canLoadOlder(); page++) {
        const loaded = await loadOlder()
        if (run !== lookup || !loaded) return
        target = findByID(id)
      }
      if (!target) {
        notice(canLoadOlder() ? '已加载更早的记录，再点引用继续查找' : '原消息已撤回或不可用')
        return
      }
      target.scrollIntoView({ block: 'center', inline: 'nearest' })
      target.classList.add('is-highlighted')
      setTimeout(() => target.classList.remove('is-highlighted'), 1500)
    }

    function render(message) {
      const me = getMe()
      const mine = me?.id === message.userId
      const article = element('article', 'chat__message chat__user-message')
      article.classList.toggle('is-mine', mine)
      article.dataset.id = message.id
      article.dataset.createdAt = String(message.createdAt)
      article.tabIndex = 0
      article.setAttribute('aria-label', message.username + ' ' + formatTime(message.createdAt))
      article.setAttribute('aria-haspopup', 'true')
      rows.set(article, message)

      const face = avatar(message.userId, message.username)
      const head = element('div', 'chat__message-head')
      head.append(element('span', 'chat__author', message.username))
      const content = element('div', 'chat__message-content')
      const body = element('div', 'chat__body')
      body.title = formatTime(message.createdAt)
      if (message.replyTo) {
        const quote = button('', () => jumpTo(message.replyTo), 'chat__quote')
        quote.dataset.source = message.replyTo
        quote.disabled = !message.reply
        quote.textContent = message.reply ? summary(message.reply) : '原消息已撤回'
        body.append(quote)
      }
      const image = sticker(message.body)
      if (image) {
        const copy = image.cloneNode(false)
        copy.className = 'chat__sticker'
        copy.addEventListener('click', () => openLightbox(copy.src, copy.alt))
        body.append(copy)
      } else {
        renderInline(body, message.body)
      }
      if (!message.replyTo && (image || (isMediaOnly(message.body) && body.querySelector('img,video,audio,.chat__file-link')))) {
        body.classList.add('is-media')
      }
      content.append(head, body)

      // 撤回只在右键或长按后显示。普通成员看不到无权执行的操作。
      const actions = element('div', 'chat__popup chat__message-actions')
      actions.hidden = true
      const remove = button('撤回', () => {
        if (!remove.disabled) deleteMessage(message.id)
      }, 'chat__delete')
      remove.hidden = remove.disabled = !me || (!mine && me.role !== 'admin')
      actions.append(remove)
      article.append(timeElement(message.createdAt), face, content, actions)
      return article
    }

    // 历史倒插、同毫秒乱序、新旧消息相接，都只需重算紧邻的分组边界。
    function group(node) {
      const message = rows.get(node)
      if (!message) return
      const previous = rows.get(node.previousElementSibling)
      const gap = !previous || message.createdAt - previous.createdAt >= 300000 ||
        new Date(message.createdAt).toDateString() !== new Date(previous.createdAt).toDateString()
      node.classList.toggle('is-continuation', !gap && previous.userId === message.userId)
      node.querySelector('.chat__time').hidden = !gap
    }

    function inserted(node) {
      group(node)
      group(node.nextElementSibling)
    }

    function removed(id, next) {
      if (menu && !menu.isConnected) closeMenu()
      if (replying === id) setReply(null)
      if (unread.delete(id)) updateJump()
      if (next === undefined) feed.querySelectorAll('.chat__user-message').forEach(group)
      else group(next)
      for (const quote of feed.querySelectorAll('.chat__quote')) {
        if (quote.dataset.source !== id) continue
        quote.disabled = true
        quote.textContent = '原消息已撤回'
      }
    }

    const jump = button('回到最新', () => {
      feed.scrollTop = feed.scrollHeight
      updateJump()
    }, 'chat__jump')
    jump.hidden = true
    room.append(jump)

    function updateJump() {
      const bottom = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 40
      if (bottom) unread.clear()
      jump.hidden = bottom || !feed.clientHeight
      if (jump.hidden) return
      jump.textContent = unread.size ? '↓ ' + unread.size + ' 条新消息' : '↓ 回到最新'
      jump.style.bottom = (room.getBoundingClientRect().bottom - feed.getBoundingClientRect().bottom + 10) + 'px'
    }

    feed.addEventListener('scroll', () => { closeMenu(); updateJump() }, { passive: true })
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateJump).observe(feed)

    function closeMenu() {
      if (menu) menu.hidden = true
      menu = null
      suggestions.hidden = true
    }

    function mention(username, start = input.selectionStart, end = input.selectionEnd) {
      const text = '@' + username + ' '
      if (input.maxLength >= 0 && input.value.length - (end - start) + text.length > input.maxLength) {
        notice('输入框剩余字数不足', 'error')
        closeMenu()
        return
      }
      input.setRangeText(text, start, end, 'end')
      input.focus()
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }

    async function copy(message) {
      try {
        await navigator.clipboard.writeText(message.body)
        notice('已复制')
      } catch {
        notice('无法访问剪贴板，请手动复制消息内容', 'error')
      }
    }

    function showMenu(article, x, y, keyboard = false) {
      closeMenu()
      const message = rows.get(article)
      menu = article.querySelector('.chat__message-actions')
      if (menu.children.length === 1) {
        menu.prepend(button('复制', () => copy(message)), button('引用回复', () => setReply(message)))
        if (getMe()?.id !== message.userId) {
          menu.insertBefore(button('@ ' + message.username, () => mention(message.username)), menu.lastChild)
        }
        menu.addEventListener('click', closeMenu)
      }
      menu.hidden = false
      position(menu, x, y)
      if (keyboard) menu.firstChild.focus({ preventScroll: true })
    }

    function cancelPress() {
      if (press) clearTimeout(press.timer)
      press = null
    }

    function messageAt(target) {
      if (target.closest('.chat__popup, audio, video')) return null
      return target.closest('.chat__user-message')
    }

    feed.addEventListener('contextmenu', event => {
      const article = messageAt(event.target)
      if (!article) return
      event.preventDefault()
      cancelPress()
      if (menu && article.contains(menu)) return
      showMenu(article, event.clientX, event.clientY)
    })
    feed.addEventListener('keydown', event => {
      const article = messageAt(event.target)
      if (!article || event.target !== article) return
      if (event.key !== 'Enter' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      event.preventDefault()
      const rect = article.querySelector('.chat__body').getBoundingClientRect()
      showMenu(article, rect.left, rect.top, true)
    })
    feed.addEventListener('pointerdown', event => {
      cancelPress()
      suppressTap = null
      const article = messageAt(event.target)
      if (!article || event.pointerType === 'mouse' || !event.isPrimary) return
      const { clientX: x, clientY: y, pointerId } = event
      const timer = setTimeout(() => {
        if (!article.isConnected) return
        suppressTap = article
        const message = rows.get(article)
        if (event.target.closest('.chat__avatar') && getMe()?.id !== message.userId) mention(message.username)
        else showMenu(article, x, y)
      }, 460)
      press = { x, y, pointerId, timer }
    })
    feed.addEventListener('pointermove', event => {
      if (press?.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress()
    })
    for (const name of ['pointerup', 'pointercancel']) feed.addEventListener(name, cancelPress)
    feed.addEventListener('click', event => {
      if (suppressTap?.contains(event.target)) {
        suppressTap = null
        event.preventDefault()
        event.stopPropagation()
      }
    }, true)

    // @ 采用普通文本，保留历史消息、复制和旧客户端的可读性。
    function updateSuggestions() {
      closeMenu()
      const end = input.selectionStart
      if (input.selectionEnd !== end) return
      const match = /(?:^|\s)@([^\s@]{0,20})$/.exec(input.value.slice(0, end))
      if (!match) return
      const term = match[1].toLowerCase()
      const matches = members.filter(member => member.id !== getMe()?.id &&
        member.username.toLowerCase().includes(term)).slice(0, 8)
      if (!matches.length) return
      selected = 0
      suggestions.replaceChildren(...matches.map(member => {
        const item = button(member.username, () => mention(member.username, end - term.length - 1, end))
        item.prepend(avatar(member.id, member.username))
        return item
      }))
      suggestions.firstChild.classList.add('is-selected')
      suggestions.hidden = false
      const rect = input.getBoundingClientRect()
      position(suggestions, rect.left, rect.bottom + 4, rect.top - 4)
    }
    input.addEventListener('input', event => { if (!event.isComposing) updateSuggestions() })
    input.addEventListener('compositionend', updateSuggestions)
    input.addEventListener('keydown', event => {
      if (suggestions.hidden || event.isComposing || event.keyCode === 229 || event.shiftKey) return
      if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(event.key)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const items = suggestions.children
      if (event.key === 'Enter' || event.key === 'Tab') return items[selected].click()
      items[selected].classList.remove('is-selected')
      selected = (selected + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length
      items[selected].classList.add('is-selected')
      items[selected].scrollIntoView({ block: 'nearest' })
    }, true)

    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('.chat__popup')) closeMenu()
    })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      if (!menu && suggestions.hidden && !replying) return
      event.preventDefault()
      event.stopPropagation()
      if (menu || !suggestions.hidden) {
        if (menu) menu.parentElement.focus({ preventScroll: true })
        closeMenu()
      } else setReply(null)
    }, true)

    function reset() {
      lookup++
      closeMenu()
      cancelPress()
      setReply(null)
      unread.clear()
      jump.hidden = true
      suggestions.replaceChildren()
      suppressTap = null
    }

    return {
      render, inserted, removed, reset,
      replyTo: () => replying,
      sent(id) { if (id === replying) setReply(null) },
      refreshMembers(list) { members = list.slice().sort((a, b) => Number(b.online) - Number(a.online)) },
      incoming(message) {
        if (message.userId !== getMe()?.id && message.kind !== 'system') {
          unread.add(message.id)
          updateJump()
        }
      },
    }
  }
})()
