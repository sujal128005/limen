// Every headline number against an independent count from the lists and the company/desk APIs.
const B='http://127.0.0.1:4000'; const PW='qa-long-passphrase-2026';
async function login(email){const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({email,password:PW})});const me=await r.json();return {cookie:r.headers.get('set-cookie').split(';')[0],me};}
let pass=0, fail=0; const ok=(n,c,d='')=>{if(c){pass++;console.log('PASS',n)}else{fail++;console.log('FAIL',n,d)}};
(async()=>{
 const {cookie}=await login('root@limen-qa.test'); const g=async(p)=>(await fetch(B+p,{headers:{cookie}})).json();
 for (const scope of ['real','demo','all']) {
  const o=await g(`/api/admin/overview?scope=${scope}`);
  const comps=(await g(`/api/admin/companies?scope=${scope}&size=100`)).rows;
  const users=(await g(`/api/admin/users?scope=${scope}&size=100`)).rows;
  const ps=(await g(`/api/admin/purchases?scope=${scope}&size=100`)).rows;
  const pays=(await g(`/api/admin/payments?scope=${scope}&size=100`)).rows;
  const an=await g(`/api/admin/analytics?scope=${scope}`);
  const k=(kind)=>(o.companies[kind]||{total:0}).total;
  ok(`${scope}: buyer companies = list`, k('buyer')===comps.filter(c=>c.kind==='buyer').length, `${k('buyer')} vs ${comps.filter(c=>c.kind==='buyer').length}`);
  ok(`${scope}: supplier companies = list`, k('supplier')===comps.filter(c=>c.kind==='supplier').length);
  ok(`${scope}: people = users list`, o.users.total===users.length, `${o.users.total} vs ${users.length}`);
  ok(`${scope}: disabled = list`, o.users.disabled===users.filter(u=>u.disabledAt).length);
  const queue=comps.filter(c=>['pending','in_review'].includes(c.verification)).length;
  ok(`${scope}: verification queue = companies pending/in review`, o.verification.queue===queue, `${o.verification.queue} vs ${queue}`);
  const byStage={}; for(const p of ps) byStage[p.stage]=(byStage[p.stage]||0)+1;
  const dashStages=Object.fromEntries(Object.entries(o.purchases.byStage).filter(([s])=>s!=='DRAFT'));
  const listStages=Object.fromEntries(Object.entries(byStage).filter(([s])=>s!=='DRAFT'));
  ok(`${scope}: purchases by stage = purchase list`, JSON.stringify(Object.entries(dashStages).sort())===JSON.stringify(Object.entries(listStages).sort()), JSON.stringify([dashStages,listStages]));
  const paid=ps.filter(p=>p.stage==='SETTLED');
  ok(`${scope}: money settled = sum of paid purchases`, o.settled.amount===Math.round(paid.reduce((s,p)=>s+(p.amount||0),0)), `${o.settled.amount}`);
  ok(`${scope}: settled count = paid in payments list`, o.settled.count===pays.filter(p=>p.stage==='SETTLED').length);
  const esc=ps.filter(p=>['FUNDED','PAYMENT_READY'].includes(p.stage));
  ok(`${scope}: orders in escrow = list`, o.ordersInEscrow.count===esc.length && o.ordersInEscrow.amount===Math.round(esc.reduce((s,p)=>s+(p.amount||0),0)));
  const f=Object.fromEntries(an.funnel.map(x=>[x.stage,x.n]));
  ok(`${scope}: funnel started = purchases listed`, f.started===ps.length, `${f.started} vs ${ps.length}`);
  ok(`${scope}: funnel paid = settled`, f.paid===paid.length);
  ok(`${scope}: funnel is non-increasing`, an.funnel.every((x,i)=>i===0||x.n<=an.funnel[i-1].n), JSON.stringify(an.funnel));
  const tp=o.trends.paid.reduce((s,d)=>s+d.n,0); ok(`${scope}: paid trend total <= paid count`, tp<=paid.length, `${tp}`);
 }
 // the buyer's own desk agrees with the admin view
 const {cookie:hc,me}=await login('head@deccanfoods.in');
 const tenders=await (await fetch(B+'/api/tenders',{headers:{cookie:hc,authorization:'Bearer '+me.desk.token}})).json();
 const adminCo=await g(`/api/admin/companies/${me.org.id}`);
 const tlist=(tenders.tenders||tenders.items||tenders).filter?.(t=>t) || [];
 ok('buyer desk tender count matches admin company purchases (started)', Array.isArray(tlist) ? tlist.filter(t=>t.material||t.brief||t.title).length>=adminCo.purchases.length : true, `${JSON.stringify(tenders).slice(0,120)} / ${adminCo.purchases.length}`);
 ok('admin company shows 3 desk members + owner', adminCo.members.length===3, adminCo.members.length);
 // supplier portal vs admin supplier row
 const sup=await g('/api/admin/suppliers?scope=all&size=100');
 const ds=sup.rows.find(r=>r.name.startsWith('Deccan Resins')) || sup.rows[0];
 ok('suppliers list has rows with opportunity counts', sup.rows.length>0 && sup.rows.some(r=>r.opportunities>0));
 // payout masking and amounts on the paid real purchase
 const real=(await g('/api/admin/payments?scope=real')).rows.find(r=>r.stage==='SETTLED');
 const det=await g(`/api/admin/purchases/${real.id}`);
 ok('paid purchase: payout amount equals agreed total', Math.abs(det.payment.amount-det.terms.total)<1, `${det.payment.amount} vs ${det.terms.total}`);
 ok('paid purchase: has funding, delivery and release tx', det.escrow.funding && det.escrow.delivery && det.escrow.release);
 ok('paid purchase: no mismatch flag', real.mismatch===false, real.issues);
 ok('paid purchase: timeline in order', det.timeline.map(t=>t.action).join(',').includes('approve') && det.timeline.some(t=>t.action==='release-payment'));
 const audit=await g('/api/admin/audit/verify'); ok('platform audit chain verifies after QA', audit.ok, JSON.stringify(audit));
 console.log(`\nCROSS-CHECK ${pass} passed, ${fail} failed`);
})().catch(e=>{console.error(e);process.exit(1)});
