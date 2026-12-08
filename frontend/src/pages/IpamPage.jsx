// IpamPage — כתובות IP: אילו כתובות פנויות בכל רשת, אילו בשימוש, ואילו היו בשימוש בעבר.
// המצב מגיע מטבלאות ה-ARP של המתגים ומסריקת ping (ראה backend/services/ipam.js).
import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import Modal from '../components/ui/Modal';

const STATUS = {
  free:   { color: '#10b981' },
  active: { color: '#ef4444' },
  past:   { color: '#f59e0b' },
  device: { color: '#8b5cf6' },
};
const FILTERS = ['all', 'free', 'active', 'past'];
const lbl = { display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 };

function fmtTime(ts) {
  return ts ? new Date(ts * 1000).toLocaleString() : '—';
}

function Mono({ children }) {
  return <span dir="ltr" style={{ fontFamily: 'monospace', unicodeBidi: 'isolate' }}>{children}</span>;
}

// פס קטן שמראה את החלוקה בין פנויות, בשימוש והיו בשימוש
function CountsBar({ counts }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return (
    <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', background: 'var(--border)' }}>
      {['active', 'device', 'past', 'free'].map(k => counts[k] > 0 && (
        <div key={k} style={{ width: `${(counts[k] / total) * 100}%`, background: STATUS[k].color }} />
      ))}
    </div>
  );
}

function SubnetModal({ open, onClose, initial, onSaved }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(initial
      ? { cidr: initial.cidr, name: initial.name || '', vlan: initial.vlan || '', description: initial.description || '', scan_daily: !!initial.scan_daily }
      : { cidr: '', name: '', vlan: '', description: '', scan_daily: true });
  }, [open, initial]);

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      let newId = null;
      if (initial) await api.put(`/ipam/subnets/${initial.id}`, form);
      else         newId = (await api.post('/ipam/subnets', form)).data.id;
      onSaved(newId);
      onClose();
    } catch (err) {
      alert(err.response?.data?.error || t('error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={initial ? t('ipam_edit_subnet') : t('ipam_add_subnet')}>
      <form onSubmit={submit}>
        <div style={{ marginBottom: 12 }}>
          <label style={lbl}>{t('ipam_cidr')}</label>
          <input className="nm-input" dir="ltr" required disabled={!!initial} placeholder="172.19.4.0/24"
                 value={form.cidr || ''} onChange={set('cidr')} />
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{t('ipam_cidr_hint')}</div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={lbl}>{t('ipam_name')}</label>
          <input className="nm-input" maxLength={200} value={form.name || ''} onChange={set('name')} />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={lbl}>VLAN</label>
          <input className="nm-input" dir="ltr" maxLength={200} value={form.vlan || ''} onChange={set('vlan')} />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={lbl}>{t('ipam_description')}</label>
          <input className="nm-input" maxLength={200} value={form.description || ''} onChange={set('description')} />
        </div>
        <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" id="scan-daily-cb" checked={!!form.scan_daily} onChange={set('scan_daily')} />
          <label htmlFor="scan-daily-cb" style={{ fontSize: 13 }}>{t('ipam_scan_daily')}</label>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="nm-btn nm-btn-ghost" onClick={onClose}>{t('cancel')}</button>
          <button type="submit" className="nm-btn nm-btn-primary" disabled={saving}>{t('save')}</button>
        </div>
      </form>
    </Modal>
  );
}

// פרטי כתובת אחת, ואיפה היא נראתה (מתג ופורט, מחיפוש ה-endpoint הקיים)
function AddressDetails({ a, activeDays }) {
  const { t } = useTranslation();
  const [where, setWhere] = useState(null);

  useEffect(() => {
    setWhere(null);
    if (!a || a.status === 'free' || a.status === 'device') return;
    let alive = true;
    api.get(`/search?q=${encodeURIComponent(a.ip)}`)
      .then(r => {
        if (!alive) return;
        const m = r.data.find(x => x.type === 'mac' && (x.ip_address === a.ip || x.mac_address === a.mac));
        setWhere(m || false);
      })
      .catch(() => alive && setWhere(false));
    return () => { alive = false; };
  }, [a?.ip, a?.status]);

  if (!a) return <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{t('ipam_pick_address')}</div>;

  const row = (label, value) => (
    <div style={{ display: 'flex', gap: 8, fontSize: 13, padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
      <span style={{ color: 'var(--text-muted)', minWidth: 110 }}>{label}</span>
      <span>{value ?? '—'}</span>
    </div>
  );
  const port = where && (where.phys_if_index ?? where.if_index);

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <span style={{ fontSize: 18, fontWeight: 700 }}><Mono>{a.ip}</Mono></span>
        <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 10, color: '#fff', background: STATUS[a.status].color }}>
          {t(`ipam_status_${a.status}`, { days: activeDays })}
        </span>
        <button className="nm-btn nm-btn-ghost" style={{ fontSize: 12, padding: '2px 8px' }}
                onClick={() => navigator.clipboard?.writeText(a.ip)}>
          {t('ipam_copy')}
        </button>
      </div>
      {a.status === 'free' && <div style={{ fontSize: 13 }}>{t('ipam_free_explain')}</div>}
      {a.status === 'device' && (
        <div style={{ fontSize: 13 }}>
          {t('ipam_device_explain')}{' '}
          <Link to={`/devices/${a.device_id}`} style={{ color: 'var(--accent)' }}>{a.device_name}</Link>
        </div>
      )}
      {(a.status === 'active' || a.status === 'past') && (
        <>
          {row(t('ipam_hostname'), a.hostname ? <Mono>{a.hostname}</Mono> : null)}
          {row('MAC', a.mac ? <Mono>{a.mac}</Mono> : null)}
          {row(t('ipam_last_seen'), fmtTime(a.last_seen))}
          {row(t('ipam_first_seen'), fmtTime(a.first_seen))}
          {row(t('ipam_source'), a.source ? t(`ipam_source_${a.source}`) : null)}
          {row(t('ipam_last_ping'), fmtTime(a.last_ping_at))}
          {row(t('ipam_where'), where === null ? '…' : where === false ? t('ipam_where_unknown') : (
            <Link to={port != null ? `/devices/${where.device_id}?port=${port}` : `/devices/${where.device_id}`}
                  style={{ color: 'var(--accent)', textDecoration: 'none' }}>
              {where.device_name}{port != null && ` · ${where.if_alias || where.if_name || where.if_descr || `${t('port_label')} ${port}`}`}
            </Link>
          ))}
          {a.status === 'past' && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>{t('ipam_past_explain', { days: activeDays })}</div>
          )}
        </>
      )}
    </div>
  );
}

