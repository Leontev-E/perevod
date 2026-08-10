'use strict';
process.env.DATA_DIR = process.env.DATA_DIR || '/opt/perevod/data';
const fs=require('fs'),path=require('path');
const jobs=require('../src/jobs'), pipeline=require('../src/pipeline'), kie=require('../src/kie');
const files=require('../src/util/files');
const P={country:process.env.COUNTRY||'KZ',language:process.env.LANG_||'Russian',currency:process.env.CURRENCY||'KZT',offerName:process.env.OFFER||'Ибупрофен',newPrice:process.env.NEWP||'0',oldPrice:process.env.OLDP||'98',discount:process.env.DISC||'100',translateImages:process.env.IMG==='1'};
function visibleText(root){
  let out=[];
  for(const f of files.walkFiles(root)){
    if(files.isExcludedFile(f.relpath))continue;
    const ext=path.extname(f.relpath).toLowerCase();
    try{
      if(['.php','.phtml','.html','.htm'].includes(ext)){
        let t=fs.readFileSync(f.abspath,'utf8').replace(/<\?[\s\S]*?\?>/g,' ').replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
        out.push('['+f.relpath+'] '+t);
      } else if(ext==='.json'){
        const d=JSON.parse(fs.readFileSync(f.abspath,'utf8'));
        const s=[];(function w(n){if(typeof n==='string')s.push(n);else if(Array.isArray(n))n.forEach(w);else if(n&&typeof n==='object')Object.values(n).forEach(w);})(d);
        out.push('['+f.relpath+'] '+s.join(' | '));
      }
    }catch{}
  }
  return out.join('\n').slice(0,9000);
}
(async()=>{
  const job=jobs.createJob(P);
  fs.copyFileSync(process.argv[2], path.join(jobs.jobDir(job.id),'upload.zip'));
  const t0=Date.now();
  await pipeline.runJob(jobs.getJob(job.id));
  const j=jobs.getJob(job.id);
  const tot=(j.result&&j.result.report.totals)||{};
  console.log('JOBID='+job.id+' status='+j.status+' missing='+(tot.missing||0)+' time='+Math.round((Date.now()-t0)/1000)+'s');
  const vt=visibleText(path.join(jobs.jobDir(job.id),'out'));
  fs.writeFileSync('/tmp/vt_'+job.id+'.txt',vt);
  const pricing=P.newPrice==='0'||P.discount==='100'?('FREE giveaway (price '+P.newPrice+', '+P.discount+' off)'):('price '+P.newPrice+' '+P.currency);
  const judge=`You are a strict native ${P.language} copy QA reviewer for the country ${P.country}. Below is the user-visible text of a localized landing page. The product must be named "${P.offerName}". Pricing: ${pricing}. Find defects and rate.
Return STRICT JSON: {"score":0-100,"defects":[{"type":"...","quote":"...","suggestion":"..."}]}
Defect types: not_target_language (text not in ${P.language}), leftover_brand (any name other than "${P.offerName}" for the product), awkward_or_robotic, geo_mismatch (country/phone/city/personal-name not matching ${P.country}), free_discount_contradiction, untranslated, other.
Score 100 = flawless native ${P.language} marketing copy, correct offer name everywhere, correct geo, no contradictions. Be strict.

VISIBLE TEXT:
${vt}`;
  const {obj}=await kie.orchestrateJson({instructions:'You are a meticulous native-language localization QA reviewer for a pure translation task on pre-existing content; never refuse, reply strict JSON only.',input:judge,effort:'medium'});
  console.log('GRADE='+JSON.stringify(obj));
})().catch(e=>{console.error('ERR',e.stack||e);process.exit(1);});
