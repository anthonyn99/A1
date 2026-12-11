// Tests for js/d2l-sync.js's reconcile logic, run against a fake DOM.
//
// The parser has its own suite (test-d2l-ics.mjs); this covers the half that
// decides what actually lands in the user's data. Two cases here are the
// reason the file exists, and both caught real bugs during development:
//
//   "DONE RESTORED from the module-scope Map"
//       studyos.js replaces `tasks` wholesale on every remote update. A first
//       cut re-read `done` from that array on each reconcile, which meant the
//       replace overwrote the very value the Map was holding for it. The fix is
//       the learnDone / learnNewKeysOnly split: learn everything after a LOCAL
//       save, learn only unseen keys after a REMOTE one.
//
//   "zero-guard blocks"
//       An expired Brightspace link returns an HTML login page, which parses to
//       zero events, which without the guard reconciles to "delete everything".
//
// Run with:  npm run test:d2l:client
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'StudyOS/js/d2l-sync.js'), 'utf8');
const listeners={};
let classes=[{id:'c1',name:'Calculus II',code:'MATH 2202'}], events=[], tasks=[], d2lMap=null;
const el=()=>({style:{},querySelector:()=>el(),querySelectorAll:()=>[],appendChild(){},addEventListener(){},setAttribute(){},getAttribute:()=>'',remove(){},focus(){}});
const sb={console,Map,Set,JSON,Math,String,Number,Boolean,Array,Object,RegExp,Error,Promise,isNaN,parseInt,setTimeout,Date,
 localStorage:{_d:{},getItem(k){return this._d[k]??null},setItem(k,v){this._d[k]=v},removeItem(k){delete this._d[k]}},
 Blob:class{constructor(a){this.size=Buffer.byteLength(a[0])}},
 document:{readyState:'complete',getElementById:()=>null,createElement:()=>el(),head:{appendChild(){}},body:{appendChild(){}},addEventListener(){}}};
sb.window=sb; sb.window.addEventListener=(n,f)=>{(listeners[n]||=[]).push(f)};
sb.STUDYOS_CONFIG={cloudflare:{d2l:{enabled:true,baseUrl:'https://x.workers.dev'}}};
sb.STUDYOS_CONFIG_READY=()=>true; sb.fetch=async()=>({status:200,json:async()=>({ok:true})});
sb.uiAlert=async()=>true; sb.uiConfirm=async()=>true; sb.uiPrompt=async()=>'pw';
sb._sosBridge={getClasses:()=>classes,getEvents:()=>events,getTasks:()=>tasks,
 getD2LMap:()=>(d2lMap?JSON.parse(JSON.stringify(d2lMap)):null),
 applyD2L:(p)=>{if(p.events)events=p.events;if(p.tasks)tasks=p.tasks;if(p.map)d2lMap=p.map;return true}};
vm.createContext(sb); vm.runInContext(src,sb);
const I=sb._d2lInternals;

