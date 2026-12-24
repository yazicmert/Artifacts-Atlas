import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ArtifactAtlasService } from '../src/atlas-service.js';

/*
 * One small piece of work, written the way each app writes it (its fields as in its source or
 * published package): a new file, a look at the README, tests that fail, a second prompt that
 * says it is wrong, an edit and the tests again. Whatever the app, Wrapped and Network must tell
 * the same story: the same project, files, lines, failed test and correction.
 */
const T = Date.parse('2026-11-10T09:00:00.000Z');
const at = (s) => new Date(T + s * 1000).toISOString();
const P1 = 'Add a hello script';
const P2 = 'no, that is wrong, fix the greeting';
const J = (list) => list.map((x) => JSON.stringify(x)).join('\n') + '\n';
const UU = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';
const A = 'const a = 1;\nconst b = 2;\n';
const HELLO = (D) => path.join(D, 'hello.js');
const README = (D) => path.join(D, 'README.md');

const APPS = {
 'claude-code':(h,D,put)=>{ const b=(n,o)=>({uuid:'u'+n,sessionId:UU,cwd:D,timestamp:at(n*5),version:'2.1',...o}); let i=0; const use=(n,name,input)=>b(n,{type:'assistant',message:{id:'m'+n,role:'assistant',model:'x',content:[{type:'thinking',thinking:'AI_REPLY',signature:'x'},{type:'tool_use',id:'t'+n,name,input}]}}); const res=(n,err)=>b(n,{type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'t'+n,is_error:err,content:'TOOL_RESULT'}]}});
  put(`.claude/projects/${D.replace(/[^A-Za-z0-9]/g, '-')}/${UU}.jsonl`,J([b(0,{type:'user',message:{role:'user',content:P1}}),use(1,'Write',{file_path:HELLO(D),content:A}),res(1),use(2,'Read',{file_path:README(D)}),res(2),use(3,'Bash',{command:'npm test'}),res(3,true),b(4,{type:'user',message:{role:'user',content:P2}}),use(5,'Edit',{file_path:HELLO(D),old_string:'const a = 1;',new_string:'const a = 3;'}),res(5),use(6,'Bash',{command:'npm test'}),res(6)])); return 'claude'; },
 'codex':(h,D,put)=>{ let n=-1; const L=[]; const add=(type,payload)=>L.push({timestamp:at(++n*2),type,payload}); const user=(t)=>add('response_item',{type:'message',role:'user',content:[{type:'input_text',text:t}]}); const call=(id,name,args)=>add('response_item',{type:'function_call',name,call_id:id,arguments:JSON.stringify(args)}); const out=(id,o,code)=>add('response_item',{type:'function_call_output',call_id:id,output:JSON.stringify({output:'TOOL_RESULT',metadata:{exit_code:code}})});
  add('session_meta',{id:UU,cwd:D}); add('turn_context',{cwd:D,model:'x'}); user(P1); add('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'AI_REPLY'}]}); add('event_msg',{type:'agent_message',message:'AI_REPLY'});
  add('response_item',{type:'custom_tool_call',name:'apply_patch',call_id:'a',input:`*** Begin Patch\n*** Add File: hello.js\n+const a = 1;\n+const b = 2;\n*** End Patch`}); add('response_item',{type:'custom_tool_call_output',call_id:'a',output:'TOOL_RESULT'});
  call('b','shell',{command:['bash','-lc','cat README.md'],workdir:D}); out('b','',0); call('c','shell',{command:['bash','-lc','npm test'],workdir:D}); out('c','',1); user(P2);
  add('response_item',{type:'custom_tool_call',name:'apply_patch',call_id:'d',input:`*** Begin Patch\n*** Update File: hello.js\n@@\n-const a = 1;\n+const a = 3;\n*** End Patch`}); add('response_item',{type:'custom_tool_call_output',call_id:'d',output:'TOOL_RESULT'}); call('e','shell',{command:['bash','-lc','npm test'],workdir:D}); out('e','',0);
  put(`.codex/sessions/2026/11/10/rollout-2026-11-10T09-00-00-${UU}.jsonl`,J(L)); return 'codex'; },
 'cline-task':(h,D,put,R)=>{ const u=(t)=>({role:'user',content:[{type:'text',text:t},{type:'text',text:`<environment_details>\n# Current Working Directory (${D}) Files\nx\n</environment_details>`}]}); const a=(n,name,input)=>({role:'assistant',ts:T+n*1000,content:[{type:'text',text:'AI_REPLY'},{type:'tool_use',id:'t'+n,name,input}]}); const r=(n)=>({role:'user',content:[{type:'tool_result',tool_use_id:'t'+n,content:'TOOL_RESULT'}]});
  put(`.cline/data/tasks/${T}/api_conversation_history.json`,JSON.stringify([u(`<task>\n${P1}\n</task>`),a(5,'write_to_file',{path:R('hello.js'),content:A}),r(5),a(10,'read_file',{path:R('README.md')}),r(10),a(15,'execute_command',{command:'npm test',requires_approval:false}),{role:'user',content:[{type:'tool_result',tool_use_id:'t15',is_error:true,content:'x'}]},u(`<feedback>\n${P2}\n</feedback>`),a(25,'replace_in_file',{path:R('hello.js'),diff:'------- SEARCH\nconst a = 1;\n=======\nconst a = 3;\n+++++++ REPLACE'}),r(25),a(30,'execute_command',{command:'npm test'}),r(30)]));
  put('.cline/data/state/taskHistory.json',JSON.stringify([{id:String(T),ts:T,task:P1,cwdOnTaskInitialization:D}])); return 'cline'; },
 'cline-4':(h,D,put,R)=>{ const id=`${T}_ab12c_cli`; const u=(t,n)=>({role:'user',ts:T+n*1000,content:[{type:'text',text:`<user_input mode="act">${t}</user_input>`}]}); const a=(n,name,input)=>({role:'assistant',ts:T+n*1000,content:[{type:'text',text:'AI_REPLY'},{type:'tool_use',id:'t'+n,name,input}]}); const r=(n,e)=>({role:'user',ts:T+n*1000,content:[{type:'tool_result',tool_use_id:'t'+n,is_error:e,content:'TOOL_RESULT'}]});
  put(`.cline/data/sessions/${id}/${id}.messages.json`,JSON.stringify({version:1,sessionId:id,messages:[u(P1,0),a(5,'editor',{path:HELLO(D),new_text:A}),r(5),a(10,'read_files',{files:[{path:README(D)}]}),r(10),a(15,'run_commands',{commands:['npm test']}),r(15,true),u(P2,20),a(25,'editor',{path:HELLO(D),old_text:'const a = 1;',new_text:'const a = 3;'}),r(25),a(30,'run_commands',{commands:['npm test']}),r(30)]}));
  put(`.cline/data/sessions/${id}/${id}.json`,JSON.stringify({version:1,session_id:id,cwd:D,workspace_root:D,prompt:P1})); return 'cline'; },
 'roo':(h,D,put,R)=>{ const u=(t,n)=>({role:'user',ts:T+n*1000,content:[{type:'text',text:`<user_message>\n${t}\n</user_message>`}]}); const a=(n,name,input)=>({role:'assistant',ts:T+n*1000,content:[{type:'text',text:'AI_REPLY'},{type:'tool_use',id:'t'+n,name,input}]}); const r=(n,e)=>({role:'user',ts:T+n*1000,content:[{type:'tool_result',tool_use_id:'t'+n,is_error:e,content:'TOOL_RESULT'}]}); const d=`Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/tasks/${UU}`;
  put(d+'/api_conversation_history.json',JSON.stringify([u(P1,0),a(5,'write_to_file',{path:R('hello.js'),content:A}),r(5),a(10,'read_file',{files:[{path:R('README.md')}]}),r(10),a(15,'execute_command',{command:'npm test',cwd:null}),r(15,true),u(P2,20),a(25,'apply_diff',{path:R('hello.js'),diff:'<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 3;\n>>>>>>> REPLACE'}),r(25),a(30,'execute_command',{command:'npm test'}),r(30)]));
  put(d+'/history_item.json',JSON.stringify({id:UU,ts:T,task:P1,workspace:D})); return 'vscode'; },
 'copilot-cli':(h,D,put)=>{ let n=0; const ev=(s,type,data)=>({id:'e'+n++,timestamp:at(s),type,data}); const a=(s,id,name,args)=>ev(s,'assistant.message',{messageId:'m'+id,model:'x',content:'AI_REPLY',toolRequests:[{toolCallId:id,name,arguments:args}]}); const r=(s,id,ok)=>ev(s,'tool.execution_complete',{toolCallId:id,success:ok,result:{content:'TOOL_RESULT'}});
  put(`.copilot/session-state/${UU}/events.jsonl`,J([ev(0,'session.start',{sessionId:UU,context:{cwd:D}}),ev(0,'user.message',{content:P1}),a(5,'a','create',{path:HELLO(D),file_text:A}),r(5,'a',true),a(10,'b','view',{path:README(D)}),r(10,'b',true),a(15,'c','bash',{command:'npm test'}),r(15,'c',false),ev(20,'user.message',{content:P2}),a(25,'d','edit',{path:HELLO(D),old_str:'const a = 1;',new_str:'const a = 3;'}),r(25,'d',true),a(30,'e','bash',{command:'npm test'}),r(30,'e',true)])); return 'copilot'; },
 'copilot-chat':(h,D,put)=>{ const q=(n,t,calls,bad)=>({requestId:'r'+n,timestamp:T+n*1000,message:{text:t},modelId:'x',response:calls.map(c=>({kind:'toolInvocationSerialized',toolId:'copilot_x',toolCallId:c.id,isComplete:true,...(c.name==='run_in_terminal'?{toolSpecificData:{kind:'terminal',commandLine:{original:'npm test'},terminalCommandState:{exitCode:bad===c.id?1:0}}}:{})})),result:{metadata:{toolCallRounds:[{response:'AI_REPLY',toolCalls:calls.map(c=>({...c,arguments:JSON.stringify(c.arguments)}))}]}}}); const ws='Library/Application Support/Code/User/workspaceStorage/0f1e2d3c4b5a69788796a5b4c3d2e1f0';
  put(ws+`/chatSessions/${UU}.json`,JSON.stringify({version:3,sessionId:UU,creationDate:T,requests:[q(0,P1,[{id:'a',name:'create_file',arguments:{filePath:HELLO(D),content:A}},{id:'b',name:'read_file',arguments:{filePath:README(D),startLine:1}},{id:'c',name:'run_in_terminal',arguments:{command:'npm test'}}],'c'),q(20,P2,[{id:'d',name:'replace_string_in_file',arguments:{filePath:HELLO(D),oldString:'const a = 1;',newString:'const a = 3;'}},{id:'e',name:'run_in_terminal',arguments:{command:'npm test'}}])]}));
  put(ws+'/workspace.json',JSON.stringify({folder:pathToFileURL(D).href})); return 'vscode'; },
 'gemini':(h,D,put)=>{ const t=(id,name,args,status='success')=>({id,name,args,status}); put(`.gemini/tmp/demo/chats/session-2026-11-10T09-00-3f2a1b4c.jsonl`,J([{sessionId:UU,projectHash:'demo',startTime:at(0),kind:'main'},{id:'1',timestamp:at(0),type:'user',content:[{text:P1}]},{id:'2',timestamp:at(5),type:'gemini',content:'AI_REPLY',model:'x',toolCalls:[t('a','write_file',{file_path:HELLO(D),content:A}),t('b','read_file',{file_path:README(D)}),t('c','run_shell_command',{command:'npm test'},'error')]},{id:'3',timestamp:at(20),type:'user',content:[{text:P2}]},{id:'4',timestamp:at(25),type:'gemini',content:'AI_REPLY',toolCalls:[t('d','replace',{file_path:HELLO(D),old_string:'const a = 1;',new_string:'const a = 3;'}),t('e','run_shell_command',{command:'npm test'})]}])); put('.gemini/tmp/demo/.project_root',D); return 'gemini'; },
 'qwen':(h,D,put)=>{ let n=0; const b=(s,type,x)=>({uuid:'u'+n++,sessionId:UU,timestamp:at(s),type,cwd:D,...x}); const a=(s,id,name,args)=>b(s,'assistant',{model:'x',message:{role:'model',parts:[{text:'AI_REPLY'},{functionCall:{id,name,args}}]}}); const r=(s,id,status)=>b(s,'tool_result',{message:{role:'user',parts:[{functionResponse:{id,response:{output:'TOOL_RESULT'}}}]},toolCallResult:{callId:id,status}}); const u=(s,t)=>b(s,'user',{provenance:'real_user',message:{role:'user',parts:[{text:t}]}});
  put(`.qwen/projects/${D.replace(/[^A-Za-z0-9]/g, '-')}/chats/${UU}.jsonl`,J([u(0,P1),a(5,'a','write_file',{file_path:HELLO(D),content:A}),r(5,'a','success'),a(10,'b','read_file',{file_path:README(D)}),r(10,'b','success'),a(15,'c','run_shell_command',{command:'npm test'}),r(15,'c','error'),u(20,P2),a(25,'d','edit',{file_path:HELLO(D),old_string:'const a = 1;',new_string:'const a = 3;'}),r(25,'d','success'),a(30,'e','run_shell_command',{command:'npm test'}),r(30,'e','success')])); return 'qwen'; },
 'continue':(h,D,put,R)=>{ const u=(t)=>({message:{role:'user',content:t}}); const a=(id,name,args,status='done')=>({message:{role:'assistant',content:'AI_REPLY'},toolCallStates:[{toolCallId:id,toolCall:{id,function:{name,arguments:JSON.stringify(args)}},status,parsedArgs:args}]});
  put(`.continue/sessions/${UU}.json`,JSON.stringify({sessionId:UU,title:'x',workspaceDirectory:pathToFileURL(D).href,history:[u(P1),a('a','create_new_file',{filepath:R('hello.js'),contents:A}),a('b','read_file',{filepath:R('README.md')}),a('c','run_terminal_command',{command:'npm test'},'errored'),u(P2),a('d','single_find_and_replace',{filepath:R('hello.js'),old_string:'const a = 1;',new_string:'const a = 3;'}),a('e','run_terminal_command',{command:'npm test'})]})); return 'continue'; },
 'opencode':(h,D,put)=>{ const f=put('.local/share/opencode/opencode.db',''); fs.rmSync(f); const db=new DatabaseSync(f); db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);'); let k=0; const add=(s,role,parts)=>{ const m='m'+String(++k).padStart(3,'0'); db.prepare('INSERT INTO message VALUES (?,?,?,?)').run(m,'ses_1',T+s*1000,JSON.stringify({role,modelID:'x'})); for (const p of parts) db.prepare('INSERT INTO part VALUES (?,?,?,?)').run('p'+String(++k).padStart(3,'0'),m,'ses_1',JSON.stringify(p)); }; const t=(tool,input,status='completed',exit)=>({type:'tool',tool,state:{status,input,output:'TOOL_RESULT',...(tool==='bash'?{metadata:{exit:exit||0}}:{})}}); db.prepare('INSERT INTO session VALUES (?,?,?)').run('ses_1',D,T);
  add(0,'user',[{type:'text',text:P1}]); add(5,'assistant',[{type:'text',text:'AI_REPLY'},t('write',{filePath:HELLO(D),content:A}),t('read',{filePath:README(D)}),t('bash',{command:'npm test',description:'x'},'completed',1)]); add(20,'user',[{type:'text',text:P2}]); add(25,'assistant',[t('edit',{filePath:HELLO(D),oldString:'const a = 1;',newString:'const a = 3;'}),t('bash',{command:'npm test'})]); db.close(); return 'opencode'; },
 'cursor':(h,D,put)=>{ const dir=D.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-/, ''); const u=(t)=>({role:'user',message:{content:[{type:'text',text:`<user_query>\n${t}\n</user_query>`}]}}); const a=(name,input)=>({role:'assistant',message:{content:[{type:'text',text:'AI_REPLY'},{type:'tool_use',name,input}]}});
  put(`.cursor/projects/${dir}/agent-transcripts/${UU}/${UU}.jsonl`,J([u(P1),a('Write',{path:HELLO(D),contents:A}),a('Read',{path:README(D)}),a('Shell',{command:'npm test',working_directory:D}),u(P2),a('StrReplace',{path:HELLO(D),old_string:'const a = 1;',new_string:'const a = 3;'}),a('Shell',{command:'npm test',working_directory:D})])); return 'cursor'; },
};

