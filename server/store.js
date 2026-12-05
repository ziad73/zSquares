import { randomUUID } from 'node:crypto'
import { keys, redis } from './redis.js'

// Lua scripts for atomic operations.

// Join or resume atomically. A token that already belongs to this game resumes
// its old client (same color, number, and cells); otherwise a new player is
// added if there is room. Away players still hold their slot and color.
// Returns:
//   {2, color, number, previousSocketId}  resumed
//   {1, color, number}                    joined
//   {-1, message}                         rejected
const JOIN_OR_RESUME_SCRIPT = `
local metaKey = KEYS[1]
local clientsKey = KEYS[2]
local sessionKey = KEYS[3]
local reconnectsKey = KEYS[4]
local token = ARGV[1]
local socketId = ARGV[2]
local gameId = ARGV[3]

local sessionGameId = redis.call('HGET', sessionKey, 'gameId')
if sessionGameId then
  if sessionGameId ~= gameId then
    return {-1, 'You are already in another game'}
  end

  local clientJson = redis.call('HGET', clientsKey, token)
  if clientJson then
    local client = cjson.decode(clientJson)
    if client.left then
      return {-1, 'Game has already ended'}
    end

    local previousSocketId = redis.call('HGET', sessionKey, 'socketId') or ''
    client.clientId = socketId
    client.connected = true
    redis.call('HSET', clientsKey, token, cjson.encode(client))
    redis.call('HSET', sessionKey,
      'socketId', socketId,
      'connected', '1',
      'reconnectDeadline', '0')
    redis.call('ZREM', reconnectsKey, token)
    return {2, client.color, client.number, previousSocketId}
  end

  redis.call('DEL', sessionKey)
  redis.call('ZREM', reconnectsKey, token)
end

-- Recover a client whose session key was lost, rather than replacing it and
-- orphaning its cells under the old color.
local orphanJson = redis.call('HGET', clientsKey, token)
if orphanJson then
  local orphan = cjson.decode(orphanJson)
  if orphan.left then
    return {-1, 'Game has already ended'}
  end

  local previousSocketId = orphan.clientId or ''
  orphan.clientId = socketId
  orphan.connected = true
  redis.call('HSET', clientsKey, token, cjson.encode(orphan))
  redis.call('HSET', sessionKey,
    'gameId', gameId,
    'color', orphan.color,
    'number', orphan.number,
    'socketId', socketId,
    'connected', '1',
    'reconnectDeadline', '0')
  redis.call('ZREM', reconnectsKey, token)
  return {2, orphan.color, orphan.number, previousSocketId}
end

local meta = redis.call('HMGET', metaKey, 'maxPlayers', 'colors', 'nextPlayerNumber', 'finished')
if not meta[1] then
  return {-1, 'Game not found'}
end
if meta[4] == '1' then
  return {-1, 'Game has already ended'}
end

local maxPlayers = tonumber(meta[1])
if redis.call('HLEN', clientsKey) >= maxPlayers then
  return {-1, 'Game is full'}
end

local colors = cjson.decode(meta[2])
local used = {}
for _, value in ipairs(redis.call('HVALS', clientsKey)) do
  local existing = cjson.decode(value)
  used[existing.color] = true
end

local color = nil
for _, value in ipairs(colors) do
  if not used[value] then
    color = value
    break
  end
end
if not color then
  return {-1, 'No colors available'}
end

local number = tonumber(meta[3])
local client = cjson.encode({
  clientId = socketId,
  color = color,
  number = number,
  connected = true,
})
redis.call('HSET', clientsKey, token, client)
redis.call('HSET', metaKey, 'nextPlayerNumber', number + 1)
redis.call('HSET', sessionKey,
  'gameId', gameId,
  'color', color,
  'number', number,
  'socketId', socketId,
  'connected', '1',
  'reconnectDeadline', '0')
redis.call('ZREM', reconnectsKey, token)

return {1, color, number}
`

