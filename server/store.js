import { randomUUID } from 'node:crypto'
import { keys, redis } from './redis.js'

// lua scripts for atomic operations.

// Join atomically: check capacity/finished, pick a free color, assign the next
// player number, write the client and its session. Returns [-1, message] on
// failure or [1, color, number] on success.
const JOIN_SCRIPT = `
local metaKey = KEYS[1]
local clientsKey = KEYS[2]
local sessionKey = KEYS[3]
local identity = ARGV[1]
local clientId = ARGV[2]
local gameId = ARGV[3]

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
  local client = cjson.decode(value)
  used[client.color] = true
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
  clientId = clientId,
  color = color,
  number = number,
  connected = true,
})
redis.call('HSET', clientsKey, identity, client)
redis.call('HSET', metaKey, 'nextPlayerNumber', number + 1)
redis.call('HSET', sessionKey,
  'gameId', gameId,
  'color', color,
  'number', number,
  'socketId', clientId)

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

// Leave atomically. Active games remove the client and its cells; finished
// games keep the board and mark the client as left. Returns:
// 0 no client, 1 finished + preserved, 2 active + cells freed, 3 game deleted.
const LEAVE_SCRIPT = `
local metaKey = KEYS[1]
local clientsKey = KEYS[2]
local stateKey = KEYS[3]
local gamesKey = KEYS[4]
local sessionKey = KEYS[5]
local identity = ARGV[1]
local gameId = ARGV[2]

local clientJson = redis.call('HGET', clientsKey, identity)
if not clientJson then
  redis.call('DEL', sessionKey)
  return 0
end

local client = cjson.decode(clientJson)
local finished = redis.call('HGET', metaKey, 'finished')

if finished == '1' then
  client.left = true
  redis.call('HSET', clientsKey, identity, cjson.encode(client))
  redis.call('DEL', sessionKey)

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
    return 3
  end

  return 1
end

redis.call('HDEL', clientsKey, identity)
redis.call('DEL', sessionKey)

local color = client.color
for _, field in ipairs(redis.call('HKEYS', stateKey)) do
  if redis.call('HGET', stateKey, field) == color then
    redis.call('HDEL', stateKey, field)
  end
end

if redis.call('HLEN', clientsKey) == 0 then
  redis.call('DEL', metaKey, clientsKey, stateKey)
  redis.call('SREM', gamesKey, gameId)
  return 3
end

return 2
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

async function createGame({ cells, maxPlayers, colors }) {
  const id = randomUUID()
  const createdAt = Date.now()

  await redis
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
    .exec()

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

async function joinGame({ gameId, identity, clientId }) {
  const result = await redis.eval(JOIN_SCRIPT, {
    keys: [keys.game(gameId), keys.clients(gameId), keys.session(identity)],
    arguments: [identity, clientId, gameId],
  })

  if (Number(result[0]) === -1) {
    return { ok: false, error: result[1] }
  }

  return { ok: true, color: result[1], number: Number(result[2]) }
}

async function claimCell({ gameId, cellId, color }) {
  const result = await redis.eval(CLAIM_SCRIPT, {
    keys: [keys.game(gameId), keys.state(gameId)],
    arguments: [String(cellId), color],
  })

  return Number(result)
}

async function leaveGame({ gameId, identity }) {
  const result = await redis.eval(LEAVE_SCRIPT, {
    keys: [keys.game(gameId), keys.clients(gameId), keys.state(gameId), keys.games(), keys.session(identity)],
    arguments: [identity, gameId],
  })

  const code = Number(result)
  return { code, gameDeleted: code === 3 }
}

async function getSession(identity) {
  const session = await redis.hGetAll(keys.session(identity))
  if (!session.gameId) return null

  return {
    gameId: session.gameId,
    color: session.color,
    number: Number(session.number),
    socketId: session.socketId,
  }
}

export const store = {
  createGame,
  getGame,
  listGames,
  joinGame,
  claimCell,
  leaveGame,
  getSession,
}
