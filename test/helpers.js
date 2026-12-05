import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'

import { io } from 'socket.io-client'
import { createClient } from 'redis'

const PROJECT_ROOT = path.join(import.meta.dirname, '..')

export const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL || 'redis://localhost:6380/0'

export const redis = createClient({
  url: TEST_REDIS_URL,
  socket: { reconnectStrategy: false },
})

const sockets = new Set()

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function once(socket, event, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler)
      reject(new Error(`timeout waiting for ${event}`))
    }, timeout)

    const handler = (payload) => {
      clearTimeout(timer)
      resolve(payload)
    }

    socket.once(event, handler)
  })
}

export function onceWhere(socket, event, predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler)
      reject(new Error(`timeout waiting for a matching ${event}`))
    }, timeout)

    const handler = (payload) => {
      if (!predicate(payload)) return
      clearTimeout(timer)
      socket.off(event, handler)
      resolve(payload)
    }

    socket.on(event, handler)
  })
}

export function emitAck(socket, event, payload, replyEvent, timeout = 3000) {
  const reply = once(socket, replyEvent, timeout)
  socket.emit(event, payload)
  return reply
}

export async function connectClient(baseUrl, token) {
  const socket = io(baseUrl, {
    auth: (callback) => callback({ token }),
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  })

  sockets.add(socket)

  try {
    await once(socket, 'connected')
  } catch (error) {
    sockets.delete(socket)
    socket.close()
    throw error
  }

  return socket
}

export async function closeClients() {
  for (const socket of sockets) socket.close()
  sockets.clear()
  await sleep(80)
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()

    probe.once('error', reject)
    probe.listen(0, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

export async function startServer(env = {}) {
  const port = await getFreePort()

  const child = spawn(process.execPath, ['server/app.js'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      REDIS_URL: TEST_REDIS_URL,
      RECONNECT_GRACE_MS: '500',
      SWEEP_INTERVAL_MS: '25',
      EMPTY_GAME_TTL_MS: '300',
      CLEANUP_INTERVAL_MS: '50',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let output = ''

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server did not start in time\n${output}`))
    }, 5000)

    child.stdout.on('data', (chunk) => {
      output += chunk
      if (output.includes('Server running at')) {
        clearTimeout(timer)
        resolve()
      }
    })

    child.stderr.on('data', (chunk) => {
      output += chunk
    })

    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`server exited with code ${code}\n${output}`))
    })
  })

  try {
    await ready
  } catch (error) {
    child.kill('SIGTERM')
    throw error
  }

  return {
    url: `http://localhost:${port}`,
    child,
    output: () => output,
  }
}

export async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return

  server.child.kill('SIGTERM')

  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      server.child.kill('SIGKILL')
      resolve()
    }, 2000)

    server.child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
