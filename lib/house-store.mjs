import * as storage from 'node:fs/promises';
import {createHouseStoreCore} from './house-store-core.mjs';

export function createHouseStore(directory,options={}) {
  return createHouseStoreCore(directory,{
    ownerKey:process.env.FLYTASTIC_OWNER_KEY,publicOrigin:process.env.FLYTASTIC_PUBLIC_ORIGIN,
    storage,...options,
  });
}
