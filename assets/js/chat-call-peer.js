;(function () {
  'use strict'

  // 只管理 WebRTC。聊天 WebSocket 的续期、重连由主控制器负责。
  const iceRequestTimeout = 8000
  const retryableIceErrors = new Set(['TypeError', 'NetworkError', 'AbortError', 'TimeoutError'])
  const displayChannelLabel = 'chat-call-display-v1'
  const mediaGraceMs = 10_000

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

    function connectionChanged(current) {
      if (getCall() !== current) return
      const status = current.pc.connectionState
      if (status === 'connected') {
        clearTimeout(current.mediaTimer)
        current.mediaTimer = undefined
        current.mediaInterrupted = false
        reportConnected(current)
        render()
        camera.publishMirror(current, true)
      } else if (status === 'failed') {
        failMedia(current, endText['media-error'])
      } else if (status === 'disconnected' && current.mediaTimer === undefined) {
        current.mediaInterrupted = true
        render()
        if (document.visibilityState === 'hidden') return
        current.mediaTimer = setTimeout(() => {
          current.mediaTimer = undefined
          if (document.visibilityState !== 'hidden' && current.pc.connectionState === 'disconnected') {
            failMedia(current, endText['media-error'])
          }
        }, mediaGraceMs)
      }
    }

    async function requestIce(current) {
      for (let attempt = 0; attempt < 2 && getCall() === current; attempt++) {
        const controller = new AbortController()
        current.iceRequest = controller
        const timeout = setTimeout(() => controller.abort(), iceRequestTimeout)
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
              iceTransportPolicy: config.iceTransportPolicy === 'relay' ? 'relay' : 'all',
              maxVideoBitrate: config.maxVideoBitrate,
            }
          }
          return { error: typeof config?.error === 'string' && config.error || '无法获取音视频连接配置' }
        } catch (error) {
          if (getCall() !== current) return null
          if (attempt === 1 || !retryableIceErrors.has(error?.name)) throw error
        } finally {
          clearTimeout(timeout)
          current.iceRequest = null
        }
      }
      return null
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
            send('ice', { callId: current.id, candidate: event.candidate.toJSON() }, 'webrtc')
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
        if (!send('media-ready', { callId: current.id })) {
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
      }).catch(() => failMedia(current, endText['media-error']))
    }

    async function localDescription(current, action) {
      const pc = current.pc
      const description = action === 'offer' ? await pc.createOffer() : await pc.createAnswer()
      if (getCall() !== current) return
      await pc.setLocalDescription(description)
      if (getCall() !== current) return
      if (!send(action, { callId: current.id, sdp: pc.localDescription.sdp }, 'webrtc')) {
        throw new Error('signaling unavailable')
      }
      current.descriptionSent = true
      reportConnected(current)
    }

    function remoteSignal(current, event) {
      if (!current.pc) return
      queueSignal(current, async () => {
        const pc = current.pc
        if (event.action === 'ice') {
          if (pc.remoteDescription) await pc.addIceCandidate(event.candidate)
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
      if (current.pc.connectionState !== 'disconnected') return
      clearTimeout(current.mediaTimer)
      current.mediaTimer = undefined
      connectionChanged(current)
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