// Claim atomically: reject finished/invalid/taken cells, otherwise HSETNX.
// Returns -1 invalid, 0 taken/finished, 1 claimed, 2 claimed + board full.
const CLAIM_SCRIPT = `
local metaKey = KEYS[1]
local stateKey = KEYS[2]
local cellId = ARGV[1]
local color = ARGV[2]

local meta = redis.call('HMGET', metaKey, 'cells', 'finished')
if not meta[1] then
  return -1
end
if meta[2] == '1' then
  return 0
end

local cells = tonumber(meta[1])
local index = tonumber(cellId)
if index < 0 or index >= cells or index % 1 ~= 0 then
  return -1
end

if redis.call('HSETNX', stateKey, cellId, color) == 0 then
  return 0
end

if redis.call('HLEN', stateKey) >= cells then
  redis.call('HSET', metaKey, 'finished', '1')
  return 2
end

return 1
`

// Start a reconnect grace window. Only the socket that currently owns the
// session may mark it away; this ignores disconnects from replaced sockets.
// Returns {1, gameId} or {0}.
const DISCONNECT_SCRIPT = `
local sessionKey = KEYS[1]
local clientsKey = KEYS[2]
local reconnectsKey = KEYS[3]
local token = ARGV[1]
local socketId = ARGV[2]
local now = tonumber(ARGV[3])
local graceMs = tonumber(ARGV[4])
local gameId = ARGV[5]

local session = redis.call('HMGET', sessionKey, 'gameId', 'socketId', 'connected')
if not session[1] then
  return {0}
end
if session[1] ~= gameId then
  return {0}
end
if session[2] ~= socketId then
  return {0}
end
if session[3] == '0' then
  return {0}
end

local clientJson = redis.call('HGET', clientsKey, token)
if not clientJson then
  redis.call('DEL', sessionKey)
  redis.call('ZREM', reconnectsKey, token)
  return {0}
end

local client = cjson.decode(clientJson)
if client.left then
  redis.call('DEL', sessionKey)
  redis.call('ZREM', reconnectsKey, token)
  return {0}
end

client.connected = false
redis.call('HSET', clientsKey, token, cjson.encode(client))

local deadline = now + graceMs
redis.call('HSET', sessionKey,
  'connected', '0',
  'reconnectDeadline', tostring(deadline))
redis.call('ZADD', reconnectsKey, deadline, token)

return {1, gameId}
`

// Remove a player. Explicit leave uses mode=force; the sweeper uses
// mode=expire, which first checks that the player is still away and that the
// deadline has passed. Returns:
//   {-1}          not due yet (expire only)
//   {0}           nothing to do
//   {1, gameId}   player removed, game preserved
//   {2, gameId}   player removed, game deleted
const REMOVE_SCRIPT = `
local sessionKey = KEYS[1]
local metaKey = KEYS[2]
local clientsKey = KEYS[3]
local stateKey = KEYS[4]
local gamesKey = KEYS[5]
local reconnectsKey = KEYS[6]
local token = ARGV[1]
local gameId = ARGV[2]
local now = tonumber(ARGV[3])
local mode = ARGV[4]

local session = redis.call('HMGET', sessionKey, 'gameId', 'connected', 'reconnectDeadline')
if session[1] and session[1] ~= gameId then
  return {0}
end

local clientJson = redis.call('HGET', clientsKey, token)
if not clientJson then
  redis.call('DEL', sessionKey)
  redis.call('ZREM', reconnectsKey, token)
  return {0}
end

if mode == 'expire' then
  if session[1] then
    if session[2] == '1' then
      redis.call('ZREM', reconnectsKey, token)
      return {0}
    end

    local deadline = tonumber(session[3]) or 0
    if now < deadline then
      return {-1}
    end
  end
end

local client = cjson.decode(clientJson)
local finished = redis.call('HGET', metaKey, 'finished')

if finished == '1' then
  client.left = true
  client.connected = false
  redis.call('HSET', clientsKey, token, cjson.encode(client))
  redis.call('DEL', sessionKey)
  redis.call('ZREM', reconnectsKey, token)

  local active = 0
  for _, value in ipairs(redis.call('HVALS', clientsKey)) do
    local other = cjson.decode(value)
    if not other.left then
      active = active + 1
    end
  end

  if active == 0 then
    redis.call('DEL', metaKey, clientsKey, stateKey)
    redis.call('SREM', gamesKey, gameId)
    return {2, gameId}
  end

  return {1, gameId}
end

redis.call('HDEL', clientsKey, token)
redis.call('DEL', sessionKey)
redis.call('ZREM', reconnectsKey, token)

local color = client.color
for _, field in ipairs(redis.call('HKEYS', stateKey)) do
  if redis.call('HGET', stateKey, field) == color then
    redis.call('HDEL', stateKey, field)
  end
end

if redis.call('HLEN', clientsKey) == 0 then
  redis.call('DEL', metaKey, clientsKey, stateKey)
  redis.call('SREM', gamesKey, gameId)
  return {2, gameId}
end

return {1, gameId}
`

