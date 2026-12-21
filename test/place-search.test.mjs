import test from 'node:test';
import assert from 'node:assert/strict';
import { searchDestination } from '../public/place-search.js';

const area={name:'Stäfa (ZH)',origin:'gg25',municipalityId:158,bounds:[8.706838,47.232981,8.775257,47.265249],
  longitude:8.728806,latitude:47.249283};
const town={name:'Stäfa',longitude:8.7348747,latitude:47.2413349};
const settlement={settlement:'Stäfa',longitude:8.727603,latitude:47.242687};

test('municipality selection prefers the local town over other villages and the area reference point',()=>{
  const result=searchDestination(area,[area,settlement],id=>{
    assert.equal(id,158);
    return [{...town,longitude:7.4},{...town,name:'Ürikon',longitude:8.757},town];
  });
  assert.deepEqual(result,{...area,longitude:town.longitude,latitude:town.latitude});
});

test('a matching populated place can supply the location when labels are unavailable',()=>{
  const result=searchDestination(area,[{...settlement,latitude:46},settlement],()=>[]);
  assert.deepEqual(result,{...area,longitude:settlement.longitude,latitude:settlement.latitude});
  assert.equal(searchDestination(area,[{...settlement,settlement:'Stäfa/Ötikon'}],()=>[]),area);
});

test('precise results retain their own coordinates even when named after a town',()=>{
  for(const origin of ['address','parcel','gazetteer','swissnames']){
    const precise={...area,origin};
    assert.equal(searchDestination(precise,[settlement],()=>[town]),precise);
  }
});
