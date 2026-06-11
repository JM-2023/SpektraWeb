// Run directly or from the production build. Read the TypeScript syntax tree so
// escaped text, JSX and named interpolation arguments are checked as written.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const root=fileURLToPath(new URL('../src/',import.meta.url));
const read=file=>JSON.parse(fs.readFileSync(path.join(root,'i18n',file+'.json'),'utf8'));
const english=read('en'), simplified=read('zh-Hans'), catalogs={'ja':read('ja'),'zh-Hant':read('zh-Hant')};
const messages=new Map(), errors=[];
const knownLiteral=/^[· :]*(?:SpektraWeb|Spektra|Web|RAW|LUT|HSL|RGB|SDR|HDR|PNG|JPEG|TIFF|HEIF|GPU|ISO|EV|mm|px|ppi|%|sRGB|Display P3|ProPhoto|Rec\. 709|cm|in|K|[+−]?[0-9]+ EV|MP|[RGB]|v)[· :]*$/;
function remember(en,zh,where) {
  if(en && zh)messages.set(en,{zh,where});
}
const chinese=s=>typeof s==='string' && /[\u3400-\u9FFF]/u.test(s);
function walk(dir) {
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const full=path.join(dir,entry.name);
    if(entry.isDirectory()){walk(full);continue;}
    if(!/\.tsx?$/.test(entry.name) || /\.test\./.test(entry.name))continue;
    const ast=ts.createSourceFile(full,fs.readFileSync(full,'utf8'),ts.ScriptTarget.Latest,true);
    const literal=n=>n && ts.isStringLiteralLike(n) ? n.text : undefined;
    const loc=n=>path.relative(root,full)+':'+(ast.getLineAndCharacterOfPosition(n.getStart(ast)).line+1);
    function visit(n) {
      if(ts.isJsxText(n) && /[a-zA-Z]/.test(n.text)){
        const text=n.text.trim();
        if(!knownLiteral.test(text))errors.push(loc(n)+' untranslated JSX text '+JSON.stringify(text));
      }
      if(ts.isJsxAttribute(n) && ['aria-label','alt','title','placeholder'].includes(n.name.getText(ast)) && n.initializer){
        const text=literal(n.initializer);if(text && /[a-zA-Z]/.test(text) && !knownLiteral.test(text))errors.push(loc(n)+' untranslated UI attribute '+JSON.stringify(text));
      }
      if(ts.isCallExpression(n) && n.expression.getText(ast)==='tz'){
        const [a,b]=n.arguments;
        if(literal(a)!==undefined && literal(b)!==undefined)remember(a.text,b.text,loc(n));
        // Tables are checked below at declaration. Dynamic phrases must use a
        // literal with named placeholders, keeping all four languages inspectable.
        else if(!/^(tz\(\.\.\.labels\[[^\]]+\]\)|tz\((names|swatches)\[.+?\]\[0\],\s*\2\[.+?\]\[1\]\)|tz\((\w+)\.en,\s*\3\.zh\)|tz\(en!?,\s*zh!?\))$/.test(n.getText(ast)))errors.push(loc(n)+' has an unchecked translation expression: '+n.getText(ast));
      }
      if(ts.isArrayLiteralExpression(n)) {
        for(let i=1;i<n.elements.length;i++){
          const en=literal(n.elements[i-1]),zh=literal(n.elements[i]);
          if(en && !chinese(en) && chinese(zh))remember(en,zh,loc(n));
        }
      }
      if(ts.isObjectLiteralExpression(n)){
        const prop=k=>n.properties.find(p=>ts.isPropertyAssignment(p) && p.name.getText(ast)===k);
        const en=literal(prop('en')?.initializer),zh=literal(prop('zh')?.initializer);
        if(en && zh)remember(en,zh,loc(n));
      }
      ts.forEachChild(n,visit);
    }
    visit(ast);
  }
}
walk(root);
const fields=s=>[...new Set(Array.from(s.matchAll(/\{([a-zA-Z_]\w*)\}/g),m=>m[1]))].sort().join(',');
for(const [key,en] of Object.entries(english)){
  if(!simplified[key])errors.push('Missing zh-Hans key '+key);
  remember(en,simplified[key]||en,'en.json '+key);
}
for(const [key,{zh,where}] of messages){
  for(const [lang,v] of Object.entries({'zh-Hans':zh,...Object.fromEntries(Object.entries(catalogs).map(([l,res])=>[l,res[key]]))})){
    if(typeof v!=='string'||!v.trim())errors.push(where+' missing '+lang+' '+JSON.stringify(key));
    else if(fields(key)!==fields(v))errors.push(where+' '+lang+' placeholder mismatch '+JSON.stringify(key));
  }
}
if(process.argv.includes('--list'))console.log(JSON.stringify([...messages].map(([key,{zh}])=>[key,zh])));
else if(errors.length){console.error(errors.join('\n'));process.exitCode=1;}
else console.log('Four-language coverage verified for '+messages.size+' labels and messages.');
