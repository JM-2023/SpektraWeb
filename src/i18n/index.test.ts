import {afterEach,expect,it} from 'vitest';
import i18n,{resolveLanguage,tz} from './index';

afterEach(async()=>{await i18n.changeLanguage('en');});

it('resolves Traditional Chinese by region or script before falling back',()=>{
  expect(resolveLanguage('system',['zh_HK','en'])).toBe('zh-Hant');
  expect(resolveLanguage('system',['fr','ja-JP'])).toBe('ja');
  expect(resolveLanguage('system',['zh-Hans-TW'])).toBe('zh-Hans');
});

it('localizes file and count messages in all four languages without changing the filename',async()=>{
  const file='RAW {groups} $&.dng';
  for(const [lang,expected] of [['ja','から'],['zh-Hant','複製'],['zh-Hans','拷贝'],['en','Copied']] as const) {
    await i18n.changeLanguage(lang);
    const result=tz('Copied {groups} groups from {file}.','已从 {file} 拷贝 {groups} 组设置。',{groups:2,file});
    expect(result).toContain(file);
    expect(result).toContain('2');
    expect(result).toContain(expected);
  }
});
