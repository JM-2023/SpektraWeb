import {canvasGamuts} from '../canvas/gamut';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Export } from '../controls/icons';
import { useI18n } from '../i18n';
import { openFilesDialog, openDialog } from './actions';
import { setPages, useSession } from '../state/session';
import { useSettings, settingsStore } from '../state/settings';
import {QuickImportReview} from '../library/QuickImportReview';
import { WorkIcon, type IconName } from './WorkbenchIcons';

export type WorkspaceMode = 'library' | 'preDev' | 'postDev' | 'table';
export function WorkbenchHeader({ mode, onMode }: { mode: WorkspaceMode; onMode: (next: WorkspaceMode) => void }) {
  const { tz } = useI18n();
  const selection = useSession(s => s.selection);
  const busy = useSession(s => s.batchExporting);
  const gamut=useSettings(s=>s.canvasGamut);
  const theme=useSettings(s=>s.theme);
  const strip = useSettings(s => s.filmstripCollapsed);
  const modes: { key: WorkspaceMode; icon: IconName; name: string }[] = [
    { key: 'library', icon: 'library', name: tz('Library', '图库') },
    { key: 'preDev', icon: 'film', name: tz('Develop', '冲洗') },
    { key: 'postDev', icon: 'edit', name: tz('Edit', '编辑') },
    { key: 'table', icon: 'sun', name: tz('Light table', '看片台') },
  ];
  return <header className="work-header">
    <button className="wordmark" aria-label={tz('About SpektraWeb','关于 SpektraWeb')} onClick={() => setPages({ aboutOpen: true })}>
      <img src="/assets/spektra.png" width="34" height="34" alt="" /><span>Spektra<span className="wordmark-web">Web</span></span>
    </button>
    <nav className="mode-nav" aria-label={tz('Workspace','工作模式')}>{modes.map(m => <button key={m.key} aria-current={mode === m.key ? 'page' : undefined} className={mode === m.key ? 'on' : ''} onClick={() => onMode(m.key)}><WorkIcon name={m.icon}/>{m.name}</button>)}</nav>
    <div className="header-actions">
      <Menu.Root><Menu.Trigger className="icon-btn work-menu" title={tz('Workspace options','工作台选项')} aria-label={tz('Workspace options','工作台选项')}><WorkIcon name="menu" size={18}/></Menu.Trigger>
      <Menu.Portal><Menu.Content className="menu" sideOffset={8} align="end">
        <Menu.Item className="menu-item" onSelect={() => void openDialog()}>{tz('Import a folder','导入文件夹')}</Menu.Item>
        <Menu.Item className="menu-item" onSelect={() => settingsStore.getState().set('filmstripCollapsed',!strip)}>{strip ? tz('Show filmstrip','显示胶片条') : tz('Hide filmstrip','收起胶片条')}</Menu.Item>
        <Menu.Item className="menu-item" onSelect={() => setPages({ settingsOpen: true })}>{tz('Settings','设置')}</Menu.Item>
        <Menu.Separator className="menu-sep"/><Menu.Label className="menu-label">{tz('Canvas Colour Space','画布色彩空间')}</Menu.Label>
        {Object.entries(canvasGamuts).map(([value,name])=><Menu.CheckboxItem key={value} className="menu-item" checked={gamut===value}
          onCheckedChange={()=>settingsStore.getState().set('canvasGamut',value as keyof typeof canvasGamuts)}><span className="check">{gamut===value?'✓':''}</span>{name}</Menu.CheckboxItem>)}
        <Menu.Separator className="menu-sep" /><Menu.Label className="menu-label">{tz('Appearance','外观')}</Menu.Label>
        {(['dark','light','system'] as const).map((v,i) => <Menu.Item key={v} className="menu-item" onSelect={() => settingsStore.getState().set('theme',v)}><span className="check">{theme === v ? '✓' : ''}</span>{[tz('Dark','深色'),tz('Light','浅色'),tz('System','跟随系统')][i]}</Menu.Item>)}
        <Menu.Separator className="menu-sep" /><Menu.Item className="menu-item" onSelect={() => setPages({ aboutOpen: true })}>{tz('About SpektraWeb','关于 SpektraWeb')}</Menu.Item>
      </Menu.Content></Menu.Portal></Menu.Root>
      <button className="work-button import-button" data-testid="open-button" onClick={() => void openFilesDialog()} disabled={busy}><WorkIcon name="plus" size={15}/>{tz('Import','导入')}</button>
      <button className="work-button export-button" data-testid="export-button" onClick={() => setPages({ exportOpen: true })} disabled={!selection || busy}><Export size={15}/>{tz('Export','导出')}</button>
    </div>
    <QuickImportReview/>
  </header>;
}
