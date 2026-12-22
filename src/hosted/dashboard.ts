export const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Lambda Fusion Optimizer</title>
  <style>
    :root{color-scheme:dark;--bg:#07111f;--panel:#0d1b2d;--line:#203552;--text:#e8f0fb;--muted:#91a4bd;--accent:#4cc9f0;--good:#42d392;--bad:#ff6b6b;--warn:#ffd166}*{box-sizing:border-box}body{margin:0;font:14px/1.5 Inter,ui-sans-serif,system-ui;background:radial-gradient(circle at top,#102747,var(--bg) 45%);color:var(--text)}main{max-width:1180px;margin:auto;padding:32px 20px 64px}h1{font-size:clamp(28px,5vw,48px);margin:0}.lead{color:var(--muted);max-width:720px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:24px}.card{background:rgba(13,27,45,.94);border:1px solid var(--line);border-radius:16px;padding:20px;box-shadow:0 16px 40px #0005}.wide{grid-column:1/-1}label{display:block;color:var(--muted);margin:12px 0 6px}input,textarea,button{font:inherit}input,textarea{width:100%;color:var(--text);background:#071321;border:1px solid var(--line);border-radius:9px;padding:10px}textarea{min-height:245px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;resize:vertical}button{border:0;border-radius:9px;padding:10px 15px;font-weight:700;cursor:pointer;background:var(--accent);color:#03111d}button.secondary{background:#263b57;color:var(--text)}button.danger{background:var(--bad);color:#210303}button:disabled{opacity:.55;cursor:not-allowed}.actions{display:flex;flex-wrap:wrap;gap:9px;margin-top:14px}.status{display:inline-block;border-radius:99px;padding:4px 10px;font-weight:700;background:#233651}.status.COMPLETED,.status.APPROVED{color:var(--good)}.status.FAILED,.status.REJECTED{color:var(--bad)}.status.WAITING_FOR_APPROVAL{color:var(--warn)}pre{white-space:pre-wrap;word-break:break-word;background:#06101d;border:1px solid var(--line);border-radius:10px;padding:14px;max-height:420px;overflow:auto}.metric{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.metric div{padding:12px;background:#091729;border-radius:10px}.metric strong{display:block;font-size:20px;color:var(--accent)}.hidden{display:none}.error{color:var(--bad)}.success{color:var(--good)}@media(max-width:800px){.grid{grid-template-columns:1fr}.wide{grid-column:auto}.metric{grid-template-columns:1fr 1fr}}</style>
</head>
<body><main>
  <h1>AWS Lambda Fusion Optimizer</h1>
  <p class="lead">Submit a workflow, inspect safe fusion candidates, approve or reject the plan, and manage hosted job artifacts.</p>
  <div class="grid">
    <section class="card">
      <h2>1. Connect</h2>
      <label for="key">API secret</label><input id="key" type="password" autocomplete="off" placeholder="x-fusion-api-key">
      <p class="lead">Stored only in this browser's local storage.</p>
      <div class="actions"><button onclick="saveKey()">Save secret</button><button class="secondary" onclick="health()">Test connection</button></div>
      <p id="connection"></p>
    </section>
    <section class="card">
      <h2>2. Open a job</h2>
      <label for="jobId">Job ID</label><input id="jobId" placeholder="UUID">
      <div class="actions"><button onclick="loadJob()">Load job</button><button class="secondary" onclick="startPolling()">Auto refresh</button></div>
      <p id="jobSummary"></p>
    </section>
    <section class="card wide">
      <h2>3. Submit workflow JSON</h2>
      <label for="threshold">Minimum improvement percent</label><input id="threshold" type="number" min="0" max="100" value="20">
      <label for="workflow">Workflow</label><textarea id="workflow"></textarea>
      <div class="actions"><button onclick="submitJob()">Analyze workflow</button><button class="secondary" onclick="loadExample()">Load example</button></div>
      <p id="submitResult"></p>
    </section>
    <section class="card">
      <h2>Fusion candidates</h2><div id="metrics" class="metric hidden"></div><pre id="plan">No plan loaded.</pre>
      <div class="actions"><button onclick="approve()">Approve</button><button class="danger" onclick="reject()">Reject</button></div>
    </section>
    <section class="card">
      <h2>Deployment and report</h2><pre id="deployment">No deployment yet.</pre><pre id="report">No report available.</pre>
      <div class="actions"><button class="secondary" onclick="loadReport()">Refresh report</button><button class="danger" onclick="cleanup()">Clean job artifacts</button></div>
    </section>
  </div>
</main><script>
const example={name:'dashboard-demo',defaults:{coldStartMs:100,invocationMs:15},handoff:'output-to-event',steps:[{id:'validate',function:'validate-order',executionMs:40},{id:'charge',function:'charge-payment',executionMs:80,dependsOn:['validate']},{id:'receipt',function:'send-receipt',executionMs:30,dependsOn:['charge']}]};
const $=id=>document.getElementById(id); $('key').value=localStorage.getItem('fusionApiKey')||''; loadExample(); let timer;
function saveKey(){localStorage.setItem('fusionApiKey',$('key').value);$('connection').textContent='Secret saved locally.'}
async function request(path,options={}){const headers={'content-type':'application/json','x-fusion-api-key':$('key').value,...options.headers};const response=await fetch(path,{...options,headers});const data=await response.json();if(!response.ok)throw new Error(data.error||('HTTP '+response.status));return data}
async function health(){try{const r=await fetch('/health');$('connection').innerHTML='<span class="success">Connected: '+(await r.json()).status+'</span>'}catch(e){showError('connection',e)}}
function loadExample(){$('workflow').value=JSON.stringify(example,null,2)}
async function submitJob(){try{const body={workflow:JSON.parse($('workflow').value),minimumImprovementPercent:Number($('threshold').value)};const job=await request('/jobs',{method:'POST',body:JSON.stringify(body)});$('jobId').value=job.jobId;$('submitResult').innerHTML='<span class="success">Submitted '+job.jobId+'</span>';startPolling()}catch(e){showError('submitResult',e)}}
async function loadJob(){try{const id=job();const value=await request('/jobs/'+id);$('jobSummary').innerHTML='<span class="status '+value.status+'">'+value.status+'</span> &nbsp; '+id;if(value.planKey)await loadPlan();$('deployment').textContent=value.deployedFunctionName?JSON.stringify({functionName:value.deployedFunctionName,functionArn:value.deployedFunctionArn,version:value.deployedFunctionVersion,artifactSha256:value.deployedArtifactSha256,state:value.status},null,2):'No deployment yet.';if(['COMPLETED','FAILED','REJECTED','CLEANED'].includes(value.status))stopPolling()}catch(e){showError('jobSummary',e)}}
async function loadPlan(){try{const value=await request('/jobs/'+job()+'/plan');$('plan').textContent=JSON.stringify(value,null,2);const groups=value.fusionGroups||[];$('metrics').classList.remove('hidden');$('metrics').innerHTML='<div><strong>'+groups.length+'</strong>groups</div><div><strong>'+sum(groups,'estimatedSavingsMs')+' ms</strong>estimated saving</div><div><strong>'+max(groups,'estimatedImprovementPercent')+'%</strong>best improvement</div><div><strong>'+value.minimumImprovementPercent+'%</strong>threshold</div>'}catch(e){$('plan').textContent=e.message}}
async function approve(){await decision('approve')} async function reject(){await decision('reject')}
async function decision(action){try{await request('/jobs/'+job()+'/'+action,{method:'POST',body:'{}'});await loadJob()}catch(e){showError('jobSummary',e)}}
async function loadReport(){try{$('report').textContent=JSON.stringify(await request('/jobs/'+job()+'/report'),null,2)}catch(e){$('report').textContent=e.message}}
async function cleanup(){if(!confirm('Delete stored workflow, plan, and report artifacts for this job?'))return;try{await request('/jobs/'+job(),{method:'DELETE'});await loadJob()}catch(e){showError('jobSummary',e)}}
function startPolling(){stopPolling();loadJob();timer=setInterval(loadJob,2000)}function stopPolling(){if(timer)clearInterval(timer)}function job(){const value=$('jobId').value.trim();if(!value)throw new Error('Enter a job ID');return value}function showError(id,e){$(id).innerHTML='<span class="error">'+e.message+'</span>'}function sum(a,k){return Math.round(a.reduce((t,x)=>t+(x[k]||0),0)*100)/100}function max(a,k){return a.length?Math.max(...a.map(x=>x[k]||0)):0}
</script></body></html>`;
