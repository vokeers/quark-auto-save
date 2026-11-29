declare module 'webtorrent' {
  export interface WebTorrentFile {
    name: string
    path: string
    length: number
    progress: number
    downloaded: number
    select(): void
    deselect(): void
  }

  export interface WebTorrentTorrent {
    infoHash: string
    magnetURI: string
    name: string
    length: number
    files: WebTorrentFile[]
    progress: number
    downloaded: number
    downloadSpeed: number
    uploadSpeed: number
    numPeers: number
    done: boolean
    destroyed: boolean
    metadata: unknown
    pause(): void
    resume(): void
    destroy(cb?: () => void): void
    on(event: string, cb: (...args: any[]) => void): void
  }

  export interface WebTorrentClient {
    add(torrentId: string, opts?: { path?: string; announce?: string[] }): WebTorrentTorrent
    get(torrentId: string): WebTorrentTorrent | null
    remove(torrentId: string, cb?: () => void): void
    throttleUpload(rate: number): void
    destroy(cb?: () => void): void
    on(event: string, cb: (...args: any[]) => void): void
  }

  const WebTorrent: new (opts?: Record<string, unknown>) => WebTorrentClient
  export default WebTorrent
}
