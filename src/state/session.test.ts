// The store's edit doors, against a stand-in host and platform: what makes an
// undo step and what does not.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const records = new Map<string, unknown>();
vi.mock('../host/client', () => {
  class HostCallError extends Error {
    code = 'internal';
  }
  const h = {
    setParams: vi.fn(async () => {
      calls.push('set_params');
      return {};
    }),
    render: vi.fn(async (_sid: string, tier: string) => {
      calls.push(`render:${tier}`);
      return { width: 4, height: 4, data: new Uint8Array(64), colorSpace: 'sRGB', tier, reprinted: false, ms: 1 };
    }),
    redecode: vi.fn(async (_sid: string, decode: object) => {
      calls.push('redecode:' + JSON.stringify(decode));
      return { session: 's1', width: 6000, height: 4000, kind: 'raw', metadata: { orientation: 1 }, params: {} };
    }),
  };
  return { HostCallError, host: () => h };
});
vi.mock('../platform', () => ({
  platform: () => ({
    log: () => {},
    sidecarLoad: async (path:string) => records.get(path),
    sidecarSave: async (path:string,value:unknown) => {records.set(path,value);return path;},
  }),
  baseName: (p: string) => p.split(/[\\/]/).pop() ?? p,
  dirName: (p: string) => p,
}));

import { beginGesture, pasteSettings, recomputeFilmFormat, sessionStore, setDecode, setGeometry, setParams, undo, updateEdit } from './session';
import type { HelloResult } from '@shared/protocol';
import { settingsStore } from './settings';
import { decodeSidecar, encodeSidecar, newSidecar } from '@shared/sidecar';
import { splitHistory } from './editHistory';
import { thumbs } from './thumbs';

// Undo steps coalesce within 500 ms; each case starts well past the last one.
let clock = 0;
beforeEach(() => {
  clock += 10_000;
  vi.spyOn(performance, 'now').mockReturnValue(clock);
  calls.length = 0;
  records.clear();
  sessionStore.setState({
    selection: '/x/a.cr2',
    engineSession: 's1',
    nativeSize: { width: 6000, height: 4000 },
    sidecar: newSidecar(),
    undo: [],
    redo: [],
    batchExporting: false,
    picked: [],
    clipboard: null,
  });
  settingsStore.getState().set('recalculateEffectsAfterCrop', true);
});

it('changes HDR peak and defaults without developing the same negative again', async()=>{
  const settings=settingsStore.getState();
  const frame=newSidecar();
  frame.params={...frame.params,filmStock:'kodak_portra_400',edrOff:true};
  sessionStore.setState({sidecar:frame});
  try {
    settings.set('hdrByDefault',!settings.hdrByDefault);
    updateEdit(s=>({...s,hdr:true}),'HDR');
    updateEdit(s=>({...s,hdrHeadroom:16}),'Peak');
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(sessionStore.getState().sidecar).toMatchObject({hdr:true,hdrHeadroom:16});
  } finally {
    settings.set('hdrByDefault',settings.hdrByDefault);
  }
});

it('pastes only onto visible variants and refreshes a previously unprocessed thumbnail once', async()=>{
  const active='/x/a.cr2', hidden='/x/b.cr2', variant='/x/variants/2/b.cr2';
  const source=newSidecar();
  source.adjustments={...source.adjustments,exposure:2.2};
  const born=encodeSidecar(newSidecar());
  records.set(variant,born);
  records.set(hidden,born);
  sessionStore.setState({picked:[active,variant,hidden],clipboard:{settings:source,groups:['light'],sourceName:'source.cr2'}});
  thumbs.setPrint(variant,'blob:old');
  thumbs.setPrint(hidden,'blob:kept');
  await pasteSettings([]);
  expect(records.get(variant)).toBe(born);
  await pasteSettings([variant]);
  expect(thumbs.hasPrint(variant)).toBe(false);
  expect(thumbs.hasPrint(hidden)).toBe(true);
  await pasteSettings([variant]);
  const {edit,history}=splitHistory(records.get(variant));
  expect(decodeSidecar(edit)).toMatchObject({state:'stale',adjustments:{exposure:2.2}});
  expect(history.undo).toHaveLength(1);
  expect(history.undo[0]?.edit.adjustments.exposure).toBe(0);
  expect(records.get(hidden)).toBe(born);
  expect(sessionStore.getState().undo).toHaveLength(0);
  thumbs.reset();
});

