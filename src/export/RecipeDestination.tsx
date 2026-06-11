import {PillMenu, Section} from '../controls/controls';
import {tz} from '../i18n';
import {canChooseOutputFolder,chooseOutputFolder,outputFolderName} from '../platform/outputFolder';
import {NAME_TOKENS,type NameToken,type ExportRecipe} from './recipes';

const TOKEN_LABEL: Record<NameToken, () => string> = {
  originalName: () => tz('Org. Name', '原文件名'),
  filmStock: () => tz('Film', '胶片'),
  printStock: () => tz('Print', '相纸'),
  date: () => tz('Date', '日期'),
};

export function RecipeDestination({recipe:r,edit,sample,onError}:{recipe:ExportRecipe;edit:(patch:Partial<ExportRecipe>)=>void;sample:string;onError:(message:string)=>void}) {
  return <>
<Section id="exp-location" title={tz('Location', '位置')}>
  <label className="row"><span className="row-label">{tz('Destination','目的地')}</span><select aria-label={tz('Destination','目的地')} value={r.destination??(r.macDestination==='Share'?'share':'files')} onChange={e=>edit({destination:e.target.value as 'files'|'share'})}>
    <option value="files">{tz('Files','文件')}</option><option value="share">{tz('Share','分享')}</option>
  </select></label>
  {r.destination!=='share' && !(r.destination==null && r.macDestination==='Share') && <>
  <div className="row">
    <span className="row-label">{tz('Folder', '文件夹')}</span>
    {canChooseOutputFolder() ? <button className="pill-menu fill" onClick={async () => {
      try { const path = await chooseOutputFolder(); if (path) edit({ folder: { kind: 'fixed', path } }); }
      catch (e) { onError((e as Error).message); }
    }}>{r.folder.kind === 'fixed' && outputFolderName(r.folder.path) || tz('Browser downloads · Choose…', '浏览器下载 · 选择…')}</button>
    : <span className="pill-menu fill">{tz('Browser downloads', '浏览器下载')}</span>}
    {r.folder.kind === 'fixed' && outputFolderName(r.folder.path) && <button className="icon-btn" title={tz('Use browser downloads', '使用浏览器下载')} onClick={() => edit({folder: {kind: 'fixed', path: '/exports'}})}>×</button>}
  </div>
  <div className="row">
    <span className="row-label">{tz('Subfolder', '子文件夹')}</span>
    <input className="unit-field" style={{ flex: 1, textAlign: 'left', padding: '0 6px' }} value={r.subfolder} onChange={(e) => edit({ subfolder: e.target.value.replace(/[\\/:]/g, '-') })} />
  </div>
  <PillMenu
    label={tz('Existing File', '已有文件')}
    value={r.existing}
    fill
    options={[
      { value: 'addSuffix', label: tz('Add a number', '加编号') },
      { value: 'overwrite', label: tz('Overwrite', '覆盖') },
      { value: 'skip', label: tz('Keep (skip)', '保留（跳过）') },
    ]}
    onChange={(v) => edit({ existing: v })}
  /></>}
</Section>
<Section id="exp-naming" title={tz('Naming', '命名')}>
  <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
    <span className="row-label">{tz('Format', '格式')}</span>
    {r.naming.order.map((tok, i) => (
      <button
        key={tok}
        className={'chip' + (r.naming.tokens.includes(tok) ? ' on' : '')}
        title={tz('Click to include; Alt-click to move left', '点击加入；按住 Alt 点击左移')}
        onClick={(e) => {
          if (e.altKey && i > 0) {
            const order = [...r.naming.order];
            [order[i - 1], order[i]] = [order[i]!, order[i - 1]!];
            edit({ naming: { ...r.naming, order } });
            return;
          }
          const on = r.naming.tokens.includes(tok) ? r.naming.tokens.filter((x) => x !== tok) : [...r.naming.tokens, tok];
          if (on.length) edit({ naming: { ...r.naming, tokens: NAME_TOKENS.filter((x) => on.includes(x)) } });
        }}
      >
        {TOKEN_LABEL[tok]()}
      </button>
    ))}
  </div>
  <div className="row">
    <span className="row-label">{tz('Sample', '示例')}</span>
    <span className="caption" style={{ userSelect: 'text' }} data-testid="export-sample">
      {sample}
    </span>
  </div>
</Section>
  </>;
}
