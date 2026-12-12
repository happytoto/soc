// Run with node .github/scripts/test_delegation_workbench.cjs from a trusted checkout.
// Tests the standalone app's state transitions with a minimal local DOM and storage.
const fs = require("node:fs");
const path = require("node:path");
const html = fs.readFileSync(path.join(__dirname, "../../tools/delegation-workbench/index.html"), "utf8");
console.log(runSuite(html));

function runSuite(html, additional = "") {
  const script = html.split("<script>")[1].split("</script>")[0];
  const browser = String.raw`
let sequence = 0;
const events = {}, nodes = {}, memory = new Map();
let focused = null;
const localStorage = {
  get length(){ return memory.size; },
  key: index => [...memory.keys()][index],
  getItem: key => memory.get(key) ?? null,
  setItem: (key,value) => memory.set(key,value),
  removeItem: key => memory.delete(key)
};
const crypto = {randomUUID: () => String(++sequence)};
const structuredClone = value => JSON.parse(JSON.stringify(value));
class Event {}
function node(id) {
  return nodes[id] ??= {
    id, innerHTML:"", textContent:"", lastChild:{},
    classList:{toggle(){},add(){},remove(){}},
    focus(){ focused=id; },
    scrollIntoView(){}, setAttribute(){}, removeAttribute(){},
    showModal(){ this.open=true; }, close(){ this.open=false; },
    dispatchEvent(){ fill(id.split('"')[1],this.value); }
  };
}
const document = {
  getElementById:node, querySelector:node, querySelectorAll:()=>[],
  addEventListener:(key,handler)=>events[key]=handler
};
const window = {confirm:()=>true, scrollTo(){}, addEventListener(){}};
const setTimeout = ()=>0, clearTimeout = ()=>{};
`;
  const cases = String.raw`
let count=0;
function ok(condition,label){
  if(!condition)throw new Error(label);
  count++;
}
function fill(key,value){
  events.input({target:{
    dataset:{model:key},type:typeof value==="boolean"?"checkbox":"text",
    value,checked:value,removeAttribute(){}
  }});
}
const click=(name,dataset={})=>action[name]({dataset});
{
  ok(libraryView().includes("내 위임 업무"),"initial list");
  const old=blank();
  delete old.brief;
  old.job.title="이전 업무";
  old.job.slug="older";
  old.stage=1;
  old.answers[1]="기존 답변";
  localStorage.setItem(STORAGE,JSON.stringify(old));
  migrate();
  migrate();
  ok(listRecords().length===1 && listRecords()[0].task.answers[1]==="기존 답변","v1 migration is repeatable");
  for(const key of Object.keys(seedBriefs)){
    click("sample",{key});
    ok(readyForReview(s),key+" brief");
    click("manual-draft");
    ok(s.interviewDone && proposeRules(s).length>=5 && suggestedTool().content,key+" manual");
  }
  click("sample",{key:"audit"});
  const id=activeId;
  fill("brief.due","2020-01-12");
  click("begin");
  ok(late(s)&&s.brief.phase==="active","overdue");
  click("submit-task");
  ok(s.brief.phase==="active","output required");
  fill("brief.result","결과 자료");
  click("submit-task");
  click("approve");
  ok(s.brief.phase==="review","approval guard");
  fill("brief.feedback","다시 대조");
  click("return-task");
  ok(s.brief.phase==="active" && handoff(s).includes("다시 대조"),"revision");
  fill("brief.result","수정본");
  click("submit-task");
  for(let i=0;i<3;i++)fill("brief.approved."+i,true);
  click("approve");
  ok(s.brief.phase==="done"&&!late(s),"completed");
  click("home");
  click("open-task",{id});
  ok(checkedAll(s)&&s.brief.events.length>=4,"reopen completed review");
  click("manual-draft");
  click("process-ok");
  ok(s.reviewed && s.stage===2,"manual approval");
  fill("run1","실행 기록");
  fill("skipTools",true);
  click("tool-next");
  ok(s.stage===3&&s.rules.length===5,"proof rules");
  fill("trial.output","통제 ID 증적 ID 상태");
  fill("trial.used","없음");
  fill("trial.rebuilt","표");
  fill("trial.next","양식");
  for(let i=1;i<5;i++){
    fill("trial.manual."+i+".state","pass");
    fill("trial.manual."+i+".evidence","증적 "+i);
  }
  click("evaluate");
  ok(proofPassed(s),"proof pass");
  click("proof-next");
  click("no-issue");
  ok(canExport(s)&&exportFiles(s).has("handoff.md"),"export");
  click("home");
  click("duplicate",{id});
  ok(s.brief.phase==="draft"&&!s.brief.result&&!s.run1&&!s.brief.approved.length,"clean copy");
  const next=activeId;
  click("home");
  click("archive",{id:next});
  ok(chooseRecord(next).task.brief.archived,"archive");
  click("archive",{id:next});
  ok(!chooseRecord(next).task.brief.archived,"unarchive");
  const saved=listRecords().map(row=>row.task);
  memory.clear();
  restoreDesk({format:"delegation-library-v2",tasks:saved});
  ok(listRecords().length===saved.length,"roundtrip");
  restoreDesk({format:"delegation-library-v2",tasks:saved});
  ok(listRecords().length===saved.length,"repeat import");
  startTask("오늘 작업");
  click("begin");
  ok(focused.includes("brief.owner"),"focus missing owner");
  fill("brief.owner","<img src=x>");
  fill("brief.deliverable","파일");
  fill("brief.checks","기준");
  click("add-check",{index:1});
  click("add-check",{index:1});
  ok(checkLines(s).length===2,"add suggestions once");
  ok(!briefView().includes("<img src=x>"),"escaped preview");
  const initial=activeId;
  localStorage.setItem(RECORD_PREFIX+initial,JSON.stringify({task:old,updated:12}));
  fill("brief.owner","편집자");
  ok(activeId!==initial&&chooseRecord(initial).task.job.title==="이전 업무","concurrent changes");
  click("home");
  restoreDesk(old);
  ok(s.job.title==="이전 업무","v1 restore");
  click("home");
  const row=blank();
  row.brief.due=localDate();
  ok(matchesFilter(row,"today")&&!late(row),"today");
  row.brief.phase="done";
  ok(!matchesFilter(row,"today"),"today excludes done");
  row.brief.phase="active";
  row.brief.archived=true;
  ok(!matchesFilter(row,"today"),"today excludes archived");
  searchTerm="자료";
  filter="today";
  click("open-task",{id:listRecords()[0].id});
  click("home");
  ok(filter==="today"&&searchTerm==="자료","preserve filters");
  click("sample",{key:"event"});
  click("home");
  ok(filter==="all"&&!searchTerm,"show newly created items");
}
{
  const item=blank();
  item.job.title="골프 쇼츠";
  item.brief.owner="김팀장";
  item.sources=[{name:"clip.CSV",text:"confidential contents"}];
  ok(taskMatches(item,"김팀장 골프쇼츠 clip.csv"),"search across fields");
  ok(!taskMatches(item,"confidential contents"),"do not index attachment contents");
  startTask("다른 탭에서 보관");
  const id=activeId;
  const row=chooseRecord(id);
  row.task.brief.archived=true;
  localStorage.setItem(RECORD_PREFIX+id,JSON.stringify({task:row.task,updated:34}));
  const before=memory.size;
  click("home");
  ok(memory.size===before&&chooseRecord(id).task.brief.archived,"stale read-only tab");
  startTask("날짜 지정");
  click("pick-date",{offset:"0"});
  ok(s.brief.due===localDate(),"today");
  click("pick-date",{offset:"1"});
  ok(Date.parse(s.brief.due)-Date.parse(localDate())===86400000,"tomorrow");
  click("pick-date");
  ok(!s.brief.due,"clear due date");
  click("home");
  el("copy-buffer").select=()=>{};
  manualCopy("</textarea><img>");
  ok(el("modal-content").innerHTML.includes("&lt;/textarea&gt;")&&focused==="copy-buffer","copy fallback");
  click("close");
  ok(!handoffActions().includes("share-brief"),"unsupported device");
  ok(typeof action["share-brief"]==="function","share action");
  click("sample",{key:"meeting"});
  fill("brief.result","r");
  click("submit-task");
  fill("brief.approved.0",true);
  click("approve");
  ok(focused.includes("approved.1"),"focus first pending criterion");
  ok(reviewProgress().includes("1 / 3"),"review count");
  fill("brief.feedback","기존 메모");
  click("open-checks");
  const first=s.brief.feedback;
  ok(first.startsWith("기존 메모")&&first.includes(checkLines(s)[1])&&!first.includes(checkLines(s)[0]),"unchecked only");
  click("open-checks");
  ok(first===s.brief.feedback,"no duplicate feedback");
  fill("brief.reviewer","테스트검수");
  ok(reviewRecord(s).includes("테스트검수")&&reviewRecord(s).includes("- [x]"),"review record");
  ok(!handoff(s).includes("테스트검수"),"reviewer excluded from brief");
  ok(validateBackup(s).brief.reviewer==="테스트검수","reviewer restore");
  click("home");
}

{
  startTask("자료 첨부");
  s.sources.push({name:"문서.md",text:"별도원문"});
  ok(briefView().includes('id="sources"')&&handoff(s).includes("문서.md")&&!handoff(s).includes("별도원문"),"attachment scope");
  click("remove-source",{index:0});
  ok(!s.sources.length,"remove sources");
  click("sample",{key:"compare"});
  const plain=handoff(s,"message");
  ok(!plain.startsWith("#")&&plain.includes("[완료 기준]\n1. "),"plain message");
  ok(handoff(s).includes("## 완료 기준\n- [ ] "),"markdown file");
  click("sample",{key:"shorts"});
  ok(!handoff(s).includes("input/clip.mp4")&&formatRunPrompt("first").includes("input/clip.mp4"),"sample notes");
  fill("brief.includeContext",true);
  ok(handoff(s).includes("input/clip.mp4"),"include context");
  const prior=blank();
  delete prior.brief.includeContext;
  ok(validateBackup(prior).brief.includeContext,"older records");
  click("view-message");
  ok(el("modal-content").innerHTML.includes("[완료 기준]"),"mobile preview");
  click("close");
  startTask("회의");fill("brief.owner","김");fill("brief.deliverable","자료");fill("brief.checks","누락 확인");
  click("manual-draft");
  ok(s.question===1&&interview().includes("finish-interview"),"one unanswered field");
  fill("answers.1","회의 메모");click("finish-interview");
  ok(s.interviewDone&&s.process.inputs==="회의 메모","go directly to review");click("home");
}

{startTask("인터뷰");click("start");fill("answers.0","원래 답");click("question",{index:6});ok(s.question===6&&s.answers[0]==="원래 답","jump to topic");click("finish-interview");ok(s.question===1&&!s.interviewDone,"jump cannot bypass checks");click("home");}

{click("sample",{key:"meeting"});click("manual-draft");fill("process.inputs","수정한 위치");click("reopen");ok(s.answers[1]==="수정한 위치","review edits carry back");fill("answers.0","변경");ok(el("question-nav").innerHTML.includes("1번 시작 작성됨"),"live interview state");click("home");}

{click("sample",{key:"compare"});click("manual-draft");ok(manualDraftText().includes("최종 검증 전")&&manualDraftText().includes(s.job.title),"draft marked");ok(!canExport(s)&&interview().includes("save-draft"),"draft keeps final gating");click("home");}

{click("sample",{key:"audit"});click("manual-draft");click("process-ok");fill("run1","실행");fill("skipTools",true);click("tool-next");click("evaluate");ok(focused.includes("trial.output"),"focus missing trial");s.trial.first=s.rules.map(r=>({state:"pass",evidence:"확인",name:r.name}));s.trial.result=s.trial.first;ok(proof().includes("retry-details")&&proof().includes("통과 5"),"recheck controls");el("retry-details").hidden=true;fill("trial.output","new");ok(!el("retry-details").hidden,"edits allow recheck");click("home");}

{const archivedTask=blank();archivedTask.job.title="복원 연습";archivedTask.brief.archived=true;
restoreDesk({format:"delegation-library-v2",tasks:[archivedTask]});
ok(screen==="list"&&filter==="archive"&&libraryView().includes("복원 연습"),"find archived imports");
restoreDesk(archivedTask);ok(!s.brief.archived&&filter==="all","individual restore opens active copy");click("home");}

{{ok(parseBackup(String.fromCharCode(65279)+"{}") instanceof Object,"read UTF-8 BOM");
let problem="";try{parseBackup("private_data");}catch(e){problem=e.message}
ok(problem.includes("업무 백업")&&!problem.includes("private_data"),"safe error message");
const count=listRecords().length;try{restoreDesk({format:"delegation-library-v2",tasks:[blank(),{}]})}catch(e){problem=e.message}
ok(problem.includes("2번째")&&count===listRecords().length,"batch validation before writes");}}

{{startTask("원본".repeat(40));const original=activeId;click("home");
click("duplicate",{id:original});const one=s.job.slug,copy=activeId;click("home");
click("duplicate",{id:copy});ok(s.job.title.endsWith("(복사 2)")&&s.job.title.length<=80,"copies get distinct names");
ok(slugOk(one)&&slugOk(s.job.slug)&&s.job.slug!==one,"unique folder names for long titles");click("home");}}

{{click("sample",{key:"audit"});click("manual-draft");click("process-ok");fill("run1","실행");fill("skipTools",true);click("tool-next");
s.trial.first=s.rules.map(r=>({state:"pass",evidence:"근거",name:r.name}));s.trial.result=s.trial.first;
ok(currentReport().includes("통과 5")&&!currentReport().includes("재검증 필요"),"current verdict shown");
fill("trial.output","변경 후");s=validateBackup(JSON.parse(JSON.stringify(s)));
ok(proof().includes("재검증 필요")&&currentReport().includes("<details><summary>이전 기록")&&!proofPassed(s),"stale verdict stays collapsed on reopen");click("home");}}

{{startTask("정산");ok(listHint(s)==="담당자 입력","show next required field in list");click("home");
click("sample",{key:"meeting"});ok(listHint(s)==="위임장 전달하기","ready handoff hint");
click("begin");ok(listHint(s)==="결과물 기록하기","waiting for results");
fill("brief.result","회의록");click("submit-task");ok(listHint(s).includes("개 남음"),"outstanding checks in list");click("home");}}

{{click("sample",{key:"meeting"});click("jump-next");ok(focused.includes("copy-brief")&&s.brief.phase==="draft","jump does not send");
click("begin");click("jump-next");ok(focused.includes("brief.result"),"jump to result");
fill("brief.result","회의록");click("submit-task");fill("brief.approved.0",true);click("jump-next");ok(focused.includes("approved.1")&&!s.brief.approved[1],"jump to pending check");click("home");}}

{{click("sample",{key:"meeting"});fill("brief.privateNote","내부메모999");fill("brief.feedback","공유메모888");
ok(!handoff(s).includes("내부메모999")&&!reviewRecord(s).includes("내부메모999")&&!formatRunPrompt("first").includes("내부메모999")&&handoff(s).includes("공유메모888"),"separate internal notes from feedback");
ok(validateBackup(s).brief.privateNote==="내부메모999","recover internal notes");
const origin=activeId;click("home");click("duplicate",{id:origin});ok(!s.brief.privateNote,"keep internal notes out of copies");click("home");}}

{{click("sample",{key:"client"});click("begin");fill("brief.result","검수자만 보는 링크");click("submit-task");
click("preview-revision");ok(focused.includes("brief.feedback"),"revision requires feedback");
fill("brief.feedback","이름 다시 확인 <b>");click("preview-revision");
const body=el("modal-content").innerHTML;ok(body.includes("이름 다시 확인 &lt;b&gt;")&&!body.includes("검수자만 보는 링크")&&body.includes("copy-revision")&&s.brief.phase==="review","revision preview contains feedback only");click("close");click("home");}}

{{click("sample",{key:"audit"});fill("brief.result","이전 근거");click("submit-task");fill("brief.feedback","내용 보완");fill("brief.approved.0",true);
click("return-task");ok(!s.brief.result&&!s.brief.approved.length&&historyView().includes("이전 근거"),"keep evidence and reset outdated review");
click("submit-task");ok(s.brief.phase==="active"&&focused.includes("brief.result"),"require new evidence");
fill("brief.result","새 근거");click("submit-task");fill("brief.result","보충 근거");click("return-task");ok(historyView().includes("보충 근거"),"keep revisions to evidence");click("home");}}

{{const view=libraryView();ok(view.includes("자동 발송하지 않습니다")&&view.includes("위임장만 쓸 때는 생략"),"explain optional manual and delivery");
ok(view.includes("백업에는 내 메모")&&view.includes("새 기기"),"describe backup scope and transfer");}}

{{startTask("저장 경고");const write=localStorage.setItem;
localStorage.setItem=()=>{throw Error("quota")};fill("brief.owner","편집자");ok(storageFault&&!el("storage-alert").hidden,"warn on failed storage");
localStorage.setItem=write;ok(save()&&el("storage-alert").hidden,"hide recovered alert");
const key=RECORD_PREFIX+activeId;localStorage.setItem(key,localStorage.getItem(key)+" ");
ok(save()&&!el("storage-alert").hidden&&el("storage-alert").textContent.includes("다른 탭"),"visible cross-tab alert");
click("view-message");ok(el("modal-content").innerHTML.includes('id="dialog-title"'),"named dialog");click("close");click("home");}}

{
  function checkActions(view, label) {
    const names = [...view.matchAll(/data-action="([^"]+)"/g)].map(match => match[1]);
    ok(names.length > 0 && names.every(name => typeof action[name] === "function"), label+" buttons");
  }
  checkActions(libraryView(),"library");
  for(const key of Object.keys(seedBriefs)){
    click("sample",{key});
    const original = activeId;
    checkActions(briefView(),key+" brief");
    fill("brief.privateNote","private-"+key);
    const outgoing = handoff(s,"message");
    ok(outgoing.includes(s.job.title) && !outgoing.includes("private-"+key),key+" outbound");
    click("begin");
    fill("brief.result","결과물과 대조 근거 "+key);
    click("submit-task");
    checkActions(briefView(),key+" review");
    checkLines(s).forEach((_,i)=>fill("brief.approved."+i,true));
    click("approve");
    ok(s.brief.phase==="done" && checkedAll(s),key+" approval");
    const backup = JSON.parse(JSON.stringify(s));
    click("home");
    restoreDesk(backup);
    ok(activeId!==original && s.brief.phase==="done" && checkedAll(s),key+" restore");
    ok(s.brief.privateNote==="private-"+key && !reviewRecord(s).includes("private-"+key) &&
      reviewRecord(s).includes("결과물과 대조 근거 "+key),key+" record");
    click("home");
  }
}

{
  const before = JSON.stringify([...memory.entries()]);
  const write = localStorage.setItem;
  const batch = [blank(),blank()];
  batch[0].job.title = "복원 확인 A";
  batch[1].job.title = "복원 확인 B";
  let writes = 0, message = "";
  localStorage.setItem = (key, value) => {
    if(++writes===2)throw Error("quota");
    write(key,value);
  };
  try{restoreDesk({format:"delegation-library-v2",tasks:batch});}
  catch(error){message = error.message;}
  finally{localStorage.setItem = write;}
  ok(writes===2 && message.includes("저장 공간"),"give actionable feedback after partial write");
  ok(before===JSON.stringify([...memory.entries()]),"restore rolls back partial writes");
}

`;
  return new Function(browser + script + cases + additional + "\nreturn count + ' checks passed';")();
}
