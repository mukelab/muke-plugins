#!/usr/bin/env python3
"""Run the plugin against local GitHub fixtures and a simulated MUKE host."""
import json
import argparse
import http.cookiejar
import socket
import time
import urllib.request
import urllib.parse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT=Path(__file__).resolve().parents[1]
PLUGIN=ROOT/'plugins/github-watch'


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--muke',type=Path)
    parser.add_argument('--frontend',type=Path)
    args=parser.parse_args()
    current={'sha':'a'*40,'status':'ahead','tag':'build-odd','asset':1}
    requests=[]
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_POST(self):
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':'**更新要点**\n- **配置迁移**调整了默认值 <script>bad()</script>\n\n**依据与说明**\n- 修改见 `src/settings.rs`'}]}],'usage':{'input_tokens':10,'output_tokens':5}}).encode())
        def do_GET(self):
            path=self.path.split('?')[0]
            requests.append(path)
            if path=='/repos/example/demo':body={'id':123,'full_name':'example/demo','default_branch':'main','private':False}
            elif '/commits/' in path:body={'sha':current['sha']}
            elif path.endswith('/releases'):body=[{'id':9,'tag_name':'最新版','published_at':'2026-11-27T00:00:00Z','body':'release notes','assets':[{'id':current['asset'],'size':100,'updated_at':'now'}]}]
            elif path.endswith('/tags'):body=current.get('tags',[{'name':current['tag'],'commit':{'sha':current['sha']}}])
            elif '/compare/' in path:body={'status':current['status'],'total_commits':1,'commits':[{'sha':current['sha'],'commit':{'message':'Fix config migration'}}],'files':[{'filename':'src/settings.rs','status':'modified','additions':1,'deletions':1,'patch':'-old\n+new'}]}
            else:self.send_response(404);self.end_headers();return
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps(body).encode())
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
    with tempfile.TemporaryDirectory(prefix='github-watch-') as temporary:
        fixture=Path(temporary)/'plugin'
        shutil.copytree(PLUGIN,fixture,ignore=shutil.ignore_patterns('target','.git'))
        path=fixture/'src/github.rs';path.write_text(path.read_text().replace('https://api.github.com',f'http://127.0.0.1:{server.server_port}'))
        target=PLUGIN/'target/integration'
        subprocess.run(['cargo','build','--locked','--offline','--manifest-path',str(fixture/'Cargo.toml'),'--target-dir',str(target)],check=True)
        binary=target/'debug/muke-plugin-github-watch'
        state=None;calls=[];fail_model=False
        def invoke(method,params=None,on_model=None):
            nonlocal state
            process=subprocess.Popen([str(binary)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
            process.stdin.write(json.dumps({'protocol':1,'method':method,'config':{},'params':params or {},'state':state})+'\n');process.stdin.flush()
            result=None
            for line in process.stdout:
                value=json.loads(line)
                if value['type']=='host_call':
                    calls.append(value)
                    if on_model:
                        on_model();on_model=None
                    reply={'type':'host_result','id':value['id']}
                    if fail_model:reply['error']='simulated model failure'
                    else:reply['result']={'text':'**更新要点**\n- **配置迁移**调整了默认值 <script>bad()</script>\n\n**依据与说明**\n- 修改见 `src/settings.rs`','model':'fixture','usage':{'input_tokens':10,'output_tokens':5}}
                    process.stdin.write(json.dumps(reply)+'\n');process.stdin.flush()
                elif value['type']=='result':result=value
                elif value['type']=='error':raise AssertionError(value)
            process.wait(timeout=5)
            assert result is not None,process.stderr.read()
            if 'state' in result:state=result['state']
            return result
        assert invoke('check')['result']['id']=='github-watch'
        invoke('admin',{'action':'settings','profile':1,'token':'private-github-token','prompt':'Focus on configuration compatibility'})
        invoke('admin',{'action':'save','name':'example/demo','mode':'branch'})
        # 默认刷新频率为每天；保存自定义频率后对管理员可见
        data=invoke('data',{'admin':True})['result']
        assert data['repositories'][0]['interval_minutes']==1440
        invoke('admin',{'action':'save','name':'example/demo','mode':'branch','interval':30})
        assert invoke('data',{'admin':True})['result']['repositories'][0]['interval_minutes']==30
        try:
            invoke('admin',{'action':'save','name':'example/demo','mode':'branch','interval':4})
            raise SystemExit('刷新频率下限未生效')
        except AssertionError:
            pass
        # 定时调度（scheduled=true）只检查到期项目；手动同步始终检查
        assert invoke('sync')['posts']==[] and not calls
        assert state['repositories'][0]['baseline']['sha']=='a'*40
        current['sha']='b'*40
        scheduled=invoke('sync',{'scheduled':True})
        assert scheduled['result']['summary']['total']==0 and len(calls)==0
        state['repositories'][0]['checked_at']='2020-01-01T00:00:00+00:00'
        expired=invoke('sync',{'scheduled':True})
        assert expired['result']['summary']['total']==1
        assert state['repositories'][0]['checked_at']!='2020-01-01T00:00:00+00:00'
        result=invoke('sync');assert result['posts']==[] and len(calls)==1
        assert state['repositories'][0]['baseline']['sha']=='b'*40
        assert 'Focus on configuration compatibility' in calls[-1]['params']['instructions']
        assert '更新要点' in calls[-1]['params']['instructions'] and 'Markdown' in calls[-1]['params']['instructions']
        assert 'src/settings.rs' in calls[-1]['params']['input']
        assert invoke('sync')['posts']==[] and len(calls)==1
        result=invoke('sync',{'action':'preview','repository':'example/demo','prompt':'Focus on performance'})
        assert not result['posts'] and len(calls)==2
        assert state['repositories'][0]['baseline']['sha']=='b'*40 and len(state['repositories'][0]['reports'])==1
        assert 'Focus on performance' in calls[-1]['params']['instructions']
        current['sha']='c'*40;fail_model=True
        assert invoke('sync')['result']['summary']['failed']==1
        assert state['repositories'][0]['baseline']['sha']=='b'*40
        fail_model=False;current['status']='diverged'
        assert invoke('sync')['posts']==[]
        assert 'diverged' in state['repositories'][0]['reports'][0]['coverage']
        public=invoke('data')['result'];assert 'private-github-token' not in json.dumps(public) and 'Focus on' not in json.dumps(public)
        # 关闭「仅管理员可见」后导出包含内容且 XSS 保持转义，再恢复默认隐藏
        invoke('admin',{'action':'settings','profile':1,'admin_only':False})
        exported=invoke('export')['result']['items'];assert '<script>' not in exported['html'] and '&lt;script&gt;' in exported['html']
        invoke('admin',{'action':'settings','profile':1,'admin_only':True})
        def records(collection,op,**params):
            return invoke('admin',{'action':'manage_records','collection':collection,'op':op,**params})
        repo=state['repositories'][0]
        invoke('admin',{'action':'save','name':'example/other','mode':'branch','prompt':'Other prompt'})
        state['repositories'][1]['reports']=[dict(repo['reports'][0])]
        found=records('repositories','list',q='OTHER')
        assert 'state' not in found and [r['id'] for r in found['result']['items']]==['example/other']
        records('repositories','update',record=repo['name'],content='custom')
        records('repositories','update',record=repo['name'],content='')
        assert state['repositories'][0]==repo
        report_id=repo['name']+':'+repo['reports'][0]['key']
        records('reports','update',record=report_id,content='edited report')
        assert [r['id'] for r in records('reports','list',q='edited report')['result']['items']]==[report_id]
        records('reports','delete',record=report_id)
        count=len(calls);invoke('sync',{'repository':repo['name']})
        assert len(calls)==count and state['repositories'][0]['reports']==repo['reports'][1:]
        assert state['repositories'][0]['baseline']==repo['baseline'] and state['repositories'][1]['reports']==repo['reports'][:1]
        remaining=state['repositories'][0]
        records('repositories','delete',record='example/other')
        assert state['repositories']==[remaining] and len(records('reports','list')['result']['items'])==len(remaining['reports'])
        print('PASS: record search, prompt inheritance, report edits, deletion scope and unchanged-version sync')
        invoke('admin',{'action':'save','name':'example/demo','mode':'release','watch_assets':True})
        count=len(calls);invoke('sync');assert len(calls)==count
        current['asset']=2
        invoke('sync');assert len(calls)==count+1
        invoke('admin',{'action':'save','name':'example/demo','mode':'tag'})
        count=len(calls);invoke('sync');assert len(calls)==count
        current['tag']='nightly-custom';current['sha']='d'*40
        invoke('sync');assert len(calls)==count+1
        assert state['repositories'][0]['baseline']['label']=='nightly-custom'
        current['tags']=[{'name':name,'commit':{'sha':sha*40}} for name,sha in [('nightly-two','2'),('nightly-one','1'),('nightly-custom','d')]]
        tag_reads=requests.count('/repos/example/demo/tags')
        invoke('sync',on_model=lambda:current['tags'].insert(0,{'name':'arrived-during-analysis','commit':{'sha':'3'*40}}))
        assert requests.count('/repos/example/demo/tags')==tag_reads+1
        assert state['repositories'][0]['baseline']['label']=='nightly-two'
        assert 'nightly-one' not in state['repositories'][0]['seen']
        assert 'arrived-during-analysis' not in state['repositories'][0]['seen']
        fail_model=True
        assert invoke('sync')['result']['summary']['failed']==1
        assert state['repositories'][0]['baseline']['label']=='nightly-two'
        fail_model=False
        invoke('sync');assert state['repositories'][0]['baseline']['label']=='arrived-during-analysis'
        invoke('sync');assert state['repositories'][0]['baseline']['label']=='nightly-one'
        count=len(calls);invoke('sync');assert len(calls)==count
        current['tags']=[tag for tag in current['tags'] if tag['name']!='nightly-one']
        assert invoke('sync')['result']['summary']['failed']==1 and len(calls)==count
        assert state['repositories'][0]['baseline']['label']=='nightly-one'
        print('PASS: tag snapshots, queued tags, tags arriving during analysis, failed analysis retry and deleted baseline tags')
        print('PASS: baselines, SHA comparisons, no-change deduplication, model failure/retry, prompt preview, divergent history, non-semver releases/tags, assets and private data')
        if args.muke:
            assert args.frontend is not None
            e2e(args,Path(temporary),fixture,server,current)
    server.shutdown();server.server_close()


def e2e(args,root,fixture,server,current):
    subprocess.run(['git','init','-q',str(fixture)],check=True)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0));port=listener.getsockname()[1]
    base=f'http://127.0.0.1:{port}'
    config=root/'muke.toml';config.write_text(f'export_dir = "{root / "dist"}"\n')
    env={k:v for k,v in os.environ.items() if not k.startswith('MKBLOG_')}
    env['CARGO_NET_OFFLINE']='true';env.setdefault('CARGO_HOME',str(Path.home()/'.cargo'))
    process=subprocess.Popen([str(args.muke.resolve()),'--data-dir',str(root/'data'),'--config',str(config),'serve','--listen',base[7:],'--frontend',str(args.frontend.resolve())],env=env,cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    csrf=''
    def call(action,body=None,**query):
        request=urllib.request.Request(base+'/api?'+urllib.parse.urlencode({'action':action,**query}),data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json','X-CSRF-Token':csrf})
        with client.open(request,timeout=30) as response:return json.load(response)
    def done(task):
        for _ in range(1800):
            row=next(j for j in call('tasks')['jobs'] if j['id']==task)
            if row['state'] not in ['queued','running']:
                assert row['state']=='succeeded',(row,call('task-log',id=task));return row
            time.sleep(.1)
        raise AssertionError('task timeout')
    try:
        for _ in range(100):
            try:csrf=call('state')['csrf'];break
            except OSError:time.sleep(.1)
        else:raise AssertionError('service startup failed')
        call('setup',{'username':'tester','password':'Password12345'});csrf=call('state')['csrf']
        profile=call('save-llm-profile',{'name':'Fixture model','protocol':'responses','base_url':f'http://127.0.0.1:{server.server_port}/v1','api_key':'private-model-key','model':'fixture','max_tokens':1024})['id']
        done(call('install-plugin',{'source_kind':'local','source':str(fixture)})['task_id'])
        call('save-plugin',{'id':'github-watch','enabled':1,'values':{}})
        call('plugin-admin',{'id':'github-watch','action':'settings','profile':profile,'prompt':'Summarize configuration changes'})
        call('plugin-admin',{'id':'github-watch','action':'save','name':'example/demo','mode':'branch','interval':720})
        done(call('sync-plugin',{'id':'github-watch'})['task_id'])
        # 刚检查过的项目在定时调度（scheduled 标记）下跳过
        skipped=done(call('sync-plugin',{'id':'github-watch','params':{'scheduled':True}})['task_id'])
        assert skipped['result']['plugin_result']['summary']['total']==0
        current['sha']='e'*40
        assert done(call('sync-plugin',{'id':'github-watch'})['task_id'])['result']['added']==0
        assert call('posts')['posts']==[]
        # 仅管理员可见默认开启（管理员视角读取设置标记；访客侧由单元测试覆盖）
        assert call('plugin-data',id='github-watch')['data']['settings']['admin_only'] is True
        # 后续浏览器与静态导出均验证公开视图，这里关闭可见性
        call('plugin-admin',{'id':'github-watch','action':'settings','profile':profile,'admin_only':False})
        assert call('plugin-data',id='github-watch')['data']['settings']['admin_only'] is False
        call('plugin-admin',{'id':'github-watch','action':'save','name':'example/missing','mode':'branch'})
        partial=done(call('sync-plugin',{'id':'github-watch'})['task_id'])
        assert partial['result']['plugin_result']['summary']=={'total':2,'succeeded':1,'failed':1}
        failed=done(call('sync-plugin',{'id':'github-watch','params':{'repository':'example/missing'}})['task_id'])
        assert failed['result']['plugin_result']['summary']=={'total':1,'succeeded':0,'failed':1}
        subprocess.run(['node',str(ROOT/'tests/browser.cjs'),base],check=True)
        call('plugin-admin',{'id':'github-watch','action':'remove','name':'example/missing'})
        assert call('posts')['posts']==[]
        done(call('export',{})['task_id'])
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));static_port=listener.getsockname()[1]
        static=subprocess.Popen(['python3','-m','http.server',str(static_port),'--bind','127.0.0.1','--directory',str(root/'dist')],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:subprocess.run(['node',str(ROOT/'tests/browser.cjs'),f'http://127.0.0.1:{static_port}','--static'],check=True)
        finally:static.terminate();static.wait(timeout=10)
        assert 'private-model-key' not in (root/'dist/assets/content.json').read_text()
        assert '配置迁移' in (root/'dist/assets/content.json').read_text()
        print('PASS: real MUKE install, shared model call, imported post, prompt preview and static export')
    finally:process.terminate();process.wait(timeout=15)


if __name__=='__main__':main()
