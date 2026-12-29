const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=require('node:module').stripTypeScriptTypes(fs.readFileSync('supabase/functions/resolve-fund/index.ts','utf8').replace(/^import .*$/gm,'').replace('Deno.serve(handleResolver);',''));
const test=require('node:test');
async function run(points,page,existing=[],drop=false,omit=false){
 const c=vm.createContext({URL,Response,AbortSignal,TextEncoder,fetch:async()=>new Response(page)});
 vm.runInContext(src,c);
 c.discoverYahooFundIdentity=async()=>null;
 c.ftHistoryWindow=async(id,a,b)=>points.filter(r=>r.date>=a&&r.date<=b&&!(omit&&r.date==="2017-03-29"&&Date.parse(b)-Date.parse(a)>200*86400000));
 const ctx={isin:'LU1223083087',currency:'EUR',symbol:'',endDay:'2026-12-29',target:{institutions:['MYINVESTOR']},fund:{}};
 let saved=new Map(existing.map(r=>[r.date,r.price])),state={},history;
 async function db(p,opt){
  if(opt){for(const r of JSON.parse(opt.body).p_rows)if(!drop)saved.set(r.date,r.price);return}
  const q=new URL('https://localhost/'+p).searchParams;
  const offset=Number(q.get('offset')),limit=Number(q.get('limit'));
  return [...saved].sort().filter(([d])=>q.getAll('nav_date').every(x=>x.startsWith('gte.')?d>=x.slice(4):d<=x.slice(4))).slice(offset,offset+limit).map(([nav_date,nav])=>({nav_date,nav,currency:'EUR'}))
 }
 for(let i=0;i<8;i++){
  const series={rows:i?[]:[points.at(-1)],source:'VDOS · Quefondos',currency:'EUR'};
  const result=await c.extendPublicHistory(ctx,series,state,db);
  history=result.history;
  for(const r of series.rows)saved.set(r.date,r.price);
  state={initialized:true,metadata:{history_v1:history}};
  if(history.status!=='pending'||drop||history.repair_gap)break;
 }
 return {history,saved}
}

const page='<div class="mod-tearsheet-overview__header__symbol"><span>LU1223083087:EUR</span></div><div data-module-name="HistoricalPricesApp" data-mod-config="{&quot;symbol&quot;:&quot;129535681&quot;,&quot;inception&quot;:&quot;2016-06-29&quot;}">';
const points=[];
for(let d=Date.parse('2016-06-29');d<=Date.parse('2026-12-28');d+=86400000){
 const day=new Date(d);
 if(day.getUTCDay()%6)points.push({date:day.toISOString().slice(0,10),price:100+points.length/100});
}
test('alta desde un único VL: conserva los existentes y recupera todas las fechas',async()=>{
 const {saved,history}=await run(points,page,[{date:points[40].date,price:100.401}]);
 assert.equal(history.status,'available');
 assert.equal(saved.size,points.length);
 assert.equal(saved.get(points[40].date),100.401);
 for(const p of points)assert.ok(saved.has(p.date));
});
test('una escritura perdida no da por recuperado el histórico',async()=>{
 const {history}=await run(points,page,[],true);
 assert.equal(history.status,'pending');
 assert.match(history.error,/no confirmado/);
});
test('el histórico no se cierra con un mes ausente',async()=>{
 const {history}=await run(points.filter(p=>!p.date.startsWith('2020-03')),page);
 assert.equal(history.status,'pending');
 assert.ok(history.repair_gap);
});

test('segunda lectura recupera un día que falta en la ventana anual',async()=>{
 const {saved,history}=await run(points,page,[],false,true);
 assert.equal(history.status,'available');
 assert.ok(saved.has('2017-03-29'));
 assert.equal(saved.size,points.length);
});
