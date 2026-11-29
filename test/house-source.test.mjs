import test from 'node:test';
import assert from 'node:assert/strict';
import {buildingUuid,resolveHouseMembers,sourceKey,housesOverlap} from '../public/house-source.js';

const id='a5dbf073-1854-4841-a122-849e744be33c',other='ff567245-2150-417d-9ff8-bc1f61e25c15';
test('roof and wall UUID variants identify one building, including across composite parts',()=>{
  const identities=[[`{${id.toUpperCase()}}`,other],[`ID_${id}`,undefined]],roof=resolveHouseMembers(identities,0,0),wall=resolveHouseMembers(identities,1,0);
  assert.equal(buildingUuid(`ID_{${id.toUpperCase()}}`),id);assert.equal(buildingUuid(''),undefined);assert.equal(buildingUuid('not-an-id'),undefined);
  assert.deepEqual(roof,wall);assert.deepEqual(roof.members,[{part:0,feature:0},{part:1,feature:0}]);
  assert.notDeepEqual(roof,resolveHouseMembers(identities,0,1));assert.deepEqual(resolveHouseMembers(identities,1,1),{part:1,feature:1});
  const tile={url:'revisioned-tile.b3dm',frame:[1,0,0,0]},a={tile,...roof},b={tile,...wall};
  assert.equal(sourceKey(a),sourceKey(b));assert.ok(housesOverlap(a,{tile,part:1,feature:0}));
  assert.ok(!housesOverlap(a,{tile,part:0,feature:1}));
  assert.ok(!housesOverlap(a,{tile:{...tile,url:'another.b3dm'},part:1,feature:0}));
  assert.notEqual(sourceKey(a),sourceKey({tile,part:0,feature:0}),'Grouped assets retain a separate identity from legacy component-only edits');
});
