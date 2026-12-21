import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGameProject } from '../src/core/game-project-inspector.mjs';
import { createDungeonGraph } from '../src/core/game-dungeon-graph.mjs';
function fixture(files){const reads=[];return{reads,readFile:async({path,maxChars})=>{reads.push(path);const content=files[path];return content===undefined?null:{path,content:content.slice(0,maxChars),sha256:'a'.repeat(64),version:1,nextOffset:content.length>maxChars?maxChars:null};}};}
test('inspection identifies framework, entry points, scripts, assets and gameplay source signals',async()=>{
 const files={'package.json':JSON.stringify({name:'ashen-vale',dependencies:{phaser:'^3.90.0'},scripts:{dev:'vite',build:'vite build',test:'vitest run'}}),'index.html':'<canvas id="game"></canvas><script type="module" src="/src/main.js"></script>','src/main.js':"import Phaser from 'phaser';\nnew Phaser.Game({});",'src/player.js':'function movePlayer() {}\nfunction jump() {}\nfunction attack() {}\nfunction applyDamage() {}','assets/hero.png':'metadata','assets/hero.glb':'metadata'};
 const f=fixture(files),r=await inspectGameProject({files:Object.keys(files).map(path=>({path,sha256:'b'.repeat(64),version:2})),readFile:f.readFile});
 assert.equal(r.project.name,'ashen-vale');assert.equal(r.project.engines[0].id,'phaser');assert.equal(r.project.engines[0].confidence,'high');
 assert.deepEqual(r.entrypoints,['/src/main.js','index.html:canvas']);assert.deepEqual(r.gameplaySignals.filter(x=>x.status==='source_signal_found').map(x=>x.id).sort(),['combat','jump_or_traversal','movement']);
 assert.equal(r.inventory.assetCount,2);assert.ok(f.reads.includes('src/player.js'));assert.ok(r.cautions.some(x=>x.includes('not proof')));
 assert.ok(r.sourceEvidence.some(row=>row.id==='combat'&&row.evidence.some(item=>item.path==='src/player.js'&&item.line===3)));
 assert.deepEqual(r.availableProjectCommands,[{name:'dev',command:'vite'},{name:'build',command:'vite build'},{name:'test',command:'vitest run'}]);
});
test('inspection bounds reads, skips generated/vendor folders and handles malformed manifests',async()=>{
 const files={'package.json':'{bad json','node_modules/phaser/index.js':'must not read','dist/game.js':'must not read','src/game.js':'requestAnimationFrame(loop);'};
 const f=fixture(files),r=await inspectGameProject({files:Object.keys(files).map(path=>({path})),readFile:f.readFile});
 assert.equal(r.project.manifestStatus,'invalid_json');assert.equal(r.project.engines[0].id,'custom-canvas');
 assert.equal(f.reads.includes('node_modules/phaser/index.js'),false);assert.equal(f.reads.includes('dist/game.js'),false);
 assert.ok(r.inventory.fileCount<Object.keys(files).length);assert.ok(r.inventory.inspectedChars<=30000);
});
test('inspection reports unknown engine honestly when no engine signals exist',async()=>{
 const files={'index.html':'<main>Prototype</main>','src/app.js':'export const title = "Game";'};
 const f=fixture(files),r=await inspectGameProject({files:Object.keys(files).map(path=>({path})),readFile:f.readFile});
 assert.equal(r.project.engines[0].id,'unknown');assert.equal(r.project.engines[0].confidence,'low');
});

test('inspection treats valid JSON with a non-object manifest shape as invalid instead of crashing', async () => {
 const files = { 'package.json': 'null', 'src/game.js': 'requestAnimationFrame(loop);' };
 const f = fixture(files);
 const result = await inspectGameProject({
  files: Object.keys(files).map(path => ({ path })),
  readFile: f.readFile
 });
 assert.equal(result.project.manifestStatus, 'invalid_shape');
 assert.equal(result.project.name, null);
 assert.equal(result.project.engines[0].id, 'custom-canvas');
});

