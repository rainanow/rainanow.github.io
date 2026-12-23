// 房间导航、在线名单、公告与个人设置共用一份登录态。
;window.createYuloShell = function ({root, room, api, getMe, avatar, editAvatar, loadMembers, clearPendingConfirm}) {
  const $ = name => root.querySelector('[data-chat-' + name + ']')
  const bar = root.querySelector('.chat__bar')
  const logo = document.querySelector('.header .logo')
  const settings = $('settings-menu'), rooms = $('rooms-panel'), side = $('sidebar')
  const toggle = $('settings-toggle'), switcher = $('rooms-toggle')
  const members = $('members-toggle'), panel = $('members-panel'), details = $('member-dialog')
  const board = $('announcement'), form = $('announcement-form'), strip = $('bulletin')
  const editor = $('announcement-dialog'), input = $('announcement-input'), error = $('announcement-error')
  const narrow = window.matchMedia('(max-width: 800px)')
  let active = false, drawer = false, current = {body: '', updatedAt: -1}, dismissed = -1
  let opener = null

  // 触屏可能等到抬手才触发 :active。只同步视觉状态，点击和滚动仍交给浏览器。
  let pressed = null
  function releasePress() {
    pressed?.button.classList.remove('is-touch-pressed')
    pressed = null
  }
  document.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.pointerType === 'mouse') return
    releasePress()
    const button = e.target.closest('button:enabled')
    if (!button || !(root.contains(button) || bar.contains(button))) return
    pressed = {button, id:e.pointerId, x:e.clientX, y:e.clientY}
    button.classList.add('is-touch-pressed')
  }, true)
  document.addEventListener('pointermove', e => {
    if (pressed?.id === e.pointerId && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 10) releasePress()
  }, {passive:true, capture:true})
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    document.addEventListener(type, e => { if (pressed?.id === e.pointerId) releasePress() }, true)
  }
  window.addEventListener('blur', releasePress)
  document.addEventListener('visibilitychange', releasePress)

  function layout() {
    const mobile = narrow.matches
    const host = mobile && logo ? logo : active ? $('room') : root
    if (bar.parentElement !== host) host.prepend(bar)
    side.hidden = panel.hidden = !active || (mobile && !drawer)
    members.hidden = !mobile || !active
    members.setAttribute('aria-expanded', String(drawer))
    const visible = active && !!current.body.trim() && current.updatedAt !== dismissed
    strip.hidden = !mobile || !visible
    board.hidden = mobile || !visible
    $('announcement-body').textContent = $('bulletin-read').textContent = current.body
    $('announcement-read').textContent = current.body || '还没有发布公告'
  }
  function closeMenus() {
    settings.hidden = rooms.hidden = true
    if (opener) opener.setAttribute('aria-expanded', 'false')
    toggle.setAttribute('aria-expanded', 'false')
    switcher.setAttribute('aria-expanded', 'false')
    drawer = false
    clearPendingConfirm()
    layout()
  }
  function position(menu) {
    const rect = opener.getBoundingClientRect()
    const up = rect.bottom > window.innerHeight / 2
    const edge = up ? window.innerHeight - rect.top + 5 : rect.bottom + 5
    menu.style.top = up ? 'auto' : edge + 'px'
    menu.style.bottom = up ? edge + 'px' : 'auto'
    menu.style.maxHeight = Math.max(80, window.innerHeight - edge - 10) + 'px'
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)) + 'px'
  }
  function open(button, menu) {
    const opening = menu.hidden
    closeMenus()
    if (!opening) return
    opener = button
    button.setAttribute('aria-expanded', 'true')
    menu.hidden = false
    position(menu)
    if (button.matches(':focus-visible')) menu.querySelector('button:not([hidden]), a')?.focus({preventScroll:true})
  }
  toggle.onclick = () => open(toggle, settings)
  switcher.onclick = () => open(switcher, rooms)
  $('room-switch').onclick = switcher.onclick
  $('profile').onclick = () => open(narrow.matches ? toggle : $('profile'), settings)
  members.onclick = () => {
    closeMenus()
    drawer = true
    layout()
    opener = toggle
    $('drawer-close').focus()
  }
  $('drawer-close').onclick = () => { closeMenus(); toggle.focus() }
  $('avatar').onclick = () => { closeMenus(); editAvatar() }
  $('theme').onclick = () => document.getElementById('theme-toggle')?.click()
  function themeLabel() {
    $('theme').querySelector('span').textContent = document.documentElement.dataset.theme === 'dark' ? '切换浅色模式' : '切换深色模式'
  }
  themeLabel()
  new MutationObserver(themeLabel).observe(document.documentElement, {attributes:true, attributeFilter:['data-theme']})
  settings.addEventListener('click', e => {
    if (e.target.closest('[data-chat-logout],[data-chat-export],[data-chat-password-button]')) closeMenus()
  })
  document.addEventListener('pointerdown', e => {
    if (bar.contains(e.target) || settings.contains(e.target) || rooms.contains(e.target) ||
        e.target.closest('dialog') || (drawer && side.contains(e.target)) || $('profile').contains(e.target)) return
    if (!settings.hidden || !rooms.hidden || drawer) closeMenus()
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || editor.open || details.open) return
    if (!settings.hidden || !rooms.hidden || drawer) {
      closeMenus()
      opener?.focus()
    }
  })
  narrow.addEventListener('change', closeMenus)
  window.addEventListener('resize', () => {
    for (const menu of [rooms,settings]) if (!menu.hidden) position(menu)
  })
  for (const dialog of [editor, details]) {
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
    })
  }
  $('member-close').onclick = () => details.close()
  details.onclose = clearPendingConfirm
  const search = $('search')
  function filter() {
    const query = search.value.trim().toLowerCase()
    let matches = 0
    panel.querySelectorAll('.chat__member').forEach(li => {
      li.hidden = !li.dataset.username.toLowerCase().includes(query)
      if (!li.hidden) matches++
    })
    $('search-empty').hidden = !query || matches > 0
  }
  search.oninput = filter
  $('search-toggle').onclick = () => {
    search.hidden = !search.hidden
    $('search-toggle').setAttribute('aria-expanded', String(!search.hidden))
    if (search.hidden) { search.value = ''; filter() } else search.focus()
  }
  function announcement(data) {
    if (!active || typeof data?.body !== 'string' || !(data.updatedAt >= current.updatedAt)) return
    current = data
    layout()
  }
  async function refresh() {
    const profile = getMe()
    try {
      const response = await api('/api/announcement?room=' + encodeURIComponent(room))
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (profile === getMe()) announcement(data)
    } catch {
      if (profile === getMe() && active && current.updatedAt < 0) $('announcement-read').textContent = '公告加载失败，请重新打开'
    }
  }
  $('announcement-close').onclick = $('bulletin-close').onclick = () => { dismissed = current.updatedAt; layout() }
  $('announcement-open').onclick = $('announcement-body').onclick = $('bulletin-read').onclick = async () => {
    closeMenus()
    error.hidden = true
    input.hidden = $('announcement-actions').hidden = true
    const read = $('announcement-read')
    read.hidden = false
    editor.showModal()
    if (current.updatedAt < 0) {
      read.textContent = '正在获取公告…'
      await refresh()
    }
    if (!editor.open || current.updatedAt < 0 || getMe()?.role !== 'admin') return
    read.hidden = true
    input.hidden = $('announcement-actions').hidden = false
    input.value = current.body
    input.focus()
  }
  $('announcement-cancel').onclick = () => editor.close()
  form.onsubmit = async e => {
    e.preventDefault()
    if (getMe()?.role !== 'admin' || input.hidden) return
    const profile = getMe(), submit = form.querySelector('[type=submit]')
    submit.disabled = true
    error.hidden = true
    try {
      const response = await api('/api/announcement', {method:'PUT', body:{room,body:input.value.trim()}})
      const data = await response.json()
      if (profile !== getMe()) return
      if (!response.ok) throw new Error(data.error || '未能保存公告')
      dismissed = -1
      announcement(data)
      editor.close()
    } catch (err) {
      if (profile === getMe()) { error.textContent = err.message; error.hidden = false }
    } finally { submit.disabled = false }
  }
  function enter() {
    const me = getMe()
    active = true
    $('avatar').hidden = false
    $('profile').prepend(avatar(me.id, me.username))
    closeMenus()
    refresh()
    loadMembers(false)
  }
  function leave() {
    active = false
    editor.close()
    details.close()
    $('avatar').hidden = true
    $('profile').querySelector('.chat__avatar')?.remove()
    current = {body:'', updatedAt:-1}
    search.value = ''
    search.hidden = $('search-empty').hidden = true
    $('search-toggle').setAttribute('aria-expanded', 'false')
    input.value = ''
    dismissed = -1
    closeMenus()
  }
  layout()
  return {enter, leave, closeMenus, refresh, announcement, updateMembers:filter}
}
