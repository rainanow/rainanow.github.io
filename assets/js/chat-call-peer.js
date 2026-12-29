;(function () {
  'use strict'

  // 只管理 WebRTC。聊天 WebSocket 的续期、重连由主控制器负责。
  const iceRequestTimeout = 8000
  const iceRenewWindow = 5 * 60_000
  const retryableIceErrors = new Set(['TypeError', 'NetworkError', 'AbortError', 'TimeoutError'])
  const displayChannelLabel = 'chat-call-display-v1'
  const mediaGraceMs = 10_000
  const restartInterval = 8000

  window.createYuloCallPeer = function ({
    getCall, api, room, send, finish, render, endText, remoteVideo, playRemote, audio, camera,
  }) {
    function failMedia(current, text, reason = 'media-error') {
      if (getCall() !== current) return
      send('hangup', { callId: current.id, reason })
      finish(current, text, 'error')
    }

    function reportConnected(current) {
      if (getCall() !== current || current.pc.connectionState !== 'connected' ||
          !current.descriptionSent || current.connectedSent) return
      current.connectedSent = send('connected', { callId: current.id })
    }

    // 短暂抖动先等浏览器恢复。信令恢复后才交换新地址，不重新打开设备。
    function recover(current) {
      if (getCall() !== current || !current.mediaInterrupted) return
      current.mediaTimer = undefined
      if (current.pc.connectionState === 'connected') return connectionChanged(current)
      if (document.visibilityState === 'hidden') return
      if (current.localReconnecting || current.peerReconnecting) {
        current.mediaTimer = setTimeout(() => recover(current), 1000)
        return
      }
      if (!current.canRestart || (current.attempts ?? 0) >= 2) return failMedia(current, endText['media-error'])
      current.attempts = (current.attempts ?? 0) + 1
      current.mediaTimer = setTimeout(() => recover(current), restartInterval)
      if (current.role === 'caller') restart(current)
      else send('restart', { callId: current.id }, 'webrtc')
    }

    function restart(current) {
      if (!current.canRestart || current.role !== 'caller' || current.phase !== 'active' ||
          Date.now() - (current.restartAt ?? 0) < 2500) return
      current.restartAt = Date.now()
      queueSignal(current, async () => {
        // 上次的 answer 在切网时可能丢失，先撤销悬空的本地提议。
        if (current.pc.signalingState === 'have-local-offer') {
          await current.pc.setLocalDescription({ type: 'rollback' })
        }
        if (getCall() !== current || current.pc.signalingState !== 'stable') return
        await refreshRestartIce(current)
        if (getCall() !== current) return
        current.generation = (current.generation ?? 0) + 1
        current.earlyIce = []
        await localDescription(current, 'offer')
      })
    }

    function connectionChanged(current) {
      if (getCall() !== current) return
      const status = current.pc.connectionState
      if (status === 'connected') {
        clearTimeout(current.mediaTimer)
        current.mediaTimer = undefined
        current.mediaInterrupted = false
        current.attempts = 0
        reportConnected(current)
        render()
        camera.publishMirror(current, true)
      } else if (status === 'failed' || status === 'disconnected') {
        if (status === 'failed' && !current.canRestart) return failMedia(current, endText['media-error'])
        if (current.mediaTimer !== undefined) return
        current.mediaInterrupted = true
        if (current.phase === 'active') camera.updatePath(current, 'unknown')
        render()
        if (document.visibilityState === 'hidden') return
        const wait = !current.canRestart ? mediaGraceMs : status === 'failed' ? 0 : 2500
        current.mediaTimer = setTimeout(() => recover(current), wait)
      }
    }

    async function requestIce(current, refreshing = false) {
      const attempts = refreshing ? 1 : 2
      for (let attempt = 0; attempt < attempts && getCall() === current; attempt++) {
        const controller = new AbortController()
        current.iceRequest = controller
        const timeout = setTimeout(() => controller.abort(), refreshing ? 3500 : iceRequestTimeout)
        try {
          const response = await api('/api/calls/ice-servers', {
            method: 'POST', signal: controller.signal,
            body: { room, callId: current.id, resumeToken: current.resumeToken },
          })
          const config = await response.json().catch((error) => {
            if (error?.name === 'SyntaxError') return null
            throw error
          })
          if (response.ok && Array.isArray(config?.iceServers)) {
            return {
              iceServers: config.iceServers,
              expiresAt: Number.isFinite(config.expiresAt) ? config.expiresAt : undefined,
              iceTransportPolicy: config.iceTransportPolicy === 'relay' ? 'relay' : 'all',
              maxVideoBitrate: config.maxVideoBitrate,
            }
          }
          return { error: typeof config?.error === 'string' && config.error || '无法获取音视频连接配置' }
        } catch (error) {
          if (getCall() !== current) return null
          if (attempt + 1 === attempts || !retryableIceErrors.has(error?.name)) throw error
        } finally {
          clearTimeout(timeout)
          current.iceRequest = null
        }
      }
      return null
    }

    // 长通话切网时再取临时凭证。两端均在本轮收集候选前更新，保留原线路和设备。
    async function refreshRestartIce(current) {
      if (current.iceExpiresAt == null || current.iceExpiresAt > Date.now() + iceRenewWindow) return
      try {
        const config = await requestIce(current, true)
        if (getCall() !== current || !config?.iceServers?.length ||
            (config.iceTransportPolicy === 'relay') !== current.domesticRelay) return
        const pc = current.pc
        pc.setConfiguration({ ...pc.getConfiguration(), iceServers: config.iceServers })
        current.iceExpiresAt = config.expiresAt
      } catch {
        // 切网时接口可能短暂不可达。继续尝试已有路径，下次重连再取。
      }
    }

    async function connectMedia(current) {
      let stage = '获取连接配置'
      try {
        // 已接听并取得 resumeToken 后，让设备准备与 ICE 配置请求并行。
        // 配置请求先失败时也要马上处理拒绝，不能等到用户回应权限弹窗。
        const pendingIce = requestIce(current).catch(error => ({ requestError: error }))
        const stream = await current.media
        if (getCall() !== current) return
        if (!stream) return failMedia(current, current.captureError, 'device-error')
        const config = await pendingIce
        if (getCall() !== current || !config) return
        if (config.requestError) throw config.requestError
        if (config.error) return failMedia(current, config.error)
        stage = '初始化浏览器连接'
        current.domesticRelay = config.iceTransportPolicy === 'relay'
        current.iceExpiresAt = config.expiresAt
        if (current.domesticRelay) camera.configureRelay(current, config.maxVideoBitrate)
        // 国内线路仅要求主叫强制中继，被叫可直接连接这个中继。
        const iceTransportPolicy = current.domesticRelay && current.role === 'callee' ? 'all' : config.iceTransportPolicy
        current.signalQueue = Promise.resolve()
        current.earlyIce = []
        const pc = new RTCPeerConnection({ iceServers: config.iceServers, iceTransportPolicy })
        current.pc = pc
        const remote = new MediaStream()
        remoteVideo.srcObject = remote
        pc.ontrack = (event) => {
          if (getCall() !== current) return
          remote.addTrack(event.track)
          playRemote(current)
        }
        pc.onicecandidate = (event) => {
          if (getCall() === current && event.candidate?.candidate) {
            const candidate = event.candidate.toJSON()
            if (current.generation && candidate.usernameFragment &&
                !pc.localDescription?.sdp.includes('a=ice-ufrag:' + candidate.usernameFragment)) return
            send('ice', { callId: current.id, generation: current.generation, candidate }, 'webrtc')
          }
        }
        pc.onconnectionstatechange = () => connectionChanged(current)
        stage = '添加音视频轨道'
        let audioSender
        for (const track of stream.getTracks()) {
          const sender = pc.addTrack(track, stream)
          if (track.kind === 'video') current.videoSender = sender
          else if (track.kind === 'audio') audioSender = sender
        }
        current.audioSender = audioSender
        window.yuloCallNetwork.preferH264(pc)
        try { audio.start(stream, audioSender) } catch { /* Device controls are optional to the call. */ }
        // 首轮协商时一并创建镜像状态通道，失败不影响音视频。
        try {
          if (current.role === 'caller') {
            const channel = pc.createDataChannel?.(displayChannelLabel, { ordered: true })
            if (channel) camera.bindDisplayChannel(current, channel)
          } else {
            pc.ondatachannel = ({ channel }) => {
              if (channel.label === displayChannelLabel) camera.bindDisplayChannel(current, channel)
            }
          }
        } catch { /* The display channel is optional to the call. */ }
        if (!send('media-ready', { callId: current.id, iceRestart: current.offerRestart || undefined })) {
          return failMedia(current, endText.disconnected)
        }
        render()
      } catch (error) {
        const errorName = /^[A-Za-z]{1,32}$/.test(error?.name) ? ` · ${error.name}` : ''
        failMedia(current, `无法建立音视频连接（${stage}${errorName}），请重试`)
      }
    }

    function queueSignal(current, operation) {
      current.signalQueue = current.signalQueue.then(async () => {
        if (getCall() === current) await operation()
      }).catch(() => {
        if (getCall() !== current) return
        if (!current.generation) return failMedia(current, endText['media-error'])
        connectionChanged(current)
      })
    }

    async function localDescription(current, action) {
      const pc = current.pc
      const description = action === 'offer'
        ? await pc.createOffer(current.generation ? { iceRestart: true } : undefined)
        : await pc.createAnswer()
      if (getCall() !== current) return
      await pc.setLocalDescription(description)
      if (getCall() !== current) return
      if (!send(action, { callId: current.id, generation: current.generation, sdp: pc.localDescription.sdp }, 'webrtc')) {
        throw new Error('signaling unavailable')
      }
      current.descriptionSent = true
      reportConnected(current)
    }

    function remoteSignal(current, event) {
      if (!current.pc) return
      if (event.action === 'restart') return restart(current)
      queueSignal(current, async () => {
        const pc = current.pc
        if (event.action === 'offer' && event.generation) {
          if (!current.canRestart || current.role !== 'callee' || event.generation <= (current.generation ?? 0)) return
          await refreshRestartIce(current)
          if (getCall() !== current) return
          current.generation = event.generation
          current.earlyIce = []
        } else if (event.generation !== current.generation) return
        if (event.action === 'ice') {
          if (pc.remoteDescription && pc.signalingState !== 'have-local-offer') await pc.addIceCandidate(event.candidate)
          else if (current.earlyIce.length < 96) current.earlyIce.push(event.candidate)
          return
        }
        await pc.setRemoteDescription({ type: event.action, sdp: event.sdp })
        for (const candidate of current.earlyIce.splice(0)) {
          if (getCall() !== current) return
          await pc.addIceCandidate(candidate)
        }
        if (getCall() === current && event.action === 'offer') await localDescription(current, 'answer')
      })
    }


    function negotiate(current) {
      if (current.role === 'caller' && current.pc) queueSignal(current, () => localDescription(current, 'offer'))
    }

    function foreground(current) {
      if (current.mediaTimer !== undefined) return
      if (current.mediaInterrupted && current.pc.connectionState === 'connecting') recover(current)
      else if (current.mediaInterrupted || current.pc.connectionState !== 'connected') connectionChanged(current)
    }

    function stop(current) {
      current.iceRequest?.abort()
      clearTimeout(current.mediaTimer)
      current.pc?.close()
      remoteVideo.srcObject = null
    }

    return { connectMedia, remoteSignal, negotiate, foreground, stop }
  }
})()