test('inspection exposes only source-grounded subsystem evidence and declared project commands',async()=>{
 const files={'package.json':JSON.stringify({scripts:{check:'npm run lint && npm test'}}),'src/game.js':'function steer() {}\nfunction collide() {}\nfunction playSound() {}'};
 const f=fixture(files),r=await inspectGameProject({files:Object.keys(files).map(path=>({path})),readFile:f.readFile});
 assert.ok(r.sourceEvidence.some(row=>row.id==='movement'&&row.evidence[0].path==='src/game.js'));
 assert.ok(r.sourceEvidence.some(row=>row.id==='collision_or_physics'&&row.evidence[0].line===2));
 assert.deepEqual(r.availableProjectCommands,[{name:'check',command:'npm run lint && npm test'}]);
 assert.ok(r.cautions.some(note=>note.includes('navigation aids')));
});

test('inspection reads Godot scripts and scene resources instead of stopping at project.godot', async () => {
 const files = {
  'project.godot': 'config/name="Test World"',
  'scripts/player.gd': 'extends CharacterBody2D\\nfunc _physics_process(delta):\\n velocity.x = 120.0',
  'scenes/world.tscn': '[gd_scene load_steps=2 format=3]\\n[ext_resource type="Script" path="res://scripts/player.gd" id="1"]',
  'assets/hero.png': 'metadata'
 };
 const f = fixture(files);
 const result = await inspectGameProject({
  files: Object.keys(files).map(path => ({ path })),
  readFile: f.readFile
 });
 assert.equal(result.project.engines[0].id, 'godot');
 assert.ok(f.reads.includes('scripts/player.gd'));
 assert.ok(f.reads.includes('scenes/world.tscn'));
 assert.ok(result.inspectedFiles.some(file => file.path === 'scripts/player.gd'));
 assert.equal(result.dungeonTopology.status, 'not_run');
 assert.equal(result.navGrid.status, 'not_run');
});

test('inspection reports dungeon topology and nav walkability without treating them as gameplay proof', async () => {
 const files = {
  'src/game.js': 'function movePlayer() {}',
  'dungeon-graph.json': JSON.stringify(createDungeonGraph({ seed: 3 })),
  'nav-grid.json': JSON.stringify({
   schema: 'nyaninja/game-nav-grid/v1',
   grid: [[1, 1, 1], [1, 0, 1], [1, 0, 1], [1, 1, 1]],
   starts: [{ x: 1, y: 1 }],
   targets: [{ x: 1, y: 2 }],
   clearance: 1
  })
 };
 const f = fixture(files);
 const result = await inspectGameProject({
  files: Object.keys(files).map(path => ({ path })),
  readFile: f.readFile
 });
 assert.equal(result.dungeonTopology.status, 'topology_valid');
 assert.equal(result.navGrid.status, 'topology_valid');
 assert.ok(result.cautions.some(note => note.includes('topology receipts only')));
});

test('inspection reads a complete nav grid across chunks and keeps truncated topology not_run', async () => {
 const grid = Array.from({ length: 100 }, (_, y) => Array.from({ length: 100 }, (_, x) => (x === 0 || y === 0 || x === 99 || y === 99) ? 1 : 0));
 const nav = JSON.stringify({
  schema: 'nyaninja/game-nav-grid/v1',
  grid,
  starts: [{ x: 1, y: 1 }],
  targets: [{ x: 98, y: 98 }],
  clearance: 1
 });
 assert.ok(nav.length > 20000);
 const files = { 'src/game.js': 'function movePlayer() {}', 'nav-grid.json': nav };
 const f = fixture(files);
 const result = await inspectGameProject({
  files: Object.keys(files).map(path => ({ path })),
  readFile: f.readFile
 });
 assert.equal(result.navGrid.status, 'topology_valid');

 const huge = 'x'.repeat(80001);
 const truncated = fixture({ 'src/game.js': 'function movePlayer() {}', 'nav-grid.json': huge });
 const truncatedResult = await inspectGameProject({
  files: [{ path: 'src/game.js' }, { path: 'nav-grid.json' }],
  readFile: truncated.readFile
 });
 assert.equal(truncatedResult.navGrid.status, 'not_run');
 assert.equal(truncatedResult.navGrid.reason, 'NAV_GRID_TRUNCATED');
});
