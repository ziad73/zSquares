import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, afterEach, before, describe, test } from 'node:test'

import {
  closeClients,
  connectClient,
  emitAck,
  once,
  onceWhere,
  redis,
  sleep,
  startServer,
  stopServer,
  TEST_REDIS_URL,
} from './helpers.js'

let server

before(async () => {
  try {
    await redis.connect()
    await redis.ping()
  } catch (error) {
    throw new Error(
      `Cannot reach the test Redis at ${TEST_REDIS_URL}. ` +
        'Start it with "npm run redis:test:up". ' +
        error.message,
    )
  }

  await redis.flushDb()
  server = await startServer()
})

after(async () => {
  await stopServer(server)
  await redis.quit()
})

afterEach(async () => {
  await closeClients()
  await redis.flushDb()
})

async function createGame(socket, cells = 4, players = 2) {
  const created = await emitAck(socket, 'create', { cells, players }, 'create')
  return created.game.id
}

async function joinGame(socket, gameId) {
  return emitAck(socket, 'join', { gameId }, 'join')
}

describe('game lifecycle', () => {
  test('creates, joins, claims, and finishes a game', async () => {
    const a = await connectClient(server.url, randomUUID())
    const gameId = await createGame(a, 2, 2)

    const joinedA = await joinGame(a, gameId)
    assert.equal(joinedA.game.clients.length, 1)

    const b = await connectClient(server.url, randomUUID())
    const joinedB = await joinGame(b, gameId)
    assert.equal(joinedB.game.clients.length, 2)

    const claimed = onceWhere(
      a,
      'update',
      (event) => event.game.state[0] !== undefined,
    )
    a.emit('play', { gameId, cellId: 0 })
    const afterFirstClaim = await claimed
    assert.ok(afterFirstClaim.game.state[0])

    const finished = once(a, 'gameOver')
    b.emit('play', { gameId, cellId: 1 })
    const gameOver = await finished
    assert.equal(gameOver.game.finished, true)
    assert.equal(Object.keys(gameOver.game.state).length, 2)
  })

  test('leaving an active game frees cells and the slot', async () => {
    const a = await connectClient(server.url, randomUUID())
    const gameId = await createGame(a)
    await joinGame(a, gameId)

    const b = await connectClient(server.url, randomUUID())
    await joinGame(b, gameId)

    const claimed = onceWhere(
      a,
      'update',
      (event) => event.game.state[0] !== undefined,
    )
    a.emit('play', { gameId, cellId: 0 })
    await claimed

    const left = once(a, 'left')
    const roomUpdate = onceWhere(
      b,
      'join',
      (event) => event.game.clients.length === 1,
    )
    a.emit('leave')
    await left

    const afterLeave = await roomUpdate
    assert.equal(afterLeave.game.clients.length, 1)
    assert.deepEqual(afterLeave.game.state, {})
  })

  test('leaving a finished game keeps the final board', async () => {
    const a = await connectClient(server.url, randomUUID())
    const gameId = await createGame(a, 1, 2)
    await joinGame(a, gameId)

    const b = await connectClient(server.url, randomUUID())
    await joinGame(b, gameId)

    const finished = once(a, 'gameOver')
    a.emit('play', { gameId, cellId: 0 })
    await finished

    const left = once(a, 'left')
    const roomUpdate = onceWhere(
      b,
      'join',
      (event) => event.game.clients.length === 2,
    )
    a.emit('leave')
    await left

    const afterLeave = await roomUpdate
    assert.equal(afterLeave.game.finished, true)
    assert.equal(afterLeave.game.clients.length, 2)
    assert.ok(afterLeave.game.clients.find((client) => client.left))
    assert.ok(afterLeave.game.state[0])

    const lastLeft = once(b, 'left')
    b.emit('leave')
    await lastLeft
    await sleep(80)

    assert.equal(await redis.exists(`zsquares:game:${gameId}`), 0)
    assert.equal(await redis.sIsMember('zsquares:games', gameId), 0)
  })
})

