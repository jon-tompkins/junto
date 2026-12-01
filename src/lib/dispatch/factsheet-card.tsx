import { ImageResponse } from 'next/og';
import { getSupabase } from '@/lib/db/client';
import { buildFactsheet, trim, type Factsheet } from './factsheet';

// One-page fact sheet image for a dispatch run (1080x1350, portrait: X + mobile friendly).
export const SHEET_W = 1080;
export const SHEET_H = 1350;

const BRASS = '#B08D57', PARCH = '#F5EFE0', DIM = 'rgba(245,239,224,0.6)';

export async function loadRun(runId: string) {
  const { data } = await getSupabase()
    .from('newsletter_runs')
    .select('id, subject, content, tickers, generated_at, newsletter_id, newsletters_v2!inner(name, is_public)')
    .eq('id', runId)
    .maybeSingle();
  if (!data) return null;
  const nl = (data as any).newsletters_v2;
  return { ...(data as any), name: nl?.name as string, isPublic: !!nl?.is_public };
}

export function renderFactsheet(f: Factsheet, meta: { name: string; date: string; url: string }) {
  const hs = f.headline.length > 95 ? 46 : f.headline.length > 70 ? 52 : 60;
  const movers = f.movers.slice(0, 3);
  const stance = [
    { label: 'BULL CASE', color: '#3ddc84', text: f.bull },
    { label: 'BEAR CASE', color: '#ff5a5f', text: f.bear },
    { label: 'WATCH', color: BRASS, text: f.watch },
  ].filter((x) => x.text);

  return new ImageResponse(
    (
      <div style={{ width: SHEET_W, height: SHEET_H, display: 'flex', flexDirection: 'column', position: 'relative', background: '#080604', color: PARCH, fontFamily: 'Arial, sans-serif', padding: '56px 60px' }}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', background: 'radial-gradient(circle at top right, rgba(176,141,87,0.18), transparent 38%), linear-gradient(160deg, #080604 0%, #141210 60%, #1c1a17 100%)' }} />
        <div style={{ position: 'absolute', inset: 22, border: '1px solid rgba(176,141,87,0.32)', borderRadius: 10, display: 'flex' }} />

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 20, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'rgba(176,141,87,0.8)' }}>
          <span>myjunto · {meta.name}</span>
          <span>{meta.date}</span>
        </div>

        <div style={{ display: 'flex', marginTop: 34, flexShrink: 0, fontSize: hs, fontWeight: 700, lineHeight: 1.08, letterSpacing: '-0.02em' }}>
          {trim(f.headline, 140)}
        </div>

        {f.takeaway && (
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 30, flexShrink: 0, padding: '22px 26px', background: 'rgba(176,141,87,0.10)', borderLeft: `5px solid ${BRASS}` }}>
            <div style={{ display: 'flex', fontSize: 16, letterSpacing: '0.2em', color: BRASS, fontWeight: 700 }}>THE TAKEAWAY</div>
            <div style={{ display: 'flex', fontSize: 27, lineHeight: 1.3, marginTop: 8 }}>{trim(f.takeaway, 230)}</div>
          </div>
        )}

        {movers.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 32, flexShrink: 0 }}>
            <div style={{ display: 'flex', fontSize: 16, letterSpacing: '0.2em', color: BRASS, fontWeight: 700, marginBottom: 6 }}>WHAT&apos;S MOVING</div>
            {movers.map((m, i) => (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, padding: '14px 0', borderTop: '1px solid rgba(245,239,224,0.12)' }}>
                <div style={{ display: 'flex', fontSize: 25, fontWeight: 700, lineHeight: 1.2 }}>{trim(m.title, 78)}</div>
                {m.detail && <div style={{ display: 'flex', fontSize: 20, color: DIM, marginTop: 5, lineHeight: 1.3 }}>{trim(m.detail, 150)}</div>}
                {m.via && <div style={{ display: 'flex', fontSize: 17, color: BRASS, marginTop: 5 }}>via {m.via}</div>}
              </div>
            ))}
          </div>
        )}

        {stance.length > 0 && (
          <div style={{ display: 'flex', gap: 14, marginTop: 'auto', flexShrink: 0 }}>
            {stance.map((s) => (
              <div key={s.label} style={{ display: 'flex', flexDirection: 'column', flex: 1, padding: '16px 18px', background: 'rgba(245,239,224,0.05)', borderTop: `4px solid ${s.color}` }}>
                <div style={{ display: 'flex', fontSize: 15, letterSpacing: '0.16em', fontWeight: 700, color: s.color }}>{s.label}</div>
                <div style={{ display: 'flex', fontSize: 18, lineHeight: 1.3, marginTop: 7, color: 'rgba(245,239,224,0.85)' }}>{trim(s.text as string, 120)}</div>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 24, flexShrink: 0 }}>
          <div style={{ display: 'flex', gap: 10 }}>
            {f.tickers.slice(0, 6).map((t) => (
              <div key={t} style={{ display: 'flex', padding: '6px 14px', border: '1px solid rgba(176,141,87,0.5)', borderRadius: 4, fontSize: 20, fontWeight: 700, color: BRASS }}>${t}</div>
            ))}
          </div>
          <div style={{ display: 'flex', fontSize: 22, color: BRASS, fontWeight: 700 }}>myjunto.xyz →</div>
        </div>
      </div>
    ),
    { width: SHEET_W, height: SHEET_H },
  );
}

export async function buildDispatchFactsheet(runId: string): Promise<{ image: ImageResponse; publicRun: boolean } | null> {
  const run = await loadRun(runId);
  if (!run) return null;
  const f = buildFactsheet({ subject: run.subject, content: run.content, tickers: run.tickers });
  const date = run.generated_at ? new Date(run.generated_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  return {
    publicRun: run.isPublic,
    image: renderFactsheet(f, { name: run.name || 'Dispatch', date, url: `myjunto.xyz/newsletter/${run.newsletter_id}/${run.id}` }),
  };
}
