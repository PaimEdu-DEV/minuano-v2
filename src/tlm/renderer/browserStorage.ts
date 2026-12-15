/** IndexedDB holds recovery, recent project snapshots and clonable file handles. */
export class BrowserStorage {
  private database?: Promise<IDBDatabase>
  private open() {
    return this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('teknike-layout-manager', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('state')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const request = db.transaction('state').objectStore('state').get(key)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  async set(key: string, value: unknown): Promise<void> {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite')
      if (value === undefined) tx.objectStore('state').delete(key)
      else tx.objectStore('state').put(value, key)
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error)
    })
  }
}
