;window.createYuloMedia = function ({root, room, api, getMe, notice, ownMediaUrl, uploadLimit}) {
  const urls = new Map()
  let generation = 0
  function paint(node) {
    const {id, name} = node.dataset
    const initial = document.createElement('span')
    initial.textContent = Array.from(name)[0]?.toUpperCase() || '?'
    initial.dataset.color = String(Array.from(id).reduce((n, c) => (n + c.codePointAt(0)) % 6, 0))
    const src = urls.get(id)
    if (!src) return node.replaceChildren(initial)
    const image = document.createElement('img')
    image.alt = ''
    image.onerror = () => image.replaceWith(initial)
    image.src = src
    node.replaceChildren(image)
  }
  function avatar(id, name) {
    const node = document.createElement('span')
    node.className = 'chat__avatar'
    node.dataset.id = id
    node.dataset.name = name
    node.setAttribute('aria-hidden', 'true')
    paint(node)
    return node
  }
  function event({userId, url}) {
    generation++
    if (url && ownMediaUrl(url)) urls.set(userId, url)
    else urls.delete(userId)
    root.querySelectorAll('.chat__avatar').forEach(node => {
      if (node.dataset.id === userId) paint(node)
    })
  }
  async function enter() {
    const version = ++generation
    try {
      const response = await api('/api/avatars?room=' + encodeURIComponent(room))
      if (!response.ok) return
      const {avatars} = await response.json()
      if (version !== generation) return
      urls.clear()
      for (const [id,url] of Object.entries(avatars || {})) if (ownMediaUrl(url)) urls.set(id, url)
      root.querySelectorAll('.chat__avatar').forEach(paint)
    } catch { /* 离线时仍可使用首字头像 */ }
  }
  function editAvatar() {
    const me = getMe()
    if (!me) return
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/png,image/jpeg,image/webp,image/gif'
    picker.onchange = async () => {
      const file = picker.files[0]
      if (!file || me !== getMe()) return
      if (file.size > uploadLimit()) return notice('头像文件太大，请先压缩', 'error')
      try {
        notice('正在更新头像…')
        const source = await createImageBitmap(file)
        const size = Math.min(source.width, source.height)
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = Math.min(size, 256)
        canvas.getContext('2d').drawImage(source, (source.width-size)/2, (source.height-size)/2,
          size, size, 0, 0, canvas.width, canvas.height)
        source.close()
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        if (!blob) throw new Error('无法处理这张图片')
        if (me !== getMe()) return
        const upload = await api('/api/uploads', {method:'POST', headers:{'Content-Type':'image/png','X-Filename':'avatar.png'},body:blob})
        const data = await upload.json()
        if (me !== getMe()) return
        if (!upload.ok || !data.url) throw new Error(data.error || '头像上传失败')
        const response = await api('/api/avatar', {method:'PUT',body:{url:data.url,room}})
        const result = await response.json()
        if (me !== getMe()) return
        if (!response.ok) throw new Error(result.error || '头像保存失败')
        event(result)
        notice('')
      } catch (error) {
        if (me === getMe()) notice(error.message, 'error')
      }
    }
    picker.click()
  }
  return {avatar, editAvatar, enter, event, leave() { generation++; urls.clear() }}
}