/* The other coding tools, each with its own names for the same five calls. `rel` paths where the tool writes them so. */
const text = (t) => ({ type: 'text', text: t });
const lines = (list) => list.map((x) => JSON.stringify(x)).join('\n') + '\n';
const OLD = 'const a = 1;';
const NEW = 'const a = 3;';
/** The story as steps: what was asked, then calls `[id, name, arguments, failed]`. */
const story = (write, read, shell, edit) => [
  { say: P1 },
  { calls: [['c1', ...write], ['c2', ...read], ['c3', ...shell, true]] },
  { say: P2 },
  { calls: [['c4', ...edit], ['c5', ...shell]] }
];
Object.assign(APPS, {
  amp: (h, D, put) => {
    const s = story(['create_file', { path: HELLO(D), content: A }], ['Read', { path: README(D) }], ['Bash', { cmd: 'npm test' }], ['edit_file', { path: HELLO(D), old_str: OLD, new_str: NEW }]);
    const messages = s.flatMap((x, i) => x.say
      ? [{ role: 'user', content: [text(x.say)], meta: { sentAt: T + i * 9000 } }]
      : [{ role: 'assistant', content: [text('AI_REPLY'), ...x.calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input }))], usage: { timestamp: at(i * 9 + 1) } }, { role: 'user', content: x.calls.map(([id, , , bad]) => ({ type: 'tool_result', toolUseID: id, run: { status: bad ? 'error' : 'done', result: 'TOOL_RESULT' } })) }]);
    put('.local/share/amp/threads/T-7f3c2b1a-0d4e.json', JSON.stringify({ id: 'T-7f3c2b1a-0d4e', created: T, env: { initial: { trees: [{ uri: pathToFileURL(D).href }] } }, messages }));
    return 'amp';
  },
  auggie: (h, D, put) => {
    const s = story(['save-file', { path: 'hello.js', file_content: A }], ['view', { path: 'README.md' }], ['launch-process', { command: 'npm test', cwd: D }], ['str-replace-editor', { path: 'hello.js', old_str_1: OLD, new_str_1: NEW }]);
    const ide = { ide_state_node: { workspace_folders: [{ repository_root: D, folder_root: D }] } };
    const chatHistory = [0, 2].flatMap((i) => [
      { finishedAt: at(i * 9 + 1), exchange: { request_message: s[i].say, request_nodes: [{ text_node: { content: s[i].say } }, ide], response_text: 'AI_REPLY', response_nodes: s[i + 1].calls.map(([id, name, input]) => ({ tool_use: { tool_use_id: id, tool_name: name, input_json: JSON.stringify(input) } })) } },
      { finishedAt: at(i * 9 + 5), exchange: { request_message: '', request_nodes: s[i + 1].calls.map(([id, , , bad]) => ({ tool_result_node: { tool_use_id: id, is_error: Boolean(bad), content: 'TOOL_RESULT' } })), response_nodes: [] } }
    ]);
    put(`.augment/sessions/${UU}.json`, JSON.stringify({ sessionId: UU, created: at(0), modified: at(60), chatHistory }));
    return 'augment';
  },
  kimi: (h, D, put) => {
    const s = story(['WriteFile', { path: 'hello.js', content: A }], ['ReadFile', { path: 'README.md' }], ['Shell', { command: 'npm test' }], ['StrReplaceFile', { path: 'hello.js', edit: { old: OLD, new: NEW } }]);
    const ev = (sec, type, payload) => ({ timestamp: T / 1000 + sec, message: { type, payload } });
    put('.kimi/kimi.json', JSON.stringify({ work_dirs: [{ path: D }] }));
    put(`.kimi/sessions/${createHash('md5').update(D).digest('hex')}/${UU}/wire.jsonl`, lines(s.flatMap((x, i) => x.say
      ? [ev(i * 9, 'TurnBegin', { user_input: x.say })]
      : x.calls.flatMap(([id, name, args, bad], n) => [ev(i * 9 + n, 'ContentPart', { type: 'text', text: 'AI_REPLY' }), ev(i * 9 + n, 'ToolCall', { type: 'function', id, function: { name, arguments: JSON.stringify(args) } }), ev(i * 9 + n, 'ToolResult', { tool_call_id: id, return_value: { is_error: Boolean(bad), output: 'TOOL_RESULT' } })]))));
    return 'kimi';
  },
  pi: (h, D, put) => {
    const s = story(['write', { path: 'hello.js', content: A }], ['read', { path: 'README.md' }], ['bash', { command: 'npm test' }], ['edit', { path: 'hello.js', edits: [{ oldText: OLD, newText: NEW }] }]);
    const msg = (sec, message) => ({ type: 'message', timestamp: at(sec), message });
    put(`.pi/agent/sessions/--demo--/2026-11-10T09-00-00-000Z_${UU}.jsonl`, lines([{ type: 'session', version: 3, id: UU, timestamp: at(0), cwd: D }, ...s.flatMap((x, i) => x.say
      ? [msg(i * 9 + 1, { role: 'user', content: [text(x.say)] })]
      : [msg(i * 9 + 2, { role: 'assistant', content: [text('AI_REPLY'), ...x.calls.map(([id, name, args]) => ({ type: 'toolCall', id, name, arguments: args }))] }), ...x.calls.map(([id, , , bad]) => msg(i * 9 + 3, { role: 'toolResult', toolCallId: id, isError: Boolean(bad), content: [text('TOOL_RESULT')] }))])]));
    return 'pi';
  },
  droid: (h, D, put) => {
    const s = story(['Create', { file_path: HELLO(D), content: A }], ['Read', { file_path: README(D) }], ['Execute', { command: 'npm test' }], ['Edit', { file_path: HELLO(D), old_str: OLD, new_str: NEW }]);
    const msg = (sec, role, content) => ({ type: 'message', timestamp: at(sec), message: { role, content } });
    put(`.factory/sessions/-demo/${UU}.jsonl`, lines([{ type: 'session_start', id: UU, cwd: D }, ...s.flatMap((x, i) => x.say
      ? [msg(i * 9 + 1, 'user', [text(x.say)])]
      : [msg(i * 9 + 2, 'assistant', [text('AI_REPLY'), ...x.calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input }))]), msg(i * 9 + 3, 'user', x.calls.map(([id, , , bad]) => ({ type: 'tool_result', tool_use_id: id, is_error: Boolean(bad), content: 'TOOL_RESULT' })))])]));
    return 'factory';
  },
  grok: (h, D, put) => {
    const s = story(['write', { file_path: 'hello.js', content: A }], ['read_file', { target_file: 'README.md' }], ['run_terminal_command', { command: 'npm test' }], ['search_replace', { file_path: 'hello.js', old_string: OLD, new_string: NEW }]);
    const kind = { write: 'edit', read_file: 'read', run_terminal_command: 'execute', search_replace: 'edit' };
    const up = (sec, update) => ({ timestamp: at(sec), method: 'session/update', params: { update } });
    const dir = `.grok/sessions/${encodeURIComponent(D)}/${UU}`;
    put(`${dir}/summary.json`, JSON.stringify({ info: { id: UU, cwd: D }, created_at: at(0), updated_at: at(60) }));
    put(`${dir}/updates.jsonl`, lines(s.flatMap((x, i) => x.say
      ? [up(i * 9 + 1, { sessionUpdate: 'user_message_chunk', content: text(x.say) })]
      : x.calls.flatMap(([id, name, rawInput, bad], n) => [up(i * 9 + 2 + n, { sessionUpdate: 'agent_message_chunk', content: text('AI_REPLY') }), up(i * 9 + 2 + n, { sessionUpdate: 'tool_call', toolCallId: id, title: name, kind: kind[name], rawInput }), up(i * 9 + 2 + n, { sessionUpdate: 'tool_call_update', toolCallId: id, status: bad ? 'failed' : 'completed', content: [{ type: 'content', content: text('TOOL_RESULT') }] })]))));
    return 'grok';
  },
  goose: (h, D, put) => {
    const s = story(['developer__text_editor', { command: 'write', path: HELLO(D), file_text: A }], ['developer__text_editor', { command: 'view', path: README(D) }], ['developer__shell', { command: 'npm test' }], ['developer__text_editor', { command: 'str_replace', path: HELLO(D), old_str: OLD, new_str: NEW }]);
    const msg = (sec, role, content) => ({ role, created: T / 1000 + sec, content, metadata: { userVisible: true } });
    put('.local/share/goose/sessions/20261110_090000.jsonl', lines([{ working_dir: D, description: 'x', message_count: 4 }, ...s.flatMap((x, i) => x.say
      ? [msg(i * 9 + 1, 'user', [text(x.say)])]
      : [msg(i * 9 + 2, 'assistant', [text('AI_REPLY'), ...x.calls.map(([id, name, args]) => ({ type: 'toolRequest', id, toolCall: { status: 'success', value: { name, arguments: args } } }))]), msg(i * 9 + 3, 'user', x.calls.map(([id, , , bad]) => ({ type: 'toolResponse', id, toolResult: { status: 'success', value: { content: [text('TOOL_RESULT')], isError: Boolean(bad) } } })))])]));
    return 'goose';
  },
  openhands: (h, D, put) => {
    const id = UU.replaceAll('-', '');
    const s = story(['file_editor', { command: 'create', path: HELLO(D), file_text: A }], ['file_editor', { command: 'view', path: README(D) }], ['terminal', { command: 'npm test' }], ['file_editor', { command: 'str_replace', path: HELLO(D), old_str: OLD, new_str: NEW }]);
    const events = s.flatMap((x, i) => x.say
      ? [{ timestamp: at(i * 9 + 1), source: 'user', llm_message: { role: 'user', content: [text(x.say)] } }]
      : x.calls.flatMap(([call, name, action, bad], n) => [{ timestamp: at(i * 9 + 2 + n), source: 'agent', thought: [text('AI_REPLY')], tool_name: name, tool_call_id: call, action }, { timestamp: at(i * 9 + 2 + n), source: 'environment', tool_name: name, tool_call_id: call, observation: { is_error: Boolean(bad), content: [text('TOOL_RESULT')] } }]));
    put(`.openhands/conversations/${id}/base_state.json`, JSON.stringify({ id, workspace: { working_dir: D } }));
    events.forEach((e, n) => put(`.openhands/conversations/${id}/events/event-${String(n).padStart(5, '0')}-ab.json`, JSON.stringify({ id: String(n), ...e })));
    return 'openhands';
  },
  antigravity: (h, D, put) => {
    const s = story(['write_to_file', { TargetFile: HELLO(D), CodeContent: A }], ['view_file', { AbsolutePath: README(D) }], ['run_command', { CommandLine: 'npm test', Cwd: D }], ['multi_replace_file_content', { TargetFile: HELLO(D), ReplacementChunks: [{ TargetContent: OLD, ReplacementContent: NEW }] }]);
    let n = 0;
    const step = (sec, x) => ({ step_index: (n += 1), created_at: at(sec), status: 'DONE', ...x });
    put(`.gemini/antigravity/brain/${UU}/.system_generated/logs/transcript_full.jsonl`, lines(s.flatMap((x, i) => x.say
      ? [step(i * 9 + 1, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${x.say}</USER_REQUEST>` })]
      : [step(i * 9 + 2, { source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'AI_REPLY', tool_calls: x.calls.map(([, name, args]) => ({ name, args })) }), ...x.calls.map(([, name, , bad]) => step(i * 9 + 3, { source: 'MODEL', type: name.toUpperCase(), status: bad ? 'ERROR' : 'DONE', content: 'TOOL_RESULT' }))])));
    return 'gemini';
  },
  zed: (h, D, put) => {
    const s = story(['write_file', { path: 'demo/hello.js', content: A }], ['read_file', { path: 'demo/README.md' }], ['terminal', { command: 'npm test', cd: 'demo' }], ['edit_file', { path: 'demo/hello.js', edits: [{ old_text: OLD, new_text: NEW }] }]);
    const messages = s.map((x, i) => (x.say
      ? { User: { id: `u${i}`, content: [{ Text: x.say }] } }
      : { Agent: { content: [{ Text: 'AI_REPLY' }, ...x.calls.map(([id, name, input]) => ({ ToolUse: { id, name, input } }))], tool_results: Object.fromEntries(x.calls.map(([id, , , bad]) => [id, { tool_use_id: id, is_error: Boolean(bad), content: { Text: 'TOOL_RESULT' } }])) } }));
    const db = new DatabaseSync(put('Library/Application Support/Zed/threads/threads.db', ''));
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT, updated_at TEXT, created_at TEXT, data_type TEXT, data BLOB, folder_paths TEXT)');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(UU, 'x', at(60), at(0), 'json', Buffer.from(JSON.stringify({ version: '0.3.0', messages })), D);
    db.close();
    return 'zed';
  }
});

// Cursor's transcript keeps no results, so its failed test is not known; the others say it
const NO_RESULTS = new Set(['cursor']);
// How the last run ended is known only where the app records a command's end
const END_KNOWN = new Set(['claude-code', 'codex', 'opencode', 'copilot-chat']);

for (const [name, make] of Object.entries(APPS)) {
  test(`The same work told the same: ${name}`, async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-same-')));
    const home = path.join(root, 'home');
    const D = path.join(home, 'code', 'demo');
    fs.mkdirSync(D, { recursive: true });
    fs.writeFileSync(HELLO(D), 'const a = 3;\nconst b = 2;\n');
    fs.writeFileSync(README(D), '# Demo\n');
    const put = (rel, text) => {
      const file = path.join(home, ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: path.join(root, 'none') });
    try {
      const app = make(home, D, put, (f) => f);
      const state = await service.scanAndAnalyze({ bundlePath: `atlas-known:${app}` });
      assert.equal(state.sessions.length, 1);
      const kept = JSON.stringify(state);
      for (const text of [P1, P2, 'const a', 'AI_REPLY', 'TOOL_RESULT', 'npm test']) assert.ok(!kept.includes(text), `not kept: ${text}`);

      const wrapped = await service.wrappedView({});
      const { numbers } = wrapped.sessions[0];
      assert.deepEqual([numbers.promptCount, numbers.toolCalls, numbers.corrections, numbers.filesWritten], [2, 5, 1, 1]);
      assert.equal(numbers.toolErrors, NO_RESULTS.has(name) ? 0 : 1);
      assert.deepEqual(wrapped.numbers.languages.map((l) => [l.language, l.lines]), [['JavaScript', 3]]);
      assert.deepEqual(wrapped.projects.map((p) => p.name), ['demo']);

      const net = await service.promptNetwork({});
      assert.deepEqual(net.files.map((f) => f.name.split('/').pop()).sort(), ['README.md', 'hello.js']);
      assert.equal(net.prompts.length, 2);
      const told = net.prompts.map((p) => p.path.parts.map((x) => `${x.kind}${x.failed ? ' failed' : x.untold ? ' not recorded' : ''}`));
      const last = END_KNOWN.has(name) ? 'test' : 'test not recorded';
      assert.deepEqual(told, [['change', 'look', NO_RESULTS.has(name) ? 'test not recorded' : 'test failed'], ['change', last]]);
      const shown = JSON.stringify([wrapped, net]);
      for (const text of ['AI_REPLY', 'TOOL_RESULT', 'npm test', 'const a']) assert.ok(!shown.includes(text), `not shown: ${text}`);

      // The one change looked at: its old and its new line, from the record
      const change = await service.promptChange({ sessionId: net.prompts[1].sessionId, turn: net.prompts[1].turn, file: net.files.find((f) => f.name.endsWith('hello.js')).key });
      const lines = JSON.stringify(change.changes[0].text);
      assert.ok(lines.includes('const a = 1;') && lines.includes('const a = 3;'), lines);

      // The one prompt that is opened: what it wrote, the file it changed and the test that failed
      const why = await service.promptReasoning({ sessionId: net.prompts[0].sessionId, turn: net.prompts[0].turn });
      assert.ok(why.notes.said + why.notes.thought > 0, 'has its notes');
      assert.equal(why.prompt.text, P1);
      assert.ok(why.rows.some((r) => r.notes?.some((n) => n.text === 'AI_REPLY')), JSON.stringify(why.rows));
      assert.deepEqual(why.rows.filter((r) => r.kind === 'did').flatMap((r) => r.files.map((f) => f.name)), ['hello.js']);
      assert.deepEqual(why.rows.flatMap((r) => r.context?.runs || []).map((x) => [x.kind, x.failed]), [['test', !NO_RESULTS.has(name)]]);
      for (const text of [P2, 'TOOL_RESULT', 'npm test', 'const a', home]) assert.ok(!JSON.stringify(why).includes(text), `not in it: ${text}`);
    } finally {
      service.close?.();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
