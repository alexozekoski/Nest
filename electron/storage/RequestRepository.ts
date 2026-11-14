import type { RequestStore } from '../../src/shared/types';
import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

interface RequestsFile extends RequestStore {
  version: 1;
}

/**
 * Persists HTTP collections and requests in `<userData>/requests.json`.
 *
 * The file is encrypted with the operating system keychain (see {@link StoreCipher}) because
 * requests often contain tokens, passwords and API keys in headers, auth settings and bodies.
 */
export class RequestRepository {
  private readonly store: JsonFileStore<RequestsFile>;

  constructor(filePath: string, cipher?: StoreCipher) {
    this.store = new JsonFileStore<RequestsFile>(filePath, () => ({ version: 1, collections: [], requests: [] }), cipher);
  }

  load(): RequestStore {
    const { collections = [], requests = [] } = this.store.read();
    return { collections, requests };
  }

  save(data: RequestStore): void {
    this.store.write({ version: 1, collections: data.collections, requests: data.requests });
  }

  /** Encrypts a file written by an older version. Returns `true` when it was rewritten. */
  encryptAtRest(): boolean {
    return this.store.encryptIfPlain();
  }
}
