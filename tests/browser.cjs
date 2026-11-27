const assert=require('node:assert/strict');
const {openPage}=require('./cdp.cjs');
(async()=>{
 const base=process.argv[2],page=await openPage(base);
 const until=async expression=>{for(let i=0;i<200;i++){if(await page.evalJs(expression))return;await new Promise(r=>setTimeout(r,50));}throw new Error(expression+'\n'+await page.evalJs('document.body.innerText'));};
 try {
  await page.goto(base+'/github/');
  await until('document.querySelector(".github-analysis")?.textContent.includes("Verified change")');
  assert.equal(await page.evalJs('!!document.querySelector("#github-settings")'),false);
  if(process.argv[3]==='--static') {
   await page.send('Emulation.setScriptExecutionDisabled',{value:true});await page.goto(base+'/github/');
   assert.ok(await page.evalJs('document.querySelector("#baked-body")?.textContent.includes("Verified change")'));
   assert.notEqual(await page.evalJs('getComputedStyle(document.querySelector("#baked-body")).display'),'none');
  } else {
   await page.goto(base+'/admin');await until('!!document.querySelector("#auth-form")');
   await page.evalJs('document.querySelector("[name=username]").value="tester";document.querySelector("[name=password]").value="Password12345";document.querySelector("#auth-form").requestSubmit()');
   await until('!!document.querySelector("[data-admin-tab=plugins]")');
   await page.goto(base+'/github');await until('!!document.querySelector("#github-settings")');
   assert.equal(await page.evalJs('document.querySelector("#github-settings [name=token]").value'),'');
   await page.evalJs('document.querySelector("[data-github-edit]").click();document.querySelector("#github-repository-form [name=prompt]").value="Browser prompt trial";document.querySelector("#github-preview").click()');
   await until('document.querySelector("#github-repositories").textContent.includes("最近一次提示词试运行")');
   assert.equal(await page.evalJs('document.querySelector("#github-repository-form [name=prompt]").value'),'Browser prompt trial');
   await page.goto(base+'/admin?tab=tasks');
   await until('document.querySelector("#task-status")?.textContent.includes("检查 2 个，成功 1 个，失败 1 个")');
   assert.ok(await page.evalJs('[...document.querySelectorAll("#task-status tbody tr")].some(row=>row.textContent.includes("部分失败")&&row.textContent.includes("检查 2 个，成功 1 个，失败 1 个"))'));
   assert.ok(await page.evalJs('[...document.querySelectorAll("#task-status tbody tr")].some(row=>row.cells[1].textContent==="失败"&&row.textContent.includes("检查 1 个，成功 0 个，失败 1 个"))'));
  }
  assert.deepEqual(page.errors,[]);
  console.log('PASS: GitHub plugin '+(process.argv[3]==='--static'?'static and no-JS pages':'public/admin pages and prompt trial'));
 }finally{page.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
