import { store } from '/assets/lib/store.js';
import { api, apiGet } from '/assets/lib/api.js';
import { beginView, onViewLeave } from '/assets/lib/lifecycle.js';
import { toast, empty, dateLabel } from '/assets/lib/ui.js';

import { topTabsHTML } from '/assets/views/feed.js';

const ID = 'github-watch', esc = MKBLOG.esc;
const md = MKBLOG.md || (text => esc(text));
const freqLabel = minutes => {
 const units = [[1440,'天'],[60,'小时'],[1,'分钟']];
 for (const [size, unit] of units) if (minutes % size === 0) { const n = minutes / size; return n === 1 ? `每${unit}` : `每 ${n} ${unit}`; }
 return `每 ${minutes} 分钟`;
};
const when = value => value ? dateLabel(value) : '';
const reportTime = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const analysisClass = MKBLOG.md ? 'github-analysis' : 'github-analysis plain';
// 摘要只保留纯文本：去掉 Markdown 标记后截断
const plain = text => text.replace(/\s+/g, ' ').replace(/[#*`]+/g, '').replace(/^[-+>]\s*/gm, '').trim();
let data = {}, profiles = [], active = false, editing = null;
let filter = '', shown = 15, settingsOpen = false, settingsDraft = null, taskStatus = '';
let controller, watchedTask = null, loadedRole = null;
const reportHTML = report => `<article class="panel github-report"><h3>${esc(report.target || '提示词预览')}</h3><p class="small-label">${esc(when(report.created_at))}${report.base ? ` · ${esc(report.base.slice(0,8))} → ${esc(report.head.slice(0,8))}` : ''}</p><div class="${analysisClass}">${md(report.text)}</div><p class="small-label">${esc(report.coverage || '')}</p></article>`;

function editor(repo = {}) {
 return `<form id="github-repository-form" class="panel"><h2>${repo.name ? '编辑项目' : '关注项目'}</h2><div class="options-grid"><label>仓库<input name="name" required placeholder="owner/repo" value="${esc(repo.name || '')}" ${repo.name ? 'readonly' : ''}></label><label>跟踪方式<select name="mode">${[['branch','分支提交'],['release','Release 发布'],['tag','Tag 标签']].map(([key,label])=>`<option value="${key}" ${repo.mode===key?'selected':''}>${label}</option>`).join('')}</select></label><label>分支（留空使用默认分支）<input name="branch" value="${esc(repo.branch || '')}"></label><label>Release / Tag 名称包含<input name="filter" value="${esc(repo.filter || '')}"></label><label>刷新频率（分钟）<input name="interval" type="number" min="5" max="10080" value="${repo.interval_minutes ?? 1440}" required><p class="small-label">距上次检查超过该时长才会自动检查；1440 = 每天一次。手动「检查」不受限制。</p></label></div><label class="switch-line"><input name="prereleases" type="checkbox" ${repo.prereleases?'checked':''}>包含预发布</label><label class="switch-line"><input name="watch_assets" type="checkbox" ${repo.watch_assets?'checked':''}>检测同一 Release 的附件变化</label><label>该仓库的提示词（留空使用默认设置）<textarea name="prompt" rows="5" maxlength="16000">${esc(repo.prompt || '')}</textarea></label><p class="small-label">切换跟踪方式、分支或筛选条件后会重新建立基线。分析仅展示在本页，不进入日常动态。</p><div class="dialog-actions left"><button class="primary">保存项目</button><button type="button" id="github-editor-close" class="secondary">关闭</button>${repo.name ? '<button type="button" id="github-preview" class="secondary">试运行当前提示词</button>' : ''}</div></form>`;
}
function reportListHTML() {
 if (data.admin_only) return empty('内容仅管理员可见','当前设置下，访客与静态站不展示 GitHub 关注内容。','lock');
 const reports = (data.repositories || []).filter(repo => !filter || repo.name === filter)
  .flatMap(repo => repo.reports.map(report => ({...report, repository:repo.name})))
  .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.repository.localeCompare(b.repository));
 return reports.slice(0,shown).map(report => `<article class="github-report"><div class="github-report-meta"><a href="https://github.com/${esc(report.repository)}" target="_blank" rel="noopener">${esc(report.repository)}</a><time datetime="${esc(report.created_at)}">${esc(reportTime.format(new Date(report.created_at)))}</time></div><details><summary><h2>${esc(report.target || '项目更新')}</h2><p class="github-summary">${esc(plain(report.text).slice(0,240))}${report.text.length>240?'…':''}</p><span class="text-link github-read">查看分析</span></summary><p class="small-label">${esc(report.base.slice(0,8))} → ${esc(report.head.slice(0,8))}${report.model ? ` · ${esc(report.model)}` : ''}</p><div class="${analysisClass}">${md(report.text)}</div><p class="small-label">${esc(report.coverage)}</p></details></article>`).join('') + (reports.length>shown ? '<button type="button" id="github-more" class="github-more">加载更多</button>' : '') || empty('还没有更新分析', '首次检查只建立基线，之后项目有变化时会生成分析。', 'clock');
}
function render() {
 const admin = store.state.admin && !store.isStatic;
 if (loadedRole === null) {
  store.main.innerHTML = `<div class="feed-layout github-watch"><section class="timeline">${topTabsHTML(ID)}<header class="github-hero"><h1>GitHub 项目关注<span>。</span></h1><p>关注项目的最新变化，查看有依据的更新分析。</p><div class="github-facts"><span>— 个项目</span><span>— 条分析</span></div>${admin?'<div class="github-actions"><span>检查全部</span><a href="/admin?tab=tasks">后台任务</a></div><p class="small-label">正在读取任务状态…</p>':''}</header><div class="github-filters"><span class="github-chip">全部</span></div><div id="github-list" aria-busy="true"><p class="github-loading" data-github-loading>正在读取项目…</p></div></section><aside class="right-column github-aside"><section class="side-card github-projects"><div class="section-heading"><h2>${admin?'管理关注':'关注项目'}</h2></div><p class="small-label" data-github-loading>正在读取项目…</p></section></aside></div>`;
  return;
 }
 const repos = data.repositories || [];
 if (filter && !repos.some(repo=>repo.name===filter)) filter='';
 const total= repos.reduce((n,repo)=>n+repo.reports.length,0);
 const chips = data.admin_only ? '' : [['','全部',total],...repos.map(repo=>[repo.name,repo.name,repo.reports.length])].map(([name,label,count])=>`<button type="button" class="github-chip${filter===name?' active':''}" data-github-filter="${esc(name)}" aria-pressed="${filter===name}">${esc(label)} <small>${count}</small></button>`).join('');
 const rows=repos.map(repo=>`<div class="github-repository" data-repository="${esc(repo.name)}"><button type="button" class="github-source${filter===repo.name?' active':''}" data-github-filter="${esc(repo.name)}"><strong>${esc(repo.name)}</strong><span>${repo.reports.length} 条</span></button><p class="small-label">${esc(({branch:'分支提交',release:'Release 发布',tag:'Tag 标签'})[repo.mode])} · ${esc(repo.branch || '默认分支')} · ${esc(freqLabel(repo.interval_minutes ?? 1440))}<br>${repo.baseline?`基线 ${esc(repo.baseline.sha.slice(0,8))}`:'等待首次检查'}${repo.checked_at?` · ${esc(when(repo.checked_at))}`:''}</p>${admin?`${repo.error?`<p class="plugin-error">${esc(repo.error)}</p>`:''}<div class="github-actions"><button type="button" class="text-link" data-github-check="${esc(repo.name)}">检查</button><button type="button" class="text-link" data-github-edit="${esc(repo.name)}">编辑</button><button type="button" class="text-link" data-github-remove="${esc(repo.name)}">移除</button></div>${repo.preview?`<details class="github-preview"><summary>最近一次提示词试运行</summary>${reportHTML(repo.preview)}</details>`:''}`:''}</div>`).join('');
 store.main.innerHTML = `<div class="feed-layout github-watch"><section class="timeline">${topTabsHTML(ID)}<header class="github-hero"><h1>GitHub 项目关注<span>。</span></h1><p>关注项目的最新变化，查看有依据的更新分析。</p><div class="github-facts"><span><strong>${repos.length}</strong> 个项目</span><span><strong>${total}</strong> 条分析</span></div>${admin?`<div class="github-actions"><button type="button" id="github-sync" class="text-link">${filter?'检查当前项目':'检查全部'}</button><a href="/admin?tab=tasks">后台任务</a></div><p id="github-task-status" class="small-label" role="status"></p>`:''}</header><div class="github-filters" role="group" aria-label="按项目筛选">${chips}</div><div id="github-list">${reportListHTML()}</div></section><aside class="right-column github-aside"><section class="side-card github-projects"><div class="section-heading"><h2>${admin?'管理关注':'关注项目'}</h2>${admin?'<button type="button" id="github-add" class="text-link">关注项目</button>':''}</div>${admin?'<div id="github-editor"></div>':''}<div id="github-repositories">${rows || '<p class="small-label">尚未关注项目。</p>'}</div></section>${admin?`<details id="github-settings-panel" class="side-card" ${settingsOpen?'open':''}><summary>分析设置</summary><form id="github-settings"><label>模型配置<select name="profile" required><option value="">请选择</option>${profiles.map(p=>`<option value="${p.id}" ${data.settings.profile===p.id?'selected':''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('')}</select></label><label class="switch-line"><input name="admin_only" type="checkbox" ${data.settings.admin_only!==false?'checked':''}>仅管理员可见（访客与静态站不展示内容）</label><a href="/admin?tab=models">管理模型配置</a><label>GitHub Token（可选）<input name="token" type="password" autocomplete="new-password" placeholder="${data.settings.has_token?'已保存，留空保留':'提高 API 限额'}"></label><label class="switch-line"><input name="clear_token" type="checkbox">清除已保存 Token</label><label>默认提示词<textarea name="prompt" rows="6" maxlength="16000">${esc(data.settings.prompt || data.settings.default_prompt)}</textarea></label><div class="github-actions"><button class="primary">保存设置</button><button type="button" id="github-prompt-reset" class="text-link">恢复默认提示词</button></div></form></details>`:''}</aside></div>`;
 document.querySelectorAll('[data-github-filter]').forEach(button=>button.onclick=()=>{filter=button.dataset.githubFilter;shown=15;render();});
 const more=document.querySelector('#github-more');
 if(more) more.onclick=()=>{shown+=15;render();};
 if (!admin) return;
 updateTaskStatus();
 document.querySelector('#github-add').onclick = () => openEditor();
 document.querySelector('#github-sync').onclick = () => enqueue(filter?{repository:filter}:{});
 const settings = document.querySelector('#github-settings');
 if(settingsDraft) for(const [key,value] of Object.entries(settingsDraft)) {
  const field=settings.elements[key];if(field.type==='checkbox') field.checked=value;else field.value=value;
 }
 settings.oninput=()=>{settingsDraft=Object.fromEntries(new FormData(settings));settingsDraft.clear_token=settings.elements.clear_token.checked;};
 document.querySelector('#github-settings-panel').ontoggle=event=>{settingsOpen=event.target.open;};
 settings.onsubmit = event => {
  event.preventDefault();
  action({action:'settings',profile:Number(settings.elements.profile.value),prompt:settings.elements.prompt.value,token:settings.elements.token.value,clear_token:settings.elements.clear_token.checked,admin_only:settings.elements.admin_only.checked});
 };
 document.querySelector('#github-prompt-reset').onclick = () => {settings.elements.prompt.value=data.settings.default_prompt;settings.oninput();};
 document.querySelectorAll('[data-github-check]').forEach(button=>button.onclick=()=>enqueue({repository:button.dataset.githubCheck}));
 document.querySelectorAll('[data-github-edit]').forEach(button=>button.onclick=()=>openEditor(repos.find(repo=>repo.name===button.dataset.githubEdit)));
 document.querySelectorAll('[data-github-remove]').forEach(button=>button.onclick=()=>{if(confirm('移除项目及插件内的分析记录？已发布动态保留。')) action({action:'remove',name:button.dataset.githubRemove});});
 if (editing) openEditor(editing.repo, editing.values);
}
function updateTaskStatus() {
 const status=document.querySelector('#github-task-status');
 if(status) status.textContent=taskStatus;
}
function openEditor(repo, values = null) {
 editing = {repo, values};
 document.querySelector('#github-editor').innerHTML = editor(repo);
 const form = document.querySelector('#github-repository-form');
 if (values) for (const [key,value] of Object.entries(values)) {
  const field=form.elements[key]; if(field.type==='checkbox') field.checked=value; else field.value=value;
 }
 form.oninput = () => {
  editing.values=Object.fromEntries(new FormData(form));
  for(const key of ['prereleases','watch_assets']) editing.values[key]=form.elements[key].checked;
 };
 form.onsubmit = event => {
  event.preventDefault(); const params=Object.fromEntries(new FormData(form));
  for(const key of ['prereleases','watch_assets']) params[key]=form.elements[key].checked;
  action({action:'save',...params});
 };
 document.querySelector('#github-editor-close').onclick=()=>{editing=null;document.querySelector('#github-editor').innerHTML='';};
 const preview=document.querySelector('#github-preview');
 if(preview) preview.onclick=()=>{form.oninput();enqueue({action:'preview',repository:repo.name,prompt:form.elements.prompt.value || data.settings.prompt || data.settings.default_prompt});};
}
async function action(params) {
 try {await api('plugin-admin',{id:ID,...params});if(params.action==='save'||params.action==='remove') editing=null;if(params.action==='settings') settingsDraft=null;await load();toast('已保存');}catch(e){toast(e.message);}
}
async function enqueue(params) {
 try {const result=await api('sync-plugin',{id:ID,params});watchedTask=result.task_id;taskStatus=`任务 #${result.task_id} 已排队`;updateTaskStatus();toast(`已加入任务 #${result.task_id}，可在后台任务页查看或取消。`);}catch(e){toast(e.message);}
}
async function load(signal = controller.signal) {
 const admin = !!store.state.admin && !store.isStatic;
 const [next, models] = await Promise.all([
  store.isStatic ? store.pluginsData[ID] : apiGet('plugin-data',{id:ID},{signal}).then(result=>result.data),
  admin ? apiGet('llm-profiles',{},{signal}).then(result=>result.profiles) : []
 ]);
 if (signal.aborted) return;
 data=next;profiles=models;loadedRole=admin;
 if(active) render();
}
MKBLOG.registerPage('/github',{
 async render() {
  beginView();active=true;
  const request = new AbortController();controller=request;
  onViewLeave(()=>{active=false;request.abort();editing=null;settingsDraft=null;});
  if (loadedRole !== (!!store.state.admin && !store.isStatic)) {loadedRole=null;data={};profiles=[];}
  if(store.isStatic) {data=store.pluginsData[ID];loadedRole=false;}
  render();
  try {await load(request.signal);} catch(e) {
   if(request.signal.aborted) return;
   document.querySelectorAll('[data-github-loading]').forEach(el=>{el.textContent='读取失败，请重新打开项目关注页。';});
   document.querySelector('#github-list')?.removeAttribute('aria-busy');
   toast(e.message);
  }
  if(request.signal.aborted) return;
  if(store.state.admin && !store.isStatic && active) {
   const events=new EventSource('/api/tasks/events');let previous=null;
   events.addEventListener('tasks',event=>{
    const jobs=JSON.parse(event.data).jobs.filter(j=>j.kind==='plugin_sync');
    const latest=jobs.find(j=>j.id===watchedTask);
    if(latest) {taskStatus=`任务 #${latest.id} · ${({queued:'排队中',running:'检查中',succeeded:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'})[latest.state] || latest.state}${latest.phase?' · '+latest.phase:''}`;updateTaskStatus();}
    const finished=jobs.filter(j=>j.kind==='plugin_sync' && !['queued','running'].includes(j.state)).map(j=>j.id).join(',');
    if(previous!==null && previous!==finished) load(request.signal).catch(e=>{if(!request.signal.aborted) toast(e.message);});
    previous=finished;
   });
   onViewLeave(()=>events.close());
  }
 }
});
MKBLOG.registerCard('github-watch', post=>`<div class="github-card"><strong>${esc(post.meta?.repository || 'GitHub 项目更新')}</strong><div class="${analysisClass}">${md(post.content)}</div></div>`);
