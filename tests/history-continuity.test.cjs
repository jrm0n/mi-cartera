const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{stripTypeScriptTypes}=require('node:module'),{createHash,webcrypto}=require('node:crypto');
const source=stripTypeScriptTypes(fs.readFileSync(__dirname+'/../supabase/functions/resolve-fund/index.ts','utf8').replace(/^import .*\n/,''));
function load(){const c={console,Date,Intl,Map,Set,URL,URLSearchParams,JSON,Response,Request,Headers,AbortSignal,TextEncoder,TextDecoder,crypto:webcrypto,createHash,Deno:{env:{get:()=>undefined},serve(){}}};vm.createContext(c);vm.runInContext(source,c);return c}
const context={symbol:'',currency:'EUR',fund:{name:'Fondo de prueba'},target:{institutions:['MYINVESTOR']},listings:[],listing:null,endDay:'2026-10-30'};
const recent={source:'Bankinter/Allfunds · VL histórico',url:'https://provider.invalid',currency:'EUR',rows:[{date:'2026-10-29',price:10}]};
function ftPage(isin,currency,inception){return '<div class="mod-tearsheet-overview__header__symbol"><span>'+isin+':'+currency+'</span></div><div data-module-name="HistoricalPricesApp" data-mod-config="{&quot;symbol&quot;:&quot;53147346&quot;,&quot;inception&quot;:&quot;'+inception+'T00:00:00Z&quot;}">'}
const dwsIsin='LU0616856935';
function weekdays(from,to){const rows=[];for(let day=from;day<=to;day=new Date(Date.parse(day)+86400000).toISOString().slice(0,10)){const n=new Date(day).getUTCDay();if(n!==0&&n!==6)rows.push({date:day,price:10})}return rows}
test('H13: fecha inicial y final presentes no bastan si hay años enteros sin precios',async()=>{
 const c=load(true),dates=[...weekdays('2012-10-01','2023-12-14'),...weekdays('2026-10-26','2026-10-29')];
 const db=async p=>{const offset=Number(new URL('https://test/'+p).searchParams.get('offset')||0);return dates.slice(offset,offset+1000).map(x=>({nav_date:x.date}))};
 const h=await c.auditFundHistoryCoverage(dwsIsin,{status:'available'},[],db);
 assert.equal(h.status,'pending');assert.equal(h.repair_gap.from,'2023-12-15');assert.equal(h.repair_gap.to,'2026-10-25');assert.equal(h.coverage_audit.status,'gap');
});
test('H13: los fines de semana normales no generan una recuperación falsa',async()=>{
 const c=load(true),h=await c.auditFundHistoryCoverage(dwsIsin,{status:'available'},weekdays('2026-01-01','2026-10-29'),async()=>[]);
 assert.equal(h.status,'available');assert.equal(h.coverage_audit.status,'checked');
});
test('H13: una sustitución completa se comprueba sin los precios que se eliminarán',async()=>{
 const c=load(true);let queries=0;
 const h=await c.auditFundHistoryCoverage(dwsIsin,{status:'available'},[{date:'2026-01-01',price:10},{date:'2026-03-01',price:10}],async()=>{queries++;throw Error('No se usa la serie anterior')},true);
 assert.equal(queries,0);assert.equal(h.status,'pending');
});
test('H13: repara el hueco intermedio por años y no vuelve a buscar antes de 2012',async()=>{
 const c=load(true),rows=new Map([...weekdays('2012-10-01','2023-12-14'),...weekdays('2026-10-26','2026-10-29')].map(x=>[x.date,x.price])),windows=[],writes=[];
 c.publicResponse=async()=>new Response(ftPage(dwsIsin,'EUR','2012-10-01'));
 c.ftHistoryWindow=async(id,from,to)=>{windows.push({from,to});assert.ok(Date.parse(to)-Date.parse(from)<=364*86400000);return weekdays(from,to)};
 const db=async(p,init)=>{
  if(p==='rpc/store_public_series_v1'){const payload=JSON.parse(init.body);writes.push(payload);for(const x of payload.p_rows)rows.set(x.date,x.price);return null}
  const u=new URL('https://test/'+p),ordered=[...rows].sort((a,b)=>a[0].localeCompare(b[0]));if(u.searchParams.get('order')?.includes('desc'))ordered.reverse();
  const offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||1000);return ordered.slice(offset,offset+limit).map(([nav_date,nav])=>({nav_date,nav}));
 };
 const ctx={...context,isin:dwsIsin,key:dwsIsin+'|',owner:'owner'},current={...recent,rows:weekdays('2026-10-26','2026-10-29')};
 let state={status:'ok',metadata:{history_inception:'2012-10-01',history_v1:{status:'available',first_date:'2012-10-01',alternative_source:'ft'}}};
 let r=await c.extendPublicHistory(ctx,current,state,db);assert.equal(r.history.status,'pending');assert.equal(writes.length,0);
 for(let i=0;i<4&&r.history.status==='pending';i++){state={...state,metadata:{...state.metadata,history_v1:r.history}};r=await c.extendPublicHistory(ctx,current,state,db)}
 assert.equal(r.history.status,'available');assert.equal(r.history.repair_gap,null);assert.equal(r.history.first_date,'2012-10-01');assert.equal(r.history.coverage_audit.status,'checked');assert.equal(writes.length,3);
 for(const date of ['2024-01-02','2025-01-02','2026-01-02','2026-10-29'])assert.equal(rows.get(date),10);
 assert.ok(writes.every(x=>x.p_replace===false&&x.p_source==='Financial Times / Morningstar · VL histórico'));
});
test('H14: un intervalo vacío se registra como limitación y sigue incompleto',async()=>{
 const c=load();c.publicResponse=async()=>new Response(ftPage(dwsIsin,'EUR','2012-10-01'));
 const rows=[...weekdays('2012-10-01','2024-10-29'),...weekdays('2025-01-03','2026-10-29')];
 c.ftHistoryWindow=async(id,from,to)=>rows.filter(x=>x.date>=from&&x.date<=to);
 const db=async p=>{const u=new URL('https://test/'+p),sorted=[...rows];if(u.searchParams.get('order')?.includes('desc'))sorted.reverse();const offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||1000);return sorted.slice(offset,offset+limit).map(x=>({nav_date:x.date,nav:x.price}))};
 const state={metadata:{history_inception:'2012-10-01',history_v1:{status:'unavailable',repair_gap:{from:'2024-10-30',to:'2025-01-02'}}}};
 const r=await c.extendPublicHistory({...context,isin:dwsIsin},recent,state,db);
 assert.equal(r.history.status,'unavailable');assert.equal(r.history.coverage_audit.status,'source_gaps');assert.equal(r.history.repair_gap,null);assert.match(r.history.error,/2024-10-30 y 2025-01-02/);
});
test('H14: el fin de semana residual del Pictet ya recuperado no se vuelve a descargar',async()=>{
 const c=load(),rows=weekdays('2023-09-08','2026-10-29');let downloads=0;
 c.verifiedFtHistory=async()=>{downloads++;throw Error('No debe descargar')};
 const db=async p=>{const offset=Number(new URL('https://test/'+p).searchParams.get('offset')||0);return rows.slice(offset,offset+1000).map(x=>({nav_date:x.date}))};
 const state={metadata:{history_v1:{status:'unavailable',error:'Error antiguo',repair_gap:{from:'2023-09-09',to:'2026-10-06',next_to:'2023-09-10'}}}};
 const r=await c.extendPublicHistory({...context,isin:'LU0366536711'},recent,state,db);
 assert.equal(downloads,0);assert.equal(r.history.status,'available');assert.equal(r.history.error,null);assert.equal(r.history.repair_gap,null);
});
test('H14: un hueco vacío en 1994 no bloquea el hueco recuperable de 2020 a 2025',async()=>{
 const c=load(),rows=[{date:'1994-02-28',price:10},{date:'1994-04-01',price:10},...weekdays('1994-04-04','2020-06-10'),...weekdays('2025-09-22','2026-10-29')];
 const unavailable_intervals=[{from:'1994-03-01',to:'1994-03-31',source:'FT',checked_at:new Date().toISOString()}];
 const db=async p=>{const offset=Number(new URL('https://test/'+p).searchParams.get('offset')||0);return rows.slice(offset,offset+1000).map(x=>({nav_date:x.date}))};
 const r=await c.auditFundHistoryCoverage('ES0114868039',{status:'available',unavailable_intervals},[],db);
 assert.equal(r.status,'pending');assert.equal(r.repair_gap.from,'2020-06-11');assert.equal(r.repair_gap.to,'2025-09-21');
});
test('H14: una excepción de red no se guarda como ausencia de datos de la fuente',async()=>{
 const c=load();c.publicResponse=async()=>new Response(ftPage(dwsIsin,'EUR','2012-10-01'));c.ftHistoryWindow=async()=>{throw Error('TimeoutError')};
 await assert.rejects(c.verifiedFtHistory(dwsIsin,'EUR','2012-10-01','2012-10-01',{repair_gap:{from:'2024-10-30',to:'2025-01-02'}},async()=>[1,2,3].map(n=>({nav_date:'2026-10-'+(26+n),nav:10}))),/TimeoutError/);
});

test('H14: un año vacío dentro de un hueco mayor no provoca un bucle',async()=>{
 const c=load(),rows=[{date:'2020-06-10',price:10},{date:'2025-09-22',price:10}];
 const h=await c.auditFundHistoryCoverage('ES0114868039',{status:'available',unavailable_intervals:[{from:'2024-09-22',to:'2025-09-21',source:'FT',checked_at:new Date().toISOString()}]},rows,async()=>[]);
 assert.equal(h.status,'pending');assert.equal(h.repair_gap.from,'2020-06-11');assert.equal(h.repair_gap.to,'2024-09-21');
});
