const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');const html=fs.readFileSync(__dirname+'/../index.html','utf8');const restore=html.match(/    function restoreResult[^\n]+/)[0];
function setup(patch={}){const saved={finalized:true,score:100,wave:17,level:3,kills:1,lootCount:1,escapedCount:0,lootLostCount:0,auditMode:false,isRetired:false,isCleared:false,playerName:'A',submitStatus:'pending',...patch};let rendered=0;const c=vm.createContext({localStorage:{getItem:()=>JSON.stringify(saved)},RESULT_KEY:'x',renderResult(){rendered++},showScreen(){},fetchRanking(){}});vm.runInContext('let gameState;'+restore+';globalThis.restore=restoreResult',c);return {c,rendered:()=>rendered};}
test('review: valid stored defeat/clear and unavailable UUID remain displayable',()=>{for(const patch of [{},{isCleared:true,wave:30},{play:null}])assert.equal(setup(patch).c.restore(),true)});
test('review: corrupted clear progression and mismatched play identity are not accepted',()=>{for(const patch of [{isCleared:true,wave:1},{isCleared:true,isRetired:true,wave:30},{play:{id:'10000000-0000-4000-8000-000000000001',name:'B',clientVersion:'v'}}]){const x=setup(patch);assert.equal(x.c.restore(),false,JSON.stringify(patch));assert.equal(x.rendered(),0);}});
test('review: previous receipt callback leaves new game untouched, quota warning attaches only to current UUID',()=>{let callback,saves=0,draws=0,reads=0;const c=vm.createContext({GAME_SLUG:'maron_hikou',scoreStorage:null,CommonScoreQueue:{createScoreQueue:o=>{callback=o.onChange;return{}}},supabaseRpc(){throw Error('no network')},saveResult:()=>saves++,renderSubmission:()=>draws++,fetchRanking:()=>reads++,renderPending(){},document:{getElementById:()=>({classList:{contains:()=>true}})}});const code=html.slice(html.indexOf('    const scoreQueue=CommonScoreQueue.createScoreQueue('),html.indexOf('    function saveResult'));vm.runInContext('let gameState={finalized:true,play:{id:"new"},submitStatus:"pending"};'+code+';globalThis.get=()=>gameState;',c);callback({id:'old',state:'submitted'});assert.equal(draws,0);callback({id:'new',state:'pending',persisted:false});assert.equal(c.get().storageFailed,true);assert.equal(draws,1);assert.equal(saves,0);assert.equal(reads,0);});

// Exercise the real result controller with two independent sessions over one origin.
function ownerSession(storage){
  const c=vm.createContext({localStorage:storage,CommonScoreQueue:require('./score-queue.cjs'),
    GAME_SLUG:'maron_hikou',BEST_SCORE_KEY:'best',gameState:{},renderResult(){},renderPending(){},
    renderSubmission(){},showScreen(){},fetchRanking(){},playSound(){},
    document:{getElementById:()=>({classList:{contains:()=>false}})},
    async supabaseRpc(_,p){return [{accepted:true,result_first_score:p.p_score,result_best_score:p.p_score,
      result_play_count:1,result_normalized_name:p.p_display_name,result_display_name:p.p_display_name,
      is_first_play:true,is_new_best:true,was_duplicate:true}]}});
  vm.runInContext(html.match(/    function buildRankingScore[\s\S]*?\n    }/)[0]+
    html.slice(html.indexOf('    const RESULT_KEY='),html.indexOf('    function renderPending()'))+
    html.slice(html.indexOf('    function showResultScreen()'),html.indexOf('    function renderResult()'))+
    ';globalThis.queue=scoreQueue;globalThis.restore=restoreResult;',c);
  return c;
}
const key='maron_hikou:result:v1',play={id:'12345678-1234-4234-8234-123456789012',name:'Pilot',clientVersion:'v1'};
const base={play,playerName:play.name,finalized:true,score:42,wave:30,isCleared:true,isRetired:false,auditMode:false,
  level:1,kills:0,lootCount:0,escapedCount:0,lootLostCount:0,submitStatus:'pending'};
function sharedStore(){
  const m=new Map([[key,JSON.stringify(base)]]);
  return {m,get length(){return m.size},key:i=>[...m.keys()][i],getItem(k){if(k===key&&this.deny)throw Error('denied');return m.get(k)??null},
    setItem(k,v){if(k===key)this.writes++;m.set(k,v)},writes:0};
}
for(const condition of ['newer guest','missing','broken','denied','same'])test('late receipt: '+condition,async()=>{
  const storage=sharedStore(),a=ownerSession(storage);
  a.gameState={...base};
  a.queue.enqueue(play,310000042);
  if(condition==='newer guest'){
    const b=ownerSession(storage);b.gameState={...base,finalized:false,play:null,playerName:''};b.showResultScreen();
  }
  if(condition==='missing')storage.m.delete(key);
  if(condition==='broken')storage.m.set(key,'{');
  if(condition==='denied')storage.deny=true;
  const before=storage.m.get(key),writes=storage.writes;
  await a.queue.drain();
  assert.equal(storage.writes,writes);
  assert.equal(storage.m.get(key),before);
  assert.equal(a.gameState.submitStatus,'submitted');
  const receiptKey=a.queue.prefix+play.id;
  assert.equal(JSON.parse(storage.m.get(receiptKey)).state,'submitted');
  const reload=ownerSession(storage);
  if(condition==='newer guest'){assert.equal(reload.restore(),true);assert.equal(reload.gameState.submitStatus,'guest')}
  else if(condition==='same'){assert.equal(reload.restore(),true);assert.equal(reload.gameState.submitStatus,'submitted')}
  else assert.equal(reload.restore(),false);
});
test('only an exact receipt may confirm a restored result',()=>{
  const s=sharedStore(),a=ownerSession(s);a.queue.enqueue(play,310000042);
  const k=a.queue.prefix+play.id,entry=JSON.parse(s.m.get(k));entry.state='submitted';
  for(const change of [{p_score:42},{p_client_version:'other'},{p_display_name:'Else'},{p_game_slug:'other'},{p_submission_id:'x'}]){
    s.m.set(k,JSON.stringify({...entry,payload:{...entry.payload,...change}}));
    const b=ownerSession(s);assert.equal(b.restore(),true);assert.notEqual(b.gameState.submitStatus,'submitted');
  }
});

