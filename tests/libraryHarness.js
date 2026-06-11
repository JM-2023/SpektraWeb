// Vite resolves the same module instances for the harness and the application,
// including after a hot update on a running development server.
export {host} from '../src/host/client';
export {platform} from '../src/platform/index';
export {importFiles} from '../src/platform/library';
export {batchDevelop,countBatchDevelop,getBatchDevelop,stopBatchDevelop} from '../src/state/batchDevelop';
export {importMacTable} from '../src/library/macTable';
export {readTable,readFilm,saveTable} from '../src/lighttable/store';
export {decodeSidecar} from '../src/shared/sidecar';
export {splitHistory} from '../src/state/editHistory';
export {applyCatalogue,saveSnapshot} from '../src/library/catalog';
export {thumbs} from '../src/state/thumbs';
export {readThumb,thumbnailSignature} from '../src/state/thumbnailStore';
import {createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {setLanguage} from '../src/i18n';
export async function mountLibrary(){
  const {Library}=await import('../src/windows/Library');
  setLanguage('english');
  createRoot(document.getElementById('root')).render(createElement(Library,{onDevelop(){},onSample(){}}));
}
