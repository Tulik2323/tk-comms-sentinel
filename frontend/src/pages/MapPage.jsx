// MapPage — מפת קומה: תוכנית עם מתגים והקשרים ביניהם, עם זום, הזזה וגרירה
import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../hooks/useAuth';
import StatusDot from '../components/ui/StatusDot';
import { formatBps } from '../lib/api';
import api from '../lib/api';
import { deviceLabel } from '../lib/deviceLabel';
import { useTopology } from '../hooks/useTopology';

// זום 1 = כל התמונה נכנסת למסך. המרכז (cx, cy) והמיקומים של המתגים נשמרים באחוזים מהתמונה,
// כך שהם לא תלויים בגודל החלון.
const MIN_ZOOM      = 1;
const MAX_ZOOM      = 8;
const FOCUS_MAX     = 4;    // "התמקד במתגים" לא מגדיל יותר מזה
const IP_FROM_ZOOM  = 2;    // מכאן מוצגת גם כתובת ה-IP על המתג
const VIEW_KEY      = 'tkcs.map.view';
const STATUS_BORDER = { up: '#22c55e', down: '#ef4444' };
const LEGEND        = [['#22c55e', 'map_link_ok'], ['#f97316', 'map_link_busy'], ['#ef4444', 'map_link_heavy']];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// לא מאפשרים לגרור את התמונה אל מחוץ למסך
function clampView(view, box, base) {
  const zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
  if (!box || !base) return { ...view, zoom };
  const axis = (center, size, viewport) => {
    if (size <= viewport) return 50;
    const half = (viewport / 2 / size) * 100;
    return clamp(center, half, 100 - half);
  };
  return { zoom, cx: axis(view.cx, base.w * zoom, box.w), cy: axis(view.cy, base.h * zoom, box.h) };
}

// התצוגה האחרונה נשמרת בדפדפן, כדי שהמפה תיפתח באותו אזור
function loadView() {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY));
    if (v && [v.zoom, v.cx, v.cy].every(Number.isFinite)) return v;
  } catch { /* אין תצוגה שמורה */ }
  return { zoom: 1, cx: 50, cy: 50 };
}