function parseClient(value) {
  return JSON.parse(value)
}

async function getGame(gameId) {
  const [meta, clients, state] = await Promise.all([redis.hGetAll(keys.game(gameId)), redis.hGetAll(keys.clients(gameId)), redis.hGetAll(keys.state(gameId))])

  if (!meta.id) return null

  return {
    id: meta.id,
    cells: Number(meta.cells),
    maxPlayers: Number(meta.maxPlayers),
    clients: Object.values(clients)
      .map(parseClient)
      .sort((a, b) => a.number - b.number),
    state: Object.fromEntries(Object.entries(state).map(([cellId, color]) => [Number(cellId), color])),
    colors: JSON.parse(meta.colors),
    nextPlayerNumber: Number(meta.nextPlayerNumber),
    finished: meta.finished === '1',
  }
}

async function createGame({ cells, maxPlayers, colors, emptyGameTtlMs }) {
  const id = randomUUID()
  const createdAt = Date.now()

  const transaction = redis
    .multi()
    .hSet(keys.game(id), {
      id,
      cells: String(cells),
      maxPlayers: String(maxPlayers),
      colors: JSON.stringify(colors),
      nextPlayerNumber: '1',
      finished: '0',
      createdAt: String(createdAt),
    })
    .sAdd(keys.games(), id)

  // A game that nobody joins should not stay in Redis forever.
  if (emptyGameTtlMs > 0) {
    transaction.pExpire(keys.game(id), emptyGameTtlMs)
  }

  await transaction.exec()

  return {
    id,
    cells,
    maxPlayers,
    clients: [],
    state: {},
    colors,
    nextPlayerNumber: 1,
    finished: false,
  }
}

async function listGames() {
  const ids = await redis.sMembers(keys.games())
  if (ids.length === 0) return []

  const games = await Promise.all(ids.map((id) => getGame(id)))
  return games.filter(Boolean)
}

async function joinOrResume({ gameId, token, socketId }) {
  const result = await redis.eval(JOIN_OR_RESUME_SCRIPT, {
    keys: [
      keys.game(gameId),
      keys.clients(gameId),
      keys.session(token),
      keys.reconnects(),
    ],
    arguments: [token, socketId, gameId],
  })

  const code = Number(result[0])
  if (code === -1) {
    return { ok: false, error: result[1] }
  }

  // Joining makes the game live: remove the empty-game TTL and any away TTL.
  await redis
    .multi()
    .persist(keys.game(gameId))
    .persist(keys.session(token))
    .exec()

  return {
    ok: true,
    resumed: code === 2,
    color: result[1],
    number: Number(result[2]),
    previousSocketId: code === 2 ? String(result[3] ?? '') : null,
  }
}

async function claimCell({ gameId, cellId, color }) {
  const result = await redis.eval(CLAIM_SCRIPT, {
    keys: [keys.game(gameId), keys.state(gameId)],
    arguments: [String(cellId), color],
  })

  return Number(result)
}

