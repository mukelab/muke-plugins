const assert=require('node:assert/strict');
const {openPage}=require('./cdp.cjs');
(async()=>{
 const base=process.argv[2],page=await openPage(base);
 const until=async expression=>{for(let i=0;i<200;i++){if(await page.evalJs(expression))return;await new Promise(r=>setTimeout(r,50));}throw new Error(expression+'\n'+await page.evalJs('document.body.innerText'));};
 try {
  const delaySource=`window.originalFetch=window.fetch;window.fetch=async(...args)=>{if(String(args[0]).includes('plugin-data')) await new Promise(resolve=>window.releaseGithubFetch=resolve);return window.originalFetch(...args);};`;
  const delayed=process.argv[3]!=='--static' ? await page.send('Page.addScriptToEvaluateOnNewDocument',{source:delaySource}) : null;
  await page.goto(base+'/github/');
  if(process.argv[3]!=='--static') {
   await until('!!document.querySelector(".github-watch .github-loading")');
   assert.ok(await page.evalJs('!!document.querySelector(".github-watch .timeline") && !!document.querySelector(".github-aside")'));
   await page.evalJs('window.releaseGithubFetch();window.fetch=window.originalFetch');
   await page.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:delayed.identifier});
  }
  await until('document.querySelector(".github-analysis")?.textContent.includes("配置迁移")');
  // Markdown 渲染：小节加粗、列表与行内代码成形，注入脚本保持转义
  assert.ok(await page.evalJs('!!document.querySelector(".github-analysis strong")'));
  assert.ok(await page.evalJs('!!document.querySelector(".github-analysis ul li")'));
  assert.ok(await page.evalJs('!!document.querySelector(".github-analysis code")'));
  assert.ok(await page.evalJs('!document.querySelector(".github-analysis script") && !document.querySelector(".github-analysis").innerHTML.includes("<script>")'));
  assert.equal(await page.evalJs('document.querySelector(".github-summary").textContent.includes("**")'),false);
  assert.equal(await page.evalJs('!!document.querySelector("#github-settings")'),false);
  if(process.argv[3]!=='--static') {
   await page.evalJs(`window.originalFetch=window.fetch;window.fetch=async(...args)=>{if(String(args[0]).includes('plugin-data')) await new Promise(resolve=>window.releaseGithubFetch=resolve);return window.originalFetch(...args);};window.githubReload=MKBLOG._pages['/github'].render();void 0;`);
   assert.ok(await page.evalJs('document.querySelector("#github-list").textContent.includes("配置迁移")'));
   assert.equal(await page.evalJs('!!document.querySelector(".github-loading")'),false);
   await page.evalJs('window.releaseGithubFetch();window.fetch=window.originalFetch;window.githubReload');
  }

  assert.ok(await page.evalJs('!!document.querySelector(".github-watch.feed-layout .timeline") && !!document.querySelector(".github-aside")'));
  assert.equal(await page.evalJs('document.querySelector("#github-list details").open'),false);
  await page.evalJs('document.querySelector("#github-list summary").click()');
  assert.equal(await page.evalJs('document.querySelector("#github-list details").open'),true);
  await page.evalJs('document.querySelector("[data-github-filter] ~ [data-github-filter]")?.click()');

  if(process.argv[3]==='--static') {
   await page.evalJs(`(async()=>{
    const {store}=await import('/assets/lib/store.js');
    const repo=store.pluginsData['github-watch'].repositories[0];
    store.pluginsData['github-watch'].repositories=Array.from({length:4},(_,i)=>({...repo,name:'example/repo'+i,reports:Array.from({length:5},(_,j)=>({...repo.reports[0],created_at:new Date(Date.UTC(2026,0,i*5+j+1)).toISOString(),target:'Update '+(i*5+j)}))}));
    await MKBLOG._pages['/github'].render();
   })()`);
   assert.equal(await page.evalJs('document.querySelectorAll("#github-list .github-report").length'),15);
   assert.equal(await page.evalJs('document.querySelector("#github-list h2").textContent'),'Update 19');
   await page.evalJs('document.querySelector("#github-more").click()');
   assert.equal(await page.evalJs('document.querySelectorAll("#github-list .github-report").length'),20);
   await page.evalJs('document.querySelectorAll(".github-chip")[1].click()');
   assert.equal(await page.evalJs('document.querySelectorAll("#github-list .github-report").length'),5);
   assert.equal(await page.evalJs('!!document.querySelector("#github-more")'),false);

   await page.send('Emulation.setScriptExecutionDisabled',{value:true});await page.goto(base+'/github/');
   assert.ok(await page.evalJs('document.querySelector("#baked-body")?.textContent.includes("配置迁移")'));
   assert.notEqual(await page.evalJs('getComputedStyle(document.querySelector("#baked-body")).display'),'none');
  } else {
   await page.goto(base+'/admin');await until('!!document.querySelector("#auth-form")');
   await page.evalJs('document.querySelector("[name=username]").value="tester";document.querySelector("[name=password]").value="Password12345";document.querySelector("#auth-form").requestSubmit()');
   await until('!!document.querySelector("[data-admin-tab=plugins]")');
   await page.goto(base+'/github');await until('!!document.querySelector("#github-settings")');
   assert.equal(await page.evalJs('document.querySelector("#github-settings [name=token]").value'),'');
   assert.equal(await page.evalJs('document.querySelector("#github-settings-panel").open'),false);
   await page.evalJs('[...document.querySelectorAll(".github-chip")].find(button=>button.dataset.githubFilter==="example/missing").click()');
   assert.ok(await page.evalJs('document.querySelector("#github-list").textContent.includes("还没有更新分析")'));
   assert.equal(await page.evalJs('document.querySelector("#github-sync").textContent'),'检查当前项目');
   await page.evalJs('document.querySelector(".github-chip").click();document.querySelector("#github-settings-panel").open=true;const prompt=document.querySelector("#github-settings [name=prompt]");prompt.value="Unsaved settings";prompt.dispatchEvent(new Event("input",{bubbles:true}))');

   await page.evalJs('document.querySelector("[data-github-edit]").click();document.querySelector("#github-repository-form [name=prompt]").value="Browser prompt trial";document.querySelector("#github-preview").click()');
   await until('document.querySelector("#github-repositories").textContent.includes("最近一次提示词试运行")');
   assert.equal(await page.evalJs('document.querySelector("#github-repository-form [name=prompt]").value'),'Browser prompt trial');
   assert.equal(await page.evalJs('document.querySelector("#github-settings [name=prompt]").value'),'Unsaved settings');
   await page.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
   assert.ok(await page.evalJs('document.querySelector("#github-add").getBoundingClientRect().width>0'));
   assert.ok(await page.evalJs('document.documentElement.scrollWidth<=window.innerWidth'));
   await page.send('Emulation.clearDeviceMetricsOverride');
   await page.goto(base+'/admin?tab=tasks');
   await until('document.querySelector("#task-status")?.textContent.includes("检查 2 个，成功 1 个，失败 1 个")');
   assert.ok(await page.evalJs('[...document.querySelectorAll("#task-status tbody tr:not(.task-log-row)")].some(row=>row.textContent.includes("部分失败")&&row.textContent.includes("检查 2 个，成功 1 个，失败 1 个"))'));
   assert.ok(await page.evalJs('[...document.querySelectorAll("#task-status tbody tr:not(.task-log-row)")].some(row=>row.cells[1].textContent==="失败"&&row.textContent.includes("检查 1 个，成功 0 个，失败 1 个"))'));
  }
  assert.deepEqual(page.errors,[]);
  console.log('PASS: GitHub plugin '+(process.argv[3]==='--static'?'static and no-JS pages':'public/admin pages and prompt trial'));
 }finally{page.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