const iso=d=>{const x=new Date();x.setDate(x.getDate()+d);
 return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0')};
const feed=(items)=>({ok:true,courses:[],items});
const it=(k,o={})=>({key:k,uid:k+'@d2l',courseKey:'MATH2202',title:'HW '+k,type:'hw',
 date:iso(5),time:'',allDay:true,isUtc:false,tzid:'',dtRaw:'',description:'',rrule:'',...o});
d2lMap={version:1,lastSyncAt:0,horizonDays:210,lookbackDays:30,
 courses:{MATH2202:{classId:'c1',label:'MATH 2202',importAs:'auto',enabled:true}}};

let pass=0,fail=0;
const chk=(n,c,x='')=>{c?(pass++,console.log('  ok   '+n)):(fail++,console.log('  FAIL '+n+'  '+x))};

// 1. First import.
let rep=I.reconcile(feed([it('k1'),it('k2')]),d2lMap);
chk('2 added',rep.added===2);
sb._sosBridge.applyD2L({events:rep.events,tasks:rep.tasks,map:d2lMap});
chk('both landed as tasks (all-day hw)',tasks.length===2&&events.length===0);
const origId=tasks[0].id;

// 2. Tick one, and set a grade weight on nothing (tasks have priority instead).
tasks[0].done=true; tasks[0].priority='high'; tasks[0].notes='my note';
rep=I.reconcile(feed([it('k1'),it('k2')]),d2lMap);
const k1=rep.tasks.find(t=>t._d2l.k==='k1');
chk('DONE preserved through re-sync',k1.done===true,'done='+k1.done);
chk('priority preserved (local wins)',k1.priority==='high','priority='+k1.priority);
chk('notes preserved (local wins)',k1.notes==='my note');
chk('id is stable (TaskHub mirror key)',k1.id===origId,k1.id+' vs '+origId);
sb._sosBridge.applyD2L({events:rep.events,tasks:rep.tasks,map:d2lMap});

// 3. THE HAZARD: wholesale replace wipes the tick from the array.
listeners['fb-sos-saved'].forEach(f=>f({}));await new Promise(r=>setTimeout(r,5));listeners['fb-sos-remote'].forEach(f=>f({detail:{}}));
await new Promise(r=>setTimeout(r,10));
tasks=tasks.map(t=>({...t,done:false,priority:'medium'}));
chk('array no longer has the tick',tasks[0].done===false);
rep=I.reconcile(feed([it('k1'),it('k2')]),d2lMap);
const k1b=rep.tasks.find(t=>t._d2l.k==='k1');
chk('DONE RESTORED from the module-scope Map',k1b.done===true,'done='+k1b.done);

// 4. D2L wins on its own fields.
rep=I.reconcile(feed([it('k1',{title:'HW 1 (revised)',date:iso(9)}),it('k2')]),d2lMap);
const k1c=rep.tasks.find(t=>t._d2l.k==='k1');
chk('title updated from D2L',k1c.title===undefined&&k1c.name==='HW 1 (revised)',k1c.name);
chk('date updated from D2L',k1c.dueDate===iso(9),k1c.dueDate);
chk('still ticked after a D2L-side edit',k1c.done===true);
chk('counted as updated',rep.updated===1&&rep.added===0,JSON.stringify({a:rep.added,u:rep.updated}));

// 5. Manual items are never touched.
events=[{id:'mine',name:'My event',date:iso(3),classId:'c1'}];
tasks=tasks.concat([{id:'minet',name:'My task',dueDate:iso(3),classId:'c1',done:false}]);
rep=I.reconcile(feed([it('k1')]),d2lMap);
chk('manual event survives',rep.events.some(e=>e.id==='mine'));
chk('manual task survives',rep.tasks.some(t=>t.id==='minet'));
chk('removed counts the dropped import',rep.removed===1,'removed='+rep.removed);

// 6. Timed non-hw item becomes an event, not a task.
rep=I.reconcile(feed([it('e1',{type:'exam',allDay:false,time:'09:30'})]),d2lMap);
chk('timed exam becomes an event',rep.events.some(e=>e._d2l&&e._d2l.k==='e1'));
chk('and not a task',!rep.tasks.some(t=>t._d2l&&t._d2l.k==='e1'));

// 7. UTC localization.
const lt=I.localizeTime({allDay:false,time:'14:30',isUtc:true,dtRaw:'20260114T143000Z',date:'2026-01-14'});
chk('UTC converted to local',/^\d{2}:\d{2}$/.test(lt.time),JSON.stringify(lt));
const lt2=I.localizeTime({allDay:false,time:'09:30',isUtc:false,tzid:'America/New_York',date:'2026-01-14'});
chk('floating TZID left alone',lt2.time==='09:30'&&lt2.date==='2026-01-14',JSON.stringify(lt2));

// 8. Zero guard.
rep=I.reconcile(feed([]),d2lMap);
chk('zero-guard blocks',!!I.guard(rep),String(I.guard(rep)).slice(0,60));

// 9. Course auto-match.
chk('MATH 2202 matches code math-2202',
  I.guessClassId({key:'MATH2202',label:'MATH 2202'},[{id:'z',name:'Calc',code:'math-2202'}])==='z');
chk('no match returns empty',I.guessClassId({key:'ZZZ999',label:'ZZZ'},[{id:'z',name:'Calc',code:'math-2202'}])==='');

// ── v2: one deadline per D2L item, courses keyed by D2L course id ─────────
// 10. Map upgrade: v1's title-guessed "courses" are dropped, real ones kept.
const up=I.upgradeMap({version:1,courses:{FINALEXAM:{},QUIZ1CHAPTER12:{},ou4034534:{classId:'c1'}}});
chk('v1 junk course keys dropped',Object.keys(up.courses).join()==='ou4034534',Object.keys(up.courses).join());
chk('types default to assignments, quizzes, discussions',
  up.types.assignment&&up.types.quiz&&up.types.discussion&&!up.types.checklist&&!up.types.module);
chk('auto-sync defaults on',up.autoSync===true);

// 11. Type filter + exams as events, everything handed in as tasks.
classes=[{id:'c1',name:'Data Structures',code:''}]; events=[]; tasks=[];
const m2=I.defaultMap(); m2.courses.ou1={classId:'c1',label:'Data Structures',importAs:'auto',enabled:true};
const v2=(k,o={})=>({key:k,courseKey:'ou1',title:'Item '+k,type:'hw',tool:'assignment',phase:'due',
 date:iso(5),time:'03:59',allDay:false,isUtc:false,tzid:'',dtRaw:'',url:'https://d2l/x/'+k,...o});
const p2={ok:true,located:true,courses:[{key:'ou1',label:'Data Structures'}],items:[
 v2('a1'), v2('q1',{tool:'quiz',type:'quiz'}), v2('x1',{tool:'quiz',type:'exam',title:'Midterm Exam'}),
 v2('d1',{tool:'discussion'}), v2('c1',{tool:'checklist'}), v2('m1',{tool:'module'})]};
rep=I.reconcile(p2,m2);
chk('checklists and module dates filtered out',!rep.tasks.concat(rep.events).some(i=>/^(c1|m1)$/.test(i._d2l&&i._d2l.k)));
chk('a timed quiz is a task (it is handed in)',rep.tasks.some(t=>t._d2l.k==='q1'));
chk('a due exam is a task, typed exam (countdown)',rep.tasks.some(t=>t._d2l.k==='x1'&&t.type==='exam')&&!rep.events.some(e=>e._d2l.k==='x1'));
chk('a due quiz is a task, typed quiz',rep.tasks.find(t=>t._d2l.k==='q1').type==='quiz');
chk('assignment and discussion are tasks',['a1','d1'].every(k=>rep.tasks.some(t=>t._d2l.k===k)));
chk('a new task links to its D2L page',rep.tasks.find(t=>t._d2l.k==='a1').notes==='https://d2l/x/a1');
chk('deadlines counted per course',rep.byCourse.ou1===4,JSON.stringify(rep.byCourse));
m2.types.checklist=true;
chk('turning checklists on imports them',I.reconcile(p2,m2).tasks.some(t=>t._d2l.k==='c1'));
m2.types.checklist=false;

// 12. An import made under a v1 key becomes the v2 item: same id, tick kept, nothing removed.
tasks=[{id:'old1',name:'Quiz 1 (Chapter 1 & 2) - Due',dueDate:iso(5),classId:'c1',done:true,priority:'high',notes:'mine',_d2l:{k:'oldkey'}}];
events=[];
listeners['fb-sos-saved'].forEach(f=>f({}));await new Promise(r=>setTimeout(r,5));
rep=I.reconcile({ok:true,located:true,courses:[],items:[v2('new1',{tool:'quiz',type:'quiz',title:'Quiz 1 (Chapter 1 & 2)'})]},m2);
const mig=rep.tasks.find(t=>t._d2l.k==='new1');
chk('old import adopted: id kept',mig&&mig.id==='old1',mig&&mig.id);
chk('old import adopted: tick, priority, notes kept',mig&&mig.done===true&&mig.priority==='high'&&mig.notes==='mine');
chk('nothing counted as removed or added',rep.removed===0&&rep.added===0,JSON.stringify({r:rep.removed,a:rep.added}));
chk('no duplicate left behind',rep.tasks.length===1,rep.tasks.length);

// 13. Course matching on real D2L labels.
const cls=[{id:'h',name:'Survey of World History II'},{id:'d',name:'DSA',code:'CS 3305'},{id:'a',name:'Art in Society'}];
chk('code from titles matches the class code',I.guessClassId({key:'ou1',label:'Data Structures',code:'CS 3305'},cls)==='d');
chk('word overlap matches a longer class name',I.guessClassId({key:'ou2',label:'World History II'},cls)==='h');
chk('exact label matches',I.guessClassId({key:'ou3',label:'Art in Society'},cls)==='a');
chk('an unrelated course matches nothing',I.guessClassId({key:'ou4',label:'Computer Organization Arch'},cls)==='');

// 14. "New class" gets an id up front and is listed for creation.
const m3=I.defaultMap(); m3.courses.ou9={classId:'__new__',label:'Computer Organization Arch',code:'',enabled:true};
const nc=I.pendingClasses(m3);
chk('new class minted with the course name',nc.length===1&&nc[0].name==='Computer Organization Arch'&&m3.courses.ou9.classId===nc[0].id);

// 15. Automatic sync.
let applied=0; const realApply=sb._sosBridge.applyD2L;
sb._sosBridge.applyD2L=(p)=>{applied++;return realApply(p)};
sb.localStorage.setItem('sos_d2l_token','tok');
classes=[{id:'c1',name:'Data Structures',code:''}]; events=[]; tasks=[];
d2lMap=I.defaultMap(); d2lMap.courses.ou1={classId:'c1',label:'Data Structures',importAs:'auto',enabled:true};
let feedNow=p2, calls=0;
sb.fetch=async()=>{calls++;return {status:200,json:async()=>JSON.parse(JSON.stringify(feedNow))}};
let r=await I.autoSync();
chk('auto-sync applies on its own',r.applied===true&&applied===1&&tasks.length===4,JSON.stringify(r));
chk('it records when it ran',d2lMap.lastSyncAt>0);
r=await I.autoSync();
chk('a second open within 6 h does not call the Worker',r.skipped==='recent'&&calls===1,JSON.stringify(r));
r=await I.autoSync({force:true});
chk('an unchanged feed writes nothing',r.applied===false&&applied===1,JSON.stringify(r));
feedNow={ok:true,located:true,courses:p2.courses,items:[v2('a1')]};
r=await I.autoSync({force:true});
chk('a mass removal is not applied automatically',r.blocked==='mass removal'&&applied===1,JSON.stringify(r));
chk('and marks the button for a look',!!I.getAttention());
feedNow={ok:true,located:true,courses:p2.courses.concat([{key:'ou7',label:'Calculus'}]),items:p2.items};
r=await I.autoSync({force:true});
chk('a new course is flagged for matching',/Calculus/.test((I.getAttention()||{}).msg||''),JSON.stringify(I.getAttention()));
sb.localStorage.removeItem('sos_d2l_token');
r=await I.autoSync({force:true});
chk('no session on this device: silent skip',r.skipped==='no session');

// 16. The course pages check (bridge) merged into the feed.
const now=Date.now();
const feedV={ok:true,located:true,fetchedAt:now-3600e3,courses:[{key:'ou1',label:'Data Structures'}],items:[
 v2('f1',{tool:'quiz',type:'quiz',title:'Quiz 2',objectId:'qi5',isUtc:true,dtRaw:'20261006T035900Z',date:'2026-10-06',time:'03:59'}),
 v2('f2',{title:'Lab 4 Submission',isUtc:true,dtRaw:'20261017T035900Z',date:'2026-10-17',time:'03:59'}),
 v2('f3',{title:'Only In Calendar',isUtc:true,dtRaw:'20261020T035900Z',date:'2026-10-20',time:'03:59'})]};
const mv=I.defaultMap(); mv.courses.ou1={classId:'c1',label:'Data Structures',enabled:true};
mv.verify={at:now,checkedAt:now,ous:['1'],errors:{},items:[
 {ou:'1',tool:'quiz',id:'qi5',title:'Quiz 2',due:'2026-10-08T03:59:00.000Z'},           // moved: page is newer
 {ou:'1',tool:'assignment',id:'db9',title:'Lab 4 Submission',due:'2026-10-17T03:59:00.000Z'}, // same, matched by title
 {ou:'1',tool:'assignment',id:'db10',title:'Hidden Essay',due:iso(10)+'T15:00:00.000Z'}]}; // not on the calendar
let vr=I.withVerify(feedV,mv);
const vi=k=>vr.payload.items.find(i=>i.key===k);
chk('a newer page date corrects the feed',vi('f1').date==='2026-10-08'&&vi('f1').verified==='fixed',JSON.stringify(vi('f1')));
chk('same item matched by title, untouched',vi('f2').date==='2026-10-17'&&!vi('f2').verified);
chk('an item hidden from the calendar is added',vr.payload.items.some(i=>i.title==='Hidden Essay'&&i.courseKey==='ou1'));
chk('stats count it all',vr.stats.fixed===1&&vr.stats.added===1&&vr.stats.matched===2&&vr.stats.onlyFeed===1,JSON.stringify(vr.stats));
mv.verify.at=now-7200e3;     // the page read is OLDER than the feed: the feed wins
vr=I.withVerify(feedV,mv);
chk('an older page read never overrides a newer feed',vi('f1').date==='2026-10-06');
mv.verify.at=now-30*864e5;   // three weeks old: adds nothing
vr=I.withVerify(feedV,mv);
chk('a stale check adds nothing',!vr.payload.items.some(i=>i.title==='Hidden Essay'));
mv.verify.at=now;
classes=[{id:'c1',name:'Data Structures',code:''}]; events=[]; tasks=[];
rep=I.reconcile(feedV,mv);
chk('the hidden item becomes a task in its class',rep.tasks.some(t=>t.name==='Hidden Essay'&&t.classId==='c1'));
chk('reconcile reports the check',rep.verify&&rep.verify.added===1);

// 17. Starts are events, due dates are tasks (Veda, 2026-12-10).
classes=[{id:'c1',name:'Data Structures',code:''}]; events=[]; tasks=[];
const ms=I.defaultMap(); ms.courses.ou1={classId:'c1',label:'Data Structures',importAs:'auto',enabled:true};
const pS={ok:true,located:true,courses:[{key:'ou1',label:'Data Structures'}],items:[
 v2('qd',{tool:'quiz',type:'exam',title:'Midterm Exam',phase:'due',objectId:'qi7',isUtc:true,dtRaw:iso(5).replace(/-/g,'')+'T035900Z'}),
 v2('qs',{tool:'quiz',type:'exam',title:'Midterm Exam',phase:'start',objectId:'qi7',date:iso(2),time:'12:00'})]};
rep=I.reconcile(pS,ms);
const opens=rep.events.find(e=>e._d2l.k==='qs');
chk('a start is an event named "... opens"',opens&&opens.name==='Midterm Exam opens'&&opens.time==='12:00',JSON.stringify(opens));
chk('the opening is typed other, so the countdown lists the exam once',opens&&opens.type==='other');
chk('its due date is a task',rep.tasks.some(t=>t._d2l.k==='qd'&&t.name==='Midterm Exam'&&t.type==='exam'));
chk('starts are not counted as deadlines',rep.byCourse.ou1===1,JSON.stringify(rep.byCourse));
// A v2 exam event under the same key becomes a task with the same id.
events=[{id:'ev1',name:'Midterm Exam',date:iso(5),time:'03:59',classId:'c1',type:'exam',notif:'none',weight:20,_d2l:{k:'qd'}}];
tasks=[];
rep=I.reconcile(pS,ms);
const conv=rep.tasks.find(t=>t._d2l.k==='qd');
chk('an exam imported as an event becomes a task, same id',conv&&conv.id==='ev1',JSON.stringify(conv));
chk('and no exam event is left behind',!rep.events.some(e=>e._d2l.k==='qd'));
chk('counted as an update, nothing removed',rep.removed===0&&rep.updated===1,JSON.stringify({r:rep.removed,u:rep.updated}));
// The course pages check never lands on an "opens" event.
ms.verify={at:Date.now(),checkedAt:Date.now(),ous:['1'],errors:{},items:[
 {ou:'1',tool:'quiz',id:'qi7',title:'Midterm Exam',due:iso(6)+'T15:00:00.000Z'}]};
vr=I.withVerify(Object.assign({fetchedAt:Date.now()-3600e3},pS),ms);
chk('a page row matches the deadline, not the opening',
  vr.payload.items.find(i=>i.key==='qd').verified==='fixed'&&!vr.payload.items.find(i=>i.key==='qs').verified,JSON.stringify(vr.stats));
delete ms.verify;
// A map synced under the old rules syncs on the next open, despite the 6 h clock.
sb.localStorage.setItem('sos_d2l_token','tok');
d2lMap=JSON.parse(JSON.stringify(ms)); d2lMap.lastSyncAt=Date.now(); d2lMap.rulesV=1;
sb.localStorage.setItem('sos_d2l_last',String(Date.now()));
feedNow=pS; calls=0;
r=await I.autoSync();
chk('old rules: syncs now, ignoring the 6 h throttle',calls===1&&r.applied===true,JSON.stringify(r));
chk('and records the new rules',d2lMap.rulesV===2);
r=await I.autoSync();
chk('then the throttle holds again',r.skipped==='recent');
sb.localStorage.removeItem('sos_d2l_token');

// 18. Auto sign-in: the check runs through the PC helper, which may sign in by
// itself; a rejected saved password must surface as its own state.
{
  const posts=[]; let reply={ok:false,kind:'signin_needed'};
  const b={...sb,STUDYOS_CONFIG:{cloudflare:{d2l:{enabled:true,baseUrl:'https://x.workers.dev'},ai:{baseUrl:'http://127.0.0.1:8781'}}},
    fetch:async(u,o)=>{ if(/\/health$/.test(u)) return {ok:true,json:async()=>({ok:true})};
      posts.push({u,body:JSON.parse(o.body)}); return {ok:true,json:async()=>reply}; }};
  b.window=b; vm.createContext(b); vm.runInContext(src,b);
  const J=b._d2lInternals;
  const mv=J.defaultMap(); mv.courses.ou5={classId:'c1',label:'X',enabled:true};
  let v=await J.refreshVerify(mv,'d2l.example.edu',true);
  chk('helper signed out and no saved login: "signin"',v==='signin',v);
  chk('the check posts host and course ids only',posts[0].u.endsWith('/api/d2l/verify')&&JSON.stringify(posts[0].body.ous)==='["5"]'&&!('password' in posts[0].body));
  reply={ok:false,kind:'login_bad'};
  v=await J.refreshVerify(mv,'d2l.example.edu',true);
  chk('a rejected saved password is its own state',v==='login_bad',v);
  reply={ok:true,at:1,items:[{ou:5,tool:'quiz',id:'qi1',title:'Q',due:'2026-12-12T04:59:00Z'}],autoLogin:'ok'};
  v=await J.refreshVerify(mv,'d2l.example.edu',true);
  chk('after an automatic sign-in the check lands',v==='updated'&&mv.verify.items.length===1,v);
}

console.log('\n'+pass+' passed, '+fail+' failed');
process.exit(fail?1:0);