describe('the derived film format', () => {
  it('is written without an undo step', () => {
    const before = sessionStore.getState().sidecar.params.filmFormatMM;
    sessionStore.setState({ sidecar: { ...newSidecar(), params: { ...newSidecar().params, filmFormatMM: before + 7 } } });
    recomputeFilmFormat();
    const s = sessionStore.getState();
    expect(s.sidecar.params.filmFormatMM).toBeCloseTo(before, 3);
    expect(s.undo).toHaveLength(0);
  });

  it('rides along with the crop that moved it: one undo step, and undo restores both', async () => {
    const mm0 = sessionStore.getState().sidecar.params.filmFormatMM;
    setGeometry((g) => ({ ...g, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }));
    const s = sessionStore.getState();
    expect(s.undo).toHaveLength(1);
    expect(s.sidecar.params.filmFormatMM).not.toBeCloseTo(mm0, 3);
    undo();
    const u = sessionStore.getState();
    expect(u.sidecar.geometry.crop.width).toBe(1);
    expect(u.sidecar.params.filmFormatMM).toBeCloseTo(mm0, 3);
    await vi.waitFor(() => expect(calls).toContain('render:live'));
  });

  it('a real edit still makes an undo step', () => {
    setParams((p) => ({ ...p, exposureCompensationEV: 1 }));
    expect(sessionStore.getState().undo).toHaveLength(1);
  });
});

describe('white balance at decode (R2)', () => {
  const hello = { methods: ['open', 'redecode', 'render'] } as unknown as HelloResult;

  it('a decode edit is one undo step and re-decodes the session, then renders', async () => {
    sessionStore.setState({ hello, frameKind: 'raw' });
    setDecode((d) => ({ ...d, whiteBalance: 'Custom', temperature: 3200, tint: 0 }));
    expect(sessionStore.getState().undo).toHaveLength(1);
    await vi.waitFor(() => expect(calls).toContain('redecode:{"white_balance":{"mode":"custom","temperature_k":3200,"tint":0}}'));
    await vi.waitFor(() => expect(calls.indexOf('render:live')).toBeGreaterThan(calls.findIndex((c) => c.startsWith('redecode'))));
    calls.length = 0;
    undo();
    expect(sessionStore.getState().sidecar.decode.whiteBalance).toBe('As Shot');
    await vi.waitFor(() => expect(calls).toContain('redecode:{"white_balance":{"mode":"as_shot"}}'));
  });

  it('a raster frame is not re-decoded', async () => {
    sessionStore.setState({ hello, frameKind: 'tiff', selection: '/x/a.tif' });
    setDecode((d) => ({ ...d, whiteBalance: 'Custom', temperature: 3200 }));
    await vi.waitFor(() => expect(calls).toContain('render:live'));
    expect(calls.some((c) => c.startsWith('redecode'))).toBe(false);
  });
});

it('keeps every compound update within a drag in one undo step and skips an empty gesture', async () => {
  beginGesture();
  expect(sessionStore.getState().undo).toHaveLength(0);
  updateEdit(s=>({...s,hdrHeadroom:3}),'Peak brightness');
  updateEdit(s=>({...s,hdrHeadroom:5}),'Peak brightness');
  expect(sessionStore.getState().undo).toHaveLength(1);
  await Promise.resolve();
  updateEdit(s=>({...s,hdrHeadroom:6}),'Peak brightness');
  expect(sessionStore.getState().undo).toHaveLength(2);
});
