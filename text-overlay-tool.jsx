import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Upload, Download, Play, Pause, Trash2, RotateCcw, Image as ImageIcon, Shuffle, Eraser, Video, X, Plus } from 'lucide-react';

// ────────────────────────────────────────────────────────────────────────────
// Constants & helpers
// ────────────────────────────────────────────────────────────────────────────

const STAGE_DISPLAY = {
  vertical: { w: 540, h: 720 },   // top / bottom compositions
  horizontal: { w: 720, h: 540 }, // left / right compositions
};

const SHAPES = ['letter', 'square', 'dot', 'star', 'custom'];

// Star path utility
function traceStar(ctx, cx, cy, rOuter, rInner, points = 5, rotation = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = rotation + (i * Math.PI) / points;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// CSS clip-path star polygon (50% center, full bounds)
const STAR_CLIP = 'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)';

// Compute image / panel rectangles for a given composition + ratio
function computeRegions(composition, ratio, W, H) {
  const r = ratio / 100;
  if (composition === 'top') {
    const ih = H * r;
    return { img: { x: 0, y: 0, w: W, h: ih }, panel: { x: 0, y: ih, w: W, h: H - ih } };
  }
  if (composition === 'bottom') {
    const ph = H * (1 - r);
    return { img: { x: 0, y: ph, w: W, h: H - ph }, panel: { x: 0, y: 0, w: W, h: ph } };
  }
  if (composition === 'left') {
    const iw = W * r;
    return { img: { x: 0, y: 0, w: iw, h: H }, panel: { x: iw, y: 0, w: W - iw, h: H } };
  }
  // right
  const pw = W * (1 - r);
  return { img: { x: pw, y: 0, w: W - pw, h: H }, panel: { x: 0, y: 0, w: pw, h: H } };
}

function isVerticalComp(c) { return c === 'top' || c === 'bottom'; }
function pointInRect(x, y, r) { return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }

// Random in [-1, 1]
function rand(seed = Math.random) { return seed() * 2 - 1; }

// ────────────────────────────────────────────────────────────────────────────
// Generate randomized instances
// ────────────────────────────────────────────────────────────────────────────
function generateInstances(opts) {
  const { count, shape, baseSize, variation, color, text, letterSpacing, chromatic, chromaticOffset, customId, regions, layoutMode } = opts;
  const out = [];
  const sides = ['image', 'panel'];
  for (let i = 0; i < count * 2; i++) {
    const side = sides[i % 2];
    const region = side === 'image' ? regions.img : regions.panel;
    if (region.w <= 0 || region.h <= 0) continue;
    const sizeMult = 1 + (Math.random() - 0.5) * 2 * (variation / 100);
    const size = Math.max(8, baseSize * sizeMult);
    let x, y;
    if (layoutMode === 'grid') {
      // Grid placement: roughly count cells in this region
      const cells = Math.max(1, Math.ceil(Math.sqrt(count)));
      const colN = i % cells;
      const rowN = Math.floor((i % (cells * cells)) / cells);
      x = region.x + (colN + 0.5) * (region.w / cells) + rand() * region.w * 0.05;
      y = region.y + (rowN + 0.5) * (region.h / cells) + rand() * region.h * 0.05;
    } else {
      // Random
      x = region.x + Math.random() * region.w;
      y = region.y + Math.random() * region.h;
    }
    const rotation = shape === 'star' || shape === 'square' || shape === 'custom'
      ? (Math.random() - 0.5) * 30
      : 0;
    out.push({
      id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      shape, side, x, y, size, rotation, color,
      text: shape === 'letter' ? text : null,
      letterSpacing: shape === 'letter' ? letterSpacing : 0,
      chromatic: shape === 'letter' ? chromatic : false,
      chromaticOffset: shape === 'letter' ? chromaticOffset : 0,
      customId: shape === 'custom' ? customId : null,
    });
  }
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// Canvas renderer (used for PNG + video export)
// ────────────────────────────────────────────────────────────────────────────
function drawScene({ ctx, W, H, scale, regions, imageEl, panelColor, instances, customImages }) {
  ctx.clearRect(0, 0, W, H);

  // Draw image
  if (imageEl) {
    ctx.drawImage(imageEl, regions.img.x, regions.img.y, regions.img.w, regions.img.h);
  }
  // Panel background
  ctx.fillStyle = panelColor;
  ctx.fillRect(regions.panel.x, regions.panel.y, regions.panel.w, regions.panel.h);

  // Each instance
  instances.forEach((inst) => {
    const x = inst.x;
    const y = inst.y;
    const size = inst.size;
    const rot = (inst.rotation || 0) * Math.PI / 180;
    const onPanel = inst.side === 'panel';

    if (inst.shape === 'letter') {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      const fs = size;
      ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      try { ctx.letterSpacing = `${(inst.letterSpacing / 100).toFixed(3)}em`; } catch (e) {}
      const metrics = ctx.measureText(inst.text || '');
      const tw = metrics.width;

      if (onPanel && imageEl) {
        // Render image-clipped letter via offscreen temp canvas so global composite
        // doesn't bleed into the main canvas.
        const padding = Math.max(20, fs * 0.3);
        const tmp = document.createElement('canvas');
        tmp.width = Math.ceil(tw + padding * 2);
        tmp.height = Math.ceil(fs + padding * 2);
        const tctx = tmp.getContext('2d');
        // 1. Paint image into tmp such that panel content aligns with element pos
        const imgX = regions.panel.x - x + tw / 2 + padding;
        const imgY = regions.panel.y - y + fs / 2 + padding;
        tctx.drawImage(imageEl, imgX, imgY, regions.panel.w, regions.panel.h);
        // 2. Mask using text shape (destination-in)
        tctx.globalCompositeOperation = 'destination-in';
        tctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
        tctx.textBaseline = 'middle';
        tctx.textAlign = 'left';
        tctx.fillStyle = '#000';
        try { tctx.letterSpacing = `${(inst.letterSpacing / 100).toFixed(3)}em`; } catch (e) {}
        tctx.fillText(inst.text || '', padding, padding + fs / 2);
        // 3. Stamp tmp into rotated/translated main ctx
        ctx.drawImage(tmp, -tw / 2 - padding, -fs / 2 - padding);
      } else {
        if (inst.chromatic) {
          ctx.fillStyle = 'rgba(0, 200, 230, 0.9)';
          ctx.fillText(inst.text || '', -tw / 2 - inst.chromaticOffset, 0);
          ctx.fillStyle = 'rgba(230, 50, 90, 0.9)';
          ctx.fillText(inst.text || '', -tw / 2 + inst.chromaticOffset, 0);
        }
        ctx.fillStyle = inst.color;
        ctx.fillText(inst.text || '', -tw / 2, 0);
      }
      ctx.restore();
      return;
    }

    // SHAPE-BASED (square / dot / star / custom)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);

    // Build the shape path
    const buildPath = () => {
      ctx.beginPath();
      if (inst.shape === 'square') {
        ctx.rect(-size / 2, -size / 2, size, size);
      } else if (inst.shape === 'dot') {
        ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
      } else if (inst.shape === 'star') {
        traceStar(ctx, 0, 0, size / 2, size / 2 * 0.4, 5);
      }
    };

    if (inst.shape === 'custom' && inst.customId && customImages[inst.customId]) {
      const cimg = customImages[inst.customId];
      if (onPanel && imageEl) {
        // Image-clipped via temp canvas (alpha of custom image becomes mask)
        const tmp = document.createElement('canvas');
        tmp.width = Math.ceil(size); tmp.height = Math.ceil(size);
        const tctx = tmp.getContext('2d');
        const imgX = regions.panel.x - x + size / 2;
        const imgY = regions.panel.y - y + size / 2;
        tctx.drawImage(imageEl, imgX, imgY, regions.panel.w, regions.panel.h);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(cimg, 0, 0, size, size);
        ctx.drawImage(tmp, -size / 2, -size / 2);
      } else {
        // Solid color silhouette via temp canvas
        const tmp = document.createElement('canvas');
        tmp.width = Math.ceil(size); tmp.height = Math.ceil(size);
        const tctx = tmp.getContext('2d');
        tctx.drawImage(cimg, 0, 0, size, size);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = inst.color;
        tctx.fillRect(0, 0, size, size);
        ctx.drawImage(tmp, -size / 2, -size / 2);
      }
      ctx.restore();
      return;
    }

    if (onPanel && imageEl) {
      buildPath();
      ctx.save();
      ctx.clip();
      // Draw panel image into the clipped region. We're in translated/rotated space — undo to draw image at panel coords.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(imageEl, regions.panel.x, regions.panel.y, regions.panel.w, regions.panel.h);
      ctx.restore();
    } else {
      buildPath();
      ctx.fillStyle = inst.color;
      ctx.fill();
    }

    ctx.restore();
  });
}

// ────────────────────────────────────────────────────────────────────────────
// Main App
// ────────────────────────────────────────────────────────────────────────────
export default function App() {
  // image
  const [imageData, setImageData] = useState(null);
  const [imageEl, setImageEl] = useState(null);

  // tab
  const [activeTab, setActiveTab] = useState('dot');

  // layout
  const [composition, setComposition] = useState('top');
  const [ratio, setRatio] = useState(50);

  // background
  const [panelColor, setPanelColor] = useState('#A5C8F0');

  // dot/shape settings
  const [shape, setShape] = useState('letter');
  const [shapeText, setShapeText] = useState('corner x opentable');
  const [shapeSize, setShapeSize] = useState(32);
  const [shapeVariation, setShapeVariation] = useState(40);
  const [shapeCount, setShapeCount] = useState(18);
  const [dotLayout, setDotLayout] = useState('random');
  const [shapeColor, setShapeColor] = useState('#7AB6F0');
  const [letterSpacing, setLetterSpacing] = useState(-6);
  const [chromaticEnabled, setChromaticEnabled] = useState(true);
  const [chromaticOffset, setChromaticOffset] = useState(2);
  const [customImages, setCustomImages] = useState({}); // { id: HTMLImageElement }
  const [activeCustomId, setActiveCustomId] = useState(null);

  // live / sequence
  const [intervalMs, setIntervalMs] = useState(176);
  const [isPlaying, setIsPlaying] = useState(false);
  const [revealedCount, setRevealedCount] = useState(0);
  const [exportingVideo, setExportingVideo] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);

  // edit
  const [tool, setTool] = useState('add'); // 'add' or 'erase'
  const [selectedId, setSelectedId] = useState(null);
  const [draggingId, setDraggingId] = useState(null);
  const dragOffsetRef = useRef({ x: 0, y: 0 });

  // instances
  const [instances, setInstances] = useState([]);

  const stageRef = useRef(null);
  const fileInputRef = useRef(null);
  const customFileRef = useRef(null);

  // ── Stage dimensions
  const stageDim = isVerticalComp(composition) ? STAGE_DISPLAY.vertical : STAGE_DISPLAY.horizontal;
  const regions = useMemo(() => computeRegions(composition, ratio, stageDim.w, stageDim.h), [composition, ratio, stageDim.w, stageDim.h]);

  // ── Image load
  useEffect(() => {
    if (!imageData) { setImageEl(null); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setImageEl(img);
    img.src = imageData;
  }, [imageData]);

  // ── Sequence reveal
  useEffect(() => {
    if (!isPlaying) return;
    if (revealedCount >= instances.length) { setIsPlaying(false); return; }
    const t = setTimeout(() => setRevealedCount((c) => c + 1), intervalMs);
    return () => clearTimeout(t);
  }, [isPlaying, revealedCount, instances.length, intervalMs]);

  // ── File handling
  const handleImageFile = (file) => {
    if (!file) return;
    const r = new FileReader();
    r.onload = (e) => {
      setImageData(e.target.result);
      setInstances([]); setSelectedId(null); setRevealedCount(0); setIsPlaying(false);
    };
    r.readAsDataURL(file);
  };
  const handleImageInput = (e) => handleImageFile(e.target.files?.[0]);

  const handleCustomShapeUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = (ev) => {
      const id = `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const img = new Image();
      img.onload = () => {
        setCustomImages((m) => ({ ...m, [id]: img }));
        setActiveCustomId(id);
        setShape('custom');
      };
      img.src = ev.target.result;
    };
    r.readAsDataURL(file);
    e.target.value = '';
  };

  // ── Click to add
  const handleStageClick = (e) => {
    if (draggingId) return;
    if (!imageEl) return;
    const target = e.target;
    if (target !== e.currentTarget && !target.dataset?.stagebg) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (tool === 'erase') {
      // find topmost instance under (x, y)
      for (let i = instances.length - 1; i >= 0; i--) {
        const inst = instances[i];
        const dx = x - inst.x, dy = y - inst.y;
        if (Math.hypot(dx, dy) <= inst.size / 2) {
          setInstances((arr) => arr.filter((_, idx) => idx !== i));
          setRevealedCount((c) => Math.max(0, c - 1));
          return;
        }
      }
      return;
    }

    // determine side based on click position
    const side = pointInRect(x, y, regions.img) ? 'image' : 'panel';
    const variationMult = 1 + (Math.random() - 0.5) * 2 * (shapeVariation / 100);
    const size = Math.max(8, shapeSize * variationMult);
    const rot = (shape === 'square' || shape === 'star' || shape === 'custom')
      ? (Math.random() - 0.5) * 30 : 0;
    const id = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const inst = {
      id, shape, side, x, y, size, rotation: rot, color: shapeColor,
      text: shape === 'letter' ? shapeText : null,
      letterSpacing, chromatic: chromaticEnabled, chromaticOffset,
      customId: shape === 'custom' ? activeCustomId : null,
    };
    setInstances((arr) => [...arr, inst]);
    setSelectedId(id);
    setRevealedCount((c) => c + 1);
  };

  // ── Drag instance
  const startDrag = (e, id) => {
    e.stopPropagation();
    if (tool === 'erase') {
      setInstances((arr) => arr.filter((t) => t.id !== id));
      setRevealedCount((c) => Math.max(0, c - 1));
      return;
    }
    const t = instances.find((x) => x.id === id);
    if (!t) return;
    const rect = stageRef.current.getBoundingClientRect();
    dragOffsetRef.current = { x: e.clientX - rect.left - t.x, y: e.clientY - rect.top - t.y };
    setDraggingId(id);
    setSelectedId(id);
  };
  useEffect(() => {
    if (!draggingId) return;
    const onMove = (e) => {
      const rect = stageRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left - dragOffsetRef.current.x;
      const y = e.clientY - rect.top - dragOffsetRef.current.y;
      setInstances((arr) => arr.map((t) => {
        if (t.id !== draggingId) return t;
        const newSide = pointInRect(x, y, regions.img) ? 'image' : 'panel';
        return { ...t, x, y, side: newSide };
      }));
    };
    const onUp = () => setDraggingId(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [draggingId, regions]);

  const updateSelected = (changes) => {
    if (!selectedId) return;
    setInstances((arr) => arr.map((t) => t.id === selectedId ? { ...t, ...changes } : t));
  };
  const deleteSelected = () => {
    if (!selectedId) return;
    setInstances((arr) => arr.filter((t) => t.id !== selectedId));
    setSelectedId(null);
    setRevealedCount((c) => Math.max(0, c - 1));
  };

  // ── Shuffle (regenerate)
  const shuffle = () => {
    if (!imageEl) return;
    const fresh = generateInstances({
      count: shapeCount, shape, baseSize: shapeSize, variation: shapeVariation,
      color: shapeColor, text: shapeText, letterSpacing,
      chromatic: chromaticEnabled, chromaticOffset,
      customId: activeCustomId, regions, layoutMode: dotLayout,
    });
    setInstances(fresh);
    setSelectedId(null);
    setRevealedCount(fresh.length);
  };

  const eraseAll = () => {
    setInstances([]); setSelectedId(null); setRevealedCount(0); setIsPlaying(false);
  };

  // ── Sequence playback
  const playSequence = () => {
    if (instances.length === 0) return;
    setRevealedCount(0); setIsPlaying(true);
  };
  const showAll = () => { setIsPlaying(false); setRevealedCount(instances.length); };

  // ── Export PNG
  const exportPNG = async () => {
    if (!imageEl) return;
    // Render at natural image resolution scaled up
    const scale = Math.max(imageEl.naturalWidth, imageEl.naturalHeight) > stageDim.w
      ? imageEl.naturalWidth / regions.img.w : 2;
    const W = stageDim.w * scale;
    const H = stageDim.h * scale;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    drawScene({
      ctx, W: stageDim.w, H: stageDim.h, scale,
      regions, imageEl, panelColor, instances, customImages,
    });

    canvas.toBlob((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url;
      a.download = 'overlay.png'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 200);
    }, 'image/png');
  };

  // ── Export video (sequential reveal)
  const exportVideo = async () => {
    if (!imageEl || instances.length === 0) return;
    setExportingVideo(true);
    setExportProgress(0);
    const scale = 2;
    const W = stageDim.w * scale;
    const H = stageDim.h * scale;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    const stream = canvas.captureStream(30);
    let mime = 'video/webm;codecs=vp9';
    if (!MediaRecorder.isTypeSupported(mime)) mime = 'video/webm;codecs=vp8';
    if (!MediaRecorder.isTypeSupported(mime)) mime = 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopPromise = new Promise((res) => { recorder.onstop = () => res(new Blob(chunks, { type: mime })); });

    recorder.start();
    const totalMs = instances.length * intervalMs + 1500;
    const startT = performance.now();

    await new Promise((resolve) => {
      function frame() {
        const elapsed = performance.now() - startT;
        const visible = Math.min(instances.length, Math.floor(elapsed / intervalMs));
        drawScene({
          ctx, W: stageDim.w, H: stageDim.h, scale,
          regions, imageEl, panelColor,
          instances: instances.slice(0, visible),
          customImages,
        });
        setExportProgress(Math.min(100, (elapsed / totalMs) * 100));
        if (elapsed >= totalMs) resolve();
        else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });

    recorder.stop();
    const blob = await stopPromise;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url;
    a.download = 'overlay-sequence.webm'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 200);
    setExportingVideo(false);
    setExportProgress(0);
  };

  // ── Render HTML for an instance
  const renderInstance = (inst) => {
    const onPanel = inst.side === 'panel';
    const baseStyle = {
      position: 'absolute',
      left: inst.x,
      top: inst.y,
      transform: `translate(-50%, -50%) rotate(${inst.rotation || 0}deg)`,
      cursor: tool === 'erase' ? 'crosshair' : (draggingId === inst.id ? 'grabbing' : 'grab'),
      outline: selectedId === inst.id ? '1px dashed rgba(0,0,0,0.5)' : 'none',
      outlineOffset: 4,
    };

    // Letter
    if (inst.shape === 'letter') {
      const text = inst.text || '';
      if (onPanel) {
        // background-clip text reveals image content
        return (
          <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
            onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
            style={{ ...baseStyle, whiteSpace: 'nowrap', fontFamily: 'Helvetica, Arial, sans-serif',
              fontWeight: 700, fontSize: inst.size, lineHeight: 1,
              letterSpacing: `${(inst.letterSpacing || 0) / 100}em`,
              backgroundImage: imageData ? `url(${imageData})` : 'none',
              backgroundRepeat: 'no-repeat',
              backgroundSize: `${regions.panel.w}px ${regions.panel.h}px`,
              backgroundPosition: `${regions.panel.x - inst.x + (measureTextWidth(text, inst.size, inst.letterSpacing) / 2)}px ${regions.panel.y - inst.y + inst.size / 2}px`,
              WebkitBackgroundClip: 'text', backgroundClip: 'text',
              color: 'transparent',
              textShadow: inst.chromatic ? `${-inst.chromaticOffset}px 0 rgba(0,200,230,0.85), ${inst.chromaticOffset}px 0 rgba(230,50,90,0.85)` : 'none',
            }}>{text}</div>
        );
      }
      return (
        <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
          onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
          style={{ ...baseStyle, whiteSpace: 'nowrap', fontFamily: 'Helvetica, Arial, sans-serif',
            fontWeight: 700, fontSize: inst.size, lineHeight: 1, color: inst.color,
            letterSpacing: `${(inst.letterSpacing || 0) / 100}em`,
            textShadow: inst.chromatic ? `${-inst.chromaticOffset}px 0 rgba(0,200,230,0.9), ${inst.chromaticOffset}px 0 rgba(230,50,90,0.9)` : 'none',
          }}>{text}</div>
      );
    }

    // Shape (square/dot/star/custom)
    const sizePx = inst.size;
    let clipPath = 'none';
    let borderRadius = 0;
    if (inst.shape === 'dot') { borderRadius = 9999; }
    if (inst.shape === 'star') { clipPath = STAR_CLIP; }

    const commonShape = {
      ...baseStyle,
      width: sizePx, height: sizePx,
      clipPath, borderRadius,
    };

    if (inst.shape === 'custom' && inst.customId && customImages[inst.customId]) {
      const cimg = customImages[inst.customId];
      // Use mask for shape silhouette
      const maskUrl = cimg.src;
      if (onPanel) {
        return (
          <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
            onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
            style={{
              ...commonShape,
              WebkitMaskImage: `url(${maskUrl})`, maskImage: `url(${maskUrl})`,
              WebkitMaskSize: 'contain', maskSize: 'contain',
              WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center', maskPosition: 'center',
              backgroundImage: imageData ? `url(${imageData})` : 'none',
              backgroundSize: `${regions.panel.w}px ${regions.panel.h}px`,
              backgroundPosition: `${regions.panel.x - inst.x + sizePx / 2}px ${regions.panel.y - inst.y + sizePx / 2}px`,
            }} />
        );
      }
      return (
        <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
          onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
          style={{
            ...commonShape,
            WebkitMaskImage: `url(${maskUrl})`, maskImage: `url(${maskUrl})`,
            WebkitMaskSize: 'contain', maskSize: 'contain',
            WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
            WebkitMaskPosition: 'center', maskPosition: 'center',
            background: inst.color,
          }} />
      );
    }

    if (onPanel) {
      // image cutout
      return (
        <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
          onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
          style={{
            ...commonShape,
            backgroundImage: imageData ? `url(${imageData})` : 'none',
            backgroundSize: `${regions.panel.w}px ${regions.panel.h}px`,
            backgroundPosition: `${regions.panel.x - inst.x + sizePx / 2}px ${regions.panel.y - inst.y + sizePx / 2}px`,
            backgroundRepeat: 'no-repeat',
          }} />
      );
    }
    // solid color
    return (
      <div key={inst.id} onMouseDown={(e) => startDrag(e, inst.id)}
        onClick={(e) => { e.stopPropagation(); if (tool !== 'erase') setSelectedId(inst.id); }}
        style={{ ...commonShape, background: inst.color }} />
    );
  };

  // measure text width approximation
  const canvasMeasureRef = useRef(null);
  function measureTextWidth(text, size, ls) {
    if (!canvasMeasureRef.current) canvasMeasureRef.current = document.createElement('canvas').getContext('2d');
    const ctx = canvasMeasureRef.current;
    ctx.font = `bold ${size}px Helvetica, Arial, sans-serif`;
    try { ctx.letterSpacing = `${(ls || 0) / 100}em`; } catch(e) {}
    return ctx.measureText(text).width;
  }

  const visibleInstances = instances.slice(0, revealedCount);
  const selectedInstance = instances.find((t) => t.id === selectedId);

  // ────────────────────────────────────────────────────────────────────────
  // RENDER
  // ────────────────────────────────────────────────────────────────────────
  return (
    <div className="w-full min-h-screen bg-stone-100 p-6" style={{ fontFamily: 'Helvetica, Arial, sans-serif' }}>
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-5 flex items-baseline justify-between border-b border-stone-300 pb-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight" style={{ letterSpacing: '-0.04em' }}>
              Sequential Overlay Studio
            </h1>
            <p className="text-xs text-stone-500 mt-1" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
              shape · letter · square · dot · star · custom
            </p>
          </div>
          <div className="text-[10px] text-stone-400 uppercase tracking-widest" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
            helvetica bold · −6% default
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[auto_340px] gap-6">
          {/* STAGE COLUMN */}
          <div className="flex flex-col items-start">
            {!imageData ? (
              <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); handleImageFile(e.dataTransfer.files?.[0]); }}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-stone-300 bg-white rounded-sm flex flex-col items-center justify-center cursor-pointer hover:border-stone-500 transition-colors"
                style={{ width: stageDim.w, height: stageDim.h }}>
                <Upload className="w-8 h-8 text-stone-400 mb-3" strokeWidth={1.25} />
                <div className="text-sm text-stone-600">Drop image or click to upload</div>
                <div className="text-[11px] text-stone-400 mt-1" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>PNG · JPG · WEBP</div>
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleImageInput} className="hidden" />
              </div>
            ) : (
              <div ref={stageRef} onClick={handleStageClick}
                className="relative shadow-sm select-none overflow-hidden"
                style={{ width: stageDim.w, height: stageDim.h, cursor: tool === 'erase' ? 'crosshair' : (draggingId ? 'grabbing' : 'crosshair') }}>
                {/* image */}
                <img src={imageData} alt="" draggable={false} data-stagebg="true"
                  style={{ position: 'absolute', left: regions.img.x, top: regions.img.y,
                    width: regions.img.w, height: regions.img.h, objectFit: 'cover',
                    pointerEvents: 'none', display: 'block' }} />
                {/* panel */}
                <div data-stagebg="true" style={{
                  position: 'absolute', left: regions.panel.x, top: regions.panel.y,
                  width: regions.panel.w, height: regions.panel.h, background: panelColor,
                }} />
                {/* instances */}
                {visibleInstances.map(renderInstance)}
              </div>
            )}

            {imageData && (
              <>
                <div className="mt-3 flex gap-2 flex-wrap" style={{ width: stageDim.w }}>
                  <button onClick={() => fileInputRef.current?.click()} className="text-xs px-3 py-1.5 bg-white border border-stone-300 hover:bg-stone-50 flex items-center gap-1.5">
                    <ImageIcon className="w-3 h-3" /> Replace
                  </button>
                  <button onClick={() => setTool(tool === 'erase' ? 'add' : 'erase')}
                    className={`text-xs px-3 py-1.5 border flex items-center gap-1.5 ${tool === 'erase' ? 'bg-black text-white border-black' : 'bg-white border-stone-300 hover:bg-stone-50'}`}>
                    <Eraser className="w-3 h-3" /> Eraser
                  </button>
                  <button onClick={isPlaying ? () => setIsPlaying(false) : playSequence} disabled={instances.length === 0}
                    className="text-xs px-3 py-1.5 bg-white border border-stone-300 hover:bg-stone-50 flex items-center gap-1.5 disabled:opacity-50">
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {isPlaying ? 'Pause' : 'Play'}
                  </button>
                  <button onClick={showAll} disabled={instances.length === 0}
                    className="text-xs px-3 py-1.5 bg-white border border-stone-300 hover:bg-stone-50 disabled:opacity-50">Show all</button>
                  <button onClick={exportPNG} disabled={instances.length === 0 || exportingVideo}
                    className="text-xs px-3 py-1.5 bg-black text-white hover:bg-stone-800 flex items-center gap-1.5 ml-auto disabled:opacity-50">
                    <Download className="w-3 h-3" /> PNG
                  </button>
                  <button onClick={exportVideo} disabled={instances.length === 0 || exportingVideo}
                    className="text-xs px-3 py-1.5 bg-black text-white hover:bg-stone-800 flex items-center gap-1.5 disabled:opacity-50">
                    <Video className="w-3 h-3" /> {exportingVideo ? `${Math.round(exportProgress)}%` : 'Video'}
                  </button>
                  <input ref={fileInputRef} type="file" accept="image/*" onChange={handleImageInput} className="hidden" />
                </div>
                <div className="mt-2 text-[11px] text-stone-500" style={{ fontFamily: 'ui-monospace, Menlo, monospace', width: stageDim.w }}>
                  {instances.length} instance{instances.length !== 1 ? 's' : ''}
                  {isPlaying && ` · revealing ${revealedCount}/${instances.length}`}
                  {tool === 'erase' && ' · ERASER mode — click instance to remove'}
                  {exportingVideo && ` · exporting video ${Math.round(exportProgress)}%`}
                </div>
              </>
            )}
          </div>

          {/* CONTROLS COLUMN */}
          <div className="bg-white border border-stone-200 rounded-sm">
            {/* Tabs */}
            <div className="flex border-b border-stone-200">
              {['layout', 'background', 'dot', 'live'].map((t) => (
                <button key={t} onClick={() => setActiveTab(t)}
                  className={`flex-1 text-xs uppercase tracking-widest py-3 transition-colors relative ${activeTab === t ? 'text-stone-900 font-bold' : 'text-stone-400 hover:text-stone-600'}`}
                  style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                  {t}
                  {activeTab === t && <div className="absolute bottom-0 left-2 right-2 h-0.5" style={{ background: '#7AD8C9' }} />}
                </button>
              ))}
            </div>

            {/* LAYOUT TAB */}
            {activeTab === 'layout' && (
              <div className="p-3">
                <Section title="Composition">
                  <div className="grid grid-cols-2 gap-1">
                    {[
                      { v: 'top', label: 'Top' },
                      { v: 'bottom', label: 'Bottom' },
                      { v: 'left', label: 'Left' },
                      { v: 'right', label: 'Right' },
                    ].map((opt) => (
                      <button key={opt.v} onClick={() => setComposition(opt.v)}
                        className={`text-xs py-1.5 border flex items-center justify-center gap-1.5 ${composition === opt.v ? 'bg-black text-white border-black' : 'bg-white border-stone-200 hover:bg-stone-50'}`}>
                        <CompIcon comp={opt.v} active={composition === opt.v} />
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="text-[10px] text-stone-400 mt-1" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    image position relative to panel
                  </div>
                </Section>
                <Section title={`Ratio · ${ratio}`}>
                  <input type="range" min={20} max={80} value={ratio} onChange={(e) => setRatio(+e.target.value)} className="w-full" />
                  <div className="text-[10px] text-stone-400 flex justify-between" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    <span>panel weighted</span><span>image weighted</span>
                  </div>
                </Section>
              </div>
            )}

            {/* BACKGROUND TAB */}
            {activeTab === 'background' && (
              <div className="p-3">
                <Section title="Panel color">
                  <div className="flex items-center gap-2">
                    <input type="color" value={panelColor} onChange={(e) => setPanelColor(e.target.value)}
                      className="w-8 h-8 border border-stone-200 cursor-pointer" />
                    <input type="text" value={panelColor} onChange={(e) => setPanelColor(e.target.value)}
                      className="flex-1 text-xs border border-stone-200 px-2 py-1 focus:outline-none focus:border-stone-500"
                      style={{ fontFamily: 'ui-monospace, Menlo, monospace' }} />
                  </div>
                </Section>
                <Section title="Quick swatches">
                  <div className="grid grid-cols-6 gap-1">
                    {['#A5C8F0', '#FFD9C2', '#D4F0C2', '#FFC4D6', '#E8DDF5', '#FFF3B0', '#F5F1EA', '#1A1A1A', '#FF6B35', '#7AD8C9', '#FD81FD', '#150B6A'].map((c) => (
                      <button key={c} onClick={() => setPanelColor(c)}
                        className="aspect-square border border-stone-200 hover:border-stone-500"
                        style={{ background: c }} />
                    ))}
                  </div>
                </Section>
              </div>
            )}

            {/* DOT TAB */}
            {activeTab === 'dot' && (
              <div className="p-3">
                <Section title="Shape">
                  <div className="grid grid-cols-5 gap-1">
                    {SHAPES.map((s) => (
                      <button key={s} onClick={() => setShape(s)}
                        className={`text-[10px] py-2 border flex flex-col items-center gap-1 capitalize ${shape === s ? 'bg-black text-white border-black' : 'bg-white border-stone-200 hover:bg-stone-50'}`}
                        style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                        <ShapeIcon shape={s} active={shape === s} />
                        {s === 'letter' ? 'Aa' : s}
                      </button>
                    ))}
                  </div>
                </Section>

                {shape === 'letter' && (
                  <Section title="Letter text">
                    <textarea value={shapeText} onChange={(e) => setShapeText(e.target.value)} rows={2}
                      className="w-full text-sm border border-stone-200 px-2 py-1.5 focus:outline-none focus:border-stone-500 resize-none"
                      style={{ fontFamily: 'Helvetica, Arial, sans-serif' }} />
                    <Field label={`Tracking · ${letterSpacing}%`}>
                      <input type="range" min={-15} max={20} step={0.5} value={letterSpacing} onChange={(e) => setLetterSpacing(+e.target.value)} className="w-full" />
                    </Field>
                    <Field label="Chromatic split">
                      <div className="flex items-center gap-2">
                        <Toggle value={chromaticEnabled} onChange={() => setChromaticEnabled((v) => !v)} />
                        {chromaticEnabled && (
                          <input type="range" min={1} max={8} value={chromaticOffset} onChange={(e) => setChromaticOffset(+e.target.value)} className="flex-1" />
                        )}
                      </div>
                    </Field>
                  </Section>
                )}

                {shape === 'custom' && (
                  <Section title="Custom mask">
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(customImages).map(([id, img]) => (
                        <button key={id} onClick={() => setActiveCustomId(id)}
                          className={`relative w-12 h-12 border flex items-center justify-center bg-stone-50 ${activeCustomId === id ? 'border-black border-2' : 'border-stone-200 hover:border-stone-500'}`}>
                          <img src={img.src} alt="" className="max-w-full max-h-full object-contain" />
                          <button onClick={(e) => {
                            e.stopPropagation();
                            setCustomImages((m) => { const n = { ...m }; delete n[id]; return n; });
                            if (activeCustomId === id) setActiveCustomId(null);
                          }}
                            className="absolute -top-1 -right-1 w-4 h-4 bg-stone-900 text-white rounded-full flex items-center justify-center">
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </button>
                      ))}
                      <button onClick={() => customFileRef.current?.click()}
                        className="w-12 h-12 border border-dashed border-stone-300 hover:border-stone-600 flex items-center justify-center bg-white">
                        <Plus className="w-4 h-4 text-stone-400" />
                      </button>
                      <input ref={customFileRef} type="file" accept="image/*" onChange={handleCustomShapeUpload} className="hidden" />
                    </div>
                    <div className="text-[10px] text-stone-400" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                      tip: use PNG with transparent background — alpha becomes the silhouette
                    </div>
                  </Section>
                )}

                <Section title="Color">
                  <div className="flex items-center gap-2">
                    <input type="color" value={shapeColor} onChange={(e) => setShapeColor(e.target.value)}
                      className="w-8 h-8 border border-stone-200 cursor-pointer" />
                    <input type="text" value={shapeColor} onChange={(e) => setShapeColor(e.target.value)}
                      className="flex-1 text-xs border border-stone-200 px-2 py-1 focus:outline-none focus:border-stone-500"
                      style={{ fontFamily: 'ui-monospace, Menlo, monospace' }} />
                  </div>
                </Section>

                <Section title={`Size · ${shapeSize}`}>
                  <input type="range" min={8} max={120} value={shapeSize} onChange={(e) => setShapeSize(+e.target.value)} className="w-full" />
                </Section>

                <Section title={`Variation · ${shapeVariation}`}>
                  <input type="range" min={0} max={100} value={shapeVariation} onChange={(e) => setShapeVariation(+e.target.value)} className="w-full" />
                  <div className="text-[10px] text-stone-400" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    size jitter across instances
                  </div>
                </Section>

                <Section title={`Count · ${shapeCount} per side`}>
                  <input type="range" min={1} max={60} value={shapeCount} onChange={(e) => setShapeCount(+e.target.value)} className="w-full" />
                </Section>

                <Section title="Layout">
                  <div className="flex gap-1 mb-2">
                    {['random', 'grid'].map((l) => (
                      <button key={l} onClick={() => setDotLayout(l)}
                        className={`flex-1 text-xs py-1.5 border capitalize ${dotLayout === l ? 'bg-black text-white border-black' : 'bg-white border-stone-200 hover:bg-stone-50'}`}>
                        {l}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button onClick={shuffle} disabled={!imageEl}
                      className="text-xs py-1.5 border border-stone-200 bg-white hover:bg-stone-50 flex items-center justify-center gap-1.5 disabled:opacity-40">
                      <Shuffle className="w-3 h-3" /> Shuffle
                    </button>
                    <button onClick={eraseAll} disabled={instances.length === 0}
                      className="text-xs py-1.5 border border-stone-200 bg-white hover:bg-stone-50 flex items-center justify-center gap-1.5 disabled:opacity-40">
                      <RotateCcw className="w-3 h-3" /> Erase all
                    </button>
                  </div>
                </Section>
              </div>
            )}

            {/* LIVE TAB */}
            {activeTab === 'live' && (
              <div className="p-3">
                <Section title={`Interval · ${intervalMs}ms`}>
                  <input type="range" min={30} max={1000} step={1} value={intervalMs} onChange={(e) => setIntervalMs(+e.target.value)} className="w-full" />
                  <div className="text-[10px] text-stone-400" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    delay between each instance reveal
                  </div>
                </Section>
                <Section title="Sequence">
                  <button onClick={isPlaying ? () => setIsPlaying(false) : playSequence} disabled={instances.length === 0}
                    className="w-full text-xs py-2 bg-white border border-stone-300 hover:bg-stone-50 flex items-center justify-center gap-1.5 disabled:opacity-40">
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {isPlaying ? 'Pause' : 'Play sequence'}
                  </button>
                  <button onClick={showAll} disabled={instances.length === 0}
                    className="w-full text-xs py-2 bg-white border border-stone-300 hover:bg-stone-50 disabled:opacity-40 mt-1">
                    Show all instantly
                  </button>
                  <div className="text-[10px] text-stone-400 text-center mt-1" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    total: {(instances.length * intervalMs / 1000).toFixed(2)}s
                  </div>
                </Section>
                <Section title="Export">
                  <button onClick={exportPNG} disabled={instances.length === 0 || exportingVideo}
                    className="w-full text-xs py-2 bg-black text-white hover:bg-stone-800 flex items-center justify-center gap-1.5 disabled:opacity-40">
                    <Download className="w-3 h-3" /> PNG · final frame
                  </button>
                  <button onClick={exportVideo} disabled={instances.length === 0 || exportingVideo}
                    className="w-full text-xs py-2 bg-black text-white hover:bg-stone-800 flex items-center justify-center gap-1.5 disabled:opacity-40 mt-1">
                    <Video className="w-3 h-3" /> {exportingVideo ? `Recording ${Math.round(exportProgress)}%` : 'WebM · sequence'}
                  </button>
                  {exportingVideo && (
                    <div className="h-1 bg-stone-200 mt-1">
                      <div className="h-full bg-black transition-all" style={{ width: `${exportProgress}%` }} />
                    </div>
                  )}
                </Section>
              </div>
            )}

            {/* SELECTED INSTANCE INSPECTOR */}
            {selectedInstance && (
              <div className="border-t border-stone-200 p-3 bg-stone-50">
                <div className="text-[10px] uppercase tracking-widest text-stone-500 mb-2" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                  Selected · {selectedInstance.shape} · {selectedInstance.side}
                </div>
                {selectedInstance.shape === 'letter' && (
                  <input type="text" value={selectedInstance.text || ''} onChange={(e) => updateSelected({ text: e.target.value })}
                    className="w-full text-sm border border-stone-200 px-2 py-1.5 mb-2 focus:outline-none focus:border-stone-500"
                    style={{ fontFamily: 'Helvetica, Arial, sans-serif' }} />
                )}
                <Field label={`Size · ${Math.round(selectedInstance.size)}px`}>
                  <input type="range" min={8} max={200} value={selectedInstance.size} onChange={(e) => updateSelected({ size: +e.target.value })} className="w-full" />
                </Field>
                <Field label={`Rotation · ${Math.round(selectedInstance.rotation || 0)}°`}>
                  <input type="range" min={-180} max={180} value={selectedInstance.rotation || 0} onChange={(e) => updateSelected({ rotation: +e.target.value })} className="w-full" />
                </Field>
                {selectedInstance.side === 'image' && (
                  <Field label="Color">
                    <input type="color" value={selectedInstance.color} onChange={(e) => updateSelected({ color: e.target.value })}
                      className="w-full h-7 border border-stone-200 cursor-pointer" />
                  </Field>
                )}
                <button onClick={deleteSelected}
                  className="w-full text-xs py-1.5 bg-white border border-stone-300 hover:bg-red-50 hover:border-red-300 hover:text-red-700 flex items-center justify-center gap-1.5 mt-2">
                  <Trash2 className="w-3 h-3" /> Delete
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Sub-components
// ────────────────────────────────────────────────────────────────────────────
function Section({ title, children }) {
  return (
    <div className="mb-3 last:mb-0">
      <div className="text-[10px] uppercase tracking-widest text-stone-500 mb-1.5" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
        {title}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-stone-400 mb-1" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{label}</div>
      {children}
    </div>
  );
}

function Toggle({ value, onChange }) {
  return (
    <button onClick={onChange}
      className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${value ? 'bg-black' : 'bg-stone-300'}`}>
      <div className="absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all" style={{ left: value ? '18px' : '2px' }} />
    </button>
  );
}

function CompIcon({ comp, active }) {
  const stroke = active ? 'white' : '#888';
  const fill = active ? 'white' : '#bbb';
  return (
    <svg width="14" height="14" viewBox="0 0 14 14">
      {comp === 'top' && (
        <>
          <rect x="2" y="2" width="10" height="5" fill={fill} />
          <rect x="2" y="8" width="10" height="4" fill="none" stroke={stroke} strokeWidth="1" />
        </>
      )}
      {comp === 'bottom' && (
        <>
          <rect x="2" y="2" width="10" height="4" fill="none" stroke={stroke} strokeWidth="1" />
          <rect x="2" y="7" width="10" height="5" fill={fill} />
        </>
      )}
      {comp === 'left' && (
        <>
          <rect x="2" y="2" width="5" height="10" fill={fill} />
          <rect x="8" y="2" width="4" height="10" fill="none" stroke={stroke} strokeWidth="1" />
        </>
      )}
      {comp === 'right' && (
        <>
          <rect x="2" y="2" width="4" height="10" fill="none" stroke={stroke} strokeWidth="1" />
          <rect x="7" y="2" width="5" height="10" fill={fill} />
        </>
      )}
    </svg>
  );
}

function ShapeIcon({ shape, active }) {
  const fill = active ? 'white' : '#666';
  if (shape === 'letter') return null;
  if (shape === 'square') return <svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="2" width="10" height="10" fill={fill} /></svg>;
  if (shape === 'dot') return <svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5" fill={fill} /></svg>;
  if (shape === 'star') return <svg width="14" height="14" viewBox="0 0 14 14"><polygon points="7,1 8.5,5 13,5 9.3,7.5 10.7,12 7,9.5 3.3,12 4.7,7.5 1,5 5.5,5" fill={fill} /></svg>;
  if (shape === 'custom') return <svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 7 Q 4 2, 7 4 Q 10 6, 12 4 Q 11 9, 7 12 Q 3 11, 2 7" fill={fill} /></svg>;
  return null;
}