describe('reconnect', () => {
  test('resumes the same player, color, and cells after a reload', async () => {
    const token = randomUUID()
    const a = await connectClient(server.url, token)
    const gameId = await createGame(a)
    const joined = await joinGame(a, gameId)
    const me = joined.game.clients.find((client) => client.clientId === a.id)

    const claimed = onceWhere(
      a,
      'update',
      (event) => event.game.state[0] !== undefined,
    )
    a.emit('play', { gameId, cellId: 0 })
    await claimed

    a.close()
    await sleep(80)

    const resumedSocket = await connectClient(server.url, token)
    const resumed = await joinGame(resumedSocket, gameId)

    assert.equal(resumed.resumed, true)
    const meAgain = resumed.game.clients.find(
      (client) => client.clientId === resumedSocket.id,
    )
    assert.equal(meAgain.number, me.number)
    assert.equal(meAgain.color, me.color)
    assert.equal(resumed.game.state[0], me.color)
  })

  test('keeps the away slot reserved until the grace window ends', async () => {
    const host = await connectClient(server.url, randomUUID())
    const gameId = await createGame(host)
    await joinGame(host, gameId)

    const awayToken = randomUUID()
    const away = await connectClient(server.url, awayToken)
    await joinGame(away, gameId)

    const claimed = onceWhere(
      host,
      'update',
      (event) => event.game.state[0] !== undefined,
    )
    away.emit('play', { gameId, cellId: 0 })
    await claimed

    away.close()
    await sleep(80)

    const waiting = await connectClient(server.url, randomUUID())
    const full = await emitAck(waiting, 'join', { gameId }, 'joinError')
    assert.equal(full.message, 'Game is full')

    await sleep(650)

    const joined = await joinGame(waiting, gameId)
    assert.equal(joined.game.clients.length, 2)
    assert.equal(joined.game.state[0], undefined)
  })

  test('a duplicate token takes over and replaces the old socket', async () => {
    const token = randomUUID()
    const a = await connectClient(server.url, token)
    const gameId = await createGame(a)
    await joinGame(a, gameId)

    const b = await connectClient(server.url, token)
    const replaced = once(a, 'session-replaced')
    const joined = await joinGame(b, gameId)

    assert.equal(joined.resumed, true)
    const notice = await replaced
    assert.match(notice.message, /another tab/)

    await sleep(80)
    assert.equal(a.connected, false)
  })
})

describe('cleanup', () => {
  test('expires a game that nobody joined', async () => {
    const a = await connectClient(server.url, randomUUID())
    const gameId = await createGame(a)

    assert.equal(await redis.exists(`zsquares:game:${gameId}`), 1)
    await sleep(500)

    assert.equal(await redis.exists(`zsquares:game:${gameId}`), 0)
    assert.equal(await redis.sIsMember('zsquares:games', gameId), 0)
  })

  test('removes a client whose session key disappeared', async () => {
    const token = randomUUID()
    const a = await connectClient(server.url, token)
    const gameId = await createGame(a)
    await joinGame(a, gameId)

    a.close()
    await sleep(80)
    await redis.del(`zsquares:session:${token}`)
    await sleep(200)

    assert.equal(await redis.exists(`zsquares:game:${gameId}`), 0)
    assert.equal(await redis.sIsMember('zsquares:games', gameId), 0)
  })

  test('removes an orphan session when its game is gone', async () => {
    const token = randomUUID()
    const a = await connectClient(server.url, token)
    const gameId = await createGame(a)
    await joinGame(a, gameId)

    a.close()
    await sleep(80)
    await redis.del(`zsquares:game:${gameId}`)
    await sleep(200)

    assert.equal(await redis.exists(`zsquares:session:${token}`), 0)
    assert.equal(await redis.sIsMember('zsquares:games', gameId), 0)
  })
})