async function disconnectPlayer({ token, socketId, graceMs, awayTtlMs }) {
  const session = await getSession(token)
  if (!session) return null

  const result = await redis.eval(DISCONNECT_SCRIPT, {
    keys: [
      keys.session(token),
      keys.clients(session.gameId),
      keys.reconnects(),
    ],
    arguments: [
      token,
      socketId,
      String(Date.now()),
      String(graceMs),
      session.gameId,
    ],
  })

  if (Number(result[0]) === 0) return null

  // Safety net for the sweeper: a session that is only waiting for a reconnect
  // does not need to live forever.
  const ttl = Number(awayTtlMs) || graceMs * 3
  await redis.pExpire(keys.session(token), ttl)

  return {
    gameId: String(result[1]),
    color: session.color,
    number: session.number,
  }
}

async function finalizePlayer({ token, now = Date.now() }) {
  const session = await getSession(token)
  if (!session) {
    await redis.zRem(keys.reconnects(), token)
    return { code: 0, gameId: null, gameDeleted: false, notDue: false }
  }

  const result = await redis.eval(REMOVE_SCRIPT, {
    keys: [
      keys.session(token),
      keys.game(session.gameId),
      keys.clients(session.gameId),
      keys.state(session.gameId),
      keys.games(),
      keys.reconnects(),
    ],
    arguments: [token, session.gameId, String(now), 'expire'],
  })

  const code = Number(result[0])
  if (code === -1) {
    return { code, gameId: session.gameId, gameDeleted: false, notDue: true }
  }

  return {
    code,
    gameId: code > 0 ? String(result[1]) : null,
    gameDeleted: code === 2,
    notDue: false,
  }
}

async function leaveGame({ gameId, token }) {
  const result = await redis.eval(REMOVE_SCRIPT, {
    keys: [
      keys.session(token),
      keys.game(gameId),
      keys.clients(gameId),
      keys.state(gameId),
      keys.games(),
      keys.reconnects(),
    ],
    arguments: [token, gameId, String(Date.now()), 'force'],
  })

  const code = Number(result[0])
  return { code, gameDeleted: code === 2 }
}

async function getSession(token) {
  const session = await redis.hGetAll(keys.session(token))
  if (!session.gameId) return null

  return {
    gameId: session.gameId,
    color: session.color,
    number: Number(session.number),
    socketId: session.socketId ?? '',
    connected: session.connected === '1',
    reconnectDeadline: Number(session.reconnectDeadline) || 0,
  }
}

async function dropSession(token) {
  await redis
    .multi()
    .del(keys.session(token))
    .zRem(keys.reconnects(), token)
    .exec()
}

async function listDueReconnects(now = Date.now(), limit = 100) {
  return redis.zRangeByScore(keys.reconnects(), '-inf', now, {
    LIMIT: { offset: 0, count: limit },
  })
}

// After a process restart every old socket is gone, so mark every session away
// and give it a fresh grace window to reconnect.
async function reconcileOnBoot({ graceMs }) {
  const deadline = Date.now() + graceMs
  let reconciled = 0
  let cursor = '0'

  do {
    const reply = await redis.scan(cursor, {
      MATCH: 'zsquares:session:*',
      COUNT: 100,
    })
    cursor = String(reply.cursor)

    for (const key of reply.keys) {
      const sessionKey = String(key)
      const token = sessionKey.slice('zsquares:session:'.length)
      const session = await redis.hGetAll(sessionKey)

      if (!session.gameId) {
        await redis.multi().del(sessionKey).zRem(keys.reconnects(), token).exec()
        continue
      }

      const gameId = session.gameId
      const meta = await redis.hGetAll(keys.game(gameId))
      if (!meta.id) {
        await redis.multi().del(sessionKey).zRem(keys.reconnects(), token).exec()
        continue
      }

      const clientJson = await redis.hGet(keys.clients(gameId), token)
      if (!clientJson) {
        await redis.multi().del(sessionKey).zRem(keys.reconnects(), token).exec()
        continue
      }

      const client = JSON.parse(clientJson)
      if (client.left) {
        await redis.multi().del(sessionKey).zRem(keys.reconnects(), token).exec()
        continue
      }

      client.connected = false
      client.clientId = ''
      await redis
        .multi()
        .hSet(keys.clients(gameId), token, JSON.stringify(client))
        .hSet(sessionKey, {
          connected: '0',
          reconnectDeadline: String(deadline),
          socketId: '',
        })
        .zAdd(keys.reconnects(), { score: deadline, value: token })
        .pExpire(sessionKey, graceMs * 3)
        .exec()

      reconciled += 1
    }
  } while (cursor !== '0')

  return reconciled
}

