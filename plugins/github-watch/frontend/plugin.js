import { store } from '/assets/lib/store.js';
import { api, apiGet } from '/assets/lib/api.js';
import { beginView, onViewLeave } from '/assets/lib/lifecycle.js';
import { toast } from '/assets/lib/ui.js';

const ID = 'github-watch', esc = MKBLOG.esc;
let data = {}, profiles = [], active = false, editing = null;
const reportHTML = report => `<article class="panel github-report"><h3>${esc(report.target || '提示词预览')}</h3><p class="small-label">${esc(report.created_at || '')}${report.base ? ` · ${esc(report.base.slice(0,8))} → ${esc(report.head.slice(0,8))}` : ''}</p><div class="github-analysis">${esc(report.text)}</div><p class="small-label">${esc(report.coverage || '')}</p></article>`;

function editor(repo = {}) {
 return `<form id="github-repository-form" class="panel"><h2>${repo.name ? '编辑项目' : '关注项目'}</h2><div class="options-grid"><label>仓库<input name="name" required placeholder="owner/repo" value="${esc(repo.name || '')}" ${repo.name ? 'readonly' : ''}></label><label>跟踪方式<select name="mode">${[['branch','分支提交'],['release','Release 发布'],['tag','Tag 标签']].map(([key,label])=>`<option value="${key}" ${repo.mode===key?'selected':''}>${label}</option>`).join('')}</select></label><label>分支（留空使用默认分支）<input name="branch" value="${esc(repo.branch || '')}"></label><label>Release / Tag 名称包含<input name="filter" value="${esc(repo.filter || '')}"></label></div><label class="switch-line"><input name="prereleases" type="checkbox" ${repo.prereleases?'checked':''}>包含预发布</label><label class="switch-line"><input name="watch_assets" type="checkbox" ${repo.watch_assets?'checked':''}>检测同一 Release 的附件变化</label><label class="switch-line"><input name="publish" type="checkbox" ${repo.publish?'checked':''}>分析后发布到动态</label><label>该仓库的提示词（留空使用默认设置）<textarea name="prompt" rows="5" maxlength="16000">${esc(repo.prompt || '')}</textarea></label><p class="small-label">切换跟踪方式、分支或筛选条件后会重新建立基线。分析结果公开展示。</p><div class="dialog-actions left"><button class="primary">保存项目</button><button type="button" id="github-editor-close" class="secondary">关闭</button>${repo.name ? '<button type="button" id="github-preview" class="secondary">试运行当前提示词</button>' : ''}</div></form>`;
}
function render() {
 const admin = store.state.admin && !store.isStatic;
 const repos = data.repositories || [];
 store.main.innerHTML = `<section class="github-watch"><h1>GitHub 项目关注</h1><p class="small-label">跟踪项目变化，记录有依据的更新分析。</p>${admin ? '<div class="dialog-actions left"><button type="button" id="github-add" class="primary">关注项目</button><button type="button" id="github-sync" class="secondary">检查全部</button><a href="/admin?tab=models">模型配置</a><a href="/admin?tab=tasks">后台任务</a></div><div id="github-editor"></div>' : ''}${admin ? `<details class="panel"><summary>分析设置</summary><form id="github-settings"><label>模型配置<select name="profile" required><option value="">请选择</option>${profiles.map(p=>`<option value="${p.id}" ${data.settings.profile===p.id?'selected':''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('')}</select></label><label>GitHub Token（可选）<input name="token" type="password" autocomplete="new-password" placeholder="${data.settings.has_token?'已保存，留空保留':'提高 API 限额'}"></label><label class="switch-line"><input name="clear_token" type="checkbox">清除已保存 Token</label><label>默认提示词<textarea name="prompt" rows="6" maxlength="16000">${esc(data.settings.prompt || data.settings.default_prompt)}</textarea></label><div class="dialog-actions left"><button class="primary">保存设置</button><button type="button" id="github-prompt-reset" class="secondary">恢复默认提示词</button></div></form></details>` : ''}<div id="github-repositories">${repos.map(repo=>`<section class="github-repository" data-repository="${esc(repo.name)}"><div class="section-heading"><h2><a href="https://github.com/${esc(repo.name)}" target="_blank" rel="noopener">${esc(repo.name)}</a></h2>${admin?`<div><button class="text-link" data-github-check="${esc(repo.name)}">检查</button><button class="text-link" data-github-edit="${esc(repo.name)}">编辑</button><button class="text-link" data-github-remove="${esc(repo.name)}">移除</button></div>`:''}</div><p class="small-label">${esc(repo.mode)} · ${esc(repo.branch || '默认分支')} · ${repo.baseline ? `基线 ${esc(repo.baseline.sha.slice(0,8))}`:'等待首次检查'}${repo.checked_at?` · ${esc(repo.checked_at)}`:''}</p>${repo.error?`<p class="plugin-error">${esc(repo.error)}</p>`:''}${repo.preview?`<details class="panel"><summary>最近一次提示词试运行</summary>${reportHTML(repo.preview)}</details>`:''}${repo.reports.map(reportHTML).join('') || '<p class="small-label">尚无更新分析。</p>'}</section>`).join('') || '<p class="panel">尚未关注项目。</p>'}</div></section>`;
 if (!admin) return;
 document.querySelector('#github-add').onclick = () => openEditor();
 document.querySelector('#github-sync').onclick = () => enqueue({});
 const settings = document.querySelector('#github-settings');
 settings.onsubmit = event => {
  event.preventDefault();
  action({action:'settings',profile:Number(settings.elements.profile.value),prompt:settings.elements.prompt.value,token:settings.elements.token.value,clear_token:settings.elements.clear_token.checked});
 };
 document.querySelector('#github-prompt-reset').onclick = () => {settings.elements.prompt.value=data.settings.default_prompt;};
 document.querySelectorAll('[data-github-check]').forEach(button=>button.onclick=()=>enqueue({repository:button.dataset.githubCheck}));
 document.querySelectorAll('[data-github-edit]').forEach(button=>button.onclick=()=>openEditor(repos.find(repo=>repo.name===button.dataset.githubEdit)));
 document.querySelectorAll('[data-github-remove]').forEach(button=>button.onclick=()=>{if(confirm('移除项目及插件内的分析记录？已发布动态保留。')) action({action:'remove',name:button.dataset.githubRemove});});
 if (editing) openEditor(editing.repo, editing.values);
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
  for(const key of ['prereleases','watch_assets','publish']) editing.values[key]=form.elements[key].checked;
 };
 form.onsubmit = event => {
  event.preventDefault(); const params=Object.fromEntries(new FormData(form));
  for(const key of ['prereleases','watch_assets','publish']) params[key]=form.elements[key].checked;
  action({action:'save',...params});
 };
 document.querySelector('#github-editor-close').onclick=()=>{editing=null;document.querySelector('#github-editor').innerHTML='';};
 const preview=document.querySelector('#github-preview');
 if(preview) preview.onclick=()=>{form.oninput();enqueue({action:'preview',repository:repo.name,prompt:form.elements.prompt.value || data.settings.prompt || data.settings.default_prompt});};
}
async function action(params) {
 try {await api('plugin-admin',{id:ID,...params});if(params.action==='save'||params.action==='remove') editing=null;await load();toast('已保存');}catch(e){toast(e.message);}
}
async function enqueue(params) {
 try {const result=await api('sync-plugin',{id:ID,params});toast(`已加入任务 #${result.task_id}，可在后台任务页查看或取消。`);}catch(e){toast(e.message);}
}
async function load() {
 data=store.isStatic ? store.pluginsData[ID] : (await apiGet('plugin-data',{id:ID})).data;
 if(store.state.admin && !store.isStatic) profiles=(await apiGet('llm-profiles')).profiles;
 if(active) render();
}
MKBLOG.registerPage('/github',{
 async render() {
  beginView();active=true;onViewLeave(()=>{active=false;});
  store.main.innerHTML='<p class="panel">正在读取项目…</p>';
  await load();
  if(store.state.admin && !store.isStatic && active) {
   const events=new EventSource('/api/tasks/events');let previous=null;
   events.addEventListener('tasks',event=>{
    const jobs=JSON.parse(event.data).jobs;
    const finished=jobs.filter(j=>j.kind==='plugin_sync' && !['queued','running'].includes(j.state)).map(j=>j.id).join(',');
    if(previous!==null && previous!==finished) load().catch(e=>toast(e.message));
    previous=finished;
   });
   onViewLeave(()=>events.close());
  }
 }
});
MKBLOG.registerCard('github-watch', post=>`<div class="github-card"><strong>${esc(post.meta?.repository || 'GitHub 项目更新')}</strong><div class="github-analysis">${esc(post.content)}</div></div>`);
