import {expect,it} from 'vitest';
import {createSettingsStore,loadSettings} from './settings';

it('migrates the old rendering page and retains the independently stored theme',()=>{
  const data:Record<string,string>={'spektra.theme':'light','ui2.settings':JSON.stringify({settingsPage:'rendering'})};
  expect(loadSettings({getItem:k=>data[k]??null})).toMatchObject({settingsPage:'develop',theme:'light'});
});

it('persists exclusive HDR and EDR defaults without altering independent preferences',async()=>{
  const data=new Map<string,string>();
  const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);}};
  const st=createSettingsStore(storage);
  st.getState().set('hdrByDefault',true);
  st.getState().set('edrByDefault',true);
  st.getState().set('fullBudgetGB',64);
  await Promise.resolve();
  expect(loadSettings(storage)).toMatchObject({hdrByDefault:false,edrByDefault:true,fullBudgetGB:64});
});