// Remove the game's keys and its id from the games set.
async function deleteGame(gameId) {
  await redis
    .multi()
    .del([keys.game(gameId), keys.clients(gameId), keys.state(gameId)])
    .sRem(keys.games(), gameId)
    .exec()
}

// Periodic safety net for data the normal lifecycle may miss: games whose
// metadata expired, games that were created but never joined, finished games
// with no remaining players, and sessions whose game/client is gone.
async function cleanup({ now = Date.now(), emptyGameTtlMs = 0 } = {}) {
  const ids = await redis.sMembers(keys.games())
  let gamesRemoved = 0
  let sessionsRemoved = 0

  for (const id of ids) {
    const meta = await redis.hGetAll(keys.game(id))

    // The keys expired (for example, an unjoined game's TTL) but the set id
    // is still around. Delete any leftovers and drop the id.
    if (!meta.id) {
      await deleteGame(id)
      gamesRemoved += 1
      continue
    }

    const clientMap = await redis.hGetAll(keys.clients(id))
    const clients = Object.values(clientMap).map(parseClient)

    if (clients.length === 0) {
      const createdAt = Number(meta.createdAt) || 0
      if (now - createdAt >= emptyGameTtlMs) {
        await deleteGame(id)
        gamesRemoved += 1
      }
      continue
    }

    // A client with no session key cannot reconnect or play. This can happen
    // if an away session outlived its TTL before the sweeper finalized it.
    // Reuse the normal remove path so slots and active cells are freed.
    let gameDeleted = false
    for (const token of Object.keys(clientMap)) {
      if (await redis.exists(keys.session(token))) continue

      const result = await leaveGame({ gameId: id, token })
      if (result.gameDeleted) {
        gameDeleted = true
        gamesRemoved += 1
        break
      }
    }

    if (gameDeleted) continue

    const remaining = Object.values(
      await redis.hGetAll(keys.clients(id)),
    ).map(parseClient)

    // Normally the last player to leave deletes a finished game. Keep this
    // defensive path in case that update was interrupted.
    if (
      remaining.length === 0 ||
      (meta.finished === '1' && remaining.every((client) => client.left))
    ) {
      await deleteGame(id)
      gamesRemoved += 1
    }
  }

  let cursor = '0'

  do {
    const reply = await redis.scan(cursor, {
      MATCH: 'zsquares:session:*',
      COUNT: 100,
    })
    cursor = String(reply.cursor)

    for (const rawKey of reply.keys) {
      const sessionKey = String(rawKey)
      const token = sessionKey.slice('zsquares:session:'.length)
      const session = await redis.hGetAll(sessionKey)
      let orphan = !session.gameId

      if (!orphan) {
        const meta = await redis.hGetAll(keys.game(session.gameId))
        if (!meta.id) {
          orphan = true
        } else {
          const clientJson = await redis.hGet(
            keys.clients(session.gameId),
            token,
          )
          if (!clientJson) orphan = true
          else orphan = parseClient(clientJson).left === true
        }
      }

      if (orphan) {
        await redis
          .multi()
          .del(sessionKey)
          .zRem(keys.reconnects(), token)
          .exec()
        sessionsRemoved += 1
      }
    }
  } while (cursor !== '0')

  return { gamesRemoved, sessionsRemoved }
}

export const store = {
  createGame,
  getGame,
  listGames,
  joinOrResume,
  claimCell,
  disconnectPlayer,
  finalizePlayer,
  leaveGame,
  getSession,
  dropSession,
  listDueReconnects,
  reconcileOnBoot,
  cleanup,
}
