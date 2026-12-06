import Peer, { util, type DataConnection, type PeerOptions } from 'peerjs'

export type TransportStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

export interface RoomTransport {
  code: string
  isHost: boolean
  send: (message: unknown) => void
  broadcast: (message: unknown) => void
  sendTo: (peerId: string, message: unknown) => void
  close: () => void
  peerCount: () => number
}

export interface RoomCallbacks {
  onMessage: (message: unknown, peerId: string) => void
  onPeerJoin?: (peerId: string) => void
  onPeerLeave?: (peerId: string) => void
  onStatus?: (status: TransportStatus, message?: string) => void
}

// All deployments of this project use the same namespace on the chosen PeerServer.
const HOST_PREFIX = 'weiqi-online-room-'
const CONNECT_TIMEOUT = 15_000
const HEARTBEAT_INTERVAL = 2_000
const HEARTBEAT_TIMEOUT = 8_000
const PING_KIND = '__yijian_transport_ping'
const PONG_KIND = '__yijian_transport_pong'
const MAX_COLLISION_RETRIES = 3
const MAX_GUESTS = 10
const MAX_MESSAGE_BYTES = 1024 * 1024
const encoder = new TextEncoder()

type JsonObject = Record<string, unknown>
type Timer = ReturnType<typeof setTimeout>

interface ConnectionState {
  connection: DataConnection
  open: boolean
  announced: boolean
  closed: boolean
  joinTimer?: Timer
  connectTimer?: Timer
  heartbeatTimer?: Timer
  heartbeatSequence: number
  pendingPings: Set<number>
  lastPongAt: number
  pending: JsonObject[]
  pendingBytes: number
}

function isObject(value: unknown): value is JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function encodeMessage(message: unknown): string {
  if (!isObject(message)) throw new Error('消息必须是 JSON 对象，不能是数组、null 或其他类型。')
  let json: string | undefined
  try {
    json = JSON.stringify(message)
  } catch {
    throw new Error('消息无法转换为 JSON，请检查循环引用或不支持的数据类型。')
  }
  if (json === undefined || !isObject(JSON.parse(json) as unknown)) {
    throw new Error('消息必须转换为 JSON 对象。')
  }
  if (encoder.encode(json).byteLength > MAX_MESSAGE_BYTES) {
    throw new Error('单条消息不能超过 1 MB。')
  }
  return json
}

function decodeMessage(data: unknown): { message: JsonObject; bytes: number } {
  // JSON text travels through PeerJS's binary serializer, which supports chunking.
  // Its JSON serializer rejects packets around 16 KB, below our 1 MB limit.
  // Text also avoids collisions with PeerJS's reserved __peerData object property.
  if (typeof data !== 'string') throw new Error('收到的消息必须是 JSON 对象。')
  if (data.length > MAX_MESSAGE_BYTES) throw new Error('收到的消息超过 1 MB。')
  const bytes = encoder.encode(data).byteLength
  if (bytes > MAX_MESSAGE_BYTES) throw new Error('收到的消息超过 1 MB。')
  let message: unknown
  try {
    message = JSON.parse(data) as unknown
  } catch {
    throw new Error('收到的消息不是有效的 JSON。')
  }
  if (!isObject(message)) throw new Error('收到的消息必须是 JSON 对象，不能是数组或 null。')
  return { message, bytes }
}

function iceServersFromJson(json: string): RTCIceServer[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json) as unknown
  } catch {
    throw new Error('VITE_ICE_SERVERS 必须是有效的 JSON 数组。')
  }
  if (!Array.isArray(parsed)) throw new Error('VITE_ICE_SERVERS 必须是 JSON 数组。')
  return parsed.map((entry: unknown) => {
    if (!isObject(entry)) throw new Error('VITE_ICE_SERVERS 中的每一项必须是 ICE 服务器对象。')
    const urls = entry.urls
    const list = typeof urls === 'string' ? [urls] : urls
    if (!Array.isArray(list) || list.length === 0 || !list.every(
      (url: unknown) => typeof url === 'string' && /^(stun|stuns|turn|turns):\S+$/i.test(url),
    )) {
      throw new Error('ICE 服务器的 urls 必须是有效的 STUN/TURN 地址或非空地址数组。')
    }
    if ((entry.username !== undefined && typeof entry.username !== 'string') ||
      (entry.credential !== undefined && typeof entry.credential !== 'string')) {
      throw new Error('ICE 服务器的 username 和 credential 必须是字符串。')
    }
    return {
      urls: typeof urls === 'string' ? urls : [...list] as string[],
      ...(entry.username !== undefined ? { username: entry.username as string } : {}),
      ...(entry.credential !== undefined ? { credential: entry.credential as string } : {}),
    }
  })
}

