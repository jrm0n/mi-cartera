const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const src=fs.readFileSync('supabase/functions/resolve-fund/index.ts','utf8').replace(/^import .*$/gm,'').replace('Deno.serve(handleResolver);','');
function sandbox(){
 const c=vm.createContext({URL,Response,AbortSignal,TextEncoder,fetch:async()=>{throw Error('offline')}});
 vm.runInContext(stripTypeScriptTypes(src),c);
 return c;
}
test('alta sin histórico: VDOS exige clase, moneda y fecha verificadas',async()=>{
 const c=sandbox(),isin='ES0113191037',today=c.madridToday();
 const v={ok:true,verifiedIsin:isin,navCurrency:'EUR',navDate:today,nav:18.19925};
 const first=await c.firstPublicSeries(isin,'EUR',today,v);
 assert.equal(first.rows[0].price,v.nav);
 for(const change of [{verifiedIsin:'ES0114868039'},{navCurrency:'USD'},{navDate:'2000-01-01'},{nav:-1}]){
  await assert.rejects(c.firstPublicSeries(isin,'EUR',today,{...v,...change}));
 }
});
