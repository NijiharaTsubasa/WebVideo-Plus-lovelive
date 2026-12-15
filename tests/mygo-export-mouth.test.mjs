import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const controller = readFileSync(new URL('../browser/mygo-mouth.js', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('../browser/render.js', import.meta.url), 'utf8');

function speechFixture() {
  const levels = new Map();
  const textures = [];
  let modelMouth = 0;
  let beforeModelUpdate;
  const live = { key: 'live', sourceType: 'live2d', pixiContainer: { children: [{ internalModel: {
    coreModel: { setParamFloat: (_id, value) => { modelMouth = value; } },
    on: (_name, callback) => { beforeModelUpdate = callback; },
  } }] } };
  const image = { key: 'image', sourceType: 'img', uuid: 'mouth-image' };
  const stage = {
    figureObjects: [live, image],
    getStageObjByKey: key => stage.figureObjects.find(object => object.key === key),
    setModelMouthY: (key, value) => levels.set(key, value),
    getCurrentMouthValue: key => levels.get(key) ?? null,
    resetMouthY: key => levels.delete(key),
    performMouthSyncAnimation: (_key, _item, state) => textures.push(state),
  };
  const imageAnimation = { targetId: 'image', mouthAnimation: { open: 'open', halfOpen: 'half', close: 'closed' } };
  const context = vm.createContext({ performance: { now: () => 100 }, __wgProbe: {
    core: { gameplay: { pixiStage: stage } },
    stageManager: { getCalculationStageState: () => ({ figureAssociatedAnimation: [imageAnimation] }) },
  } });
  vm.runInContext(controller + '\ninstallMygoExportMouth()', context);
  return { stage, levels, textures, context, renderExpression: value => {
    modelMouth = value;
    beforeModelUpdate?.();
    return modelMouth;
  } };
}

test('shared controller uses native speech and restores the MyGO Live2D closed-mouth state', () => {
  const { stage, levels, context, renderExpression } = speechFixture();
  context.__exportSetSpeechMode('live', false);
  stage.setModelMouthY('live', 80);
  stage.setModelMouthY('other', 99);
  context.__exportRefreshMouth();
  assert.equal(renderExpression(1), 0.6);
  assert.equal(levels.has('other'), false);
  context.__exportSetSpeechMode('live', true);
  context.__mygoApplyLip({ target: 'live', active: true, value: 1 });
  assert.ok(renderExpression(1) < 1);
  context.__mygoApplyLip({ target: 'live', active: false, value: 0 });
  assert.equal(levels.has('live'), false);
  assert.equal(renderExpression(1), 0);
});

test('shared controller releases glTF speech and restores the static closed-mouth image', () => {
  const { context, levels, textures } = speechFixture();
  context.__exportSetSpeechMode('gltf', true);
  context.__mygoApplyLip({ target: 'gltf', active: true, value: 1 });
  assert.ok(levels.get('gltf') > 50);
  context.__mygoApplyLip({ target: 'gltf', active: false, value: 0 });
  assert.equal(levels.has('gltf'), false);
  context.__exportSetSpeechMode('image', true);
  context.__mygoApplyLip({ target: 'image', active: true, value: 1 });
  context.__mygoApplyLip({ target: 'image', active: false, value: 0 });
  assert.deepEqual(textures, ['half_open', 'closed']);
});

test('multi-speaker dialogue resolves on stage commit and drives Live2D, glTF, and image mouths', () => {
  const { stage, context, levels, textures, renderExpression } = speechFixture();
  const arrangeCalls = [];
  context.pc = { arrangeNewPerform: perform => arrangeCalls.push(perform) };
  context.arrange = context.pc.arrangeNewPerform;
  context.__wgProbe.resolveSpeechFigureIds = () => context.stageIds;
  vm.runInContext(renderer.slice(renderer.indexOf('  const speechTargetsByEvent='), renderer.indexOf('  const markTextSettled=')), context);
  vm.runInContext(renderer.slice(renderer.indexOf('globalThis.__exportCreateLipSampler='), renderer.indexOf('globalThis.__installNativeRendering=')), context);

  const target = 'live+gltf+image';
  const ids = ['live', 'gltf', 'image'];
  let nativeStarts = 0;
  const arrangeSay = (voiceControlled, sourceIndex) => {
    context.__exportCurrentEvent = { command: 'say', mouthTarget: target, voiceControlled, sourceIndex };
    context.__exportControlledSpeech = voiceControlled;
    context.pc.arrangeNewPerform({ startFunction() {
      nativeStarts++;
      ids.forEach(id => stage.setModelMouthY(id, 80));
      stage.setModelMouthY('unrelated', 99);
    } }, { command: 0 });
  };
  context.stageIds = [target];
  arrangeSay(false, 0);
  context.stageIds = ids;
  arrangeCalls[0].startFunction();
  assert.deepEqual([...levels], ids.map(id => [id, 80]));
  context.__exportRefreshMouth();
  assert.equal(renderExpression(1), .6);

  arrangeSay(true, 1);
  context.pc.arrangeNewPerform({performName:'vocal-play'}, {command:0});
  assert.equal(arrangeCalls.length, 2, 'A bare filename must not enable a second mouth driver');
  arrangeCalls[1].startFunction();
  assert.equal(nativeStarts, 1);
  assert.equal(levels.size, 0);
  context.stageIds = [target];
  const lipsAt = vm.runInContext('__exportCreateLipSampler([{target:"live+gltf+image",sourceIndex:1,atMs:0,endMs:20,values:[1],peak:1}],clip=>speechTargetsByEvent.get(clip.sourceIndex)??resolveSpeechTargets(clip.target))', context);
  for (const lip of lipsAt(0)) context.__mygoApplyLip(lip);
  for (const id of ids) assert.ok(levels.get(id) > 50);
  for (const lip of lipsAt(20)) context.__mygoApplyLip(lip);
  assert.equal(levels.size, 0);
  assert.equal(textures.at(-1), 'closed');
});