function makePeerOptions(): PeerOptions {
  const env = (import.meta.env ?? {}) as Record<string, string | undefined>
  const options: PeerOptions = {}
  const host = env.VITE_PEER_HOST?.trim()
  const port = env.VITE_PEER_PORT?.trim()
  const path = env.VITE_PEER_PATH?.trim()
  const secure = env.VITE_PEER_SECURE?.trim().toLowerCase()
  if (host) {
    if (host !== '/' && /[/?#]|:\/\//.test(host)) {
      throw new Error('VITE_PEER_HOST 只填写主机名，协议和路径请分别配置。')
    }
    options.host = host
  }
  if (port) {
    const value = Number(port)
    if (!/^\d+$/.test(port) || !Number.isInteger(value) || value < 1 || value > 65_535) {
      throw new Error('VITE_PEER_PORT 必须是 1 到 65535 之间的整数。')
    }
    options.port = value
  }
  if (path) options.path = path
  if (secure) {
    if (!['true', 'false', '1', '0'].includes(secure)) {
      throw new Error('VITE_PEER_SECURE 必须是 true 或 false。')
    }
    options.secure = secure === 'true' || secure === '1'
  }

  // Preserve PeerJS defaults instead of accidentally replacing its bundled TURN.
  // PeerJS 1.5.5 includes public TURN here; its availability is not guaranteed.
  // An explicit VITE_ICE_SERVERS array replaces the whole list (including TURN).
  const defaults = util.defaultConfig as RTCConfiguration
  const customIce = env.VITE_ICE_SERVERS?.trim()
  const iceServers: RTCIceServer[] = customIce
    ? iceServersFromJson(customIce)
    : (defaults.iceServers ?? []).map((server) => ({
      ...server,
      urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
    }))
  if (!customIce) {
    const urls = new Set(iceServers.flatMap((server) => (
      typeof server.urls === 'string' ? [server.urls] : server.urls
    )))
    for (const url of ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']) {
      if (!urls.has(url)) iceServers.push({ urls: url })
    }
  }
  options.config = { ...defaults, iceServers }
  return options
}

function chinesePeerError(error: unknown): Error {
  const type = isObject(error) && typeof error.type === 'string'
    ? error.type
    : error instanceof Error && 'type' in error ? String(error.type) : ''
  switch (type) {
    case 'peer-unavailable': return new Error('未找到房间，请确认房间号正确且房主在线。')
    case 'unavailable-id': return new Error('连接标识已被占用，请重试。')
    case 'browser-incompatible': return new Error('当前浏览器不支持 WebRTC，请使用新版浏览器。')
    case 'network':
    case 'socket-error':
    case 'socket-closed':
    case 'server-error': return new Error('无法连接信令服务器，请检查网络或自建信令配置。')
    case 'ssl-unavailable': return new Error('信令服务器不支持安全连接，HTTPS 页面需要 HTTPS/WSS 信令。')
    case 'invalid-key': return new Error('信令服务器密钥无效，请检查服务器配置。')
    case 'invalid-id': return new Error('连接标识无效，请重新创建或加入房间。')
    case 'webrtc': return new Error('WebRTC 连接失败，当前网络可能需要可用的 TURN 中继。')
    default: return new Error('房间连接失败，请检查网络后重试。')
  }
}

function callback(action: () => void): void {
  try {
    action()
  } catch (error) {
    // Application callbacks must not interrupt transport cleanup or event ordering.
    console.error('[room] 房间回调执行失败：', error)
  }
}

function abortError(): Error {
  const error = new Error('连接已取消。')
  error.name = 'AbortError'
  return error
}

function closeConnection(connection: DataConnection): void {
  connection.removeAllListeners()
  try { connection.close() } catch { /* Continue cleaning up remaining resources. */ }
}

function randomCode(used: Set<string>): string {
  let value = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000
  while (used.has(String(value).padStart(6, '0'))) value = (value + 1) % 1_000_000
  return String(value).padStart(6, '0')
}

function openRoom(
  isHost: boolean,
  requestedCode: string,
  callbacks: RoomCallbacks,
  signal?: AbortSignal,
): Promise<RoomTransport> {
  return new Promise((resolve, reject) => {
    let peer: Peer | undefined
    let ready = false
    let signalingConnected = false
    let stopped = false
    let retries = 0
    let initialTimer: Timer | undefined
    let code = requestedCode
    const usedCodes = new Set<string>()
    const timers = new Set<Timer>()
    const connections = new Map<string, ConnectionState>()
    const openPeerCount = () => [...connections.values()].filter((state) => (
      state.open && !state.closed && state.connection.open
    )).length
    let options: PeerOptions

    const status = (value: TransportStatus, message?: string) => {
      callback(() => callbacks.onStatus?.(value, message))
    }
    const schedule = (action: () => void, delay: number): Timer => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        if (!stopped) action()
      }, delay)
      timers.add(timer)
      return timer
    }
    const cancelTimer = (timer?: Timer) => {
      if (timer === undefined) return
      clearTimeout(timer)
      timers.delete(timer)
    }
    const dropConnection = (state: ConnectionState) => {
      if (state.closed) return
      state.closed = true
      cancelTimer(state.connectTimer)
      cancelTimer(state.joinTimer)
      cancelTimer(state.heartbeatTimer)
      state.pendingPings.clear()
      if (connections.get(state.connection.peer) === state) connections.delete(state.connection.peer)
      state.pending = []
      state.pendingBytes = 0
      closeConnection(state.connection)
      if (state.announced) callback(() => callbacks.onPeerLeave?.(state.connection.peer))
      if (isHost && ready && !stopped && !signalingConnected && openPeerCount() === 0) {
        fail(new Error('信令与访客连接均已断开，请重新创建房间。'), 'disconnected')
      }
    }
    const destroyPeer = () => {
      const current = peer
      peer = undefined
      if (!current) return
      current.removeAllListeners()
      try { current.destroy() } catch { /* Data connections have already been closed. */ }
    }
    const shutdown = (value: TransportStatus, message: string) => {
      if (stopped) return
      stopped = true
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      signal?.removeEventListener('abort', onAbort)
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
      for (const state of [...connections.values()]) dropConnection(state)
      destroyPeer()
      status(value, message)
    }
    const fail = (error: Error, value: TransportStatus = 'error') => {
      if (stopped) return
      shutdown(value, error.message)
      if (!ready) reject(error)
    }
    const onAbort = () => fail(abortError(), 'disconnected')
    const onPageHide = () => fail(new Error('页面已离开，连接已关闭。'), 'disconnected')
    const signalingLost = () => {
      const wasConnected = signalingConnected
      signalingConnected = false
      if (!ready) {
        fail(new Error('与信令服务器的连接已断开，请检查网络后重试。'))
      } else if (openPeerCount() > 0) {
        if (wasConnected) status('connected', '信令已断开，现有对局可继续，新成员请重新开房。')
      } else {
        fail(new Error('信令已断开且没有可用的对方连接，请重新创建或加入房间。'), 'disconnected')
      }
    }

    const requireConnection = (peerId: string): ConnectionState => {
      const state = connections.get(peerId)
      if (stopped || !state?.open || state.closed || !state.connection.open) {
        throw new Error('对方尚未连接或连接已经断开。')
      }
      return state
    }
    const sendTo = (peerId: string, message: unknown) => {
      const state = requireConnection(peerId)
      state.connection.send(encodeMessage(message))
    }
    const broadcast = (message: unknown) => {
      if (stopped || !ready) throw new Error('房间尚未连接或已经关闭。')
      const json = encodeMessage(message)
      for (const state of connections.values()) {
        if (state.open && !state.closed && state.connection.open) state.connection.send(json)
      }
    }
    const transport: RoomTransport = {
      code,
      isHost,
      send: (message) => {
        if (isHost) broadcast(message)
        else sendTo(`${HOST_PREFIX}${code}`, message)
      },
      // Guests have only one connection, so broadcast also targets the host.
      broadcast,
      sendTo,
      close: () => {
        if (!ready) fail(new Error('连接已关闭。'), 'disconnected')
        else shutdown('disconnected', '房间连接已关闭。')
      },
      peerCount: openPeerCount,
    }

    const startHeartbeat = (state: ConnectionState) => {
      state.lastPongAt = performance.now()
      const tick = () => {
        if (stopped || state.closed) return
        const expired = performance.now() - state.lastPongAt >= HEARTBEAT_TIMEOUT
        if (expired || !state.connection.open) {
          dropConnection(state)
          if (!isHost) fail(new Error('房主已失去响应，连接已断开，请重新加入房间。'), 'disconnected')
          return
        }
        const id = ++state.heartbeatSequence
        state.pendingPings.add(id)
        try {
          state.connection.send(encodeMessage({ kind: PING_KIND, id }))
        } catch {
          dropConnection(state)
          if (!isHost) fail(new Error('与房主的心跳连接失败，请重新加入房间。'), 'disconnected')
          return
        }
        if (!stopped && !state.closed) state.heartbeatTimer = schedule(tick, HEARTBEAT_INTERVAL)
      }
      state.heartbeatTimer = schedule(tick, HEARTBEAT_INTERVAL)
    }
    const announce = (state: ConnectionState) => {
      if (!ready || !state.open || state.closed || state.announced || state.joinTimer !== undefined) return
      // A macrotask lets the caller finish `roomRef.current = await createRoom(...)`.
      // Messages are held until onPeerJoin has run, so the first snapshot is ordered.
      state.joinTimer = schedule(() => {
        state.joinTimer = undefined
        if (state.closed) return
        state.announced = true
        callback(() => callbacks.onPeerJoin?.(state.connection.peer))
        const pending = state.pending
        state.pending = []
        state.pendingBytes = 0
        for (const message of pending) {
          if (stopped || state.closed) break
          callback(() => callbacks.onMessage(message, state.connection.peer))
        }
      }, 0)
    }
    const markReady = () => {
      if (ready || stopped) return
      ready = true
      cancelTimer(initialTimer)
      status('connected', isHost ? '房间已创建，等待其他人加入。' : '已连接到房主。')
      resolve(transport)
      for (const state of connections.values()) announce(state)
    }
    const attachConnection = (connection: DataConnection) => {
      // Count both opening and open connections to prevent concurrent overbooking.
      if (stopped || (!isHost && connection.peer !== `${HOST_PREFIX}${code}`) ||
        connections.has(connection.peer) || (isHost && connections.size >= MAX_GUESTS)) {
        closeConnection(connection)
        return
      }
      const state: ConnectionState = {
        connection, open: false, announced: false, closed: false,
        heartbeatSequence: 0, pendingPings: new Set(), lastPongAt: 0,
        pending: [], pendingBytes: 0,
      }
      connections.set(connection.peer, state)
      state.connectTimer = schedule(() => {
        dropConnection(state)
        if (!isHost) fail(new Error('加入房间超时（15 秒），请确认房主在线并检查网络或 TURN 配置。'))
      }, CONNECT_TIMEOUT)
      const onOpen = () => {
        if (state.closed || stopped || state.open) return
        state.open = true
        cancelTimer(state.connectTimer)
        startHeartbeat(state)
        if (!isHost) markReady()
        announce(state)
      }
      connection.on('open', onOpen)
      connection.on('data', (data: unknown) => {
        if (state.closed || stopped) return
        try {
          const { message, bytes } = decodeMessage(data)
          // Reserved control frames use the same JSON/binary path as business data.
          if (message.kind === PING_KIND || message.kind === PONG_KIND) {
            const id = message.id
            if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
              throw new Error('收到无效的连接心跳。')
            }
            if (message.kind === PING_KIND) {
              connection.send(encodeMessage({ kind: PONG_KIND, id }))
            } else if (state.pendingPings.has(id)) {
              state.lastPongAt = performance.now()
              for (const pendingId of state.pendingPings) {
                if (pendingId <= id) state.pendingPings.delete(pendingId)
              }
            }
            return
          }
          if (!state.announced) {
            if (state.pendingBytes + bytes > MAX_MESSAGE_BYTES) {
              throw new Error('等待入场处理的消息总量超过 1 MB。')
            }
            state.pending.push(message)
            state.pendingBytes += bytes
          } else {
            // Sender identity comes from the connection, never from message fields.
            callback(() => callbacks.onMessage(message, connection.peer))
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : '收到无效消息。'
          dropConnection(state)
          if (stopped) return
          if (isHost) status(ready ? 'connected' : 'connecting', `${message} 已关闭该访客连接。`)
          else fail(new Error(`${message} 已断开房间连接。`), ready ? 'disconnected' : 'error')
        }
      })
      connection.on('close', () => {
        dropConnection(state)
        if (!isHost) fail(new Error(ready
          ? '与房主的连接已断开。'
          : '房间连接被关闭，请确认房主在线、房间未满员且房间号正确。'), ready ? 'disconnected' : 'error')
      })
      connection.on('error', () => {
        dropConnection(state)
        if (stopped) return
        if (isHost) status(ready ? 'connected' : 'connecting', '访客连接失败，房间仍可使用；请对方检查网络或 TURN 配置。')
        else fail(new Error('与房主连接失败，请检查网络或 TURN 配置。'), ready ? 'disconnected' : 'error')
      })
      if (connection.open) onOpen()
    }

    const startPeer = () => {
      if (stopped) return
      if (isHost) {
        code = randomCode(usedCodes)
        usedCodes.add(code)
        transport.code = code
      }
      // A locally generated guest ID avoids a pending HTTP ID request on abort.
      const peerId = isHost ? `${HOST_PREFIX}${code}` : `weiqi-online-guest-${crypto.randomUUID()}`
      const current = new Peer(peerId, options)
      peer = current
      current.once('open', () => {
        if (stopped || peer !== current) return
        signalingConnected = true
        if (isHost) markReady()
        else {
          try {
            const connection = current.connect(`${HOST_PREFIX}${code}`, { reliable: true, serialization: 'binary' })
            if (!connection) fail(new Error('无法发起房间连接，请重试。'))
            else attachConnection(connection)
          } catch (error) {
            fail(chinesePeerError(error))
          }
        }
      })
      current.on('connection', (connection) => {
        // Guests accept no incoming connections: their sole connection is outbound.
        if (isHost) attachConnection(connection)
        else closeConnection(connection)
      })
      current.on('call', (call) => call.close())
      current.on('error', (error) => {
        if (stopped || peer !== current) return
        if (isHost && !ready && error.type === 'unavailable-id' && retries < MAX_COLLISION_RETRIES) {
          retries += 1
          for (const state of [...connections.values()]) dropConnection(state)
          destroyPeer()
          status('connecting', `房间号冲突，正在重试（${retries}/${MAX_COLLISION_RETRIES}）。`)
          try { startPeer() } catch (reason) {
            fail(reason instanceof Error ? reason : new Error('创建房间失败，请重试。'))
          }
          return
        }
        const reason = isHost && !ready && error.type === 'unavailable-id'
          ? new Error('房间号连续冲突，重试 3 次后仍未成功，请重新创建房间。')
          : chinesePeerError(error)
        if (!ready) fail(reason)
        else if (['network', 'socket-error', 'socket-closed'].includes(error.type)) {
          // PeerJS emits these before its disconnected event on signaling loss.
          signalingLost()
        } else fail(reason, 'disconnected')
      })
      current.on('disconnected', () => {
        if (!stopped && peer === current) signalingLost()
      })
      current.on('close', () => {
        if (!stopped && peer === current) fail(new Error('房间连接已关闭。'), ready ? 'disconnected' : 'error')
      })
    }

    if (signal?.aborted) {
      fail(abortError(), 'disconnected')
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)
    status('connecting', isHost ? '正在创建房间……' : '正在加入房间……')
    if (stopped) return
    initialTimer = schedule(() => fail(new Error(isHost
      ? '创建房间超时（15 秒），请检查信令服务器和网络后重试。'
      : '加入房间超时（15 秒），请确认房主在线并检查网络或 TURN 配置。')), CONNECT_TIMEOUT)
    try {
      options = makePeerOptions()
      startPeer()
    } catch (error) {
      fail(error instanceof Error ? error : new Error('无法初始化房间连接。'))
    }
  })
}

/** Resolves once the host ID is registered. The host's send() broadcasts to all guests. */
export async function createRoom(callbacks: RoomCallbacks, signal?: AbortSignal): Promise<RoomTransport> {
  return openRoom(true, '', callbacks, signal)
}

/** Resolves once the guest's data channel to the host is open. */
export async function joinRoom(
  code: string,
  callbacks: RoomCallbacks,
  signal?: AbortSignal,
): Promise<RoomTransport> {
  const normalized = code.trim()
  if (!/^\d{6}$/.test(normalized)) {
    const error = new Error('房间号必须是 6 位纯数字。')
    callback(() => callbacks.onStatus?.('error', error.message))
    throw error
  }
  return openRoom(false, normalized, callbacks, signal)
}
