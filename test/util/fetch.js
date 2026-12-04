import { create as createTar } from 'tar';
import { appendFile, mkTmpDir } from './helpers.js';

export function createTarBlob(dir) {
  return createTar({ gzip: true, portable: true, cwd: dir }, ['.']);
}

export function createTarBlobByRawContents(contents) {
  const dir = mkTmpDir();
  for (const [key, value] of Object.entries(contents)) {
    appendFile(value, key, dir);
  }

  return createTarBlob(dir);
}
