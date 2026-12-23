;(function () {
  'use strict'

  // 本地采集、摄像头切换、镜像和画质。通话对象由主控制器持有。
  // 每次异步操作结束都要核对 getCall()，避免旧通话的结果影响下一通。
  const resolutions = new Map([['1440p', 1440], ['1080p', 1080], ['720p', 720], ['480p', 480]])
  const aspectRatios = new Map([['16:9', 16 / 9], ['4:3', 4 / 3]])
  const defaultQuality = { resolution: '1080p', ratio: '16:9' }
  const directRates = { '1440p': 12, '1080p': 8, '720p': 4, '480p': 2 }
  const relayRate = 2.4
  const cameraRetryDelay = 400
  const cameraNames = { user: '前摄', environment: '后摄' }

  function qualityConstraints(quality) {
    const height = resolutions.get(quality.resolution)
    const ratio = aspectRatios.get(quality.ratio)
    // Request even landscape dimensions. The camera can report them rotated.
    const constraints = {
      width: { ideal: Math.round(height * ratio / 2) * 2 },
      height: { ideal: height },
      aspectRatio: { ideal: ratio },
      frameRate: { ideal: 30, max: 30 },
    }
    if (navigator.mediaDevices.getSupportedConstraints?.()?.resizeMode) {
      constraints.resizeMode = { ideal: 'crop-and-scale' }
    }
    return constraints
  }

  function cameraConstraints(quality, selection, limits) {
    const constraints = qualityConstraints(quality)
    if (selection?.deviceId) constraints.deviceId = { exact: selection.deviceId }
    else if (selection?.facing) constraints.facingMode = { exact: selection.facing }
    else constraints.facingMode = { ideal: 'user' }

    if (limits) {
      const width = Math.max(limits.width, limits.height)
      const height = Math.min(limits.width, limits.height)
      constraints.width = { ideal: Math.min(width, constraints.width.ideal), max: width }
      constraints.height = { ideal: Math.min(height, constraints.height.ideal), max: height }
      if (limits.frameRate > 0) constraints.frameRate = { max: Math.min(30, limits.frameRate) }
    }
    return constraints
  }

  function cameraFacings(source) {
    try { return source?.getCapabilities?.()?.facingMode ?? [] } catch { return [] }
  }

  function cameraFacing(value) {
    return value === 'user' || value === 'environment' ? value : undefined
  }

  function describeCamera(track, selection) {
    const settings = track?.getSettings?.() ?? {}
    const facings = cameraFacings(track)
    const reported = settings.facingMode ?? (facings.length === 1 ? facings[0] : undefined)
    const supported = navigator.mediaDevices.getSupportedConstraints?.()
    const deviceId = settings.deviceId || selection?.deviceId
    if (selection?.deviceId && settings.deviceId && settings.deviceId !== selection.deviceId) {
      throw new DOMException('The selected camera was not opened', 'NotFoundError')
    }
    const exactSelection = selection?.deviceId
      ? settings.deviceId === selection.deviceId || supported?.deviceId
      : supported?.facingMode
    const facing = cameraFacing(reported ?? (exactSelection ? selection?.facing : undefined))
    if (selection?.facing && facing !== selection.facing) {
      throw new DOMException('The selected camera direction was not available', 'NotFoundError')
    }
    return { deviceId, facing, settings }
  }

  function missingCamera(error) {
    return error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError' &&
      (!error.constraint || error.constraint === 'facingMode' || error.constraint === 'deviceId')
  }

  function supportsBitrate(sender) {
    return typeof sender?.getParameters === 'function' && typeof sender.setParameters === 'function'
  }

  async function applyBitrate(sender, mbps, scale) {
    try {
      const parameters = sender.getParameters()
      const encoding = parameters.encodings?.[0]
      if (!encoding) return false
      const maxBitrate = mbps * 1_000_000
      encoding.maxBitrate = maxBitrate
      if (scale !== 1 || encoding.scaleResolutionDownBy != null) encoding.scaleResolutionDownBy = scale
      await sender.setParameters(parameters)
      return sender.getParameters().encodings?.[0]?.maxBitrate === maxBitrate
    } catch {
      return false
    }
  }

  function stopTracks(stream) {
    if (stream) stream.getTracks().forEach((track) => track.stop())
  }

  function captureError(error) {
    if (error?.name === 'NotAllowedError') return '请允许使用摄像头和麦克风后重试'
    if (error?.name === 'NotFoundError') return '找不到可用的摄像头或麦克风'
    if (error?.name === 'NotReadableError') return '摄像头或麦克风可能被其他应用占用'
    return '无法打开摄像头或麦克风'
  }

  window.createYuloCallCamera = function (panel, { getCall, ui, render, notice }) {
    const qualityOptions = panel.querySelectorAll('[data-call-resolution], [data-call-ratio]')
    async function capture(current) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true, video: cameraConstraints(current.quality),
        })
        if (getCall() !== current) {
          stopTracks(stream)
          return null
        }
        current.local = stream
        chooseCamera(current, describeCamera(stream.getVideoTracks()[0]))
        ui.local.srcObject = stream
        render()
        void refreshCameraSupport(current)
        return stream
      } catch (error) {
        current.captureError = captureError(error)
        return null
      }
    }

    async function playLocal(current) {
      if (getCall() !== current || !current.cameraEnabled) return
      try { await ui.local.play() } catch { /* The preview might still be waiting for video. */ }
    }

    function liveCamera(current) {
      return current.local?.getVideoTracks().find((track) => track.readyState === 'live')
    }

    function mirrorAvailable(current, videoOn) {
      return videoOn && current.phase === 'active' && current.cameraDevice?.facing === 'user' &&
        current.displayChannel?.readyState === 'open' && current.peerMirror !== undefined
    }

    function renderCamera(current, videoOn = !!liveCamera(current)) {
      const canToggle = !!current.videoSender && !current.changingCamera
      const facing = current.cameraDevice?.facing
      const target = current.cameraTarget?.facing
      const canMirror = mirrorAvailable(current, videoOn)
      ui.camera.toggleAttribute('data-media-off', !videoOn)
      ui.quickCamera.disabled = !canToggle
      ui.quickCamera.toggleAttribute('data-media-off', !videoOn)
      ui.quickCamera.title = videoOn ? '关闭摄像头' : '开启摄像头'
      ui.quickCamera.setAttribute('aria-label', ui.quickCamera.title)
      ui.local.classList.toggle('is-mirrored', canMirror && current.cameraMirror)
      ui.remote.classList.toggle('is-mirrored',
        current.displayChannel?.readyState === 'open' && current.peerMirror === true)
      if (ui.cameraToggle) {
        ui.cameraToggle.disabled = !canToggle
        ui.cameraToggle.textContent = videoOn ? '关闭' : '开启'
        ui.cameraToggle.setAttribute('aria-label', '摄像头')
        ui.cameraToggle.setAttribute('aria-pressed', String(videoOn))
      }
      if (ui.cameraFacing) {
        ui.cameraFacing.disabled = !canToggle || !videoOn || !target
        ui.cameraFacing.textContent = cameraNames[facing] ?? '切换'
        const label = target ? `切换至${cameraNames[target]}` : '切换前后摄像头'
        ui.cameraFacing.setAttribute('aria-label', label)
        ui.cameraFacing.title = label
      }
      if (ui.cameraMirror) {
        ui.cameraMirror.disabled = !canToggle || !canMirror
        ui.cameraMirror.setAttribute('aria-pressed', String(canMirror && current.cameraMirror))
      }
    }

    function chooseCamera(current, device) {
      current.cameraDevice = device
      current.cameraTarget = null
      if (device.facing && device.deviceId) current.cameraIds[device.facing] = device.deviceId
    }

    async function refreshCameraSupport(current) {
      const device = current?.cameraDevice
      if (!device || getCall() !== current || !navigator.mediaDevices.enumerateDevices) return
      let cameras
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        cameras = devices.filter(({ kind, deviceId }) => kind === 'videoinput' && deviceId && deviceId !== 'default')
      } catch {
        return
      }
      if (getCall() !== current || current.cameraDevice !== device) return
      if (!device.facing && device.deviceId) {
        const facings = cameraFacings(cameras.find((camera) => camera.deviceId === device.deviceId))
        if (facings.length === 1) device.facing = cameraFacing(facings[0])
        if (device.facing) current.cameraIds[device.facing] = device.deviceId
      }
      const target = device.facing === 'user' ? 'environment' : device.facing === 'environment' ? 'user' : null
      current.cameraTarget = null
      if (target && target !== current.unavailableFacing) {
        const knownId = current.cameraIds[target]
        const alternate = cameras.find((camera) => camera.deviceId !== device.deviceId &&
          (camera.deviceId === knownId || cameraFacings(camera).includes(target)))
        const handheld = navigator.userAgentData?.mobile || window.matchMedia?.('(pointer: coarse)')?.matches
        if (alternate) current.cameraTarget = { facing: target, deviceId: alternate.deviceId }
        else if (handheld && new Set(cameras.map((camera) => camera.deviceId)).size > 1 &&
            navigator.mediaDevices.getSupportedConstraints?.()?.facingMode) {
          current.cameraTarget = { facing: target }
        }
      }
      renderCamera(current)
      publishMirror(current)
    }

    function publishMirror(current, refresh = false) {
      const channel = current.displayChannel
      if (channel?.readyState !== 'open') return
      const mirror = mirrorAvailable(current, !!liveCamera(current)) && current.cameraMirror
      if (!refresh && current.sentMirror === mirror) return
      try {
        channel.send(JSON.stringify({ mirror }))
        current.sentMirror = mirror
      } catch { /* The channel can close without ending audio and video. */ }
    }

    function bindDisplayChannel(current, channel) {
      if (getCall() !== current || current.displayChannel) return
      current.displayChannel = channel
      channel.addEventListener('open', () => {
        if (getCall() === current) publishMirror(current, true)
      })
      channel.addEventListener('message', ({ data }) => {
        if (getCall() !== current || current.displayChannel !== channel || typeof data !== 'string' || data.length > 64) return
        let state
        try { state = JSON.parse(data) } catch { return }
        if (typeof state?.mirror !== 'boolean') return
        current.peerMirror = state.mirror
        renderCamera(current)
        publishMirror(current)
      })
      channel.addEventListener('close', () => {
        if (getCall() !== current || current.displayChannel !== channel) return
        current.displayChannel = null
        current.peerMirror = undefined
        current.sentMirror = undefined
        renderCamera(current)
      })
      if (channel.readyState === 'open') publishMirror(current, true)
    }

    function toggleMirror() {
      const current = getCall()
      if (!current || current.changingCamera || !mirrorAvailable(current, !!liveCamera(current))) return
      current.cameraMirror = !current.cameraMirror
      renderCamera(current)
      publishMirror(current)
    }

    function renderQuality(current) {
      for (const button of qualityOptions) {
        const { callResolution, callRatio } = button.dataset
        const selected = callResolution === current.quality.resolution || callRatio === current.quality.ratio
        button.setAttribute('aria-pressed', String(selected))
        button.setAttribute('aria-disabled', String(!!current.changingCamera))
      }
      renderBitrate(current)
    }

    function renderBitrate(current) {
      const mbps = current.bitrateMbps
      const value = mbps === undefined ? '—' : `上限 ${mbps}M`
      if (ui.bitrate.textContent !== value) {
        ui.bitrate.textContent = value
        ui.bitrate.setAttribute('aria-label', mbps === undefined ? '切换视频发送码率上限'
          : `视频发送码率上限 ${mbps} Mbps，点按切换`)
      }
      const disabled = !supportsBitrate(current.videoSender) || !!current.bitrateUpdate || !!current.changingCamera
      ui.bitrate.setAttribute('aria-disabled', String(disabled))
    }

    async function setBitrate(current, mbps, manual = false) {
      if (current.bitrateUpdate || !supportsBitrate(current.videoSender)) return
      const settings = current.videoSender.track?.getSettings?.()
      const shortSide = Math.min(settings?.width || 0, settings?.height || 0)
      const scale = current.path === 'relay' ? Math.max(1, shortSide / 720) : 1
      current.bitrateUpdate = applyBitrate(current.videoSender, mbps, scale)
        .then(ok => !ok && scale > 1 ? applyBitrate(current.videoSender, mbps, 1) : ok)
      renderBitrate(current)
      const applied = await current.bitrateUpdate
      current.bitrateUpdate = null
      if (getCall() !== current) return false
      if (applied) {
        current.bitrateMbps = mbps
        if (manual) current.manualRate = mbps
      } else if (manual) notice('无法调整视频发送码率', 'error')
      renderBitrate(current)
      // 首次检测线路可能与初始限速重叠。立即应用最新线路，避免等下次采样。
      if (current.rateDirty) updatePath(current, current.path)
      return applied
    }

    function cycleBitrate() {
      const current = getCall()
      if (current?.phase !== 'active' || current.changingCamera || current.bitrateUpdate) return
      const limit = current.path === 'direct' ? 12 : current.relayLimit
      const mbps = current.bitrateMbps
      const next = mbps === undefined ? initialBitrate(current) : mbps >= limit ? 1
        : Math.min([1,2,3,4,6,8,12].find(n => n > mbps) ?? limit, limit)
      void setBitrate(current, next, true)
    }

    function initialBitrate(current) {
      const rate = current.manualRate ?? directRates[current.quality.resolution]
      return current.path === 'direct' ? rate : Math.min(rate, current.relayLimit)
    }

    function updatePath(current, path) {
      if (current.domesticRelay) path = 'relay'
      if (path !== current.path) {
        current.path = path
        current.rateDirty = true
      }
      if (current.rateDirty && !current.changingCamera && !current.bitrateUpdate && supportsBitrate(current.videoSender)) {
        current.rateDirty = false
        void setBitrate(current, initialBitrate(current)).then(ok => {
          if (!ok) current.rateDirty = true
        })
      }
    }

    function canOpenCamera(current) {
      return getCall() === current && current.cameraEnabled && document.visibilityState !== 'hidden'
    }

    async function captureVideo(current, selection, limits) {
      if (!canOpenCamera(current)) return null
      const constraints = { audio: false, video: cameraConstraints(current.quality, selection, limits) }
      try {
        return await navigator.mediaDevices.getUserMedia(constraints)
      } catch (error) {
        if (error?.name !== 'NotReadableError') throw error
        // A phone may still hold the previous camera briefly after its track stops.
        await new Promise((resolve) => setTimeout(resolve, cameraRetryDelay))
        if (!canOpenCamera(current)) return null
        return navigator.mediaDevices.getUserMedia(constraints)
      }
    }

    async function attachCamera(current, selection, limits) {
      const stream = await captureVideo(current, selection, limits)
      if (!stream) return false
      current.pendingCamera = stream
      const track = stream.getVideoTracks()[0]
      let adopted = false
      try {
        if (!canOpenCamera(current)) return false
        if (track?.readyState !== 'live') throw new Error('Missing live camera track')
        const device = describeCamera(track, selection)
        await current.videoSender.replaceTrack(track)
        if (!canOpenCamera(current) || track.readyState !== 'live') {
          if (getCall() === current) await current.videoSender.replaceTrack(null)
          if (!canOpenCamera(current)) return false
          throw new Error('The new camera track ended')
        }
        current.local.addTrack(track)
        adopted = true
        chooseCamera(current, device)
        ui.local.srcObject = null
        ui.local.srcObject = current.local
        void playLocal(current)
        return true
      } finally {
        current.pendingCamera = null
        for (const captured of stream.getTracks()) {
          if (!adopted || captured !== track) captured.stop()
        }
      }
    }

    async function openCamera(current, selection, previousSettings) {
      let opened
      try {
        opened = await attachCamera(current, selection)
      } catch (error) {
        if (error?.name !== 'InvalidModificationError' || !previousSettings?.width || !previousSettings.height) throw error
        // Stay within the earlier track's dimensions if the sender declines the new source.
        opened = await attachCamera(current, selection, previousSettings)
      }
      if (!opened || getCall() !== current) return false
      const mbps = current.phase === 'active' ? initialBitrate(current) : undefined
      if (mbps !== undefined) {
        const applied = await setBitrate(current, mbps)
        if (!applied && getCall() === current) current.bitrateMbps = undefined
      }
      return getCall() === current
    }

    async function changeCamera(current, action, target = current.cameraDevice) {
      if (getCall() !== current || !current.videoSender || current.changingCamera) return
      const enabled = action !== 'disable'
      const startedConnecting = current.phase === 'connecting'
      const previous = current.cameraDevice
      const track = current.local.getVideoTracks()[0]
      current.changingCamera = true
      current.cameraEnabled = enabled
      render()
      try {
        if (current.bitrateUpdate) await current.bitrateUpdate
        if (getCall() !== current || enabled && !canOpenCamera(current)) return
        if (track) {
          current.local.removeTrack(track)
          track.stop()
          await current.videoSender.replaceTrack(null)
        }
        if (enabled && canOpenCamera(current)) await openCamera(current, target, previous?.settings)
      } catch (error) {
        if (getCall() !== current || enabled && !canOpenCamera(current)) return
        if (action === 'switch') {
          if (missingCamera(error)) current.unavailableFacing = target.facing
          let restored = false
          try { restored = await openCamera(current, previous, previous?.settings) } catch { /* Keep the call in audio. */ }
          if (!canOpenCamera(current)) return
          current.cameraEnabled = restored
          notice(restored ? '无法切换摄像头，已恢复原镜头' : '无法切换摄像头，请重新开启', 'error')
          return
        }
        if (action === 'enable' && (target?.deviceId || target?.facing) && missingCamera(error)) {
          try {
            if (await openCamera(current, undefined, previous?.settings)) {
              notice('原摄像头不可用，已启用默认摄像头')
              return
            }
          } catch { /* Report the failed camera request below. */ }
          if (!canOpenCamera(current)) return
        }
        current.cameraEnabled = false
        const failure = action === 'recover' ? '无法恢复摄像头，请重新开启' : enabled ? '无法开启摄像头' : '无法关闭摄像头'
        notice(failure, 'error')
      } finally {
        current.changingCamera = false
        if (getCall() === current) {
          render()
          publishMirror(current)
          if (liveCamera(current)) void refreshCameraSupport(current)
          if (startedConnecting && current.phase === 'active' && current.bitrateMbps === undefined) {
            void setBitrate(current, initialBitrate(current))
          }
        }
      }
    }

    function toggleCamera() {
      const current = getCall()
      if (current) void changeCamera(current, liveCamera(current) ? 'disable' : 'enable')
    }

    function switchCamera() {
      const current = getCall()
      if (current?.cameraTarget && liveCamera(current)) void changeCamera(current, 'switch', current.cameraTarget)
    }

    async function changeQuality(event) {
      const current = getCall()
      if (current?.phase !== 'active' || current.changingCamera) return
      const previous = current.quality
      const previousRate = current.manualRate
      const { callResolution, callRatio } = event.currentTarget.dataset
      const next = { resolution: callResolution ?? previous.resolution, ratio: callRatio ?? previous.ratio }
      if (!resolutions.has(next.resolution) || !aspectRatios.has(next.ratio)) return
      if (next.resolution === previous.resolution && next.ratio === previous.ratio) return

      current.quality = next
      if (callResolution) current.manualRate = undefined
      const track = current.local.getVideoTracks()[0]
      if (!current.cameraEnabled || track?.readyState !== 'live') return renderQuality(current)

      current.changingCamera = true
      render()
      try {
        await track.applyConstraints(qualityConstraints(current.quality))
        if (current.cameraDevice) current.cameraDevice.settings = track.getSettings?.() ?? {}
      } catch {
        current.quality = previous
        current.manualRate = previousRate
        if (getCall() === current) notice('设备无法应用该画质，已恢复原设置', 'error')
      } finally {
        current.changingCamera = false
        if (getCall() === current) {
          current.rateDirty = true
          updatePath(current, current.path)
          render()
        }
      }
    }

    ui.cameraToggle?.addEventListener('click', toggleCamera)
    ui.cameraFacing?.addEventListener('click', switchCamera)
    ui.cameraMirror?.addEventListener('click', toggleMirror)
    navigator.mediaDevices.addEventListener?.('devicechange', () => {
      const current = getCall()
      if (!current) return
      current.unavailableFacing = null
      void refreshCameraSupport(current)
    })
    for (const button of qualityOptions) button.addEventListener('click', changeQuality)
    ui.bitrate.addEventListener('click', cycleBitrate)

    function initialize(current) {
      current.cameraEnabled = true
      current.cameraMirror = false
      current.cameraIds = {}
      current.quality = defaultQuality
      current.relayLimit = relayRate
    }

    function configureRelay(current, limit) {
      const mbps = limit / 1_000_000
      current.path = 'relay'
      if (Number.isInteger(limit) && mbps >= 1) current.relayLimit = Math.min(mbps, relayRate)
    }

    function startBitrate(current) {
      // 部分浏览器协商完成后才允许修改编码参数。
      if (current.bitrateMbps === undefined && !current.changingCamera) {
        void setBitrate(current, initialBitrate(current))
      }
    }

    function update(current) {
      const videoOn = !!liveCamera(current)
      ui.local.hidden = !videoOn
      renderCamera(current, videoOn)
      renderQuality(current)
    }

    function stop(current) {
      current.displayChannel?.close()
      stopTracks(current.local)
      stopTracks(current.pendingCamera)
      ui.local.srcObject = null
    }

    return {
      initialize, capture, playLocal, update, stop, configureRelay, startBitrate, updatePath,
      toggleCamera, refreshCameraSupport, publishMirror, bindDisplayChannel,
      recover: current => changeCamera(current, 'recover'),
    }
  }
})()
