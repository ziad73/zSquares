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

// In-memory game store: gameId -> game
const games = new Map()

// Serve index.html, index.js, style.css from /app
app.use(express.static(clientDir))

// Handle Socket.IO connections
io.on('connection', (socket) => {
  console.log(`connected: ${socket.id}`)

  // responed with clientId to the client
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

    // resond with the game object to the client
    socket.emit('create', { game })
  })

  socket.on('disconnect', (reason) => {
    console.log(`disconnected: ${socket.id} (${reason})`)
  })
})

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`)
})
