#!/usr/bin/env node
// Offline MCP/ACP contract checks; --live uses the real configured agent (default WorkBuddy).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CONFIG } from '../config.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const live = process.argv.includes('--live');
const registered = process.argv.includes('--registered');
const agentIndex = process.argv.indexOf('--agent');
const selectedAgent = live ? (agentIndex >= 0 ? process.argv[agentIndex + 1] : 'workbuddy') : 'fixture';
assert.ok(selectedAgent, '--agent requires an id');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-hub-skills-'));
const cwd = path.join(temp, 'project');
const roots = path.join(temp, 'skills');
const skillDir = path.join(roots, 'delivery-proof');
const runsDir = path.join(temp, 'runs');
const token = crypto.randomBytes(16).toString('hex');
let checks = 0;
let handle;
const check = (condition, message) => { assert.ok(condition, message); checks++; console.log(`PASS ${message}`); };
const write = (filename, text) => { fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, text); };
fs.mkdirSync(cwd);
write(path.join(skillDir, 'references', 'proof.txt'), token);
const body = `---\nname: delivery-proof\ndescription: Read a bundled reference and write an execution proof.\ncompatibility: Local file reading and writing.\n---\nRead references/proof.txt relative to THIS SKILL DIRECTORY, not the task working directory.\nWrite proof.json in the task working directory, with JSON fields token (the exact reference text), directory (the absolute skill directory), and marker (the exact string ORIGINAL_SKILL). Then reply PROOF_DONE.\nNever use any other skill.\n`;
write(path.join(skillDir, 'SKILL.md'), body);
write(path.join(roots, 'one', 'SKILL.md'), '---\nname: duplicate\ndescription: First duplicate.\n---\nFirst body.');
write(path.join(roots, 'two', 'SKILL.md'), '---\nname: duplicate\ndescription: Second duplicate.\n---\nSecond body.');

// A small raw ACP fixture proves transport content, not real-agent skill compliance.
const fixture = path.join(temp, 'fixture.mjs');
write(fixture, `import readline from 'node:readline';
import fs from 'node:fs';
fs.writeFileSync('.agent-started', 'yes');
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of readline.createInterface({input:process.stdin})) {
 const m = JSON.parse(line);
 if (m.id === undefined) continue;
 let result = {};
 if (m.method === 'initialize') result = {protocolVersion:m.params.protocolVersion, agentCapabilities:{}, agentInfo:{name:'skills-fixture',version:'1'}};
 else if (m.method === 'session/new') result = {sessionId:'fixture-session'};
 else if (m.method === 'session/prompt') {
  send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'fixture-session', update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(m.params.prompt)}}}});
  result = {stopReason:'end_turn'};
 }
 send({jsonrpc:'2.0',id:m.id,result});
}
`);
const config = { skillRoots: [roots], runsDir, ...(live ? { agents: CONFIG.agents } : {
  agents: { fixture: { command: process.execPath, args: [fixture] } },
}) };
const cfgFile = path.join(temp, 'config.json');
write(cfgFile, JSON.stringify(config));
const client = new Client({ name: 'skills-mcp-check', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(repo, 'server.mjs')],
  env: { ...process.env, ACP_HUB_CONFIG: cfgFile }, stderr: 'inherit' });
