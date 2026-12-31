import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
const identity = source.slice(source.indexOf('requestedStartupProjectId='), source.indexOf('function shortProjectTitle('));
const route = source.slice(source.indexOf('function setMissionLocation('), source.indexOf('// Reload keeps'));
const first = '1'.repeat(32), second = '2'.repeat(32);
function browser() {
  const values = new Map([
    ['nyaninja.project.v1', second],
    ['nyaninja.projects.v1', JSON.stringify([{id:first,title:'First'}, {id:second,title:'Second'}])],
    ['nyaninja.project-key.v1:'+first, 'a'.repeat(64)],
    ['nyaninja.project-key.v1:'+second, 'b'.repeat(64)],
    ['nyaninja.mission.v1:'+first+':confirmed', 'saved']
  ]);
  return search => {
    const location = new URL('https://studio.example/'+(search.startsWith('reload:')?search.slice(7):search));
    const context = {
      window:{}, location, crypto, URL, URLSearchParams,
      performance:{getEntriesByType:()=>[{type:search.startsWith('reload:')?'reload':'navigate'}]},
      renderProjectTitle(){}, toast:assert.fail,
      history:{replaceState(_,__,url){ location.href = new URL(url,location).href; }},
      localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
    };
    runInNewContext(identity+route, context);
    return { ...context, project:context.window.nyaNinjaProjectContext, values };
  };
}

test('Home creates isolated drafts without publishing or accumulating empty projects', () => {
  const open = browser();
  const a = open(''), b = open('');
  assert.notEqual(a.project.projectId,b.project.projectId);
  assert.notEqual(a.project.projectAccessKey,b.project.projectAccessKey);
  assert.equal(a.project.draft,true);
  assert.equal(a.values.get('nyaninja.project.v1'),second);
  assert.equal(a.values.size,5);
  a.persistLanding();
  a.persistLanding();
  assert.equal(a.project.draft,false);
  assert.equal(a.values.get('nyaninja.project.v1'),a.project.projectId);
  assert.equal(JSON.parse(a.values.get('nyaninja.projects.v1')).length,3);
  assert.equal(open(a.location.search).project.projectAccessKey,a.project.projectAccessKey);
});

test('A legacy mission link resolves its saved project and a switch replaces stale URL state', () => {
  const open = browser();
  const a = open('?mission=saved');
  assert.equal(a.project.projectId,first);
  a.setMissionLocation(null,second);
  assert.equal(a.location.search,'?projectId='+second);
  assert.equal(open(a.location.search).project.projectId,second);
  assert.equal(open('?mission=saved').project.projectId,first);
});

test('Reload keeps the locally selected project when the address bar is stale', () => {
  const open = browser();
  const stale = open('?projectId='+second);
  assert.equal(stale.project.projectId,second);
  stale.values.set('nyaninja.project.v1',first);
  const reloaded = open('reload:?projectId='+second);
  assert.equal(reloaded.project.projectId,first);
  assert.equal(reloaded.project.projectAccessKey,'a'.repeat(64));
  assert.equal(new URL(reloaded.location.href).searchParams.get('projectId'),first);
});

test('A project link whose key is not stored yet keeps the requested identity pending', () => {
  const open = browser();
  const pending = open('?projectId='+'3'.repeat(32)+'&mission=shared');
  assert.equal(pending.project.projectId,second);
  assert.equal(new URL(pending.location.href).searchParams.get('projectId'),'3'.repeat(32));
  assert.equal(new URL(pending.location.href).searchParams.get('mission'),'shared');
});
