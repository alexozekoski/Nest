import { safeStorage } from 'electron';

/**
 * Encrypts the JSON files Nest keeps on disk (saved connections and HTTP requests).
 *
 * The default implementation uses Electron's `safeStorage`, which delegates to the operating
 * system: DPAPI on Windows, the Keychain on macOS and libsecret / kwallet on Linux. Files
 * encrypted this way can only be read by the same user on the same machine.
 */
export interface StoreCipher {
  /** `false` when no system keychain is available; files are then written as plain JSON. */
  readonly available: boolean;
  /** Returns base64 ciphertext. */
  encrypt(plainText: string): string;
  /** Takes base64 ciphertext produced by {@link encrypt}. */
  decrypt(cipherText: string): string;
}

export function createSafeStorageCipher(): StoreCipher {
  return {
    get available() {
      return safeStorage.isEncryptionAvailable();
    },
    encrypt: (plainText) => safeStorage.encryptString(plainText).toString('base64'),
    decrypt: (cipherText) => safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
  };
}
