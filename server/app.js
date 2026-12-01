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

const COLORS = ['Red', 'Green', 'Blue']

// In-memory game store: gameId -> game
const games = new Map()

// Which game/color each connection belongs to: socket.id -> { gameId, color }
const players = new Map()

// Serve index.html, index.js, style.css from /app
app.use(express.static(clientDir))

// Pick the first color not already used in this game.
function firstFreeColor(game) {
  return COLORS.find((color) => !game.clients.some((client) => client.color === color))
}

// Handle Socket.IO connections
io.on('connection', (socket) => {
  console.log(`connected: ${socket.id}`)

  // responded with clientId to the client
  socket.emit('connected', { clientId: socket.id })

  // create a new game
  socket.on('create', () => {
    const gameId = randomUUID()
    const game = {
      id: gameId,
      balls: 20,
      clients: [],
      state: {},
    }
    // store the game in memory
    games.set(gameId, game)
    console.log(`game created: ${gameId}`)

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
    const existing = players.get(socket.id)
    if (existing) {
      if (existing.gameId === gameId) {
        socket.emit('join', { game })
      } else {
        socket.emit('joinError', { message: 'You are already in another game' })
      }
      return
    }

    if (game.clients.length >= 3) {
      socket.emit('joinError', { message: 'Game is full' })
      return
    }

    const color = firstFreeColor(game)
    if (!color) {
      socket.emit('joinError', { message: 'No colors available' })
      return
    }

    // Add the player and remember their game/color for later phases
    game.clients.push({ clientId: socket.id, color })
    players.set(socket.id, { gameId, color })

    // Put this socket in the game's room so we can broadcast to it
    socket.join(gameId)
    console.log(`joined: ${socket.id} -> ${gameId} as ${color}`)

    // Tell every player in the game's room (including the newcomer)
    io.to(gameId).emit('join', { game })
  })

  // claim a ball
  socket.on('play', ({ gameId, ballId } = {}) => {
    const player = players.get(socket.id)
    if (!player) return

    const game = games.get(gameId)
    if (!game || player.gameId !== gameId) return

    const index = Number(ballId)
    if (!Number.isInteger(index) || index < 0 || index >= game.balls) return

    // First claim wins — never overwrite an existing color
    if (game.state[index]) return

    // Use the server-side color, not anything the client sent
    game.state[index] = player.color
    console.log(`play: ${player.color} claimed ball ${index} in ${gameId}`)

    // Instant feedback to the mover; the Phase 5 interval
    // broadcasts the same state to the whole room every 500 ms.
    socket.emit('update', { game })
  })

  socket.on('disconnect', (reason) => {
    console.log(`disconnected: ${socket.id} (${reason})`)

    // delete disconnected player from the game
    const player = players.get(socket.id)
    if (!player) return

    players.delete(socket.id)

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
    // doesn't inherit their balls when the color is reused.
    for (const [ballId, color] of Object.entries(game.state)) {
      if (color === player.color) delete game.state[ballId]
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
