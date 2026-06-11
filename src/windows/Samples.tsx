import { useState } from 'react';
import { useI18n } from '../i18n';
import { openSample } from '../platform/browser';
import { openPaths } from '../state/session';

export const samples = [
  { id: 'plain_bund', en: 'The Bund', zh: '外滩', file: 'plain_bund.jpg', width: 1200, height: 800 },
  { id: 'sample', en: 'Great Star Theater', zh: '大明星戏院', file: 'sample.jpg', width: 733, height: 1100 },
  { id: 'plain_street', en: 'Grant Avenue', zh: '都板街', file: 'plain_street.jpg', width: 800, height: 1200 },
] as const;
export type Sample = (typeof samples)[number];

export function SampleStage({ sample }: { sample: Sample }) {
  const { tz } = useI18n();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  async function develop() {
    setOpening(true);
    setError('');
    try { await openPaths(await openSample(sample.id)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setOpening(false); }
  }
  return <div className="sample-stage" data-testid="sample-stage">
    <figure className="sample-print">
      <img src={'/assets/' + sample.file} alt={tz(sample.en, sample.zh)} width={sample.width} height={sample.height} />
    </figure>
    <div className="sample-caption">
      <div><span className="sample-label">{tz('Sample original', '样片原图')}</span><h1>{tz(sample.en, sample.zh)}</h1></div>
      <button className="work-button sample-develop" onClick={() => void develop()} disabled={opening} data-testid="open-sample">{opening ? tz('Opening…','打开中…') : tz('Develop sample', '冲洗样片')}<span aria-hidden="true">↗</span></button>
    </div>
    {error && <p className="sample-error" role="alert">{error}</p>}
  </div>;
}
