import { describe, expect, it } from 'vitest';
import { decodeFilmParams, FILM_PARAMS_DEFAULT } from '@shared/params';
import { changeTrim, pairPrintWire, resetTrim } from './pairPrint';

const second = '/imports/second/frame.tif';
describe('independent half frame enlarger', () => {
  it('pins the other photograph when the frame and film move together', () => {
    const first = changeTrim(FILM_PARAMS_DEFAULT, second, 'first', 'printBrightnessStops', 1);
    expect(first.printBrightnessStops).toBe(1);
    const rows = JSON.parse(pairPrintWire(first, second));
    expect(Object.keys(rows)).toEqual(['second']);
    expect(rows.second.print_exposure).toBe(1);
    const film = changeTrim(first, second, 'film', 'printBrightnessStops', 1.5);
    expect(film.pairPrint?.first?.printBrightnessStops).toBe(1.5);
    expect(film.pairPrint?.second?.printBrightnessStops).toBe(.5);
  });
  it('writes the engine rows for a frame alone and survives a sidecar round trip', () => {
    const p = { ...FILM_PARAMS_DEFAULT, pairPrint: { secondPath: second, secondScope: 'frame' as const } };
    const own = changeTrim(p, second, 'second', 'preflashExposure', .2);
    const roundTrip = decodeFilmParams(JSON.parse(JSON.stringify(own)));
    expect(JSON.parse(pairPrintWire(roundTrip, second))).toEqual({
      second: { print_exposure: 1, y_filter_shift: 0, m_filter_shift: 0, preflash_exposure: .2 },
    });
    expect(pairPrintWire({ ...own, printEffects: false }, second)).toBe('');
    expect(pairPrintWire({ ...own, scanFilm: true }, second)).toBe('');
    expect(pairPrintWire({ ...own, digitalIntermediate: true }, second)).toBe('');
    expect(pairPrintWire(own, '/imports/other.tif')).toBe('');
    expect(pairPrintWire(resetTrim(own, second, 'film'), second)).toBe('');
  });
});
