import React, { useState, useRef } from 'react';
import { Download, Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { RigPart } from '../engine/types';
import { t, type Locale } from '../i18n/translations';

interface LayerLightboxProps {
  part: RigPart | null;
  locale: Locale;
  onClose: () => void;
}

export const LayerLightbox: React.FC<LayerLightboxProps> = ({ part, locale, onClose }) => {
  const [scale, setScale] = useState(1.6);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [darkChecker, setDarkChecker] = useState(false);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  if (!part) return null;

  const handleWheel: React.WheelEventHandler = (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    setScale((s) => Math.max(0.5, Math.min(5, Number((s + delta).toFixed(2)))));
  };

  const handlePointerDown: React.PointerEventHandler = (e) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const handlePointerMove: React.PointerEventHandler = (e) => {
    if (!dragRef.current) return;
    setOffset({
      x: dragRef.current.ox + (e.clientX - dragRef.current.x),
      y: dragRef.current.oy + (e.clientY - dragRef.current.y),
    });
  };

  const handlePointerUp: React.PointerEventHandler = () => {
    dragRef.current = null;
  };

  const resetView = () => {
    setScale(1.6);
    setOffset({ x: 0, y: 0 });
  };

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-card glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-header">
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{part.label}</div>
            <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
              {part.id} · zIndex {part.zIndex} · {part.bounds.w}×{part.bounds.h}px · {part.meshCols}×{part.meshRows}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div
          className={`lightbox-stage ${darkChecker ? 'checker-dark' : 'checker-light'}`}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          <img
            src={part.src}
            alt={part.label}
            draggable={false}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              transformOrigin: 'center center',
              maxWidth: '72%',
              maxHeight: '72%',
              objectFit: 'contain',
              transition: dragRef.current ? 'none' : 'transform 0.08s ease-out',
            }}
          />
        </div>

        <div className="lightbox-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="secondary-action-btn"
              onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.3).toFixed(2))))}
            >
              <Minus size={14} />
            </button>
            <span className="fps-badge">{Math.round(scale * 100)}%</span>
            <button
              className="secondary-action-btn"
              onClick={() => setScale((s) => Math.min(5, Number((s + 0.3).toFixed(2))))}
            >
              <Plus size={14} />
            </button>
            <button className="secondary-action-btn" onClick={resetView}>
              <RotateCcw size={13} />
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className={`secondary-action-btn ${!darkChecker ? 'active' : ''}`}
              onClick={() => setDarkChecker(false)}
            >
              {t(locale, 'layer.checkerLight')}
            </button>
            <button
              className={`secondary-action-btn ${darkChecker ? 'active' : ''}`}
              onClick={() => setDarkChecker(true)}
            >
              {t(locale, 'layer.checkerDark')}
            </button>
            <a
              href={part.src}
              download={`${part.id}.png`}
              className="primary-action-btn"
              style={{ textDecoration: 'none', padding: '7px 12px', fontSize: 12 }}
            >
              <Download size={13} />
              {t(locale, 'layer.download')}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