test('legacy storage warning clears only after reading the matching durable receipt',async()=>{
  const s=sharedStore();
  s.m.set(key,JSON.stringify({...base,storageFailed:true,submitStatus:'failed'}));
  const a=ownerSession(s);a.queue.enqueue(play,310000042);await a.queue.drain();
  const restored=ownerSession(s);assert.equal(restored.restore(),true);
  assert.equal(restored.gameState.submitStatus,'submitted');assert.equal(restored.gameState.storageFailed,false);
  const read=s.getItem.bind(s);
  s.getItem=k=>{if(k===a.queue.prefix+play.id)throw Error('denied');return read(k)};
  const blocked=ownerSession(s);assert.equal(blocked.restore(),true);
  assert.equal(blocked.gameState.storageFailed,true);assert.notEqual(blocked.gameState.submitStatus,'submitted');
});

for(const other of ['accepted','different score','no receipt'])test('lost response after same-run reload: '+other,async()=>{
  const s=sharedStore(),a=ownerSession(s);
  assert.equal(a.restore(),true);
  const ui={};a.document.getElementById=id=>ui[id]??={classList:{contains:()=>false}};
  a.t=k=>k;
  vm.runInContext(html.match(/    function renderSubmission[^\n]+/)[0],a);
  let unlock,calls=0;
  const gate=new Promise(resolve=>{unlock=resolve});
  a.supabaseRpc=async()=>{calls++;await gate;throw Error('ACK lost')};
  a.queue.enqueue(play,310000042);
  const pending=a.queue.drain();
  assert.equal(ui['submit-status'].textContent,'rankingSending');
  const before=s.m.get(key),receipt=a.queue.prefix+play.id;
  if(other!=='no receipt'){
    if(other==='different score'){
      const row=JSON.parse(s.m.get(receipt));row.payload.p_score--;
      s.m.set(receipt,JSON.stringify(row));
    }
    const b=ownerSession(s);assert.equal(b.restore(),true);
    await b.queue.drain();
    assert.equal(JSON.parse(s.m.get(receipt)).state,other==='accepted'?'submitted':'sending');
    assert.equal(b.gameState.submitStatus==='submitted',other==='accepted');
    assert.equal(b.gameState.storageFailed,other!=='accepted');
  }
  const committed=s.m.get(receipt);
  unlock();await pending;
  assert.equal(calls,1);
  assert.equal(s.m.get(key),before);
  assert.equal(ui['submit-status'].textContent,other==='accepted'?'rankingSent':'rankingSendFailed');
  if(other==='no receipt'){
    assert.equal(JSON.parse(s.m.get(receipt)).state,'pending');
    assert.equal(ui.retrySendBtn.hidden,false);
  }else{
    assert.equal(s.m.get(receipt),committed);
    await a.queue.drain();assert.equal(calls,1);
    const reopened=ownerSession(s);assert.equal(reopened.restore(),true);
    assert.equal(reopened.gameState.submitStatus==='submitted',other==='accepted');
  }
});

for(const ordering of ['prefetched','read denied then recovered','fresh'])test('defer contradictory run only: '+ordering,async()=>{
  const s=sharedStore(),seed=ownerSession(s);
  const other={...play,id:'22345678-1234-4234-8234-123456789012'};
  seed.queue.enqueue(play,310000041);
  seed.queue.enqueue(other,310000042);
  const row=seed.queue.prefix+play.id,before=s.m.get(row),snapshot=s.m.get(key);
  const c=ownerSession(s),calls=[],rpc=c.supabaseRpc;
  c.supabaseRpc=(method,args)=>{calls.push(args.p_submission_id);return rpc(method,args)};
  if(ordering==='prefetched')c.queue.list();
  const read=s.getItem.bind(s);
  if(ordering==='read denied then recovered')s.getItem=k=>{if(k===row)throw Error('blocked');return read(k)};
  assert.equal(c.restore(),true);
  s.getItem=read;
  await c.queue.drain();await c.queue.drain();
  assert.deepEqual(calls,[other.id]);
  assert.equal(s.m.get(row),before);assert.equal(s.m.get(key),snapshot);
  assert.equal(c.gameState.storageFailed,true);
  assert.notEqual(c.gameState.submitStatus,'submitted');
  assert.equal(JSON.parse(s.m.get(c.queue.prefix+other.id)).state,'submitted');
});

test('an embedded legacy sent status cannot overrule a contradictory local receipt',()=>{
  const s=sharedStore();
  s.m.set(key,JSON.stringify({...base,submitStatus:'submitted'}));
  const a=ownerSession(s);a.queue.enqueue(play,310000041);
  const b=ownerSession(s);assert.equal(b.restore(),true);
  assert.notEqual(b.gameState.submitStatus,'submitted');
  assert.equal(b.gameState.storageFailed,true);
});
