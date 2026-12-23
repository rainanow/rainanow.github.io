;/* Image viewer and avatar presentation for the chat. */
(() => {
  function createYuloViewer({ root } = {}) {
    const host = root || document;
    const overlay = host.querySelector('[data-chat-lightbox]');
    if (!overlay) return { openLightbox() {}, closeLightbox() {} };
    const image = overlay.querySelector('[data-chat-lightbox-image]');
    let scale = 1, x = 0, y = 0, drag = null, pinch = null;
    const paint = () => { image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; };
    const clearGestures = () => { drag = null; pinch = null; };
    const reset = () => { clearGestures(); scale = 1; x = y = 0; paint(); };
    const setScale = value => {
      scale = Math.max(1, Math.min(5, value));
      if (scale === 1) x = y = 0;
      paint();
    };
    const closeLightbox = () => { overlay.hidden = true; image.src = ''; reset(); };
    const openLightbox = (src, alt = '') => { image.src = src; image.alt = alt; reset(); overlay.hidden = false; };
    if (!overlay.dataset.viewerReady) {
      overlay.dataset.viewerReady = 'true';
      const controls = document.createElement('div'); controls.className = 'chat__viewer-controls';
      const out = document.createElement('button');
      out.type = 'button'; out.setAttribute('aria-label', '缩小'); out.dataset.viewerOut = ''; out.textContent = '−';
      const inside = document.createElement('button');
      inside.type = 'button'; inside.setAttribute('aria-label', '放大'); inside.dataset.viewerIn = ''; inside.textContent = '＋';
      controls.append(out, inside);
      overlay.append(controls);
      overlay.addEventListener('click', e => { if (e.target === overlay) closeLightbox(); });
      controls.addEventListener('click', e => { e.stopPropagation(); if (e.target.closest('[data-viewer-in]')) setScale(scale * 1.25); else if (e.target.closest('[data-viewer-out]')) setScale(scale / 1.25); });
      image.addEventListener('dblclick', e => { e.preventDefault(); reset(); });
      overlay.addEventListener('wheel', e => { e.preventDefault(); setScale(scale * (e.deltaY < 0 ? 1.12 : .89)); }, { passive: false });
      image.addEventListener('pointerdown', e => { if (scale <= 1) return; drag = { x:e.clientX, y:e.clientY, ox:x, oy:y }; image.setPointerCapture(e.pointerId); });
      image.addEventListener('pointermove', e => { if (drag) { x = drag.ox + e.clientX - drag.x; y = drag.oy + e.clientY - drag.y; paint(); } });
      image.addEventListener('pointerup', () => { drag = null; });
      image.addEventListener('pointercancel', () => { drag = null; });
      image.addEventListener('lostpointercapture', () => { drag = null; });
      overlay.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = { d:Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY), s:scale }; }, {passive:true});
      overlay.addEventListener('touchmove', e => { if (pinch && e.touches.length === 2) { e.preventDefault(); scale = Math.max(1, Math.min(5, pinch.s * Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY)/pinch.d)); paint(); } }, {passive:false});
      overlay.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });
      overlay.addEventListener('touchcancel', () => { pinch = null; });
      document.addEventListener('keydown', e => { if ((e.key === 'Escape' || e.key === 'Backspace') && !overlay.hidden) { e.preventDefault(); closeLightbox(); } });
    }
    return { openLightbox, closeLightbox };
  }
  window.createYuloViewer = createYuloViewer;
})();