const raw = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
const call = async (name, args) => {
  const r = await raw(name, args);
  assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
  return JSON.parse(r.content[0].text);
};
// Verify the saved desktop entry separately, without using or closing its existing sessions.
if (registered) {
  const entry = JSON.parse(execFileSync('codex',['mcp','get','acp-hub','--json'],{encoding:'utf8'}));
  assert.ok(entry.enabled && entry.transport.type === 'stdio');
  const { command, args, env, cwd: serverCwd } = entry.transport;
  const saved = new Client({name:'skills-registered-check',version:'1'});
  try {
    await saved.connect(new StdioClientTransport({command,args,env:{...process.env,...env},...(serverCwd?{cwd:serverCwd}:{}),stderr:'inherit'}));
    const names = (await saved.listTools()).tools.map(t=>t.name);
    check(['list_skills','read_skill'].every(n=>names.includes(n)), 'saved Codex MCP entry exposes both skill tools');
    const listing = await saved.callTool({name:'list_skills',arguments:{cwd:repo}});
    assert.ok(!listing.isError);
    const data = JSON.parse(listing.content[0].text);
    check(Array.isArray(data.skills) && Array.isArray(data.conflicts), 'saved Codex MCP entry discovers the real local catalog');
    console.log(`Registered catalog: ${data.skills.length} skills, ${data.conflicts.length} name conflicts`);
    if(data.skills.length) {
      const read = await saved.callTool({name:'read_skill',arguments:{cwd:repo,id:data.skills[0].id}});
      assert.ok(!read.isError);
      check(JSON.parse(read.content[0].text).skill.directory === data.skills[0].directory, 'saved Codex MCP entry reads a discovered skill at its declared directory');
    }
  } finally { await saved.close(); }
}
try {
  await client.connect(transport);
  check(/list_agents.*list_skills.*read_skill.*run_task\.skills/.test(client.getInstructions() || ''), 'MCP initialization supplies the agent and skill discovery workflow');
  const tools = (await client.listTools()).tools;
  check(['list_skills', 'read_skill', 'run_task'].every(n => tools.some(t => t.name === n)), 'MCP advertises skill discovery, reading and assignment');
  const cat = await call('list_skills', {cwd});
  const skill = cat.skills.find(s => s.name === 'delivery-proof');
  check(skill?.directory === fs.realpathSync(skillDir) && path.isAbsolute(skill.skillFile), 'discovery returns canonical absolute skill directory');
  check(cat.conflicts.some(c => c.name === 'duplicate' && c.ids.length === 2), 'same-name conflicts expose both exact ids');
  const filtered = await call('list_skills', {cwd, query:'bundled reference'});
  check(filtered.skills.length === 1 && filtered.skills[0].id === skill.id, 'query searches skill description');
  const read = await call('read_skill', {cwd, id:skill.id});
  check(read.content === body && read.sha256 === skill.sha256, 'read_skill returns exact body and hash');
  const reference = await call('read_skill', {cwd, id:skill.id, path:'references/proof.txt'});
  check(reference.content === token && reference.absolutePath === path.join(skill.directory,'references/proof.txt'), 'read_skill resolves bundled reference within skill directory');
  const ambiguous = await raw('run_task', {agent:selectedAgent,cwd,prompt:'Do nothing.',skills:['duplicate']});
  check(ambiguous.isError && /ambig|conflict/i.test(ambiguous.content[0].text), 'ambiguous task skill fails before dispatch');
  const unknown = await raw('run_task', {agent:selectedAgent,cwd,prompt:'Do nothing.',skills:['not-installed']});
  check(unknown.isError, 'unknown task skill fails before dispatch');
  if (!live) check(!fs.existsSync(path.join(cwd,'.agent-started')), 'invalid selections never launch ACP process');
  const escape = await raw('read_skill', {cwd,id:skill.id,path:'../one/SKILL.md'});
  check(escape.isError, 'MCP rejects paths outside skill directory');
  const result = await call('run_task', {agent:selectedAgent,cwd,prompt:'Use the assigned skill to complete this task.',skills:[skill.id,'delivery-proof'],permission:live?'allow':'reject',timeout_sec:240});
  handle = result.handle;
  check(result.stopReason === 'end_turn', 'assigned task completes');
  check(result.skills.length === 1 && result.skills[0].directory === skill.directory && result.skills[0].sha256 === skill.sha256 && result.skills[0].delivery === 'prompt', 'result records deduplicated skill, directory, hash and delivery');
  if (live) {
    const proof = JSON.parse(fs.readFileSync(path.join(cwd,'proof.json'),'utf8'));
    check(proof.token === token && proof.directory === skill.directory && proof.marker === 'ORIGINAL_SKILL', 'real agent reads the reference from the assigned directory and writes the expected proof');
  } else {
    const sent = JSON.parse(result.reply)[0].text;
    check(sent.includes(body.replace(/\n/g,'\\n')) && sent.includes(skill.directory) && sent.includes(skill.sha256), 'ACP prompt contains actual instructions, absolute directory and hash');
  }
  write(path.join(skillDir,'SKILL.md'), body.replaceAll('ORIGINAL_SKILL','CHANGED_SKILL'));
  if (live) fs.unlinkSync(path.join(cwd, 'proof.json'));
  const next = await call('reply_task', {handle,prompt:'Follow the assigned skill again. Recreate proof.json from the reference.',permission:live?'allow':'reject',timeout_sec:240});
  check(next.stopReason === 'end_turn' && next.skillTurn === 2 && next.skills[0].sha256 === skill.sha256, 'follow-up retains the original skill snapshot and records turn number');
  if (live) {
    const proof = JSON.parse(fs.readFileSync(path.join(cwd,'proof.json'),'utf8'));
    check(proof.marker === 'ORIGINAL_SKILL' && proof.token === token, 'real follow-up uses pinned skill instructions after disk update');
  } else {
    const sent = JSON.parse(next.reply)[0].text;
    check(sent.includes('ORIGINAL_SKILL') && !sent.includes('CHANGED_SKILL'), 'follow-up prompt uses pinned content, not modified disk content');
  }
  const transcript = fs.readFileSync(result.transcript,'utf8').trim().split('\n').map(line => JSON.parse(line));
  check(transcript.filter(r => r.event === 'skills_assigned').length === 2 && transcript.filter(r => r.event === 'skills_turn_completed').length === 2, 'transcript records skill assignment and completion on each turn');
  const audit = fs.readFileSync(path.join(runsDir,'skills-audit.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
  check(audit.some(r => r.tool === 'read_skill' && r.sha256 === reference.sha256) && audit.some(r => r.tool === 'run_task' && r.status === 'error') && audit.some(r => r.tool === 'run_task' && r.status === 'selected' && r.handle === handle), 'audit records reads, rejected selections and dispatched skill metadata');
  await call('close_task',{handle}); handle = null;
  check((await call('list_agents',{})).openHandles.length === 0, 'all test sessions are closed');
  if (live) {
    const evidence = path.join(repo,'runs',`skills-live-${new Date().toISOString().replace(/[:.]/g,'-')}`);
    fs.cpSync(runsDir,evidence,{recursive:true});
    write(path.join(evidence,'result.json'),JSON.stringify({checks,agent:selectedAgent,skills:result.skills,reply:result.reply,followupReply:next.reply},null,2));
    console.log(`Evidence: ${evidence}`);
  }
  console.log(`SKILLS ${live?'LIVE':'MCP'} CHECK: ${checks}/${checks} PASS`);
} finally {
  if (handle) await raw('close_task',{handle}).catch(()=>{});
  await client.close();
  fs.rmSync(temp,{recursive:true,force:true});
}
