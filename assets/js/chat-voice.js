// 浏览器的录制容器不同，统一输出上传接口已支持的单声道 PCM WAV。
;window.createYuloVoice = function ({root, getMe, uploadFile, notice, isCalling}) {
  const button = root.querySelector('[data-chat-voice]')
  const banner = root.querySelector('[data-chat-recording]')
  const status = banner.querySelector('[data-chat-record-status]')
  const clock = banner.querySelector('[data-chat-record-time]')
  const hint = banner.querySelector('[data-chat-record-hint]')
  let session = null
  let encoding = false

  async function wav(parts) {
    const rate = 16000
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext
    const decoder = new Offline(1, 1, rate)
    const buffer = await decoder.decodeAudioData(await new Blob(parts).arrayBuffer())
    const context = new Offline(1, buffer.length, rate)
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    source.start()
    const samples = (await context.startRendering()).getChannelData(0)
    const data = new DataView(new ArrayBuffer(44 + samples.length * 2))
    function label(offset, s) { for (let i = 0; i < s.length; i++) data.setUint8(offset + i, s.charCodeAt(i)) }
    label(0, 'RIFF')
    data.setUint32(4, data.byteLength - 8, true)
    label(8, 'WAVEfmt ')
    data.setUint32(16, 16, true)
    data.setUint16(20, 1, true)
    data.setUint16(22, 1, true)
    data.setUint32(24, rate, true)
    data.setUint32(28, rate * 2, true)
    data.setUint16(32, 2, true)
    data.setUint16(34, 16, true)
    label(36, 'data')
    data.setUint32(40, data.byteLength - 44, true)
    for (let i = 0; i < samples.length; i++)
      data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true)
    return new File([data.buffer], '语音消息.wav', { type: 'audio/wav' })
  }

  function update() {
    if (!session) return
    const {cancelled, started} = session
    banner.classList.toggle('is-live', !!started)
    for (const node of [button, banner]) node.classList.toggle('is-canceling', cancelled)
    status.textContent = cancelled ? '松开取消' : started ? '正在录音' : '正在打开麦克风…'
    hint.textContent = cancelled ? '下滑继续录音' : '松开发送 · 上滑取消'
    clock.textContent = started ? Math.floor((Date.now() - started) / 1000) + ' 秒' : ''
  }
  function finish(send) {
    const take = session
    if (!take) return
    session = null
    clearInterval(take.timer)
    button.setAttribute('aria-pressed', 'false')
    button.classList.remove('is-canceling')
    banner.hidden = true
    if (send && !take.cancelled && take.started && take.me === getMe() && !isCalling()) {
      if (Date.now() - take.started < 400) notice('说话时间太短，请按住再说')
      else take.send = encoding = true
    }
    if (take.recorder?.state === 'recording') take.recorder.stop()
    take.stream?.getTracks().forEach(track => track.stop())
  }
  const cancel = () => finish(false)

  async function start(id, y) {
    if (!getMe() || session || encoding || button.disabled) return
    if (isCalling()) return notice('通话中无法录制语音')
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      return notice('当前浏览器不支持录音，请使用支持录音的 HTTPS 页面', 'error')
    const take = session = {id, y, me:getMe(), cancelled:false}
    button.setAttribute('aria-pressed', 'true')
    banner.hidden = false
    update()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (session !== take || isCalling()) {
        stream.getTracks().forEach(track => track.stop())
        if (session === take) cancel()
        return
      }
      take.stream = stream
      const recorder = take.recorder = new MediaRecorder(stream)
      const parts = []
      recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data) }
      recorder.onerror = () => { if (session === take) cancel() }
      recorder.onstop = async () => {
        if (session === take) cancel()
        if (!take.send) return
        try {
          const file = await wav(parts)
          if (getMe() === take.me) await uploadFile(file)
        } catch {
          if (getMe() === take.me) notice('无法处理录音，请重试', 'error')
        } finally { encoding = false }
      }
      recorder.start()
      take.started = Date.now()
      update()
      take.timer = setInterval(() => {
        if (isCalling()) cancel()
        else if (Date.now() - take.started >= 60000) finish(true)
        else update()
      }, 200)
    } catch {
      if (session !== take) return
      cancel()
      notice('未能打开麦克风，请检查权限和设备', 'error')
    }
  }
  button.oncontextmenu = e => e.preventDefault()
  button.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return
    e.preventDefault()
    button.setPointerCapture(e.pointerId)
    start(e.pointerId, e.clientY)
  }
  button.onpointermove = e => {
    if (session?.id !== e.pointerId) return
    session.cancelled = session.y - e.clientY > 48
    update()
  }
  button.onpointerup = e => { if (session?.id === e.pointerId) finish(true) }
  button.onpointercancel = button.onlostpointercapture = e => { if (session?.id === e.pointerId) cancel() }
  button.onkeydown = e => {
    if (e.code !== 'Space') return
    e.preventDefault()
    if (!e.repeat) start('keyboard', 0)
  }
  button.onkeyup = e => { if (e.code === 'Space' && session?.id === 'keyboard') finish(true) }
  button.onblur = () => { if (session?.id === 'keyboard') cancel() }
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cancel() })
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel() })
  window.addEventListener('pagehide', cancel)
  return {cancel}
}
