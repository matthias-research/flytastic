import * as storage from 'node:fs/promises';
import {createHouseStoreCore} from './house-store-core.mjs';

export function createHouseStore(directory,options={}) {
  return createHouseStoreCore(directory,{
    publicOrigin:process.env.FLYTASTIC_PUBLIC_ORIGIN,
    storage,...options,
  });
}
