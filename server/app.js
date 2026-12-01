import express from 'express'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Server } from 'socket.io'
import path from 'node:path'

const app = express()
const server = createServer(app) // the ONE server
const io = new Server(server) // Socket.IO upgrades this same server

const PORT = process.env.PORT || 3000
const clientDir = path.join(import.meta.dirname, '../app')

// Keep these in sync with the input limits in app/index.html and app/index.js.
const MAX_CELLS = 200
const MAX_PLAYERS = 8

// In-memory game store: gameId -> game
const games = new Map()

// Which game/player each connection belongs to: socket.id -> { gameId, color, number }
const playerSessions = new Map()

// Serve index.html, index.js, style.css from /app
app.use(express.static(clientDir))

// Build a random, distinct palette: evenly spaced hues with a random start.
function makeColors(count) {
  const start = Math.random() * 360
  const step = 360 / count

  const colors = Array.from({ length: count }, (_, index) => {
    const hue = (start + index * step) % 360
    return `hsl(${hue.toFixed(1)}, 70%, 65%)`
  })

  // Shuffle so join order does not follow hue order.
  for (let i = colors.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const temp = colors[i]
    colors[i] = colors[j]
    colors[j] = temp
  }

  return colors
}

// Pick the first color in this game's palette that is not assigned yet.
function firstFreeColor(game) {
  return game.colors.find(
    (color) => !game.clients.some((client) => client.color === color),
  )
}

// Handle Socket.IO connections
io.on('connection', (socket) => {
  console.log(`connected: ${socket.id}`)

  // responded with clientId to the client
  socket.emit('connected', { clientId: socket.id })

  // create a new game
  socket.on('create', ({ cells, players } = {}) => {
    if (playerSessions.has(socket.id)) {
      socket.emit('createError', { message: 'You are already in a game' })
      return
    }

    const cellCount = Number(cells)
    const playerCount = Number(players)

    if (
      !Number.isInteger(cellCount) ||
      cellCount < 1 ||
      cellCount > MAX_CELLS
    ) {
      socket.emit('createError', {
        message: `Cells must be between 1 and ${MAX_CELLS}`,
      })
      return
    }

    if (
      !Number.isInteger(playerCount) ||
      playerCount < 1 ||
      playerCount > MAX_PLAYERS
    ) {
      socket.emit('createError', {
        message: `Players must be between 1 and ${MAX_PLAYERS}`,
      })
      return
    }

    const gameId = randomUUID()
    const game = {
      id: gameId,
      cells: cellCount,
      maxPlayers: playerCount,
      clients: [],
      state: {},
      colors: makeColors(playerCount),
      nextPlayerNumber: 1,
    }
    // store the game in memory
    games.set(gameId, game)
    console.log(
      `game created: ${gameId} (${cellCount} cells, ${playerCount} players)`,
    )

    // responded with the game object to the client
    socket.emit('create', { game })
  })

  // join an existing game
  socket.on('join', ({ gameId } = {}) => {
    const game = games.get(gameId)

    if (!game) {
      socket.emit('joinError', { message: 'Game not found' })
      return
    }

    // A connection can only be in one game at a time
    const existing = playerSessions.get(socket.id)
    if (existing) {
      if (existing.gameId === gameId) {
        socket.emit('join', { game })
      } else {
        socket.emit('joinError', { message: 'You are already in another game' })
      }
      return
    }

    if (game.clients.length >= game.maxPlayers) {
      socket.emit('joinError', { message: 'Game is full' })
      return
    }

    const color = firstFreeColor(game)
    if (!color) {
      socket.emit('joinError', { message: 'No colors available' })
      return
    }

    // Add the player and remember their game/color/number for later
    const number = game.nextPlayerNumber++
    game.clients.push({ clientId: socket.id, color, number })
    playerSessions.set(socket.id, { gameId, color, number })

    // Put this socket in the game's room so we can broadcast to it
    socket.join(gameId)
    console.log(`joined: ${socket.id} -> ${gameId} as P${number} (${color})`)

    // Tell every player in the game's room (including the newcomer)
    io.to(gameId).emit('join', { game })
  })

  // claim a cell
  socket.on('play', ({ gameId, cellId } = {}) => {
    const player = playerSessions.get(socket.id)
    if (!player) return

    const game = games.get(gameId)
    if (!game || player.gameId !== gameId) return

    const index = Number(cellId)
    if (!Number.isInteger(index) || index < 0 || index >= game.cells) return

    // First claim wins — never overwrite an existing color
    if (game.state[index]) return

    // Use the server-side color, not anything the client sent
    game.state[index] = player.color
    console.log(`play: P${player.number} claimed cell ${index} in ${gameId}`)

    // Instant feedback to the mover; the Phase 5 interval
    // broadcasts the same state to the whole room every 500 ms.
    socket.emit('update', { game })
  })

  socket.on('disconnect', (reason) => {
    console.log(`disconnected: ${socket.id} (${reason})`)

    // delete disconnected player from the game
    const player = playerSessions.get(socket.id)
    if (!player) return

    playerSessions.delete(socket.id)

    const game = games.get(player.gameId)
    if (!game) return

    // Free the slot/color
    game.clients = game.clients.filter((client) => client.clientId !== socket.id)

    if (game.clients.length === 0) {
      games.delete(player.gameId)
      console.log(`game removed: ${player.gameId}`)
      return
    }

    // Optional: remove the leaver's claims so the next player
    // doesn't inherit their cells when the color is reused.
    for (const [cellId, color] of Object.entries(game.state)) {
      if (color === player.color) delete game.state[cellId]
    }

    // Remaining players get the updated player list
    io.to(player.gameId).emit('join', { game })
  })
})

// Broadcast each active game's state to its room every 500 ms.
setInterval(() => {
  for (const game of games.values()) {
    if (game.clients.length === 0) continue

    io.to(game.id).emit('update', { game })
  }
}, 500)

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`)
})