export default function IpamPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [subnets,  setSubnets]  = useState([]);
  const [selId,    setSelId]    = useState(null);
  const [detail,   setDetail]   = useState(null);
  const [filter,   setFilter]   = useState('all');
  const [selIp,    setSelIp]    = useState(null);
  const [modal,    setModal]    = useState({ open: false, initial: null });
  const [scanning, setScanning] = useState(false);
  const [scanMsg,  setScanMsg]  = useState('');

  const loadSubnets = useCallback(() => {
    api.get('/ipam/subnets')
      .then(r => {
        setSubnets(r.data);
        setSelId(id => (id && r.data.some(s => s.id === id)) ? id : (r.data[0]?.id ?? null));
      })
      .catch(console.error);
  }, []);

  const loadDetail = useCallback((id) => {
    if (!id) { setDetail(null); return; }
    api.get(`/ipam/subnets/${id}`).then(r => setDetail(r.data)).catch(console.error);
  }, []);

  useEffect(() => { loadSubnets(); }, [loadSubnets]);
  useEffect(() => { loadDetail(selId); setSelIp(null); setScanMsg(''); }, [selId, loadDetail]);

  // id: רשת חדשה נסרקת מיד אחרי השמירה, עוד לפני שהיא נבחרה ב-state
  async function scanNow(id = selId) {
    setScanning(true);
    setScanMsg('');
    try {
      const r = await api.post(`/ipam/subnets/${id}/scan`, {}, { timeout: 120000 });
      setScanMsg(t('ipam_scan_done', { alive: r.data.alive, scanned: r.data.scanned }));
      loadSubnets();
      loadDetail(id);
    } catch (err) {
      alert(err.response?.data?.error || t('error'));
    } finally {
      setScanning(false);
    }
  }

  async function removeSubnet(s) {
    if (!window.confirm(t('ipam_delete_confirm', { cidr: s.cidr }))) return;
    try {
      await api.delete(`/ipam/subnets/${s.id}`);
      loadSubnets();
    } catch (err) {
      alert(err.response?.data?.error || t('error'));
    }
  }

  const sub = detail?.subnet;
  const addresses = detail?.addresses || [];
  // לפני הסריקה הראשונה "פנויה" מבוססת רק על ARP, ולכן לא מציעים כתובת
  const nextFree = sub?.last_scan_at ? addresses.find(a => a.status === 'free') : null;
  const selAddr = addresses.find(a => a.ip === selIp) || null;
  // רשת גדולה מ-/24 מחולקת לבלוקים של 256, כדי שקל למצוא כתובת
  const blocks = [];
  for (const a of addresses) {
    const key = a.ip.split('.').slice(0, 3).join('.');
    if (!blocks.length || blocks[blocks.length - 1].key !== key) blocks.push({ key, items: [] });
    blocks[blocks.length - 1].items.push(a);
  }

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>🌐 {t('ipam')}</h1>
        {isAdmin && (
          <button className="nm-btn nm-btn-primary" onClick={() => setModal({ open: true, initial: null })}>
            + {t('ipam_add_subnet')}
          </button>
        )}
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>{t('ipam_intro', { days: 7 })}</div>

      {subnets.length === 0 ? (
        <div className="nm-card" style={{ fontSize: 13 }}>{isAdmin ? t('ipam_empty_admin') : t('ipam_empty')}</div>
      ) : (
        <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {/* רשימת הרשתות */}
          <div style={{ flex: '0 0 250px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 220 }}>
            {subnets.map(s => (
              <div key={s.id} className="nm-card" onClick={() => setSelId(s.id)}
                   style={{ cursor: 'pointer', padding: 12, border: `1.5px solid ${s.id === selId ? 'var(--accent)' : 'var(--border)'}` }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{s.name || <Mono>{s.cidr}</Mono>}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 8px' }}>
                  <Mono>{s.cidr}</Mono>{s.vlan && <> · VLAN <Mono>{s.vlan}</Mono></>}
                </div>
                <CountsBar counts={s.counts} />
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                  {t('ipam_counts_short', { free: s.counts.free, used: s.counts.active + s.counts.device, past: s.counts.past })}
                </div>
              </div>
            ))}
          </div>

          {/* הרשת שנבחרה */}
          {sub && (
            <div style={{ flex: '1 1 520px', minWidth: 0 }}>
              <div className="nm-card" style={{ marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{sub.name || <Mono>{sub.cidr}</Mono>}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    <Mono>{sub.cidr}</Mono>{sub.vlan && <> · VLAN <Mono>{sub.vlan}</Mono></>}
                  </div>
                  {isAdmin && (
                    <div style={{ marginInlineStart: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button className="nm-btn nm-btn-primary" disabled={scanning} onClick={() => scanNow()}>
                        {scanning ? t('ipam_scanning') : `📡 ${t('ipam_scan_now')}`}
                      </button>
                      <button className="nm-btn nm-btn-ghost" onClick={() => setModal({ open: true, initial: sub })}>✏️ {t('edit')}</button>
                      <button className="nm-btn nm-btn-ghost" onClick={() => removeSubnet(sub)}>🗑 {t('delete')}</button>
                    </div>
                  )}
                </div>
                {sub.description && <div style={{ fontSize: 13, marginBottom: 6 }}>{sub.description}</div>}
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {sub.last_scan_at
                    ? t('ipam_last_scan', { time: fmtTime(sub.last_scan_at), alive: sub.last_scan_alive })
                    : t('ipam_never_scanned')}
                  {' · '}{sub.scan_daily ? t('ipam_daily_on') : t('ipam_daily_off')}
                </div>
                {!sub.last_scan_at && !scanning && (
                  <div style={{ fontSize: 13, marginTop: 6, color: STATUS.past.color }}>⚠ {t('ipam_unscanned_warn')}</div>
                )}
                {scanMsg && <div style={{ fontSize: 13, marginTop: 6, color: STATUS.free.color }}>{scanMsg}</div>}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12, alignItems: 'center' }}>
                  {FILTERS.map(f => {
                    const n = f === 'all' ? addresses.length
                            : f === 'active' ? detail.counts.active + detail.counts.device
                            : detail.counts[f];
                    return (
                      <button key={f} className="nm-btn nm-btn-ghost" onClick={() => setFilter(f)}
                              style={{ fontSize: 12, padding: '4px 10px',
                                       borderColor: filter === f ? (STATUS[f]?.color || 'var(--accent)') : undefined,
                                       color: filter === f ? (STATUS[f]?.color || 'var(--accent)') : undefined }}>
                        {t(`ipam_filter_${f}`)} ({n})
                      </button>
                    );
                  })}
                  {nextFree && (
                    <span style={{ fontSize: 13, marginInlineStart: 'auto' }}>
                      {t('ipam_next_free')}{' '}
                      <button className="nm-btn nm-btn-ghost" style={{ fontSize: 13, padding: '2px 8px', color: STATUS.free.color }}
                              onClick={() => { setSelIp(nextFree.ip); navigator.clipboard?.writeText(nextFree.ip); }}
                              title={t('ipam_copy')}>
                        <Mono>{nextFree.ip}</Mono>
                      </button>
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                {/* מפת הכתובות */}
                <div className="nm-card" style={{ flex: '1 1 420px', minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, marginBottom: 10 }}>
                    {['free', 'active', 'past', 'device'].map(k => (
                      <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 2, background: STATUS[k].color, display: 'inline-block' }} />
                        {t(`ipam_status_${k}`, { days: detail.activeDays })}
                      </span>
                    ))}
                  </div>
                  {blocks.map(b => (
                    <div key={b.key} style={{ marginBottom: 12 }}>
                      {blocks.length > 1 && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}><Mono>{b.key}.x</Mono></div>}
                      <div dir="ltr" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(34px, 1fr))', gap: 3 }}>
                        {b.items.map(a => {
                          const c = STATUS[a.status].color;
                          const dim = filter !== 'all' && !(a.status === filter || (filter === 'active' && a.status === 'device'));
                          const on = a.ip === selIp;
                          return (
                            <button key={a.ip} onClick={() => setSelIp(a.ip)}
                                    title={`${a.ip} · ${t(`ipam_status_${a.status}`, { days: detail.activeDays })}${a.hostname ? ` · ${a.hostname}` : ''}`}
                                    style={{
                                      fontSize: 11, fontFamily: 'monospace', padding: '5px 0', borderRadius: 4, cursor: 'pointer',
                                      border: `1.5px solid ${on ? 'var(--text)' : c}`,
                                      background: a.status === 'free' ? 'transparent' : `${c}${on ? 'cc' : '55'}`,
                                      color: a.status === 'free' ? c : 'var(--text)',
                                      opacity: dim ? 0.18 : 1,
                                    }}>
                              {a.ip.split('.')[3]}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* פרטי הכתובת שנבחרה */}
                <div className="nm-card" style={{ flex: '0 1 320px', minWidth: 260 }}>
                  <AddressDetails a={selAddr} activeDays={detail.activeDays} />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <SubnetModal
        open={modal.open} initial={modal.initial}
        onClose={() => setModal({ open: false, initial: null })}
        onSaved={(newId) => {
          loadSubnets();
          // רשת חדשה: בוחרים אותה וסורקים מיד, כדי שמכשירים שלא מופיעים ב-ARP לא יוצגו כפנויים
          if (newId) { setSelId(newId); scanNow(newId); }
          else if (selId) loadDetail(selId);
        }}
      />
    </div>
  );
}
