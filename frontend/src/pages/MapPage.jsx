// MapPage — מפת קומה: תוכנית עם מתגים והקשרים ביניהם, עם זום, הזזה וגרירה
import { useState, useEffect, useRef, useCallback, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../hooks/useAuth';
import { formatBps } from '../lib/api';
import api from '../lib/api';
import { deviceLabel } from '../lib/deviceLabel';
import { buildMapLines, lineText } from '../lib/mapLines';
import { placeLabels } from '../lib/mapLabels';
import { useTopology } from '../hooks/useTopology';

// זום 1 = כל התמונה נכנסת למסך. המרכז (cx, cy) והמיקומים של המתגים נשמרים באחוזים מהתמונה,
// כך שהם לא תלויים בגודל החלון.
const MIN_ZOOM  = 1;
const MAX_ZOOM  = 8;
const FOCUS_MAX = 4;    // "התמקד במתגים" לא מגדיל יותר מזה
const VIEW_KEY  = 'tkcs.map.view';
const NAMES_KEY = 'tkcs.map.names';
const SPEEDS_KEY = 'tkcs.map.speeds';
const LOAD_KEY   = 'tkcs.map.load';
const STATUS_COLOR = { up: '#16a34a', down: '#dc2626' };
const LEGEND    = [['#22c55e', 'map_link_ok'], ['#f97316', 'map_link_busy'], ['#ef4444', 'map_link_heavy']];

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

function loadFlag(key) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

// מתג מפוצל (map_x2) מוצג בשתי נקודות: אחת ליחידה 1 ואחת לשאר היחידות
function pointsOf(device) {
  const split = device.map_x2 != null && device.map_y2 != null;
  const first = { key: String(device.id), device, unit: split ? 1 : null, fx: 'map_x', fy: 'map_y', map_x: device.map_x, map_y: device.map_y };
  if (!split) return [first];
  return [first, { key: `${device.id}:2`, device, unit: 2, fx: 'map_x2', fy: 'map_y2', map_x: device.map_x2, map_y: device.map_y2 }];
}

// שם החדר של נקודה במתג מפוצל, אם הוגדר
const roomOf = (point) => (point.unit ? (point.unit === 1 ? point.device.map_room : point.device.map_room2) || '' : '');

export default function MapPage() {
  const { t }        = useTranslation();
  const { user }     = useAuth();
  const navigate     = useNavigate();
  const isAdmin      = user?.role === 'admin';

  const [image,      setImage]      = useState(undefined); // undefined = טוען, null = אין תמונה, אחרת כתובת blob
  const [natural,    setNatural]    = useState(null);      // גודל התמונה המקורי
  const [box,        setBox]        = useState(null);      // גודל אזור המפה
  const [view,       setView]       = useState(loadView);
  const [showNames,  setShowNames]  = useState(() => loadFlag(NAMES_KEY));
  const [showSpeeds, setShowSpeeds] = useState(() => loadFlag(SPEEDS_KEY));
  const [showLoad,   setShowLoad]   = useState(() => loadFlag(LOAD_KEY));
  const [focus,      setFocus]      = useState(null);      // נקודה של מתג מפוצל שהחיבורים אליה מודגשים
  const [positions,  setPositions]  = useState([]);
  const [devices,    setDevices]    = useState([]);
  const [active,     setActive]     = useState(null);      // מזהה הנקודה שהעכבר או המקלדת עליה
  const [tooltip,    setTooltip]    = useState(null);      // { key, x, y }
  const [editMode,   setEditMode]   = useState(false);
  const [grabbing,   setGrabbing]   = useState(false);
  const mapRef       = useRef(null);
  const drag         = useRef(null);                       // { type: 'pan' | 'marker', ... }
  const saveTimers   = useRef({});
  const geom         = useRef({});
  const pageRef      = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);
  // הקשרים מ-LLDP, אותם נתונים כמו בטופולוגיה (נטען כל דקה)
  const { graph }    = useTopology(60);

  // התמונה דורשת הרשאה, ותג img לא שולח אותה. לכן טוענים אותה כאן ומציגים מכתובת blob.
  const loadImage = useCallback((fresh) => {
    api.get('/map/image', { responseType: 'blob', params: fresh ? { v: Date.now() } : undefined })
      .then(r => { setNatural(null); setImage(URL.createObjectURL(r.data)); })
      .catch(() => setImage(null));
  }, []);

  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);

  // מסך מלא: כל הדף (לא רק אזור המפה), כדי שגם חלון הריחוף וסרגל העריכה יוצגו. Esc יוצא.
  useEffect(() => {
    const onChange = () => setFullscreen(!!pageRef.current && document.fullscreenElement === pageRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  function toggleFullscreen() {
    setTooltip(null);
    if (document.fullscreenElement) document.exitFullscreen();
    else pageRef.current.requestFullscreen().catch(() => {});
  }

  // טען תמונה, מכשירים ומיקומים
  useEffect(() => {
    loadImage(false);
    api.get('/map/positions').then(r => setPositions(r.data)).catch(() => {});
    api.get('/devices').then(r => setDevices(r.data)).catch(() => {});

    // רענן מיקומים ומצב כל 30 שניות (לא באמצע גרירה)
    const iv = setInterval(() => {
      api.get('/map/positions').then(r => { if (!drag.current) setPositions(r.data); }).catch(() => {});
      api.get('/devices').then(r => setDevices(r.data)).catch(() => {});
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

  useEffect(() => {
    try {
      localStorage.setItem(NAMES_KEY, showNames ? '1' : '0');
      localStorage.setItem(SPEEDS_KEY, showSpeeds ? '1' : '0');
      localStorage.setItem(LOAD_KEY, showLoad ? '1' : '0');
    } catch { /* אחסון חסום */ }
  }, [showNames, showSpeeds, showLoad]);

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

  const points = positions.flatMap(pointsOf);
  const pointByKey = new Map(points.map(p => [p.key, p]));

  const fitAll = () => updateView(() => ({ zoom: 1, cx: 50, cy: 50 }));

  function focusSwitches() {
    if (!base || points.length === 0) return;
    const xs = points.map(p => p.map_x);
    const ys = points.map(p => p.map_y);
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

  const patchDevice = (id, patch) => setPositions(prev => prev.map(p => p.id === id ? { ...p, ...patch } : p));
  const save = (id, body) => api.put(`/map/positions/${id}`, body).catch(console.error);

  // גרירה של הרקע מזיזה את המפה
  function startPan(e) {
    if (e.button !== 0 || !shown) return;
    drag.current = { type: 'pan', x: e.clientX, y: e.clientY, cx: shown.cx, cy: shown.cy };
    e.currentTarget.setPointerCapture(e.pointerId);
    setGrabbing(true);
    setActive(null);
    setTooltip(null);
  }

  // במצב עריכה גרירה של נקודה מזיזה את המתג
  function startMarker(e, point) {
    e.stopPropagation();
    if (e.button !== 0 || !editMode || !isAdmin) return;
    e.preventDefault();
    setTooltip(null);
    setActive(point.key);
    drag.current = { type: 'marker', point, moved: null };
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
      [d.point.fx]: clamp(((e.clientX - r.left - el.clientLeft - rect.left) / rect.w) * 100, 0, 100),
      [d.point.fy]: clamp(((e.clientY - r.top - el.clientTop - rect.top) / rect.h) * 100, 0, 100),
    };
    patchDevice(d.point.device.id, d.moved);
  }

  function endDrag() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setGrabbing(false);
    if (d.type === 'marker' && d.moved) save(d.point.device.id, d.moved);
  }

  // מקלדת במצב עריכה: חצים מזיזים נקודה (Shift = צעד גדול)
  function onMarkerKey(e, point) {
    const step  = e.shiftKey ? 2 : 0.5;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!delta || !editMode || !isAdmin) return;
    e.preventDefault();
    e.stopPropagation();
    const patch = { [point.fx]: clamp(point.map_x + delta[0], 0, 100), [point.fy]: clamp(point.map_y + delta[1], 0, 100) };
    patchDevice(point.device.id, patch);
    clearTimeout(saveTimers.current[point.key]);
    saveTimers.current[point.key] = setTimeout(() => save(point.device.id, patch), 500);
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
  // מתגי מחסנית על המפה: אפשר להציג אותם בשתי נקודות (למשל שני חדרים)
  const stacks = positions.filter(p => p.stack_members >= 2)
    .sort((a, b) => Number(b.map_x2 != null) - Number(a.map_x2 != null));

  // הוסף מכשיר למפה, במרכז האזור שרואים עכשיו
  async function placeDevice(device) {
    const pos = { map_x: shown?.cx ?? 50, map_y: shown?.cy ?? 50 };
    await api.put(`/map/positions/${device.id}`, pos);
    setPositions(prev => [...prev, { ...device, ...pos, map_x2: null, map_y2: null }]);
  }

  // הסר מכשיר מהמפה
  async function removeFromMap(deviceId) {
    await api.put(`/map/positions/${deviceId}`, { map_x: null, map_y: null });
    setPositions(prev => prev.filter(p => p.id !== deviceId));
    setActive(null);
  }

  async function toggleSplit(device) {
    const split = device.map_x2 == null
      ? { map_x2: clamp(device.map_x + 3, 0, 100), map_y2: device.map_y }
      : { map_x2: null, map_y2: null };
    await api.put(`/map/positions/${device.id}`, split);
    patchDevice(device.id, split);
    setActive(null);
  }

  async function saveRoom(device, field, value) {
    const room = value.trim() || null;
    if (room === (device[field] || null)) return;
    await api.put(`/map/positions/${device.id}`, { [field]: room });
    patchDevice(device.id, { [field]: room });
  }

  function showPoint(point, x, y) {
    if (drag.current) return;
    setActive(point.key);
    setTooltip({ key: point.key, x, y });
  }

  function hidePoint() {
    setTooltip(null);
    if (!editMode) setActive(null);   // במצב עריכה הנקודה נשארת פעילה כדי שאפשר יהיה ללחוץ על ה-×
  }

  const nameOf = (id) => deviceLabel(devices.find(d => d.id === id) || positions.find(p => p.id === id)) || String(id);
  const lines = buildMapLines(graph.edges || [], positions);
  const activeDevice = active ? pointByKey.get(active)?.device.id : null;

  // כפתורי ההדגשה: אחד לכל נקודה של מתג מפוצל
  const rooms = points.filter(p => p.unit).map(p => ({
    key:   p.key,
    other: p.unit === 1 ? `${p.device.id}:2` : String(p.device.id),
    label: roomOf(p) || `${deviceLabel(p.device)} ${p.unit}`,
  }));
  const room = rooms.find(r => r.key === focus) || null;

  // מי מחובר לנקודה (כולל דרך קו מקווקו)
  const linkedTo = (key) => new Set(lines
    .filter(l => !l.stack && (l.a === key || l.b === key))
    .map(l => pointByKey.get(l.a === key ? l.b : l.a)?.device.id));
  const inRoom   = room ? linkedTo(room.key) : null;
  const elsewise = room ? linkedTo(room.other) : null;
  const onlyHere = room ? new Set([...inRoom].filter(id => !elsewise.has(id))) : null;

  // עמעום: מעבר עכבר על נקודה גובר על ההדגשה לפי חדר
  const lineOpacity = (line) => {
    if (active) {
      const mine = line.stack ? line.ids.includes(activeDevice) : line.a === active || line.b === active;
      return mine ? 1 : 0.15;
    }
    if (!room) return 1;
    if (line.stack) return 0.35;
    return line.a === room.key || line.b === room.key ? 1 : 0.08;
  };
  const pointDimmed = (point) => room && !active && point.key !== room.key && !(point.key !== room.other && inRoom.has(point.device.id));

  const textOptions = { speeds: showSpeeds, load: showLoad, downText: t('map_link_down') };
  const labels = rect
    ? placeLabels(lines.filter(l => lineOpacity(l) === 1).map(l => ({ ...l, text: lineText(l, textOptions) })).filter(l => l.text), key => {
        const p = pointByKey.get(key);
        return p ? toScreen(p) : null;
      })
    : [];
  const hasIndirect = lines.some(l => l.via);
  const hasDown     = lines.some(l => l.down);
  const hasPartial  = lines.some(l => l.partial);
  // הטקסט שמוצג בריחוף על קו
  const lineTitle = (line) => {
    if (line.stack) return t('map_stack_link');
    if (line.via) return `${line.down ? `${t('map_link_down')} · ` : ''}${t('map_via')}: ${line.via.map(nameOf).join(' ← ')}`;
    if (line.down) return t('map_link_down');
    const data = `${line.label} · ↓ ${formatBps(line.inBps)} · ↑ ${formatBps(line.outBps)} · ${line.util}%`;
    return line.partial ? `${t('map_link_partial', { down: line.downCount, total: line.count })} · ${data}` : data;
  };
  const tip = tooltip && pointByKey.get(tooltip.key);
  const tipData = tip && (devices.find(d => d.id === tip.device.id) || tip.device);

  const toolButton = { color: '#fff' };
  const panel = { background: 'rgba(15, 23, 42, 0.92)', border: '1px solid #334155' };

  return (
    // ממלא את כל הגובה שנשאר מתחת לבאנרים, ובמסך מלא את כל המסך
    <div ref={pageRef} style={{ padding: fullscreen ? 0 : '12px 16px', flex: 1, minHeight: fullscreen ? 0 : 420, background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: fullscreen ? 'none' : 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>🗺️ {t('map_title')}</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          {isAdmin && (
            <>
              <button
                onClick={() => { setEditMode(m => !m); setActive(null); }}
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
            border:       fullscreen ? 'none' : '1px solid var(--border)',
            borderRadius: fullscreen ? 0 : 12,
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

          {/* קווים בין מתגים. קו כהה מתחת לצבע, כדי שייראה גם על תמונה בהירה */}
          {rect && (
            <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
              {lines.map(line => {
                const from = pointByKey.get(line.a);
                const to   = pointByKey.get(line.b);
                if (!from || !to) return null;
                const a = toScreen(from);
                const b = toScreen(to);
                const width = line.stack ? 2 : (line.width || 1) + 1;
                const color = line.stack ? '#e2e8f0' : (line.color || '#22c55e');
                const dash  = line.stack ? '2 5' : line.via ? '8 6' : line.down || line.partial ? '5 7' : undefined;
                return (
                  <g key={line.key} opacity={lineOpacity(line)}>
                    <title>{lineTitle(line)}</title>
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#0f172a" strokeOpacity={0.75} strokeWidth={width + 2.5} strokeDasharray={dash} strokeLinecap="round" />
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={width} strokeDasharray={dash} strokeLinecap="round" />
                    {/* אזור ריחוף רחב, כדי שיהיה קל לעמוד על קו דק */}
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={12} style={{ pointerEvents: 'stroke' }} />
                  </g>
                );
              })}
              {labels.map(l => (
                <g key={l.key} direction="ltr">
                  <rect x={l.x - l.w / 2} y={l.y - l.h / 2} width={l.w} height={l.h} rx={4} fill={l.fault ? '#7f1d1d' : '#0f172a'} fillOpacity={0.92} stroke={l.fault ? '#ef4444' : '#475569'} />
                  <text x={l.x} y={l.y} fill="#f8fafc" fontSize={10} fontWeight={700} textAnchor="middle" dominantBaseline="central">{l.text}</text>
                </g>
              ))}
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

          {/* נקודה לכל מתג, בגודל קבוע. הפרטים מוצגים במעבר עכבר */}
          {rect && points.map(point => {
            const { device, unit } = point;
            const at    = toScreen(point);
            const down  = device.status === 'down';
            const name  = deviceLabel(device);
            const where = roomOf(point);
            const full  = unit ? `${name} · ${where || `${t('map_unit')} ${unit}`}` : name;
            const only  = !!onlyHere?.has(device.id);
            const size  = down || unit ? 18 : 14;
            const isOn  = active === point.key;
            return (
              <div
                key={point.key}
                onPointerLeave={hidePoint}
                style={{
                  position:  'absolute',
                  left:      at.x,
                  top:       at.y,
                  transform: 'translate(-50%, -50%)',
                  zIndex:    isOn ? 4 : down ? 3 : 2,
                  opacity:   pointDimmed(point) ? 0.35 : 1,
                }}
              >
                <button
                  type="button"
                  aria-label={`${full}, ${device.ip}${down ? `, ${t('map_marker_down')}` : ''}`}
                  onPointerDown={e => startMarker(e, point)}
                  onPointerEnter={e => showPoint(point, e.clientX, e.clientY)}
                  onClick={() => !editMode && navigate(`/devices/${device.id}`)}
                  onKeyDown={e => onMarkerKey(e, point)}
                  onFocus={e => { const r = e.currentTarget.getBoundingClientRect(); showPoint(point, r.right, r.top + 30); }}
                  onBlur={hidePoint}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    width: 26, height: 26, padding: 0, border: 'none', background: 'transparent', borderRadius: '50%',
                    cursor: editMode && isAdmin ? 'grab' : 'pointer',
                  }}
                >
                  <span aria-hidden="true" style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    width: isOn ? size + 3 : size, height: isOn ? size + 3 : size, borderRadius: '50%',
                    background: STATUS_COLOR[device.status] || '#64748b',
                    border: '2px solid #fff',
                    boxShadow: [
                      down && '0 0 0 4px rgba(239, 68, 68, 0.5)',
                      only && `0 0 0 ${down ? 7 : 4}px #fbbf24`,
                      '0 1px 5px rgba(0, 0, 0, 0.8)',
                    ].filter(Boolean).join(', '),
                    color: '#fff', fontSize: 10, fontWeight: 800, lineHeight: 1,
                  }}>{down ? '!' : unit}</span>
                </button>

                {(showNames || where) && (
                  <div dir="auto" style={{
                    position: 'absolute', top: 23, left: '50%', transform: 'translateX(-50%)',
                    whiteSpace: 'nowrap', padding: '1px 6px', borderRadius: 6, fontSize: 10, color: '#fff',
                    pointerEvents: 'none', ...panel,
                  }}>{showNames ? (unit ? `${name} ${where || unit}` : name) : where}</div>
                )}

                {/* Remove button in edit mode */}
                {editMode && isAdmin && isOn && (
                  <button
                    type="button"
                    aria-label={`${t('map_remove')} ${name}`}
                    title={`${t('map_remove')} ${name}`}
                    onPointerDown={e => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); removeFromMap(device.id); }}
                    style={{
                      position: 'absolute', top: -12, left: -12, width: 20, height: 20, padding: 0,
                      background: '#dc2626', border: '1px solid #fff', borderRadius: '50%',
                      cursor: 'pointer', color: '#fff', fontSize: 12, lineHeight: '18px',
                    }}
                  >×</button>
                )}
              </div>
            );
          })}

          {/* סרגלים עליונים: זום ותצוגה, והדגשה לפי חדר. במסך צר הם נשברים לשתי שורות */}
          <div style={{
            position: 'absolute', top: 10, left: 10, right: 10, zIndex: 5, direction: 'ltr', pointerEvents: 'none',
            display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 8,
          }}>
          <div
            onPointerDown={e => e.stopPropagation()}
            style={{
              cursor: 'default', pointerEvents: 'auto',
              display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 4, borderRadius: 10, ...panel,
            }}
          >
            <button type="button" className="nm-btn nm-btn-ghost" style={{ ...toolButton, minWidth: 34 }} aria-label={t('map_zoom_out')} title={t('map_zoom_out')} onClick={() => zoomAt(0.8)}>−</button>
            <span style={{ color: '#cbd5e1', fontSize: 12, minWidth: 42, textAlign: 'center' }}>{Math.round((shown?.zoom ?? 1) * 100)}%</span>
            <button type="button" className="nm-btn nm-btn-ghost" style={{ ...toolButton, minWidth: 34 }} aria-label={t('map_zoom_in')} title={t('map_zoom_in')} onClick={() => zoomAt(1.25)}>+</button>
            <button type="button" className="nm-btn nm-btn-ghost" style={toolButton} onClick={fitAll}>{t('map_fit')}</button>
            {document.fullscreenEnabled && (
              <button type="button" className={`nm-btn ${fullscreen ? 'nm-btn-primary' : 'nm-btn-ghost'}`} style={toolButton} aria-pressed={fullscreen} onClick={toggleFullscreen}>
                {t(fullscreen ? 'map_fullscreen_exit' : 'map_fullscreen')}
              </button>
            )}
            <button type="button" className="nm-btn nm-btn-ghost" style={toolButton} onClick={focusSwitches} disabled={points.length === 0}>{t('map_focus')}</button>
            <button type="button" className={`nm-btn ${showNames ? 'nm-btn-primary' : 'nm-btn-ghost'}`} style={toolButton} aria-pressed={showNames} onClick={() => setShowNames(v => !v)}>{t('map_names')}</button>
            <button type="button" className={`nm-btn ${showSpeeds ? 'nm-btn-primary' : 'nm-btn-ghost'}`} style={toolButton} aria-pressed={showSpeeds} onClick={() => setShowSpeeds(v => !v)}>{t('map_speeds')}</button>
            <button type="button" className={`nm-btn ${showLoad ? 'nm-btn-primary' : 'nm-btn-ghost'}`} style={toolButton} aria-pressed={showLoad} onClick={() => setShowLoad(v => !v)}>{t('map_load')}</button>
          </div>

          {/* הדגשה לפי חדר */}
          {rooms.length > 0 && (
            <div
              role="group"
              aria-label={t('map_highlight')}
              onPointerDown={e => e.stopPropagation()}
              style={{
                marginLeft: 'auto', cursor: 'default', pointerEvents: 'auto',
                direction: document.documentElement.dir || 'rtl',
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 4, borderRadius: 10, ...panel,
              }}
            >
              <span style={{ color: '#cbd5e1', fontSize: 12, padding: '0 6px' }}>{t('map_highlight')}</span>
              {[{ key: null, label: t('map_highlight_all') }, ...rooms].map(r => {
                const on = (room?.key ?? null) === r.key;
                return (
                  <button key={r.key ?? 'all'} type="button" dir="auto" className={`nm-btn ${on ? 'nm-btn-primary' : 'nm-btn-ghost'}`}
                    style={toolButton} aria-pressed={on} onClick={() => setFocus(r.key)}>{r.label}</button>
                );
              })}
              {room && (
                <div aria-live="polite" style={{ color: '#e2e8f0', fontSize: 11, padding: '2px 6px' }}>
                  {t('map_highlight_sum', { total: inRoom.size, only: onlyHere.size })}
                </div>
              )}
            </div>
          )}
          </div>

          {/* מקרא */}
          {lines.length > 0 && (
            <div style={{
              position: 'absolute', bottom: 10, left: 10, zIndex: 5, display: 'flex', gap: 12, flexWrap: 'wrap', maxWidth: 'calc(100% - 40px)',
              padding: '5px 10px', borderRadius: 8, fontSize: 11, color: '#e2e8f0', ...panel,
            }}>
              {LEGEND.map(([color, key]) => (
                <span key={key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span aria-hidden="true" style={{ width: 16, height: 3, borderRadius: 2, background: color }} />
                  {t(key)}
                </span>
              ))}
              {[hasDown && ['#ef4444', 'map_legend_down'], hasPartial && ['#f97316', 'map_legend_partial']].filter(Boolean).map(([color, key]) => (
                <span key={key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span aria-hidden="true" style={{ width: 18, borderTop: `3px dashed ${color}` }} />
                  {t(key)}
                </span>
              ))}
              {room && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', border: '3px solid #fbbf24' }} />
                  {t('map_only_here')}
                </span>
              )}
              {hasIndirect && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span aria-hidden="true" style={{ width: 18, borderTop: '3px dashed #e2e8f0' }} />
                  {t('map_indirect')}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Sidebar (edit mode) */}
        {editMode && isAdmin && (unplaced.length > 0 || stacks.length > 0) && (
          <div style={{
            width:       230,
            background:  'var(--bg-card)',
            border:      '1px solid var(--border)',
            borderRadius: 12,
            padding:     12,
            overflowY:   'auto',
          }}>
            {stacks.length > 0 && (
              <>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'var(--text-muted)' }}>{t('map_split_title')}</div>
                {stacks.map(d => (
                  <Fragment key={d.id}>
                    <SideRow title={deviceLabel(d)} sub={t('map_units', { count: d.stack_members })}>
                      <button className="nm-btn nm-btn-ghost" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => toggleSplit(d)}>
                        {d.map_x2 == null ? t('map_split') : t('map_unsplit')}
                      </button>
                    </SideRow>
                    {d.map_x2 != null && [['map_room', 1], ['map_room2', 2]].map(([field, unit]) => (
                      <input
                        key={field}
                        className="nm-input"
                        dir="auto"
                        maxLength={24}
                        defaultValue={d[field] || ''}
                        placeholder={t('map_room_placeholder', { unit })}
                        aria-label={`${t('map_room_placeholder', { unit })}: ${deviceLabel(d)}`}
                        onBlur={e => saveRoom(d, field, e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                        style={{ width: '100%', marginBottom: 6, fontSize: 12, padding: '4px 8px' }}
                      />
                    ))}
                  </Fragment>
                ))}
              </>
            )}
            {unplaced.length > 0 && (
              <>
                <div style={{ fontSize: 12, fontWeight: 700, margin: '10px 0 8px', color: 'var(--text-muted)' }}>
                  {t('unplaced_devices', { count: unplaced.length })}
                </div>
                {unplaced.map(d => (
                  <SideRow key={d.id} title={deviceLabel(d)} sub={d.ip}>
                    <button className="nm-btn nm-btn-primary" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => placeDevice(d)}>+</button>
                  </SideRow>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {/* Tooltip */}
      {tip && (
        <div role="tooltip" style={{
          position:   'fixed',
          left:       Math.min(tooltip.x + 14, window.innerWidth - 230),
          top:        Math.max(8, tooltip.y - 40),
          background: 'var(--bg-card)',
          border:     '1px solid var(--border)',
          borderRadius: 8,
          padding:    '8px 12px',
          fontSize:   12,
          zIndex:     1000,
          pointerEvents: 'none',
          boxShadow:  '0 4px 16px rgba(0,0,0,0.3)',
        }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            {deviceLabel(tip.device)}{tip.unit ? ` · ${roomOf(tip) || `${t('map_unit')} ${tip.unit}`}` : ''}
          </div>
          <div style={{ color: 'var(--text-muted)' }}>{tip.device.ip}</div>
          <div>↓ {formatBps(tipData.total_in_bps)}</div>
          <div>↑ {formatBps(tipData.total_out_bps)}</div>
          {!editMode && <div style={{ color: 'var(--accent)', marginTop: 4 }}>{t('click_for_details')}</div>}
        </div>
      )}

      <div style={{ display: fullscreen ? 'none' : 'block', marginTop: 6, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
        {editMode ? `✏️ ${t('map_edit_hint')}` : t('map_view_hint')}
      </div>
    </div>
  );
}

function SideRow({ title, sub, children }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
      padding: '6px 8px', background: 'var(--bg-secondary)', borderRadius: 6, marginBottom: 6, fontSize: 12,
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</div>
        <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>{sub}</div>
      </div>
      {children}
    </div>
  );
}
