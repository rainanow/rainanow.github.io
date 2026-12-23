// 房间导航、在线名单、公告与个人设置共用一份登录态。
;window.createYuloShell = function ({root, room, api, getMe, notice, avatar, editAvatar, loadMembers, clearPendingConfirm}) {
  const $ = name => root.querySelector('[data-chat-' + name + ']')
  const bar = root.querySelector('.chat__bar')
  const logo = document.querySelector('.header .logo')
  if (logo) logo.prepend(bar)
  const settings = $('settings-menu'), rooms = $('rooms-panel'), side = $('sidebar')
  const toggle = bar.querySelector('[data-chat-settings-toggle]')
  const switcher = bar.querySelector('[data-chat-rooms-toggle]')
  const members = $('members-toggle'), panel = $('members-panel')
  const board = $('announcement'), form = $('announcement-form'), strip = $('bulletin')
  const narrow = window.matchMedia?.('(max-width: 800px)')
  const mobile = () => narrow?.matches ?? true
  let active = false, drawer = false, current = {body: '', updatedAt: -1}, dismissed = -1
  let opener = null

  function layout() {
    const visible = active && (!mobile() || drawer)
    side.hidden = panel.hidden = !visible
    members.setAttribute('aria-expanded', String(visible))
    strip.hidden = !active || !mobile() || !current.body || current.updatedAt === dismissed
    board.hidden = !current.body && getMe()?.role !== 'admin'
    $('announcement-edit').hidden = getMe()?.role !== 'admin'
    $('announcement-body').textContent = current.body || '暂无公告'
    strip.querySelector('span').textContent = current.body
  }
  function closeMenus() {
    settings.hidden = rooms.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
    switcher.setAttribute('aria-expanded', 'false')
    drawer = false
    form.hidden = true
    clearPendingConfirm()
    layout()
  }
  function open(button, menu) {
    const opening = menu.hidden
    closeMenus()
    if (!opening) return
    opener = button
    button.setAttribute('aria-expanded', 'true')
    menu.hidden = false
    const box = bar.getBoundingClientRect()
    menu.style.top = box.bottom + 4 + 'px'
    menu.style.left = Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8)) + 'px'
  }
  function showMembers() {
    closeMenus()
    drawer = true
    layout()
    opener = toggle
    if (mobile()) $('drawer-close').focus()
    else $('search-toggle').focus()
  }
  toggle.onclick = () => open(toggle, settings)
  switcher.onclick = () => open(switcher, rooms)
  $('room-switch').onclick = switcher.onclick
  $('profile').onclick = toggle.onclick
  members.onclick = showMembers
  $('drawer-close').onclick = closeMenus
  $('avatar').onclick = () => { closeMenus(); editAvatar() }
  $('theme').onclick = () => {
    document.getElementById('theme-toggle')?.click()
    themeLabel()
  }
  function themeLabel() {
    $('theme').textContent = document.documentElement.dataset.theme === 'dark' ? '切换浅色模式' : '切换深色模式'
  }
  themeLabel()
  settings.addEventListener('click', e => {
    if (e.target.closest('[data-chat-logout],[data-chat-export],[data-chat-password-button]')) closeMenus()
  })
  document.addEventListener('pointerdown', e => {
    if (bar.contains(e.target) || settings.contains(e.target) || rooms.contains(e.target) ||
        side.contains(e.target) || e.target.closest('.chat__mute-menu')) return
    if (!settings.hidden || !rooms.hidden || drawer) closeMenus()
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (!settings.hidden || !rooms.hidden || drawer || !form.hidden) {
      closeMenus()
      opener?.focus()
    }
  })
  narrow?.addEventListener?.('change', closeMenus)
  const search = $('search')
  function filter() {
    const query = search.value.trim().toLowerCase()
    panel.querySelectorAll('.chat__member[data-username]').forEach(li => { li.hidden = !li.dataset.username.toLowerCase().includes(query) })
    $('offline-list').hidden = !query && $('offline-toggle').getAttribute('aria-expanded') !== 'true'
  }
  search.oninput = filter
  $('search-toggle').onclick = () => {
    search.hidden = !search.hidden
    $('search-toggle').setAttribute('aria-expanded', String(!search.hidden))
    if (search.hidden) { search.value = ''; filter() } else search.focus()
  }
  function updateMembers(list) {
    const admins = new Set(list.filter(m => m.role === 'admin').map(m => m.id))
    panel.querySelectorAll('.chat__member[data-username]').forEach(li => {
      li.prepend(avatar(li.dataset.userId, li.dataset.username))
      if (admins.has(li.dataset.userId)) li.classList.add('is-admin')
    })
    filter()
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
      if (profile === getMe() && active) $('announcement-body').textContent = '公告加载失败'
    }
  }
  strip.onclick = e => {
    if (e.target.closest('b')) { dismissed = current.updatedAt; layout() }
    else showMembers()
  }
  $('announcement-close').onclick = () => {
    const body = $('announcement-body')
    body.hidden = !body.hidden
    $('announcement-close').textContent = body.hidden ? '⌄' : '⌃'
  }
  $('announcement-close').textContent = '⌃'
  $('announcement-close').setAttribute('aria-label','折叠或展开公告')
  $('announcement-edit').onclick = () => {
    form.hidden = false
    $('announcement-input').value = current.body
    $('announcement-input').focus()
  }
  $('announcement-cancel').onclick = () => { form.hidden = true }
  form.onsubmit = async e => {
    e.preventDefault()
    const profile = getMe(), submit = form.querySelector('[type=submit]')
    submit.disabled = true
    try {
      const response = await api('/api/announcement', {method:'PUT', body:{room,body:$('announcement-input').value}})
      const data = await response.json()
      if (profile !== getMe()) return
      if (!response.ok) throw new Error(data.error || '未能保存公告')
      announcement(data)
      form.hidden = true
      $('announcement-body').hidden = false
    } catch (err) {
      if (profile === getMe()) notice(err.message, 'error')
    } finally { submit.disabled = false }
  }
  function enter() {
    const me = getMe()
    active = true
    members.hidden = $('avatar').hidden = false
    $('profile').prepend(avatar(me.id, me.username))
    closeMenus()
    refresh()
    loadMembers(false)
  }
  function leave() {
    active = false
    members.hidden = $('avatar').hidden = true
    $('profile').querySelector('.chat__avatar')?.remove()
    current = {body:'', updatedAt:-1}
    search.value = ''
    search.hidden = true
    $('search-toggle').setAttribute('aria-expanded', 'false')
    $('announcement-input').value = ''
    dismissed = -1
    closeMenus()
  }
  return {enter, leave, closeMenus, refresh, announcement, updateMembers}
}
