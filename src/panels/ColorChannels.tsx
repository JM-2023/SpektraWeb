import { useState } from 'react';
import { ADJUSTMENTS_DEFAULT, HSL_COLORS, MIXER_CHANNELS, type HSLColor, type MixerChannel } from '@shared/adjustments';
import { PillMenu, Section, ScrubSlider, signed } from '../controls/controls';
import { t, tz } from '../i18n';
import { setAdjustments, useSession } from '../state/session';

const swatches: Record<HSLColor, [string, string, string]> = {
  red: ['Red', '红色', '#d46963'],
  orange: ['Orange', '橙色', '#db975a'],
  yellow: ['Yellow', '黄色', '#d1bb5a'],
  green: ['Green', '绿色', '#76af72'],
  aqua: ['Aqua', '青色', '#61b9b7'],
  blue: ['Blue', '蓝色', '#749cd3'],
  purple: ['Purple', '紫色', '#9a83cd'],
  magenta: ['Magenta', '洋红', '#c379a4'],
};
const colorName = (key: HSLColor) => tz(swatches[key][0], swatches[key][1]);

export function HSLSection() {
  const [color, setColor] = useState<HSLColor>('red');
  const band = useSession(s => s.sidecar.adjustments.hsl[color]);
  return <Section id="hsl" title="HSL" trailing={colorName(color)} resetHelp={t('helpReset')}
    onReset={() => setAdjustments(a => ({ ...a, hsl: ADJUSTMENTS_DEFAULT.hsl }))}>
    <div className="hsl-swatches">
      {HSL_COLORS.map(key => <button key={key} type="button" aria-label={colorName(key)}
        aria-pressed={key === color} title={colorName(key)} onClick={() => setColor(key)}>
        <i style={{ backgroundColor: swatches[key][2] }} />
      </button>)}
    </div>
    {(['hue', 'saturation', 'luminance'] as const).map(key =>
      <ScrubSlider key={key} label={{hue: tz('Hue', '色相'), saturation: t('exposureSaturation'), luminance: tz('Luminance', '明度')}[key]}
        testId={'hsl-' + key} value={band[key]} range={[-100, 100]} snap={1} format={signed(0)}
        onChange={v => setAdjustments(a => ({...a, hsl: {...a.hsl, [color]: {...a.hsl[color], [key]: v}}}))} />
    )}
  </Section>;
}

export function ChannelMixerSection() {
  const [output, setOutput] = useState<MixerChannel>('red');
  const row = useSession(s => s.sidecar.adjustments.channelMixer[output]);
  return <Section id="channel-mixer" title={tz('Channel mixer', '通道混合器')} resetHelp={t('helpReset')}
    onReset={() => setAdjustments(a => ({...a, channelMixer: ADJUSTMENTS_DEFAULT.channelMixer}))}>
    <PillMenu label={tz('Output channel', '输出通道')} options={MIXER_CHANNELS.map(key => ({value: key, label: colorName(key)}))}
      value={output} onChange={setOutput} fill />
    {MIXER_CHANNELS.map(input => {
      const base = output === input ? 100 : 0;
      return <ScrubSlider key={input} label={colorName(input)} value={base + row[input]}
        range={[base - 100, base + 100]} zero={base} snap={1} format={v => Math.round(v) + ' %'} testId={'channel-' + input}
        onChange={v => setAdjustments(a => ({...a, channelMixer: {
          ...a.channelMixer, [output]: {...a.channelMixer[output], [input]: v - base},
        }}))} />;
    })}
  </Section>;
}
