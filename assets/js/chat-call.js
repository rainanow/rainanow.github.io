;(function () {
  'use strict'

  // 入口：创建通话 → 等待接听 → 建连 → 通话中 → finish 统一释放。
  // 这里处理邀请、服务端事件、界面状态和信令重连。设备与媒体各自独立。
  const endText = {
    rejected: '对方拒绝了通话',
    canceled: '对方已取消呼叫',
    'answered-elsewhere': '已在其他标签页接听',
    'no-answer': '对方未接听',
    'connection-timeout': '连接超时，请重拨',
    disconnected: '通话连接已断开',
    hangup: '通话已结束',
    'device-error': '对方无法使用摄像头或麦克风',
    'media-error': '音视频连接失败，请重拨',
    disabled: '当前房间的通话功能已关闭'
  }

  const errorText = {
    busy: '对方或你的其他标签页正在通话',
    unavailable: '对方暂时无法接听',
    'rate-limited': '呼叫过于频繁，请稍后再试',
    'route-unavailable': '国内线路暂不可用，请切换到自动线路后重拨',
    disabled: endText.disabled,
    ended: endText.hangup,
    'invalid-state': '这条邀请已有人加入或已结束',
  }

  const foregroundDelay = 900
  function videoFrames(video) {
    const frames = video.getVideoPlaybackQuality?.().totalVideoFrames
    return Number.isFinite(frames) ? frames : null
  }

  function videoStalled(video, track, frames) {
    return track.readyState !== 'live' || track.muted || frames === null || videoFrames(video) <= frames
  }

  window.createYuloCallController = function (root, options) {
    const panel = root.querySelector('[data-chat-call]')
    if (!panel || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
        typeof RTCPeerConnection !== 'function' || typeof window.createYuloCallLayout !== 'function' ||
        typeof window.createYuloCallAudio !== 'function' || typeof window.createYuloCallCamera !== 'function' ||
        typeof window.createYuloCallPeer !== 'function') return null

    const control = (name) => panel.querySelector('[data-call-' + name + ']')
    const ui = {
      peer: control('peer'), status: control('status'), stage: control('stage'),
      local: control('local'), remote: control('remote'), accept: control('accept'),
      hangup: control('hangup'), mic: control('mic'), camera: control('camera'),
      quickMic: control('quick-mic'), quickCamera: control('quick-camera'),
      cameraToggle: control('camera-toggle'), cameraFacing: control('camera-facing'),
      cameraMirror: control('camera-mirror'),
      main: control('main'), playHint: control('play-hint'),
      bitrate: control('bitrate'),
      path: control('path'), stats: control('stats'),
    }
    let available = false
    let canRestart = false
    let domesticTurn = false
    let call = null
    let accessExpiresAt = 0
    const discardedInvites = new Set()
    const discardedAccepts = new Set()
    const audio = window.createYuloCallAudio(panel, {
      notice: options.notice,
      replayRemote: () => playRemote(call),
    })
    const getCall = () => call
    const camera = window.createYuloCallCamera(panel, { getCall, ui, render, notice: options.notice })
    const peerConnection = window.createYuloCallPeer({
      getCall, api: options.api, room: options.room, send, finish, render, endText,
      remoteVideo: ui.remote, playRemote, audio, camera,
    })
    const layout = window.createYuloCallLayout(panel, {
      onCameraQuickToggle: camera.toggleCamera,
      onCameraOpen: () => camera.refreshCameraSupport(call),
      onMicQuickToggle: audio.toggleMic,
      onAudioOpen: audio.refresh,
    })

    function send(action, fields = {}, type = 'call') {
      return options.send({ type, action, ...fields })
    }

    function setAvailable(value, supportsDomestic = domesticTurn) {
      if (available === value && domesticTurn === supportsDomestic) return
      available = value
      domesticTurn = supportsDomestic
      options.availabilityChanged()
    }

    function state(peer, phase, id = null, publicInvite = false) {
      const current = {
        peer, phase, id, publicInvite,
        lastStatus: Date.now(), renewAfter: 0,
      }
      camera.initialize(current)
      return current
    }

    function setPlaybackBlocked(blocked) {
      ui.playHint.hidden = !blocked
      ui.main.setAttribute('aria-label', blocked ? '播放通话并显示控制' : '显示通话控制')
    }

    function render() {
      panel.hidden = call === null
      if (call === null) {
        delete panel.dataset.phase
        ui.stage.hidden = true
        ui.local.hidden = true
        ui.remote.hidden = true
        ui.local.classList.remove('is-mirrored')
        ui.remote.classList.remove('is-mirrored')
        setPlaybackBlocked(false)
        layout.reset()
        return
      }
      panel.dataset.phase = call.phase
      ui.peer.textContent = call.peer?.username ?? '视频邀请'
      const labels = {
        preparing: '正在打开摄像头和麦克风…',
        inviting: call.publicInvite ? '正在发送视频邀请…' : '正在发起呼叫…',
        outgoing: call.publicInvite ? '等待房间成员加入…' : '正在等待对方接听…',
        incoming: '视频来电',
        accepting: '正在接听…',
        joining: '正在加入通话…',
        connecting: !call.local ? '正在准备麦克风和摄像头…'
          : !call.pc ? '正在获取通话线路…' : '正在连接音视频…',
        active: '通话中',
      }
      const status = call.localReconnecting ? '正在恢复信令连接…'
        : call.peerReconnecting ? '对方正在重新连接…'
          : call.mediaInterrupted ? '音视频连接正在恢复…' : labels[call.phase]
      ui.status.textContent = status + (call.domesticRelay ? ' · 国内线路' : '')
      ui.path.hidden = call.phase !== 'active' || !!call.mediaInterrupted || !!call.localReconnecting || !!call.peerReconnecting
      if (call.phase !== 'active') ui.path.textContent = ui.stats.textContent = ''
      const inMedia = call.pc != null
      ui.stage.hidden = !call.local && !inMedia
      ui.remote.hidden = !inMedia
      ui.accept.hidden = call.phase !== 'incoming'
      const hangupLabel = call.phase === 'incoming' ? '拒绝通话' : inMedia ? '挂断' : '取消呼叫'
      ui.hangup.hidden = false
      ui.hangup.title = hangupLabel
      ui.hangup.setAttribute('aria-label', hangupLabel)
      ui.mic.hidden = !inMedia
      ui.camera.hidden = !inMedia
      ui.quickMic.hidden = !inMedia
      ui.quickCamera.hidden = !inMedia
      camera.update(call)
      layout.update(inMedia, call.phase === 'active')
    }

    function remember(set, key) {
      if (!key) return
      if (set.size >= 8) set.delete(set.values().next().value)
      set.add(key)
    }

    function finish(current, message, kind) {
      if (call !== current) return
      // 撤销拨号和接听的响应可能在界面关闭后才到，收到后补发结束信令。
      if (current.phase === 'inviting') remember(discardedInvites, current.requestId)
      if (current.phase === 'accepting' || current.phase === 'joining') remember(discardedAccepts, current.id)
      call = null
      clearTimeout(current.deadline)
      clearTimeout(current.reconnectTimer)
      clearTimeout(current.foregroundTimer)
      clearInterval(current.monitor)
      clearInterval(current.statsTimer)
      audio.stop()
      peerConnection.stop(current)
      camera.stop(current)
      render()
      if (message) options.notice(message, kind)
    }

    function endCurrent(message) {
      const current = call
      if (!current) return
      if (current.id && current.phase !== 'joining') {
        const action = current.phase === 'incoming' || current.phase === 'accepting' ? 'reject'
          : current.phase === 'outgoing' ? 'cancel' : 'hangup'
        send(action, { callId: current.id })
      }
      finish(current, message)
    }

    function deadline(current, expiresAt, message, limit) {
      clearTimeout(current.deadline)
      const delay = Math.max(1000, Math.min(limit, expiresAt - Date.now() + 1000))
      current.deadline = setTimeout(() => {
        if (call === current) endCurrent(message)
      }, delay)
    }

    function beginCall(peer, phase, id, publicInvite) {
      if (!available) return null
      if (call) {
        options.notice('请先结束当前通话')
        return null
      }
      const current = state(peer, phase, id, publicInvite)
      options.notice('')
      call = current
      render()
      return current
    }

    function sendInvite(current, action, fields = {}) {
      current.requestId = crypto.randomUUID()
      current.phase = 'inviting'
      if (!send(action, { ...fields, requestId: current.requestId })) {
        return finish(current, '连接已断开，请稍后重拨', 'error')
      }
      deadline(current, Date.now() + 8000, '呼叫未得到响应，请重试', 9000)
      render()
    }

    async function invite(member) {
      const current = beginCall({ userId: member.id, username: member.username }, 'preparing')
      if (!current) return
      current.media = camera.capture(current)
      const stream = await current.media
      if (call !== current) return
      if (!stream) return finish(current, current.captureError, 'error')
      sendInvite(current, 'invite', { userId: member.id })
    }

    function inviteRoom(route) {
      if (route === 'domestic' && !domesticTurn) return options.notice(errorText['route-unavailable'], 'error')
      const current = beginCall(null, 'inviting', null, true)
      if (current) sendInvite(current, 'invite-room', route === 'domestic' ? { route } : {})
    }

    function joinRoomCall(card) {
      if (!card?.publicInvite || card.phase !== 'ringing') return
      const current = beginCall(card.caller, 'joining', card.callId, true)
      if (!current) return
      if (!send('join', { callId: current.id })) return finish(current, endText.disconnected, 'error')
      deadline(current, Date.now() + 8000, '加入通话未得到响应，请重试', 9000)
    }

    function accept() {
      const current = call
      if (!current || current.phase !== 'incoming') return
      current.phase = 'accepting'
      if (!send('accept', { callId: current.id })) return finish(current, endText.disconnected)
      current.media = camera.capture(current)
      render()
    }

    async function playRemote(current) {
      if (!current?.pc || call !== current) return
      const attempt = (current.playAttempt ?? 0) + 1
      current.playAttempt = attempt
      try {
        await ui.remote.play()
        if (call === current && current.playAttempt === attempt) setPlaybackBlocked(false)
      } catch {
        if (call === current && current.playAttempt === attempt) setPlaybackBlocked(true)
      }
    }

    function status(event) {
      if (!call || event.callId !== call.id) return
      call.lastStatus = Date.now()
      call.peerReconnecting = event.peerReconnecting
      if (event.action === 'resumed') {
        call.localReconnecting = false
        clearTimeout(call.reconnectTimer)
        camera.publishMirror(call, true)
      }
      render()
    }

    function check() {
      const current = call
      if (!current || current.phase !== 'active' || current.localReconnecting) return
      const now = Date.now()
      if (now - current.lastStatus > 12_000 || !send('check', { callId: current.id })) {
        options.reconnect()
        return
      }
      if (accessExpiresAt > 0 && accessExpiresAt - now < 60_000 && now >= current.renewAfter) {
        current.renewAfter = now + 10_000
        options.renew({ type: 'call', action: 'resume', callId: current.id, resumeToken: current.resumeToken })
      }
    }

    function foreground() {
      check()
      const current = call
      if (current?.phase !== 'active' || document.visibilityState === 'hidden') return
      void audio.refresh()
      peerConnection.foreground(current)
      const localTrack = current.local.getVideoTracks()[0]
      const remoteStream = ui.remote.srcObject
      const remoteTrack = remoteStream?.getVideoTracks()[0]
      const localFrames = videoFrames(ui.local)
      const remoteFrames = videoFrames(ui.remote)
      void camera.playLocal(current)
      void playRemote(current)
      camera.publishMirror(current, true)

      // Some WebViews resume playback without unfreezing the camera. Wait for frames
      // before replacing the sender's video track, and leave the audio track untouched.
      clearTimeout(current.foregroundTimer)
      current.foregroundTimer = setTimeout(() => {
        if (call !== current || document.visibilityState === 'hidden') return
        if (remoteTrack?.readyState === 'live' && ui.remote.srcObject === remoteStream &&
            videoStalled(ui.remote, remoteTrack, remoteFrames)) {
          ui.remote.srcObject = null
          ui.remote.srcObject = remoteStream
          void playRemote(current)
        }
        if (current.cameraEnabled && current.local.getVideoTracks()[0] === localTrack &&
            (!localTrack || videoStalled(ui.local, localTrack, localFrames))) {
          void camera.recover(current)
        }
      }, foregroundDelay)
    }

    function disconnected() {
      setAvailable(false)
      accessExpiresAt = 0
      const current = call
      if (!current) return
      if (current.phase !== 'active') return finish(current, '连接已断开，请重拨')
      if (current.localReconnecting) return
      current.localReconnecting = true
      current.reconnectTimer = setTimeout(() => finish(current, '重连超时，通话已结束'), 15_000)
      render()
    }

    function ready(event) {
      accessExpiresAt = event.accessExpiresAt || 0
      setAvailable(false)
      if (event.videoCalls) send('hello')
      else if (call) finish(call, endText.disabled)
    }

    function handle(event) {
      const current = call
      if (event.type === 'webrtc') {
        if (current && event.callId === current.id) peerConnection.remoteSignal(current, event)
        return
      }
      if (event.action === 'available') {
        canRestart = event.iceRestart === true
        setAvailable(true, event.domesticTurn === true)
        if (current?.localReconnecting) {
          send('resume', { callId: current.id, resumeToken: current.resumeToken })
        }
        return
      }
      if (event.action === 'incoming') {
        // 同时拨号时以服务端已建立的来电为准。
        if (current?.id) return
        if (current) finish(current)
        options.notice('')
        call = state(event.peer, 'incoming', event.callId)
        deadline(call, event.expiresAt, endText['no-answer'], 31_000)
        render()
        return
      }
      if (event.action === 'invited') {
        if (discardedInvites.delete(event.requestId)) {
          send('cancel', { callId: event.callId })
        } else if (current?.phase === 'inviting' && current.requestId === event.requestId) {
          current.id = event.callId
          current.phase = 'outgoing'
          deadline(current, event.expiresAt, current.publicInvite ? '视频邀请已过期' : endText['no-answer'], 31_000)
          render()
        }
        return
      }
      if (event.action === 'accepted' && discardedAccepts.delete(event.callId) && current?.id !== event.callId) {
        send('hangup', { callId: event.callId })
        return
      }
      if (event.action === 'error') {
        if (current?.phase === 'inviting' && current.requestId === event.requestId ||
            current?.id && current.id === event.callId) {
          if (event.code === 'invalid-state' && current.phase === 'active') return
          finish(current, errorText[event.code] || '通话请求失败，请重试', 'error')
        }
        return
      }
      if (!current || current.id !== event.callId) return
      switch (event.action) {
        case 'accepted':
          if (current.phase === 'connecting' || current.phase === 'active') break
          if (event.peer) current.peer = event.peer
          current.phase = 'connecting'
          current.role = event.role
          current.offerRestart = canRestart
          current.resumeToken = event.resumeToken
          deadline(current, event.expiresAt, endText['connection-timeout'], 46_000)
          current.media ??= camera.capture(current)
          render()
          peerConnection.connectMedia(current)
          break
        case 'negotiate':
          peerConnection.negotiate(current)
          break
        case 'active':
          current.canRestart = event.iceRestart === true
          current.phase = 'active'
          current.lastStatus = Date.now()
          clearTimeout(current.deadline)
          clearInterval(current.monitor)
          current.monitor = setInterval(check, 5000)
          render()
          camera.startBitrate(current)
          window.yuloCallNetwork.watch(current, getCall, camera, ui)
          void window.yuloCallNetwork.prioritizeAudio(current.audioSender)
          break
        case 'status':
        case 'resumed':
          status(event)
          break
        case 'ended':
          finish(current, current.publicInvite && event.reason === 'no-answer' ? '视频邀请已过期'
            : endText[event.reason] || endText.hangup)
          break
      }
    }

    ui.accept.addEventListener('click', accept)
    ui.quickMic.addEventListener('click', audio.toggleMic)
    ui.quickCamera.addEventListener('click', camera.toggleCamera)
    ui.hangup.addEventListener('click', () => {
      if (!call) return
      const message = call.phase === 'incoming' ? '已拒绝通话' : call.pc ? '通话已结束' : '已取消呼叫'
      endCurrent(message)
    })
    ui.main.addEventListener('click', () => {
      if (!ui.playHint.hidden) playRemote(call)
    })

    return {
      canInvite: () => available,
      canUseDomestic: () => available && domesticTurn,
      owns: (callId) => call?.phase === 'active' && call.id === callId,
      invite, inviteRoom, joinRoomCall, ready, handle, disconnected, check, foreground,
      addMessage: layout.addMessage,
      removeMessage: layout.removeMessage,
      clearMessages: layout.clearMessages,
      replaced: (readyEvent, resumeEvent) => {
        accessExpiresAt = readyEvent.accessExpiresAt || 0
        setAvailable(true)
        status(resumeEvent)
      },
      leave: () => {
        endCurrent()
        setAvailable(false, false)
        accessExpiresAt = 0
        discardedInvites.clear()
        discardedAccepts.clear()
      }
    }
  }
})()
