// NeighborsPage — שכנים: הקשרים בין המתגים המנוטרים (LLDP), והרשתות (VLAN) שעוברות בכל קשר.
// הנתונים מגיעים מ-GET /api/neighbors (ראה backend/services/neighbors.js).
import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';

const OK_COLOR   = '#10b981'; // VLAN בשני הצדדים
const WARN_COLOR = '#f59e0b'; // VLAN בצד אחד בלבד

function Mono({ children }) {
  return <span dir="ltr" style={{ fontFamily: 'monospace', unicodeBidi: 'isolate', wordBreak: 'break-all' }}>{children}</span>;
}

function fmtTime(ts) {
  return ts ? new Date(ts * 1000).toLocaleString() : '—';
}

function Chip({ vlan, color, title, highlight }) {
  return (
    <span title={title} style={{
      display: 'inline-block', margin: '0 4px 4px 0', padding: '1px 8px', borderRadius: 10,
      fontSize: 12, fontFamily: 'monospace', color: '#fff', background: color,
      outline: highlight ? '2px solid var(--text)' : 'none', outlineOffset: 1,
    }}>{vlan}</span>
  );
}

// צד אחד של הקשר: המתג (עם קישור לדף המתג), והפורט שלו
function EndBox({ end }) {
  const { t } = useTranslation();
  return (
    <div style={{ minWidth: 0 }}>
      <Link to={`/devices/${end.device_id}`} style={{ color: 'var(--accent)', textDecoration: 'none', fontWeight: 600, wordBreak: 'break-word' }}>
        {end.device_name}
      </Link>
      <div style={{ fontSize: 13, marginTop: 2 }}>
        {end.port_matched && end.port_index != null
          ? <Link to={`/devices/${end.device_id}?port=${end.port_index}`} style={{ color: 'var(--accent)', textDecoration: 'none' }}><Mono>{end.port_name}</Mono></Link>
          : <Mono>{end.port_name || '—'}</Mono>}
      </div>
      {end.port_alias && <div style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-word' }}>{end.port_alias}</div>}
      {!end.port_matched && <div style={{ fontSize: 11, color: WARN_COLOR }}>{t('neighbors_port_unmatched')}</div>}
    </div>
  );
}

// ה-VLANים של קשר: משותפים לשני הצדדים בירוק, וכאלה שמופיעים בצד אחד בלבד בכתום
function VlanChips({ link, vlanFilter }) {
  const { t } = useTranslation();
  const split = link.vlan_split;
  if (!split) return <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('neighbors_no_compare')}</span>;

  const chips = [
    ...split.both.map(v => ({ vlan: v, color: OK_COLOR, title: t('neighbors_vlan_both') })),
    ...split.only_a.map(v => ({ vlan: v, color: WARN_COLOR, title: t('neighbors_vlan_only', { name: link.a.device_name }) })),
    ...split.only_b.map(v => ({ vlan: v, color: WARN_COLOR, title: t('neighbors_vlan_only', { name: link.b.device_name }) })),
  ].sort((x, y) => x.vlan - y.vlan);

  if (chips.length === 0) return <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('neighbors_vlan_none')}</span>;

  return (
    <div>
      {chips.map(c => (
        <Chip key={c.vlan} vlan={c.vlan} color={c.color} title={c.title} highlight={c.vlan === vlanFilter} />
      ))}
    </div>
  );
}

export default function NeighborsPage() {
  const { t } = useTranslation();
  const [data,     setData]     = useState(null);
  const [vlanText, setVlanText] = useState('');
  const [loading,  setLoading]  = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api.get('/neighbors')
      .then(r => setData(r.data))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const digits = vlanText.trim();
  const vlanFilter = /^\d{1,4}$/.test(digits) ? Number(digits) : null;
  const links = data?.links || [];
  // חיפוש VLAN מציג את הקשרים שבהם ה-VLAN מופיע בצד אחד לפחות
  const shown = vlanFilter == null
    ? links
    : links.filter(l => l.vlan_split && [...l.vlan_split.both, ...l.vlan_split.only_a, ...l.vlan_split.only_b].includes(vlanFilter));

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>🔗 {t('neighbors')}</h1>
        <button className="nm-btn nm-btn-ghost" onClick={load} disabled={loading}>{t('neighbors_refresh')}</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>{t('neighbors_intro')}</div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <input className="nm-input" dir="ltr" inputMode="numeric" placeholder={t('neighbors_search')}
               value={vlanText} onChange={e => setVlanText(e.target.value)} style={{ maxWidth: 220 }} />
        {data && (
          <span style={{ fontSize: 13 }}>
            {t('neighbors_count', { links: data.summary.links, mismatch: data.summary.mismatch, unchecked: data.summary.unchecked })}
          </span>
        )}
        {data && vlanFilter != null && (
          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            {t('neighbors_shown', { shown: shown.length, total: links.length })}
          </span>
        )}
      </div>

      {data && (
        <div style={{ display: 'flex', gap: 14, fontSize: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: OK_COLOR, display: 'inline-block' }} />
            {t('neighbors_legend_both')}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: WARN_COLOR, display: 'inline-block' }} />
            {t('neighbors_legend_only')}
          </span>
        </div>
      )}

      {data && links.length === 0 && (
        <div className="nm-card" style={{ fontSize: 13 }}>{t('neighbors_none')}</div>
      )}
      {data && links.length > 0 && shown.length === 0 && (
        <div className="nm-card" style={{ fontSize: 13 }}>{t('neighbors_none_vlan', { vlan: vlanFilter })}</div>
      )}

      {shown.map(l => (
        <div key={l.id} className="nm-card"
             style={{ marginBottom: 10, padding: 12, borderInlineStart: `4px solid ${l.mismatch ? WARN_COLOR : 'transparent'}` }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', gap: 12, alignItems: 'center' }}>
            <EndBox end={l.a} />
            <span style={{ color: 'var(--text-muted)' }}>↔</span>
            <EndBox end={l.b} />
          </div>
          <div style={{ marginTop: 10 }}>
            <VlanChips link={l} vlanFilter={vlanFilter} />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
            {t('neighbors_col_seen')}: {fmtTime(l.last_seen)}
          </div>
        </div>
      ))}
    </div>
  );
}
