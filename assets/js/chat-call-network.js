;(function () {
  'use strict'

  // 以实际选中的候选对判断线路。任何一端是 relay 都占用中转带宽。
  function readPath(report) {
    const rows = Array.from(report.values())
    const selected = rows.filter(row => row.type === 'transport' && row.selectedCandidatePairId)
      .map(row => report.get(row.selectedCandidatePairId)).filter(Boolean)
    if (!selected.length) {
      const nominated = rows.filter(row => row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded')
      if (nominated.length === 1) selected.push(nominated[0])
    }
    const kinds = selected.flatMap(pair => [
      report.get(pair.localCandidateId)?.candidateType, report.get(pair.remoteCandidateId)?.candidateType,
    ])
    const path = kinds.includes('relay') ? 'relay'
      : kinds.length && kinds.every(kind => ['host','srflx','prflx'].includes(kind)) ? 'direct' : 'unknown'
    return { path, rtt: selected[0]?.currentRoundTripTime }
  }

  function videoStats(report, previous) {
    const row = Array.from(report.values()).find(item =>
      item.type === 'outbound-rtp' && (item.kind ?? item.mediaType) === 'video')
    const parts = []
    if (row?.frameWidth && row.frameHeight) parts.push(row.frameWidth + ' × ' + row.frameHeight)
    if (Number.isFinite(row?.framesPerSecond)) parts.push(Math.round(row.framesPerSecond) + ' fps')
    const codec = report.get(row?.codecId)?.mimeType
    if (codec) parts.push(codec.split('/').pop())
    if (row && previous?.id === row.id && row.timestamp > previous.timestamp && row.bytesSent >= previous.bytesSent) {
      const rate = (row.bytesSent - previous.bytesSent) * 8 / (row.timestamp - previous.timestamp) / 1000
      parts.push(rate.toFixed(2) + ' Mbps')
    }
    return { row, parts }
  }

  function preferH264(pc) {
    try {
      const codecs = window.RTCRtpReceiver?.getCapabilities?.('video')?.codecs
      const h264 = codec => codec.mimeType.toLowerCase() === 'video/h264'
      if (!codecs?.some(h264)) return
      const ordered = [...codecs.filter(h264), ...codecs.filter(codec => !h264(codec))]
      for (const transceiver of pc.getTransceivers()) {
        if (transceiver.sender.track?.kind === 'video') transceiver.setCodecPreferences?.(ordered)
      }
    } catch { /* 部分浏览器仅支持默认的编解码顺序。 */ }
  }

  async function prioritizeAudio(sender) {
    try {
      const params = sender.getParameters()
      const encoding = params.encodings?.[0]
      if (!encoding) return
      encoding.priority = 'high'
      encoding.maxBitrate = 64000
      await sender.setParameters(params)
    } catch { /* 原生音频拥塞控制仍可用。 */ }
  }

  function watch(current, getCall, camera, ui) {
    let previous
    let busy = false
    async function sample() {
      if (busy || getCall() !== current) return
      busy = true
      try {
        const report = await current.pc.getStats()
        if (getCall() !== current) return
        const { path, rtt } = readPath(report)
        camera.updatePath(current, current.mediaInterrupted ? 'unknown' : path)
        const { row, parts } = videoStats(report, previous)
        previous = row
        ui.path.textContent = { direct:'P2P 直连', relay:'TURN 中转', unknown:'线路检测中' }[current.path]
        if (Number.isFinite(rtt)) ui.path.textContent += ' · ' + Math.round(rtt * 1000) + ' ms'
        ui.stats.textContent = !current.cameraEnabled ? '摄像头已关闭'
          : parts.length ? '实际发送  ' + parts.join(' · ') : '正在获取视频数据…'
      } catch {
        if (getCall() !== current) return
        camera.updatePath(current, 'unknown')
        ui.path.textContent = current.domesticRelay ? 'TURN 中转' : '线路未知'
        ui.stats.textContent = '浏览器暂未提供通话数据'
      } finally { busy = false }
    }
    clearInterval(current.statsTimer)
    current.statsTimer = setInterval(sample, 2000)
    void sample()
  }

  window.yuloCallNetwork = { preferH264, prioritizeAudio, watch, readPath }
})()
