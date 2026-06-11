import { expect, it } from 'vitest';
import { newSidecar } from '@shared/sidecar';
import { appendStep, historyClick, moveToStep, splitHistory, type EditHistory } from './editHistory';

it('selects a history row on the first click and only jumps on a fast second click of that row',()=>{
  const first=historyClick(null,0,1000);
  expect(first).toEqual({index:0,time:1000,go:false});
  expect(historyClick(first,0,1499).go).toBe(true);
  expect(historyClick(first,0,1500).go).toBe(false);
  const other=historyClick(first,2,1200);
  expect(other).toEqual({index:2,time:1200,go:false});
  expect(historyClick(other,0,1300).go).toBe(false);
});

it('persists the latest 256 edits and moves the cursor through a film bypass and print crop',()=>{
  let history: EditHistory={undo:[],redo:[],earlier:false};
  let edit=newSidecar();
  for(let i=1;i<=260;i++){
    history=appendStep(history,edit,String(i));
    edit={...edit,adjustments:{...edit.adjustments,exposure:i}};
  }
  history=appendStep(history,edit,'Film and print crop');
  edit={...edit,filmOff:{filmEdgeActive:true,dateBackActive:false},printCrop:{...edit.printCrop,quarterTurns:2}};
  const record=JSON.parse(JSON.stringify({source:'a',webEditHistory:history}));
  const restored=splitHistory(record);
  expect(restored.edit).toEqual({source:'a'});
  expect(restored.history.undo).toHaveLength(256);
  expect(restored.history.earlier).toBe(true);
  const first=moveToStep(restored.history,edit,0);
  expect(first.edit.adjustments.exposure).toBe(5);
  expect(first.edit.filmOff).toBeUndefined();
  const redo=moveToStep({...history,...first},{...edit,...first.edit,filmOff:undefined},256);
  expect(redo.edit.filmOff?.filmEdgeActive).toBe(true);
  expect(redo.edit.printCrop.quarterTurns).toBe(2);
});