export default function MapPage() {
  const { t }        = useTranslation();
  const { user }     = useAuth();
  const navigate     = useNavigate();
  const isAdmin      = user?.role === 'admin';

  const [image,      setImage]      = useState(undefined); // undefined = טוען, null = אין תמונה, אחרת כתובת blob
  const [natural,    setNatural]    = useState(null);      // גודל התמונה המקורי
  const [box,        setBox]        = useState(null);      // גודל אזור המפה
  const [view,       setView]       = useState(loadView);
  const [positions,  setPositions]  = useState([]);
  const [devices,    setDevices]    = useState([]);
  const [tooltip,    setTooltip]    = useState(null);      // { device, x, y }
  const [editMode,   setEditMode]   = useState(false);
  const [grabbing,   setGrabbing]   = useState(false);
  const mapRef       = useRef(null);
  const drag         = useRef(null);                       // { type: 'pan' | 'marker', ... }
  const saveTimers   = useRef({});
  const geom         = useRef({});
  // הקשרים מ-LLDP, אותם נתונים כמו בטופולוגיה (נטען כל דקה)
  const { graph }    = useTopology(60);

  // התמונה דורשת הרשאה, ותג img לא שולח אותה. לכן טוענים אותה כאן ומציגים מכתובת blob.
  const loadImage = useCallback((fresh) => {
    api.get('/map/image', { responseType: 'blob', params: fresh ? { v: Date.now() } : undefined })
      .then(r => { setNatural(null); setImage(URL.createObjectURL(r.data)); })
      .catch(() => setImage(null));
  }, []);

  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);

  // טען תמונה, מכשירים ומיקומים
  useEffect(() => {
    loadImage(false);
    api.get('/map/positions').then(r => setPositions(r.data)).catch(() => {});
    api.get('/devices').then(r => setDevices(r.data)).catch(() => {});

    // רענן מיקומים כל 30 שניות (לא באמצע גרירה)
    const iv = setInterval(() => {
      api.get('/map/positions').then(r => { if (!drag.current) setPositions(r.data); }).catch(() => {});
    }, 30000);
    return () => clearInterval(iv);
  }, [loadImage]);

  useEffect(() => {
    const el = mapRef.current;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* אחסון חסום */ }
  }, [view]);

  // גודל התמונה בזום 1. בלי תמונה, כל השטח.
  let base = null;
  if (box && image && natural) {
    const scale = Math.min(box.w / natural.w, box.h / natural.h);
    base = { w: natural.w * scale, h: natural.h * scale };
  } else if (box && image === null) {
    base = box;
  }
  const shown = base ? clampView(view, box, base) : null;
  // המלבן של התמונה בתוך אזור המפה, בפיקסלים
  const rect  = shown ? {
    w:    base.w * shown.zoom,
    h:    base.h * shown.zoom,
    left: box.w / 2 - (shown.cx / 100) * base.w * shown.zoom,
    top:  box.h / 2 - (shown.cy / 100) * base.h * shown.zoom,
  } : null;
  const toScreen = (p) => ({ x: rect.left + (p.map_x / 100) * rect.w, y: rect.top + (p.map_y / 100) * rect.h });
  geom.current = { box, base };

  const updateView = useCallback((change) => {
    setView(prev => {
      const g = geom.current;
      return clampView(change(clampView(prev, g.box, g.base)), g.box, g.base);
    });
  }, []);

  // זום סביב נקודה במסך (ברירת מחדל: המרכז), כך שמה שמתחת לסמן נשאר במקום
  const zoomAt = useCallback((factor, px, py) => {
    updateView(v => {
      const { box: b, base: s } = geom.current;
      if (!b || !s) return v;
      const x    = px ?? b.w / 2;
      const y    = py ?? b.h / 2;
      const ix   = ((x - (b.w / 2 - (v.cx / 100) * s.w * v.zoom)) / (s.w * v.zoom)) * 100;
      const iy   = ((y - (b.h / 2 - (v.cy / 100) * s.h * v.zoom)) / (s.h * v.zoom)) * 100;
      const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      return {
        zoom,
        cx: ix + ((b.w / 2 - x) / (s.w * zoom)) * 100,
        cy: iy + ((b.h / 2 - y) / (s.h * zoom)) * 100,
      };
    });
  }, [updateView]);

  // גלגלת: מאזין ידני, כי onWheel של React הוא passive ואי אפשר לעצור בו את גלילת הדף
  useEffect(() => {
    const el = mapRef.current;
    const onWheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left - el.clientLeft, e.clientY - r.top - el.clientTop);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const fitAll = () => updateView(() => ({ zoom: 1, cx: 50, cy: 50 }));

  function focusSwitches() {
    if (!base || positions.length === 0) return;
    const xs = positions.map(p => p.map_x);
    const ys = positions.map(p => p.map_y);
    const spanX = ((Math.max(...xs) - Math.min(...xs)) / 100) * base.w;
    const spanY = ((Math.max(...ys) - Math.min(...ys)) / 100) * base.h;
    const zoom  = clamp(Math.min(spanX ? (box.w * 0.7) / spanX : Infinity, spanY ? (box.h * 0.7) / spanY : Infinity),
      MIN_ZOOM, FOCUS_MAX);
    updateView(() => ({ zoom, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2 }));
  }

  // העלאת תמונה
  async function uploadImage(e) {
    const file = e.target.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('image', file);
    await api.post('/map/image', form, { headers: { 'Content-Type': 'multipart/form-data' } });
    fitAll();
    loadImage(true);
  }

  const movePosition = (id, pos) => setPositions(prev => prev.map(p => p.id === id ? { ...p, ...pos } : p));
  const savePosition = (id, pos) => api.put(`/map/positions/${id}`, pos).catch(console.error);

  // גרירה של הרקע מזיזה את המפה
  function startPan(e) {
    if (e.button !== 0 || !shown) return;
    drag.current = { type: 'pan', x: e.clientX, y: e.clientY, cx: shown.cx, cy: shown.cy };
    e.currentTarget.setPointerCapture(e.pointerId);
    setGrabbing(true);
  }

  // במצב עריכה גרירה של מתג מזיזה את המתג
  function startMarker(e, device) {
    e.stopPropagation();
    if (e.button !== 0 || !editMode || !isAdmin) return;
    e.preventDefault();
    setTooltip(null);
    drag.current = { type: 'marker', id: device.id, moved: null };
    mapRef.current.setPointerCapture(e.pointerId);
    setGrabbing(true);
  }

  function onPointerMove(e) {
    const d = drag.current;
    if (!d || !rect) return;
    if (d.type === 'pan') {
      const cx = d.cx - ((e.clientX - d.x) / rect.w) * 100;
      const cy = d.cy - ((e.clientY - d.y) / rect.h) * 100;
      updateView(v => ({ zoom: v.zoom, cx, cy }));
      return;
    }
    const el = mapRef.current;
    const r  = el.getBoundingClientRect();
    d.moved = {
      map_x: clamp(((e.clientX - r.left - el.clientLeft - rect.left) / rect.w) * 100, 0, 100),
      map_y: clamp(((e.clientY - r.top - el.clientTop - rect.top) / rect.h) * 100, 0, 100),
    };
    movePosition(d.id, d.moved);
  }

  function endDrag() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setGrabbing(false);
    if (d.type === 'marker' && d.moved) savePosition(d.id, d.moved);
  }

  // מקלדת במצב עריכה: חצים מזיזים מתג (Shift = צעד גדול)
  function onMarkerKey(e, device) {
    const step  = e.shiftKey ? 2 : 0.5;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!delta || !editMode || !isAdmin) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = { map_x: clamp(device.map_x + delta[0], 0, 100), map_y: clamp(device.map_y + delta[1], 0, 100) };
    movePosition(device.id, pos);
    clearTimeout(saveTimers.current[device.id]);
    saveTimers.current[device.id] = setTimeout(() => savePosition(device.id, pos), 500);
  }

  // מקלדת על המפה עצמה: + ו- לזום, 0 להתאמה, חצים להזזה
  function onMapKey(e) {
    if (e.target !== e.currentTarget) return;
    const pan = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }[e.key];
    if (e.key === '+' || e.key === '=') zoomAt(1.25);
    else if (e.key === '-') zoomAt(0.8);
    else if (e.key === '0') fitAll();
    else if (pan && rect) updateView(v => ({ zoom: v.zoom, cx: v.cx + (pan[0] / rect.w) * 100, cy: v.cy + (pan[1] / rect.h) * 100 }));
    else return;
    e.preventDefault();
  }

  // מכשירים שעדיין אין להם מיקום
  const unplaced = devices.filter(d => !positions.find(p => p.id === d.id));

  // הוסף מכשיר למפה, במרכז האזור שרואים עכשיו
  async function placeDevice(device) {
    const pos = { map_x: shown?.cx ?? 50, map_y: shown?.cy ?? 50 };
    await api.put(`/map/positions/${device.id}`, pos);
    setPositions(prev => [...prev, { ...device, ...pos }]);
  }

  // הסר מכשיר מהמפה
  async function removeFromMap(deviceId) {
    await api.put(`/map/positions/${deviceId}`, { map_x: null, map_y: null });
    setPositions(prev => prev.filter(p => p.id !== deviceId));
  }

  function showTooltip(device, x, y) {
    if (!drag.current) setTooltip({ device: devices.find(d => d.id === device.id) || device, x, y });
  }

  // קו מוצג רק כשגם שני המתגים שלו על המפה. הצבע והעובי כמו בטופולוגיה (לפי העומס)
  const placed = new Map(positions.map(p => [p.id, p]));
  const lines  = (graph.edges || []).filter(e => placed.has(e.from) && placed.has(e.to));

  return (
    <div style={{ padding: 24, height: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>🗺️ {t('map_title')}</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          {isAdmin && (
            <>
              <button
                onClick={() => setEditMode(m => !m)}
                className={`nm-btn ${editMode ? 'nm-btn-primary' : 'nm-btn-ghost'}`}
              >
                {editMode ? `✅ ${t('edit_mode')}` : `✏️ ${t('edit_btn')}`}
              </button>
              <label className="nm-btn nm-btn-ghost" style={{ cursor: 'pointer' }}>
                📷 {t('upload_image')}
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={uploadImage} />
              </label>
            </>
          )}
        </div>
      </div>

      <div style={{ flex: 1, display: 'flex', gap: 16, overflow: 'hidden' }}>
        {/* Map area */}
        <div
          ref={mapRef}
          tabIndex={0}
          role="application"
          aria-label={t('map_canvas_label')}
          style={{
            flex:         1,
            minWidth:     0,
            position:     'relative',
            background:   'var(--bg-card)',
            border:       '1px solid var(--border)',
            borderRadius: 12,
            overflow:     'hidden',
            cursor:       grabbing ? 'grabbing' : 'grab',
            touchAction:  'none',
            userSelect:   'none',
          }}
          onPointerDown={startPan}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onMapKey}
        >
          {image && (
            <img
              src={image}
              alt={t('map_title')}
              draggable={false}
              onLoad={e => setNatural({ w: e.target.naturalWidth || 1600, h: e.target.naturalHeight || 900 })}
              style={{
                position:      'absolute',
                left:          rect ? rect.left : 0,
                top:           rect ? rect.top : 0,
                width:         rect ? rect.w : 0,
                height:        rect ? rect.h : 0,
                maxWidth:      'none',
                pointerEvents: 'none',
              }}
            />
          )}

          {/* קווים בין מתגים מחוברים, מתחת לתיבות. קו כהה מתחת לצבע, כדי שייראה גם על תמונה בהירה */}
          {rect && (
            <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
              {lines.map(e => {
                const a = toScreen(placed.get(e.from));
                const b = toScreen(placed.get(e.to));
                const width = (e.width || 1) + 2;
                return (
                  <g key={e.id}>
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#0f172a" strokeOpacity={0.75} strokeWidth={width + 3} strokeLinecap="round" />
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={e.color?.color || '#22c55e'} strokeWidth={width} strokeLinecap="round" style={{ pointerEvents: 'stroke' }}>
                      <title>{formatBps(e.bps || 0)}</title>
                    </line>
                  </g>
                );
              })}
            </svg>
          )}

          {image === null && (
            <div style={{
              position: 'absolute', inset: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'var(--text-muted)', textAlign: 'center', pointerEvents: 'none',
            }}>
              <div>
                <div style={{ fontSize: 48, marginBottom: 12 }}>🗺️</div>
                <div>{t('upload_floor_plan')}</div>
                <div style={{ fontSize: 12, marginTop: 8 }}>{t('image_formats')}</div>
              </div>
            </div>
          )}

          {/* Device markers: תגית קטנה בגודל קבוע, לא משנה מה הזום */}
          {rect && positions.map(device => {
            const at   = toScreen(device);
            const down = device.status === 'down';
            const name = deviceLabel(device);
            return (
              <div
                key={device.id}
                style={{
                  position:  'absolute',
                  left:      at.x,
                  top:       at.y,
                  transform: 'translate(-50%, -50%)',
                  zIndex:    down ? 3 : 2,
                }}
              >
                <button
                  type="button"
                  aria-label={`${name}, ${device.ip}${down ? `, ${t('map_marker_down')}` : ''}`}
                  onPointerDown={e => startMarker(e, device)}
                  onClick={() => !editMode && navigate(`/devices/${device.id}`)}
                  onKeyDown={e => onMarkerKey(e, device)}
                  onMouseEnter={e => showTooltip(device, e.clientX, e.clientY)}
                  onMouseLeave={() => setTooltip(null)}
                  onFocus={e => { const r = e.currentTarget.getBoundingClientRect(); showTooltip(device, r.right, r.top + 40); }}
                  onBlur={() => setTooltip(null)}
                  style={{
                    display:      'flex',
                    alignItems:   'center',
                    gap:          5,
                    minHeight:    24,
                    padding:      '2px 9px',
                    borderRadius: 999,
                    border:       `2px solid ${STATUS_BORDER[device.status] || '#94a3b8'}`,
                    background:   down ? '#991b1b' : 'rgba(15, 23, 42, 0.92)',
                    color:        '#fff',
                    fontFamily:   'inherit',
                    fontSize:     12,
                    fontWeight:   600,
                    whiteSpace:   'nowrap',
                    boxShadow:    '0 1px 6px rgba(0, 0, 0, 0.6)',
                    cursor:       editMode && isAdmin ? 'grab' : 'pointer',
                  }}
                >
                  <StatusDot status={device.status} size={8} pulse />
                  {down && <span aria-hidden="true">⚠</span>}
                  <span dir="auto" style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
                  {shown.zoom >= IP_FROM_ZOOM && name !== device.ip && (
                    <span style={{ fontSize: 11, fontWeight: 400, color: '#cbd5e1', fontFamily: 'monospace' }}>{device.ip}</span>
                  )}
                </button>

                {/* Remove button in edit mode */}
                {editMode && isAdmin && (
                  <button
                    type="button"
                    aria-label={`${t('map_remove')} ${name}`}
                    onPointerDown={e => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); removeFromMap(device.id); }}
                    style={{
                      position:     'absolute',
                      top:          -12,
                      left:         -12,
                      background:   '#dc2626',
                      border:       '1px solid #fff',
                      borderRadius: '50%',
                      width:        20, height: 20,
                      padding:      0,
                      cursor:       'pointer',
                      color:        '#fff',
                      fontSize:     12,
                      lineHeight:   '18px',
                    }}
                  >×</button>
                )}
              </div>
            );
          })}

          {/* כפתורי זום */}
          <div
            onPointerDown={e => e.stopPropagation()}
            style={{
              position: 'absolute', top: 10, left: 10, zIndex: 5, direction: 'ltr', cursor: 'default',
              display: 'flex', alignItems: 'center', gap: 4, padding: 4, borderRadius: 10,
              background: 'rgba(15, 23, 42, 0.92)', border: '1px solid #334155',
            }}
          >
            <button type="button" className="nm-btn nm-btn-ghost" style={{ color: '#fff', minWidth: 34 }} aria-label={t('map_zoom_out')} title={t('map_zoom_out')} onClick={() => zoomAt(0.8)}>−</button>
            <span style={{ color: '#cbd5e1', fontSize: 12, minWidth: 42, textAlign: 'center' }}>{Math.round((shown?.zoom ?? 1) * 100)}%</span>
            <button type="button" className="nm-btn nm-btn-ghost" style={{ color: '#fff', minWidth: 34 }} aria-label={t('map_zoom_in')} title={t('map_zoom_in')} onClick={() => zoomAt(1.25)}>+</button>
            <button type="button" className="nm-btn nm-btn-ghost" style={{ color: '#fff' }} onClick={fitAll}>{t('map_fit')}</button>
            <button type="button" className="nm-btn nm-btn-ghost" style={{ color: '#fff' }} onClick={focusSwitches} disabled={positions.length === 0}>{t('map_focus')}</button>
          </div>

          {/* מקרא צבעי הקווים */}
          {lines.length > 0 && (
            <div style={{
              position: 'absolute', bottom: 10, left: 10, zIndex: 5, display: 'flex', gap: 12,
              padding: '5px 10px', borderRadius: 8, fontSize: 11, color: '#e2e8f0',
              background: 'rgba(15, 23, 42, 0.92)', border: '1px solid #334155',
            }}>
              {LEGEND.map(([color, key]) => (
                <span key={key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span aria-hidden="true" style={{ width: 16, height: 3, borderRadius: 2, background: color }} />
                  {t(key)}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Sidebar: unplaced devices */}
        {editMode && isAdmin && unplaced.length > 0 && (
          <div style={{
            width:       220,
            background:  'var(--bg-card)',
            border:      '1px solid var(--border)',
            borderRadius: 12,
            padding:     12,
            overflowY:   'auto',
          }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'var(--text-muted)' }}>
              {t('unplaced_devices', { count: unplaced.length })}
            </div>
            {unplaced.map(d => (
              <div
                key={d.id}
                style={{
                  display:      'flex',
                  alignItems:   'center',
                  justifyContent: 'space-between',
                  padding:      '6px 8px',
                  background:   'var(--bg-secondary)',
                  borderRadius: 6,
                  marginBottom: 6,
                  fontSize:     12,
                }}
              >
                <div>
                  <div style={{ color: 'var(--text-primary)' }}>{deviceLabel(d)}</div>
                  <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>{d.ip}</div>
                </div>
                <button
                  className="nm-btn nm-btn-primary"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                  onClick={() => placeDevice(d)}
                >+</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tooltip */}
      {tooltip && (
        <div style={{
          position:   'fixed',
          left:       tooltip.x + 12,
          top:        tooltip.y - 40,
          background: 'var(--bg-card)',
          border:     '1px solid var(--border)',
          borderRadius: 8,
          padding:    '8px 12px',
          fontSize:   12,
          zIndex:     1000,
          pointerEvents: 'none',
          boxShadow:  '0 4px 16px rgba(0,0,0,0.3)',
        }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>{deviceLabel(tooltip.device)}</div>
          <div style={{ color: 'var(--text-muted)' }}>{tooltip.device.ip}</div>
          <div>↓ {formatBps(tooltip.device.total_in_bps)}</div>
          <div>↑ {formatBps(tooltip.device.total_out_bps)}</div>
          {!editMode && <div style={{ color: 'var(--accent)', marginTop: 4 }}>{t('click_for_details')}</div>}
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
        {editMode ? `✏️ ${t('map_edit_hint')}` : t('map_view_hint')}
      </div>
    </div>
  );
}
