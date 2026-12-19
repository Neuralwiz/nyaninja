import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveAttentionSignalsFromObservations, rankCognitiveAttention } from '../src/core/cognitive-attention.mjs';
const row={sourceId:'camera',subjectId:'chair',observedAtMs:1000,evidenceKind:'observed',digest:'a'.repeat(64),confidence:90,state:'changed'};
test('latest observation supersedes previous state and stale state becomes knowledge gap',()=>{
 const signals=deriveAttentionSignalsFromObservations([{...row,observedAtMs:2000,state:'stable'},row],{nowMs:2100});
 assert.equal(signals.length,1);assert.equal(signals[0].status,'resolved');
 const stale=deriveAttentionSignalsFromObservations([row],{nowMs:7000});
 assert.equal(stale[0].kind,'knowledge_gap');assert.equal(stale[0].freshness,0);
 assert.equal(rankCognitiveAttention({signals:stale}).policy.actionTaken,false);
});
test('conflicting simultaneous observations and future timestamps fail closed',()=>{
 assert.throws(()=>deriveAttentionSignalsFromObservations([row,{...row,state:'stable'}],{nowMs:2000}),/CONFLICT/);
 assert.throws(()=>deriveAttentionSignalsFromObservations([row],{nowMs:999}),/ROW_INVALID/);
});
test('synthetic observations cannot request an interrupt',()=>{
 const signals=deriveAttentionSignalsFromObservations([{...row,evidenceKind:'synthetic',state:'uncertain'}],{nowMs:1000});
 assert.equal(rankCognitiveAttention({signals}).ranked[0].interruptEligible,false);
});
